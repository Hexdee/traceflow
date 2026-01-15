import path from "node:path";
import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "pg";
import { JsonRpcProvider, Interface, isBytesLike, type Log } from "ethers";
import dotenv from "dotenv";
import {
  buildEventColumns,
  eventTableName,
  findProjectRoot,
  loadConfig,
  type ContractConfig,
} from "@traceflow/common";

const rootDir = await findProjectRoot();
dotenv.config({ path: path.join(rootDir, ".env") });

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is not set in .env");
}

const config = await loadConfig(rootDir);
let providerUrl = config.rpcUrl;
let provider = new JsonRpcProvider(providerUrl);
const db = new Client({ connectionString: process.env.DATABASE_URL });
await db.connect();

const basePollInterval = Number(process.env.INDEXER_POLL_MS ?? "10000");
const baseLogBatch = Number(process.env.INDEXER_LOG_BATCH ?? "2000");
const baseConfirmations = Number(config.confirmations);
const baseStartBlock = config.startBlock;
let pollInterval = basePollInterval;
let confirmations = baseConfirmations;

function hashAbi(abi: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(abi)).digest("hex");
}

function normalizeValue(value: unknown): unknown {
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (Array.isArray(value)) {
    return value.map(normalizeValue);
  }
  if (isBytesLike(value)) {
    if (typeof value === "string") {
      return value;
    }
    return `0x${Buffer.from(value as Uint8Array).toString("hex")}`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > 0) {
      const mapped: Record<string, unknown> = {};
      for (const [key, entryValue] of entries) {
        mapped[key] = normalizeValue(entryValue);
      }
      return mapped;
    }
  }
  return value;
}

function quoteIdent(name: string): string {
  return `\"${name.replace(/\"/g, '\"\"')}\"`;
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

function parseStartBlockSetting(value: string | undefined, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }
  if (value === "latest") {
    return -1;
  }
  const parsed = Number(value);
  return Number.isNaN(parsed) ? fallback : parsed;
}

function resolveStartBlock(startBlock: number, targetBlock: number): number {
  return startBlock < 0 ? targetBlock : startBlock;
}

async function loadContractsFromConfig(): Promise<ContractConfig[]> {
  try {
    const configPath = path.join(rootDir, "traceflow.config.json");
    const raw = JSON.parse(await fs.readFile(configPath, "utf8")) as { contracts?: ContractConfig[] };
    if (Array.isArray(raw.contracts)) {
      return raw.contracts;
    }
  } catch {
    // Fall back to the initially loaded config.
  }
  return config.contracts;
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

function stringifyError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return JSON.stringify(error);
}

async function updateIndexerStatus(params: {
  status: "running" | "paused" | "error";
  headBlock: number | null;
  targetBlock: number | null;
  lag: number | null;
  logsPerSec: number | null;
  blocksPerMin: number | null;
  lastPollAt: Date;
  lastSuccessAt: Date | null;
  lastError: string | null;
}): Promise<void> {
  await db.query(
    `
      INSERT INTO indexer_status (
        id,
        status,
        head_block,
        target_block,
        lag,
        confirmations,
        logs_per_sec,
        blocks_per_min,
        last_poll_at,
        last_success_at,
        last_error
      ) VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      ON CONFLICT (id) DO UPDATE SET
        status = EXCLUDED.status,
        head_block = EXCLUDED.head_block,
        target_block = EXCLUDED.target_block,
        lag = EXCLUDED.lag,
        confirmations = EXCLUDED.confirmations,
        logs_per_sec = EXCLUDED.logs_per_sec,
        blocks_per_min = EXCLUDED.blocks_per_min,
        last_poll_at = EXCLUDED.last_poll_at,
        last_success_at = COALESCE(EXCLUDED.last_success_at, indexer_status.last_success_at),
        last_error = EXCLUDED.last_error
    `,
    [
      params.status,
      params.headBlock,
      params.targetBlock,
      params.lag,
      confirmations,
      params.logsPerSec,
      params.blocksPerMin,
      params.lastPollAt,
      params.lastSuccessAt,
      params.lastError,
    ],
  );
}

async function markContractSuccess(contractId: number): Promise<void> {
  await db.query(
    `
      INSERT INTO contract_status (contract_id, last_success_at, last_error, last_error_at)
      VALUES ($1, now(), NULL, NULL)
      ON CONFLICT (contract_id) DO UPDATE SET
        last_success_at = now(),
        last_error = NULL,
        last_error_at = NULL
    `,
    [contractId],
  );
}

async function markContractError(contractId: number, error: unknown): Promise<void> {
  await db.query(
    `
      INSERT INTO contract_status (contract_id, last_error, last_error_at)
      VALUES ($1, $2, now())
      ON CONFLICT (contract_id) DO UPDATE SET
        last_error = EXCLUDED.last_error,
        last_error_at = EXCLUDED.last_error_at
    `,
    [contractId, stringifyError(error)],
  );
}

async function loadContractAbi(contract: ContractConfig): Promise<unknown> {
  const abiPath = path.join(rootDir, contract.abiPath);
  return JSON.parse(await fs.readFile(abiPath, "utf8"));
}

async function ensureContractRow(contract: ContractConfig, abi: unknown): Promise<number> {
  const address = contract.address.toLowerCase();
  const existing = await db.query("SELECT id FROM contracts WHERE address = $1", [address]);
  if (existing.rowCount > 0) {
    return existing.rows[0].id as number;
  }

  const abiHash = hashAbi(abi);
  const inserted = await db.query(
    "INSERT INTO contracts (name, address, abi_hash) VALUES ($1, $2, $3) RETURNING id",
    [contract.name, address, abiHash],
  );
  return inserted.rows[0].id as number;
}

async function getLastIndexedBlock(contractId: number, startBlock: number): Promise<number> {
  const result = await db.query("SELECT last_indexed_block FROM sync_state WHERE contract_id = $1", [
    contractId,
  ]);
  if (result.rowCount === 0) {
    return startBlock - 1;
  }
  return Number(result.rows[0].last_indexed_block);
}

async function updateSyncState(contractId: number, blockNumber: number): Promise<void> {
  await db.query(
    "INSERT INTO sync_state (contract_id, last_indexed_block) VALUES ($1, $2) ON CONFLICT (contract_id) DO UPDATE SET last_indexed_block = EXCLUDED.last_indexed_block",
    [contractId, blockNumber],
  );
}

async function handleLog(
  contract: ContractConfig,
  contractId: number,
  iface: Interface,
  log: {
    data: string;
    topics: string[];
    blockNumber: number;
    transactionHash: string;
    logIndex: number;
  },
): Promise<void> {
  const parsed = iface.parseLog({ data: log.data, topics: log.topics });
  const args: Record<string, unknown> = {};
  parsed.fragment.inputs.forEach((input, index) => {
    const key = input.name && input.name.length > 0 ? input.name : `arg${index}`;
    args[key] = normalizeValue(parsed.args[index]);
  });

  await db.query(
    "INSERT INTO event_logs (contract_id, event_name, tx_hash, log_index, block_number, args_jsonb) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING",
    [contractId, parsed.name, log.transactionHash, log.logIndex, log.blockNumber, args],
  );

  const tableName = eventTableName(contract.name, parsed.name);
  const columns = buildEventColumns(parsed.fragment.inputs);
  const values = columns.map((_, index) => normalizeValue(parsed.args[index]));
  const insertColumns = ["tx_hash", "log_index", "block_number", ...columns];
  const placeholders = insertColumns.map((_, index) => `$${index + 1}`).join(", ");
  const quotedColumns = insertColumns.map(quoteIdent).join(", ");
  const sql = `INSERT INTO ${quoteIdent(tableName)} (${quotedColumns}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`;

  try {
    await db.query(sql, [log.transactionHash, log.logIndex, log.blockNumber, ...values]);
  } catch (error) {
    if ((error as { code?: string }).code !== "42P01") {
      throw error;
    }
  }
}

async function indexContract(
  contract: ContractConfig,
  contractId: number,
  abi: unknown,
  targetBlock: number,
  startBlock: number,
  batchSize: number,
): Promise<{ logsProcessed: number; blocksProcessed: number; lastIndexedBlock: number | null }> {
  const iface = new Interface(abi.abi ?? abi);
  const safeTargetBlock = targetBlock;
  const resolvedStartBlock = resolveStartBlock(startBlock, safeTargetBlock);
  const lastIndexed = await getLastIndexedBlock(contractId, resolvedStartBlock);

  if (targetBlock <= lastIndexed) {
    return { logsProcessed: 0, blocksProcessed: 0, lastIndexedBlock: lastIndexed };
  }

  let logsProcessed = 0;
  let blocksProcessed = 0;
  let lastIndexedBlock: number | null = null;
  let fromBlock = lastIndexed + 1;
  while (fromBlock <= targetBlock) {
    const toBlock = Math.min(targetBlock, fromBlock + batchSize - 1);
    const { logs, usedToBlock } = await getLogsSafe(contract, fromBlock, toBlock);
    if (usedToBlock === null) {
      break;
    }

    blocksProcessed += usedToBlock - fromBlock + 1;
    logsProcessed += logs.length;
    for (const log of logs) {
      try {
        await handleLog(contract, contractId, iface, {
          data: log.data,
          topics: log.topics,
          blockNumber: log.blockNumber,
          transactionHash: log.transactionHash,
          logIndex: log.index,
        });
      } catch (error) {
        console.error(`Failed to decode log for ${contract.name}:`, error);
      }
    }

    await updateSyncState(contractId, usedToBlock);
    lastIndexedBlock = usedToBlock;
    fromBlock = usedToBlock + 1;
  }

  return {
    logsProcessed,
    blocksProcessed,
    lastIndexedBlock: lastIndexedBlock ?? lastIndexed,
  };
}

function extractLatestBlock(error: unknown): number | null {
  const err = error as {
    error?: { data?: { details?: { latestBlock?: number; finalizedBlock?: number } } };
    info?: { error?: { data?: { details?: { latestBlock?: number; finalizedBlock?: number } } } };
    data?: { details?: { latestBlock?: number; finalizedBlock?: number } };
    message?: string;
    shortMessage?: string;
  };

  const details =
    err?.error?.data?.details ?? err?.info?.error?.data?.details ?? err?.data?.details ?? null;
  const latest = details?.latestBlock ?? details?.finalizedBlock;
  if (typeof latest === "number") {
    return latest;
  }

  const message = err?.shortMessage ?? err?.message ?? "";
  const match = message.match(/latestBlock:\\s*(\\d+)/);
  if (match) {
    return Number(match[1]);
  }

  return null;
}

function isMissingDataError(error: unknown): boolean {
  const err = error as { error?: { data?: { code?: string } }; message?: string; shortMessage?: string };
  if (err?.error?.data?.code === "ErrEndpointMissingData") {
    return true;
  }
  const message = `${err?.shortMessage ?? ""} ${err?.message ?? ""}`.toLowerCase();
  return message.includes("block not found") || message.includes("missing data");
}

async function getLogsSafe(
  contract: ContractConfig,
  fromBlock: number,
  toBlock: number,
): Promise<{ logs: Log[]; usedToBlock: number | null }> {
  try {
    const logs = await provider.getLogs({ address: contract.address, fromBlock, toBlock });
    return { logs, usedToBlock: toBlock };
  } catch (error) {
    if (!isMissingDataError(error)) {
      throw error;
    }

    const latestBlock = extractLatestBlock(error);
    if (latestBlock === null) {
      throw error;
    }

    const safeLatest = Math.max(latestBlock - Number(config.confirmations), 0);
    if (safeLatest < fromBlock) {
      return { logs: [], usedToBlock: null };
    }

    const adjustedToBlock = Math.min(toBlock, safeLatest);
    const logs = await provider.getLogs({
      address: contract.address,
      fromBlock,
      toBlock: adjustedToBlock,
    });

    return { logs, usedToBlock: adjustedToBlock };
  }
}

async function runOnce(): Promise<void> {
  const runtimeSettings = await loadRuntimeSettings();
  const runtimeRpcUrl = runtimeSettings.rpcUrl ?? config.rpcUrl;
  const runtimeConfirmations = parseNumberSetting(runtimeSettings.confirmations, baseConfirmations);
  const runtimePollInterval = parseNumberSetting(runtimeSettings.pollInterval, basePollInterval);
  const runtimeLogBatch = parseNumberSetting(runtimeSettings.logBatch, baseLogBatch);
  const runtimeStartBlock = parseStartBlockSetting(runtimeSettings.startBlock, baseStartBlock);

  if (runtimeRpcUrl !== providerUrl) {
    providerUrl = runtimeRpcUrl;
    provider = new JsonRpcProvider(providerUrl);
  }

  confirmations = runtimeConfirmations;
  pollInterval = runtimePollInterval;

  const pollStartedAt = Date.now();
  const lastPollAt = new Date();
  const headBlock = await provider.getBlockNumber();
  const targetBlock = Math.max(headBlock - confirmations, 0);
  let logsProcessed = 0;
  let blocksProcessed = 0;
  let minLastIndexed: number | null = null;
  let lastError: string | null = null;
  let hadError = false;

  const contracts = await loadContractsFromConfig();
  if (contracts.length === 0) {
    console.log("No contracts configured. Use traceflow add-contract.");
    await updateIndexerStatus({
      status: "paused",
      headBlock,
      targetBlock,
      lag: null,
      logsPerSec: null,
      blocksPerMin: null,
      lastPollAt,
      lastSuccessAt: null,
      lastError: null,
    });
    return;
  }

  for (const contract of contracts) {
    let contractId: number | null = null;
    try {
      const abi = await loadContractAbi(contract);
      contractId = await ensureContractRow(contract, abi);
      const result = await indexContract(
        contract,
        contractId,
        abi,
        targetBlock,
        runtimeStartBlock,
        runtimeLogBatch,
      );
      logsProcessed += result.logsProcessed;
      blocksProcessed += result.blocksProcessed;
      if (result.lastIndexedBlock !== null) {
        minLastIndexed = minLastIndexed === null
          ? result.lastIndexedBlock
          : Math.min(minLastIndexed, result.lastIndexedBlock);
      }
      await markContractSuccess(contractId);
    } catch (error) {
      hadError = true;
      lastError = stringifyError(error);
      if (contractId !== null) {
        await markContractError(contractId, error);
      }
      console.error(`Indexer error for ${contract.name}:`, error);
    }
  }

  const elapsedSeconds = Math.max((Date.now() - pollStartedAt) / 1000, 0.001);
  const logsPerSec = logsProcessed > 0 ? logsProcessed / elapsedSeconds : 0;
  const blocksPerMin = blocksProcessed > 0 ? (blocksProcessed / elapsedSeconds) * 60 : 0;
  const lag = minLastIndexed === null ? null : Math.max(targetBlock - minLastIndexed, 0);

  await updateIndexerStatus({
    status: hadError ? "error" : "running",
    headBlock,
    targetBlock,
    lag,
    logsPerSec,
    blocksPerMin,
    lastPollAt,
    lastSuccessAt: hadError ? null : lastPollAt,
    lastError,
  });
}

async function main(): Promise<void> {
  await ensureStatusTables();
  console.log("TraceFlow indexer starting...");
  let readyLogged = false;
  while (true) {
    await runOnce();
    if (!readyLogged) {
      console.log("TraceFlow indexer running.");
      readyLogged = true;
    }
    await delay(pollInterval);
  }
}

await main();
