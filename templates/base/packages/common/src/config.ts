import { promises as fs } from "node:fs";
import path from "node:path";
import { findProjectRoot } from "./project.js";

export type ContractConfig = {
  name: string;
  address: string;
  abiPath: string;
};

export type TraceflowConfig = {
  rpcUrl: string;
  chainId: number;
  startBlock: number | "latest";
  confirmations: number;
  contracts: ContractConfig[];
};

export type LoadedConfig = Omit<TraceflowConfig, "startBlock"> & {
  startBlock: number;
  rootDir: string;
};

function parseStartBlock(value: unknown): number {
  if (value === undefined || value === null || value === "" || value === "latest") {
    return -1;
  }
  const parsed = Number(value);
  return Number.isNaN(parsed) ? -1 : parsed;
}

export async function loadConfig(startDir = process.cwd()): Promise<LoadedConfig> {
  const rootDir = await findProjectRoot(startDir);
  const configPath = path.join(rootDir, "traceflow.config.json");
  const raw = JSON.parse(await fs.readFile(configPath, "utf8")) as TraceflowConfig;

  const rpcUrl = process.env.MANTLE_RPC_URL ?? raw.rpcUrl;
  const chainId = Number(process.env.CHAIN_ID ?? raw.chainId);
  const startBlock = parseStartBlock(process.env.START_BLOCK ?? raw.startBlock);
  const confirmations = Number(process.env.CONFIRMATIONS ?? raw.confirmations);

  return {
    ...raw,
    rpcUrl,
    chainId,
    startBlock,
    confirmations,
    rootDir,
  };
}
