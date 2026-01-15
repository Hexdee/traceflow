import { Command } from "commander";
import { promises as fs } from "node:fs";
import path from "node:path";
import { pathExists, readJson, writeJson } from "../utils/fs.js";

type TraceflowConfig = {
  rpcUrl: string;
  chainId: number;
  startBlock: number | "latest";
  confirmations: number;
  contracts: Array<{
    name: string;
    address: string;
    abiPath: string;
  }>;
};

const ENV_KEYS = [
  "DATABASE_URL",
  "MANTLE_RPC_URL",
  "CHAIN_ID",
  "START_BLOCK",
  "CONFIRMATIONS",
  "INDEXER_POLL_MS",
  "INDEXER_LOG_BATCH",
];

function parseStartBlock(value: string): number | "latest" {
  if (value === "latest") {
    return "latest";
  }
  const parsed = Number(value);
  if (Number.isNaN(parsed)) {
    throw new Error("startBlock must be a number or 'latest'");
  }
  return parsed;
}

function parseEnvMap(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const index = trimmed.indexOf("=");
    if (index === -1) {
      continue;
    }
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim();
    result[key] = value;
  }
  return result;
}

async function updateEnvFile(filePath: string, updates: Record<string, string>): Promise<void> {
  const exists = await pathExists(filePath);
  const content = exists ? await fs.readFile(filePath, "utf8") : "";
  const lines = content.split(/\r?\n/);
  const seen = new Set<string>();

  const updatedLines = lines.map((line) => {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!match) {
      return line;
    }
    const key = match[1];
    if (updates[key] === undefined) {
      return line;
    }
    seen.add(key);
    return `${key}=${updates[key]}`;
  });

  for (const [key, value] of Object.entries(updates)) {
    if (!seen.has(key)) {
      updatedLines.push(`${key}=${value}`);
    }
  }

  const output = updatedLines.filter((line) => line.length > 0).join("\n") + "\n";
  await fs.writeFile(filePath, output, "utf8");
}

function applyEnvOverrides(config: TraceflowConfig, env: Record<string, string>): TraceflowConfig {
  return {
    ...config,
    rpcUrl: env.MANTLE_RPC_URL ?? config.rpcUrl,
    chainId: env.CHAIN_ID ? Number(env.CHAIN_ID) : config.chainId,
    startBlock: env.START_BLOCK ? parseStartBlock(env.START_BLOCK) : config.startBlock,
    confirmations: env.CONFIRMATIONS ? Number(env.CONFIRMATIONS) : config.confirmations,
  };
}

export function buildConfigCommand(): Command {
  const command = new Command("config").description("View or update TraceFlow settings");

  command
    .command("get")
    .description("Print current config and .env overrides")
    .action(async () => {
      const rootDir = process.cwd();
      const configPath = path.join(rootDir, "traceflow.config.json");
      const envPath = path.join(rootDir, ".env");

      if (!(await pathExists(configPath))) {
        throw new Error("traceflow.config.json not found. Run traceflow init first.");
      }

      const config = await readJson<TraceflowConfig>(configPath);
      const envRaw = (await pathExists(envPath)) ? parseEnvMap(await fs.readFile(envPath, "utf8")) : {};
      const env = Object.fromEntries(ENV_KEYS.filter((key) => envRaw[key]).map((key) => [key, envRaw[key]]));
      const effective = applyEnvOverrides(config, envRaw);

      console.log(JSON.stringify({ config, env, effective }, null, 2));
    });

  command
    .command("set")
    .description("Update traceflow.config.json and .env")
    .option("--rpc-url <url>", "RPC URL")
    .option("--chain-id <id>", "Chain ID")
    .option("--start-block <block>", "Start block or 'latest'")
    .option("--confirmations <count>", "Confirmations")
    .option("--database-url <url>", "Postgres connection URL")
    .option("--poll-interval <ms>", "Indexer poll interval in ms")
    .option("--log-batch <count>", "Log batch size")
    .action(async (options) => {
      const rootDir = process.cwd();
      const configPath = path.join(rootDir, "traceflow.config.json");
      const envPath = path.join(rootDir, ".env");

      if (!(await pathExists(configPath))) {
        throw new Error("traceflow.config.json not found. Run traceflow init first.");
      }

      const config = await readJson<TraceflowConfig>(configPath);
      const envUpdates: Record<string, string> = {};

      if (options.rpcUrl) {
        config.rpcUrl = options.rpcUrl;
        envUpdates.MANTLE_RPC_URL = options.rpcUrl;
      }
      if (options.chainId) {
        const parsed = Number(options.chainId);
        if (Number.isNaN(parsed)) {
          throw new Error("chainId must be a number");
        }
        config.chainId = parsed;
        envUpdates.CHAIN_ID = String(parsed);
      }
      if (options.startBlock) {
        const parsed = parseStartBlock(options.startBlock);
        config.startBlock = parsed;
        envUpdates.START_BLOCK = String(parsed);
      }
      if (options.confirmations) {
        const parsed = Number(options.confirmations);
        if (Number.isNaN(parsed)) {
          throw new Error("confirmations must be a number");
        }
        config.confirmations = parsed;
        envUpdates.CONFIRMATIONS = String(parsed);
      }
      if (options.databaseUrl) {
        envUpdates.DATABASE_URL = options.databaseUrl;
      }
      if (options.pollInterval) {
        const parsed = Number(options.pollInterval);
        if (Number.isNaN(parsed)) {
          throw new Error("poll-interval must be a number");
        }
        envUpdates.INDEXER_POLL_MS = String(parsed);
      }
      if (options.logBatch) {
        const parsed = Number(options.logBatch);
        if (Number.isNaN(parsed)) {
          throw new Error("log-batch must be a number");
        }
        envUpdates.INDEXER_LOG_BATCH = String(parsed);
      }

      await writeJson(configPath, config);
      if (Object.keys(envUpdates).length > 0) {
        await updateEnvFile(envPath, envUpdates);
      }

      console.log("TraceFlow settings updated.");
    });

  command
    .command("push")
    .description("Push runtime settings to the running API")
    .option("--api-url <url>", "API base URL", "http://localhost:3000")
    .option("--rpc-url <url>", "RPC URL")
    .option("--chain-id <id>", "Chain ID")
    .option("--start-block <block>", "Start block or 'latest'")
    .option("--confirmations <count>", "Confirmations")
    .option("--poll-interval <ms>", "Indexer poll interval in ms")
    .option("--log-batch <count>", "Log batch size")
    .option("--database-url <url>", "Postgres connection URL")
    .option("--from-env", "Use values from .env")
    .action(async (options) => {
      const rootDir = process.cwd();
      const envPath = path.join(rootDir, ".env");

      const payload: Record<string, string> = {};
      if (options.fromEnv && (await pathExists(envPath))) {
        const envRaw = parseEnvMap(await fs.readFile(envPath, "utf8"));
        if (envRaw.MANTLE_RPC_URL) payload.rpcUrl = envRaw.MANTLE_RPC_URL;
        if (envRaw.CHAIN_ID) payload.chainId = envRaw.CHAIN_ID;
        if (envRaw.START_BLOCK) payload.startBlock = envRaw.START_BLOCK;
        if (envRaw.CONFIRMATIONS) payload.confirmations = envRaw.CONFIRMATIONS;
        if (envRaw.INDEXER_POLL_MS) payload.pollInterval = envRaw.INDEXER_POLL_MS;
        if (envRaw.INDEXER_LOG_BATCH) payload.logBatch = envRaw.INDEXER_LOG_BATCH;
        if (envRaw.DATABASE_URL) payload.databaseUrl = envRaw.DATABASE_URL;
      }

      if (options.rpcUrl) payload.rpcUrl = options.rpcUrl;
      if (options.chainId) payload.chainId = options.chainId;
      if (options.startBlock) payload.startBlock = options.startBlock;
      if (options.confirmations) payload.confirmations = options.confirmations;
      if (options.pollInterval) payload.pollInterval = options.pollInterval;
      if (options.logBatch) payload.logBatch = options.logBatch;
      if (options.databaseUrl) payload.databaseUrl = options.databaseUrl;

      if (Object.keys(payload).length === 0) {
        throw new Error("No settings to push. Use flags or --from-env.");
      }

      const apiUrl = options.apiUrl.replace(/\/$/, "");
      const response = await fetch(`${apiUrl}/settings`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const text = await response.text();
        throw new Error(`Failed to push settings: ${text}`);
      }

      const result = await response.json();
      console.log(JSON.stringify(result, null, 2));
    });

  command
    .command("pull")
    .description("Pull runtime settings from the running API into .env/config")
    .option("--api-url <url>", "API base URL", "http://localhost:3000")
    .option("--write", "Write values into .env and traceflow.config.json")
    .action(async (options) => {
      const apiUrl = options.apiUrl.replace(/\/$/, "");
      const response = await fetch(`${apiUrl}/settings`);
      if (!response.ok) {
        const text = await response.text();
        throw new Error(`Failed to pull settings: ${text}`);
      }

      const data = await response.json();
      const settings = data.settings ?? {};
      console.log(JSON.stringify(settings, null, 2));

      if (!options.write) {
        return;
      }

      const rootDir = process.cwd();
      const configPath = path.join(rootDir, "traceflow.config.json");
      const envPath = path.join(rootDir, ".env");

      if (!(await pathExists(configPath))) {
        throw new Error("traceflow.config.json not found. Run traceflow init first.");
      }

      const config = await readJson<TraceflowConfig>(configPath);
      const envUpdates: Record<string, string> = {};

      if (settings.rpcUrl) {
        config.rpcUrl = settings.rpcUrl;
        envUpdates.MANTLE_RPC_URL = settings.rpcUrl;
      }
      if (settings.chainId) {
        const parsed = Number(settings.chainId);
        if (!Number.isNaN(parsed)) {
          config.chainId = parsed;
          envUpdates.CHAIN_ID = String(parsed);
        }
      }
      if (settings.startBlock !== undefined) {
        const parsed = parseStartBlock(String(settings.startBlock));
        config.startBlock = parsed;
        envUpdates.START_BLOCK = String(parsed);
      }
      if (settings.confirmations) {
        const parsed = Number(settings.confirmations);
        if (!Number.isNaN(parsed)) {
          config.confirmations = parsed;
          envUpdates.CONFIRMATIONS = String(parsed);
        }
      }
      if (settings.pollInterval) {
        const parsed = Number(settings.pollInterval);
        if (!Number.isNaN(parsed)) {
          envUpdates.INDEXER_POLL_MS = String(parsed);
        }
      }
      if (settings.logBatch) {
        const parsed = Number(settings.logBatch);
        if (!Number.isNaN(parsed)) {
          envUpdates.INDEXER_LOG_BATCH = String(parsed);
        }
      }
      if (settings.databaseUrl) {
        envUpdates.DATABASE_URL = settings.databaseUrl;
      }

      await writeJson(configPath, config);
      if (Object.keys(envUpdates).length > 0) {
        await updateEnvFile(envPath, envUpdates);
      }
    });

  return command;
}
