import path from "node:path";
import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import { fileURLToPath } from "node:url";
import express from "express";
import { Client } from "pg";
import dotenv from "dotenv";
import { buildEventColumns, eventTableName, findProjectRoot, loadConfig, toSnakeCase } from "@traceflow/common";

const rootDir = await findProjectRoot();
dotenv.config({ path: path.join(rootDir, ".env") });

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is not set in .env");
}

const db = new Client({ connectionString: process.env.DATABASE_URL });
await db.connect();

const app = express();
app.use(express.json({ limit: "2mb" }));

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "public");
app.use(express.static(publicDir));

function networkName(chainId: number): string {
  if (chainId === 5003) {
    return "Mantle Sepolia";
  }
  if (chainId === 5000) {
    return "Mantle";
  }
  return `Chain ${chainId}`;
}

function explorerBase(chainId: number): string {
  if (chainId === 5003) {
    return "https://sepolia.mantlescan.xyz";
  }
  if (chainId === 5000) {
    return "https://mantlescan.xyz";
  }
  return "";
}

async function ensureStatusTables(): Promise<void> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS indexer_status (
      id integer PRIMARY KEY,
      status text NOT NULL,
      head_block bigint,
      target_block bigint,
      lag bigint,
      confirmations integer,
      logs_per_sec numeric,
      blocks_per_min numeric,
      last_poll_at timestamptz,
      last_success_at timestamptz,
      last_error text
    );
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS contract_status (
      contract_id integer PRIMARY KEY REFERENCES contracts(id),
      last_error text,
      last_error_at timestamptz,
      last_success_at timestamptz
    );
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS runtime_settings (
      key text PRIMARY KEY,
      value text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  `);
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, "\"\"")}"`;
}

function hashAbi(abi: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(abi)).digest("hex");
}

function normalizeAbiInput(abiInput: unknown): unknown[] {
  if (Array.isArray(abiInput)) {
    return abiInput;
  }
  if (abiInput && typeof abiInput === "object") {
    const record = abiInput as { abi?: unknown };
    if (Array.isArray(record.abi)) {
      return record.abi;
    }
  }
  throw new Error("ABI must be a JSON array or an object with an abi field");
}

function solidityTypeToSql(solidityType: string): string {
  if (solidityType.endsWith("[]") || solidityType.includes("[")) {
    return "jsonb";
  }
  if (solidityType.startsWith("uint") || solidityType.startsWith("int")) {
    return "numeric";
  }
  if (solidityType === "address") {
    return "text";
  }
  if (solidityType === "bool") {
    return "boolean";
  }
  if (solidityType === "string") {
    return "text";
  }
  if (solidityType.startsWith("bytes")) {
    return "text";
  }
  if (solidityType === "tuple") {
    return "jsonb";
  }
  return "text";
}

async function loadRuntimeSettings(): Promise<Record<string, string>> {
  const result = await db.query("SELECT key, value FROM runtime_settings");
  const settings: Record<string, string> = {};
  for (const row of result.rows) {
    settings[String(row.key)] = String(row.value);
  }
  return settings;
}

function parseNumberSetting(value: string | undefined, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isNaN(parsed) ? fallback : parsed;
}

function parseStartBlockSetting(
  value: string | undefined,
  fallback: number,
): number | "latest" {
  if (value === undefined) {
    return fallback < 0 ? "latest" : fallback;
  }
  if (value === "latest") {
    return "latest";
  }
  const parsed = Number(value);
  if (Number.isNaN(parsed)) {
    return fallback < 0 ? "latest" : fallback;
  }
  return parsed;
}

async function getEffectiveSettings(): Promise<{
  rpcUrl: string;
  chainId: number;
  startBlock: number | "latest";
  confirmations: number;
  pollInterval: number;
  logBatch: number;
  databaseUrl: string;
  pendingDatabaseUrl: string | null;
}> {
  const settings = await loadRuntimeSettings();
  const baseConfig = await loadConfig(rootDir);
  const baseConfirmations = Number(baseConfig.confirmations);
  const rpcUrl = settings.rpcUrl ?? baseConfig.rpcUrl;
  const chainId = parseNumberSetting(settings.chainId, baseConfig.chainId);
  const startBlock = parseStartBlockSetting(settings.startBlock, baseConfig.startBlock);
  const confirmationsSetting = parseNumberSetting(settings.confirmations, baseConfirmations);
  const pollInterval = parseNumberSetting(
    settings.pollInterval,
    Number(process.env.INDEXER_POLL_MS ?? "10000"),
  );
  const logBatch = parseNumberSetting(
    settings.logBatch,
    Number(process.env.INDEXER_LOG_BATCH ?? "2000"),
  );
  const databaseUrl = process.env.DATABASE_URL ?? "";
  const pendingDatabaseUrl = settings.databaseUrl ?? null;

  return {
    rpcUrl,
    chainId,
    startBlock,
    confirmations: confirmationsSetting,
    pollInterval,
    logBatch,
    databaseUrl,
    pendingDatabaseUrl,
  };
}

async function rpcRequest<T>(rpcUrl: string, method: string, params: unknown[]): Promise<T | null> {
  try {
    const response = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    if (!response.ok) {
      return null;
    }
    const payload = (await response.json()) as { result?: T };
    return payload.result ?? null;
  } catch {
    return null;
  }
}

async function fetchBlockNumber(rpcUrl: string): Promise<number | null> {
  const result = await rpcRequest<string>(rpcUrl, "eth_blockNumber", []);
  if (!result) {
    return null;
  }
  return Number.parseInt(result, 16);
}

async function fetchTxReceipt(
  rpcUrl: string,
  hash: string,
): Promise<{ status: string; blockNumber: number | null; gasUsed: string | null } | null> {
  const result = await rpcRequest<{
    status?: string;
    blockNumber?: string;
    gasUsed?: string;
  }>(rpcUrl, "eth_getTransactionReceipt", [hash]);

  if (!result) {
    return null;
  }
  return {
    status: result.status ?? "0x0",
    blockNumber: result.blockNumber ? Number.parseInt(result.blockNumber, 16) : null,
    gasUsed: result.gasUsed ? Number.parseInt(result.gasUsed, 16).toString() : null,
  };
}

await ensureStatusTables();

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "traceflow-api" });
});

app.get("/status", async (_req, res) => {
  const effective = await getEffectiveSettings();
  const headBlock = await fetchBlockNumber(effective.rpcUrl);
  const statusResult = await db.query("SELECT * FROM indexer_status WHERE id = 1");
  const statusRow = statusResult.rowCount > 0 ? statusResult.rows[0] : null;
  const contractsCountResult = await db.query("SELECT COUNT(*)::int AS count FROM contracts");
  const contractsCount = Number(contractsCountResult.rows[0]?.count ?? 0);
  const indexedResult = await db.query(
    "SELECT MIN(last_indexed_block) AS min_block, MAX(last_indexed_block) AS max_block FROM sync_state",
  );
  const minIndexed = indexedResult.rows[0]?.min_block ? Number(indexedResult.rows[0].min_block) : null;
  const maxIndexed = indexedResult.rows[0]?.max_block ? Number(indexedResult.rows[0].max_block) : null;
  const logsLastMinuteResult = await db.query(
    "SELECT COUNT(*)::int AS count FROM event_logs WHERE created_at > now() - interval '60 seconds'",
  );
  const lastEventResult = await db.query("SELECT MAX(created_at) AS last_event_at FROM event_logs");

  const lag = headBlock !== null && minIndexed !== null ? Math.max(headBlock - minIndexed, 0) : null;
  const logsPerSec = statusRow?.logs_per_sec
    ? Number(statusRow.logs_per_sec)
    : Number(logsLastMinuteResult.rows[0]?.count ?? 0) / 60;

  res.json({
    network: {
      name: networkName(effective.chainId),
      chainId: effective.chainId,
      rpcUrl: effective.rpcUrl,
      explorerBase: explorerBase(effective.chainId),
    },
    indexer: {
      status: statusRow?.status ?? (contractsCount === 0 ? "paused" : "unknown"),
      headBlock,
      targetBlock: statusRow?.target_block ? Number(statusRow.target_block) : null,
      lastIndexedBlock: minIndexed,
      lastIndexedBlockMax: maxIndexed,
      lag,
      confirmations: statusRow?.confirmations ? Number(statusRow.confirmations) : effective.confirmations,
      logsPerSec,
      blocksPerMin: statusRow?.blocks_per_min ? Number(statusRow.blocks_per_min) : null,
      lastPollAt: statusRow?.last_poll_at ?? null,
      lastSuccessAt: statusRow?.last_success_at ?? null,
      lastEventAt: lastEventResult.rows[0]?.last_event_at ?? null,
      lastError: statusRow?.last_error ?? null,
    },
  });
});

app.get("/contracts", async (_req, res) => {
  const effective = await getEffectiveSettings();
  const result = await db.query(
    `
      SELECT
        contracts.id,
        contracts.name,
        contracts.address,
        contracts.abi_hash,
        contracts.created_at,
        sync_state.last_indexed_block,
        contract_status.last_error,
        contract_status.last_error_at,
        contract_status.last_success_at,
        COUNT(event_logs.id) AS events_count
      FROM contracts
      LEFT JOIN sync_state ON sync_state.contract_id = contracts.id
      LEFT JOIN contract_status ON contract_status.contract_id = contracts.id
      LEFT JOIN event_logs ON event_logs.contract_id = contracts.id
      GROUP BY contracts.id, sync_state.last_indexed_block, contract_status.last_error, contract_status.last_error_at, contract_status.last_success_at
      ORDER BY contracts.id
    `,
  );

  res.json(
    result.rows.map((row) => ({
      ...row,
      events_count: Number(row.events_count ?? 0),
      start_block: effective.startBlock,
    })),
  );
});

app.get("/events", async (req, res) => {
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (req.query.contract) {
    params.push(String(req.query.contract).toLowerCase());
    clauses.push("(lower(contracts.address) = $" + params.length + " OR contracts.name = $" + params.length + ")");
  }

  if (req.query.event) {
    params.push(String(req.query.event));
    clauses.push("event_logs.event_name = $" + params.length);
  }

  if (req.query.fromBlock) {
    params.push(Number(req.query.fromBlock));
    clauses.push("event_logs.block_number >= $" + params.length);
  }

  if (req.query.toBlock) {
    params.push(Number(req.query.toBlock));
    clauses.push("event_logs.block_number <= $" + params.length);
  }

  if (req.query.address) {
    params.push(`%${String(req.query.address).toLowerCase()}%`);
    clauses.push("lower(event_logs.args_jsonb::text) ILIKE $" + params.length);
  }

  const limit = Math.min(Number(req.query.limit ?? 100), 1000);
  const offset = Number(req.query.offset ?? 0);

  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const sql = `
    SELECT event_logs.*, contracts.name AS contract_name, contracts.address AS contract_address
    FROM event_logs
    JOIN contracts ON event_logs.contract_id = contracts.id
    ${where}
    ORDER BY event_logs.block_number DESC, event_logs.log_index DESC
    LIMIT ${limit} OFFSET ${offset}
  `;

  const result = await db.query(sql, params);
  res.json(result.rows);
});

app.get("/metrics", async (_req, res) => {
  const eventsPerMinute = await db.query(
    `
      SELECT date_trunc('minute', created_at) AS bucket, COUNT(*)::int AS count
      FROM event_logs
      WHERE created_at > now() - interval '60 minutes'
      GROUP BY bucket
      ORDER BY bucket ASC
    `,
  );

  const topEvents = await db.query(
    `
      SELECT event_name, COUNT(*)::int AS count
      FROM event_logs
      GROUP BY event_name
      ORDER BY count DESC
      LIMIT 5
    `,
  );

  const topContracts = await db.query(
    `
      SELECT contracts.name, contracts.address, COUNT(*)::int AS count
      FROM event_logs
      JOIN contracts ON contracts.id = event_logs.contract_id
      GROUP BY contracts.name, contracts.address
      ORDER BY count DESC
      LIMIT 5
    `,
  );

  res.json({
    eventsPerMinute: eventsPerMinute.rows,
    topEvents: topEvents.rows,
    topContracts: topContracts.rows,
  });
});

app.get("/tx/:hash", async (req, res) => {
  const hash = String(req.params.hash).toLowerCase();
  const result = await db.query(
    `
      SELECT event_logs.*, contracts.name AS contract_name, contracts.address AS contract_address
      FROM event_logs
      JOIN contracts ON event_logs.contract_id = contracts.id
      WHERE lower(event_logs.tx_hash) = $1
      ORDER BY event_logs.log_index ASC
    `,
    [hash],
  );
  res.json(result.rows);
});

app.get("/tx/:hash/receipt", async (req, res) => {
  const hash = String(req.params.hash);
  const effective = await getEffectiveSettings();
  const receipt = await fetchTxReceipt(effective.rpcUrl, hash);
  if (!receipt) {
    res.status(404).json({ error: "Receipt not found" });
    return;
  }
  res.json(receipt);
});

app.get("/address/:address/activity", async (req, res) => {
  const address = String(req.params.address).toLowerCase();
  const limit = Math.min(Number(req.query.limit ?? 100), 1000);

  const result = await db.query(
    `
      SELECT event_logs.*, contracts.name AS contract_name, contracts.address AS contract_address
      FROM event_logs
      JOIN contracts ON event_logs.contract_id = contracts.id
      WHERE event_logs.args_jsonb::text ILIKE $1
      ORDER BY event_logs.block_number DESC
      LIMIT ${limit}
    `,
    [`%${address}%`],
  );

  res.json(result.rows);
});

app.post("/contracts", async (req, res) => {
  const { name, address, abi } = req.body ?? {};
  if (!name || !address || !abi) {
    res.status(400).json({ error: "name, address, and abi are required" });
    return;
  }

  let parsedAbi: unknown;
  try {
    parsedAbi = typeof abi === "string" ? JSON.parse(abi) : abi;
  } catch {
    res.status(400).json({ error: "ABI must be valid JSON" });
    return;
  }

  let abiItems: unknown[];
  try {
    abiItems = normalizeAbiInput(parsedAbi);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Invalid ABI format" });
    return;
  }

  const abisDir = path.join(rootDir, "abis");
  await fs.mkdir(abisDir, { recursive: true });
  const addressSuffix = address.toLowerCase().replace(/^0x/, "").slice(0, 6);
  const fileName = `${toSnakeCase(name)}_${addressSuffix}.json`;
  const abiFilePath = path.join(abisDir, fileName);
  await fs.writeFile(abiFilePath, JSON.stringify(abiItems, null, 2) + "\n", "utf8");

  const configPath = path.join(rootDir, "traceflow.config.json");
  const rawConfig = JSON.parse(await fs.readFile(configPath, "utf8"));
  const contracts = Array.isArray(rawConfig.contracts) ? rawConfig.contracts : [];
  const relativePath = path.relative(rootDir, abiFilePath).split(path.sep).join(path.posix.sep);
  const entry = { name, address, abiPath: relativePath };
  const existingIndex = contracts.findIndex(
    (contract: { address?: string }) => contract.address?.toLowerCase() === address.toLowerCase(),
  );
  if (existingIndex >= 0) {
    contracts[existingIndex] = entry;
  } else {
    contracts.push(entry);
  }
  rawConfig.contracts = contracts;
  await fs.writeFile(configPath, JSON.stringify(rawConfig, null, 2) + "\n", "utf8");

  const abiHash = hashAbi(abiItems);
  await db.query(
    `
      INSERT INTO contracts (name, address, abi_hash)
      VALUES ($1, $2, $3)
      ON CONFLICT (address) DO UPDATE SET name = EXCLUDED.name, abi_hash = EXCLUDED.abi_hash
    `,
    [name, address.toLowerCase(), abiHash],
  );

  const events = abiItems.filter((item) => item && (item as { type?: string }).type === "event") as Array<{
    name: string;
    inputs: Array<{ name?: string; type: string }>;
  }>;

  for (const event of events) {
    const tableName = eventTableName(name, event.name);
    const columns = buildEventColumns(event.inputs ?? []);
    const columnDefs = columns.map((column, index) => {
      const solidityType = event.inputs[index]?.type ?? "string";
      return `  ${quoteIdent(column)} ${solidityTypeToSql(solidityType)}`;
    });
    const columnSql = columnDefs.length > 0 ? `${columnDefs.join(",\n")},\n` : "";

    await db.query(`CREATE TABLE IF NOT EXISTS ${quoteIdent(tableName)} (
      tx_hash text NOT NULL,
      log_index integer NOT NULL,
      block_number bigint NOT NULL,
${columnSql}      PRIMARY KEY (tx_hash, log_index)
    );`);
    await db.query(
      `CREATE INDEX IF NOT EXISTS ${tableName}_block_number_idx ON ${quoteIdent(tableName)} (block_number);`,
    );
  }

  res.json({ ok: true, contract: entry });
});

app.get("/settings", async (_req, res) => {
  const settings = await getEffectiveSettings();
  const restartRequired =
    settings.pendingDatabaseUrl !== null && settings.pendingDatabaseUrl !== settings.databaseUrl;

  res.json({
    settings,
    restartRequired,
  });
});

app.patch("/settings", async (req, res) => {
  const updates = req.body ?? {};
  const allowedKeys = [
    "rpcUrl",
    "chainId",
    "startBlock",
    "confirmations",
    "pollInterval",
    "logBatch",
    "databaseUrl",
  ];
  const entries: Array<[string, string]> = [];

  for (const key of allowedKeys) {
    if (updates[key] === undefined) {
      continue;
    }

    if (key === "startBlock") {
      const value = String(updates[key]);
      if (value !== "latest" && Number.isNaN(Number(value))) {
        res.status(400).json({ error: "startBlock must be a number or 'latest'" });
        return;
      }
      entries.push([key, value]);
      continue;
    }

    if (["chainId", "confirmations", "pollInterval", "logBatch"].includes(key)) {
      const numeric = Number(updates[key]);
      if (Number.isNaN(numeric)) {
        res.status(400).json({ error: `${key} must be a number` });
        return;
      }
      entries.push([key, String(numeric)]);
      continue;
    }

    entries.push([key, String(updates[key])]);
  }

  if (entries.length === 0) {
    res.status(400).json({ error: "No valid settings provided." });
    return;
  }

  for (const [key, value] of entries) {
    await db.query(
      `
        INSERT INTO runtime_settings (key, value, updated_at)
        VALUES ($1, $2, now())
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at
      `,
      [key, value],
    );
  }

  const settings = await getEffectiveSettings();
  const restartRequired =
    settings.pendingDatabaseUrl !== null && settings.pendingDatabaseUrl !== settings.databaseUrl;

  res.json({
    ok: true,
    settings,
    restartRequired,
  });
});

app.get("/logs", async (_req, res) => {
  const indexerResult = await db.query("SELECT last_error, last_poll_at FROM indexer_status WHERE id = 1");
  const contractErrors = await db.query(
    `
      SELECT contracts.name, contracts.address, contract_status.last_error, contract_status.last_error_at
      FROM contract_status
      JOIN contracts ON contracts.id = contract_status.contract_id
      WHERE contract_status.last_error IS NOT NULL
      ORDER BY contract_status.last_error_at DESC
      LIMIT 50
    `,
  );

  res.json({
    indexer: indexerResult.rowCount > 0 ? indexerResult.rows[0] : null,
    contracts: contractErrors.rows,
  });
});

const port = Number(process.env.PORT ?? "3000");
app.listen(port, () => {
  console.log(`TraceFlow API listening on ${port}`);
});
