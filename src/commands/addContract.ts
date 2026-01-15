import { Command } from "commander";
import path from "node:path";
import { promises as fs } from "node:fs";
import {
  buildEventColumns,
  eventTableName,
  parseAbi,
  solidityTypeToSql,
  solidityTypeToTs,
} from "../utils/abi.js";
import { ensureDir, pathExists, readJson, toPosixPath, writeJson } from "../utils/fs.js";
import { toPascalCase, toSnakeCase } from "../utils/format.js";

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

export function buildAddContractCommand(): Command {
  const quoteIdent = (name: string) => `\"${name.replace(/\"/g, '\"\"')}\"`;
  const command = new Command("add-contract")
    .requiredOption("--name <name>", "contract name")
    .requiredOption("--address <address>", "contract address")
    .requiredOption("--abi <path>", "path to ABI JSON file")
    .description("Add a contract and generate schema/types")
    .action(async (options: { name: string; address: string; abi: string }) => {
      const rootDir = process.cwd();
      const configPath = path.join(rootDir, "traceflow.config.json");

      if (!(await pathExists(configPath))) {
        throw new Error("traceflow.config.json not found. Run traceflow init first.");
      }

      const config = await readJson<TraceflowConfig>(configPath);
      const abiSourcePath = path.resolve(options.abi);
      const abiRaw = JSON.parse(await fs.readFile(abiSourcePath, "utf8"));
      const parsed = parseAbi(abiRaw);

      if (parsed.events.length === 0) {
        throw new Error("No events found in ABI.");
      }

      const abisDir = path.join(rootDir, "abis");
      await ensureDir(abisDir);
      const abiFileName = `${toSnakeCase(options.name)}.json`;
      const abiDestPath = path.join(abisDir, abiFileName);
      await fs.copyFile(abiSourcePath, abiDestPath);

      const contractEntry = {
        name: options.name,
        address: options.address,
        abiPath: toPosixPath(path.join("abis", abiFileName)),
      };

      const existingIndex = config.contracts.findIndex(
        (contract) => contract.address.toLowerCase() === options.address.toLowerCase(),
      );
      if (existingIndex >= 0) {
        config.contracts[existingIndex] = contractEntry;
      } else {
        config.contracts.push(contractEntry);
      }

      await writeJson(configPath, config);

      const migrationsDir = path.join(rootDir, "migrations");
      await ensureDir(migrationsDir);
      const timestamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
      const migrationName = `${timestamp}_add_${toSnakeCase(options.name)}_events.sql`;
      const migrationPath = path.join(migrationsDir, migrationName);

      const migrationLines: string[] = [];
      migrationLines.push(`-- TraceFlow generated migration for ${options.name}`);

      parsed.events.forEach((event) => {
        const tableName = eventTableName(options.name, event.name);
        const quotedTable = quoteIdent(tableName);
        const columns = buildEventColumns(event.inputs);
        const columnDefs = columns.map((column, index) => {
          const sqlType = solidityTypeToSql(event.inputs[index].type);
          return `  ${quoteIdent(column)} ${sqlType}`;
        });

        migrationLines.push(`CREATE TABLE IF NOT EXISTS ${quotedTable} (`);
        migrationLines.push("  tx_hash text NOT NULL,");
        migrationLines.push("  log_index integer NOT NULL,");
        migrationLines.push("  block_number bigint NOT NULL,");
        migrationLines.push(...columnDefs.map((line) => `${line},`));
        migrationLines.push("  PRIMARY KEY (tx_hash, log_index)");
        migrationLines.push(");");
        migrationLines.push(`CREATE INDEX IF NOT EXISTS ${tableName}_block_number_idx ON ${quotedTable} (block_number);`);
        migrationLines.push("");
      });

      await fs.writeFile(migrationPath, migrationLines.join("\n") + "\n", "utf8");

      const contractsDir = path.join(rootDir, "packages", "common", "src", "contracts");
      await ensureDir(contractsDir);

      const contractTypeName = toPascalCase(options.name);
      const typeLines: string[] = [];
      typeLines.push(`export type ${contractTypeName}Events = {`);

      parsed.events.forEach((event) => {
        const eventTypeName = `${toPascalCase(event.name)}Event`;
        typeLines.push(`  ${event.name}: ${eventTypeName};`);
      });

      typeLines.push("};");
      typeLines.push("");

      parsed.events.forEach((event) => {
        const eventTypeName = `${toPascalCase(event.name)}Event`;
        typeLines.push(`export type ${eventTypeName} = {`);
        const columns = buildEventColumns(event.inputs);
        columns.forEach((column, index) => {
          const tsType = solidityTypeToTs(event.inputs[index].type);
          typeLines.push(`  ${column}: ${tsType};`);
        });
        typeLines.push("};");
        typeLines.push("");
      });

      const typeFileName = `${toSnakeCase(options.name)}.ts`;
      const typeFilePath = path.join(contractsDir, typeFileName);
      await fs.writeFile(typeFilePath, typeLines.join("\n"), "utf8");

      const indexPath = path.join(contractsDir, "index.ts");
      const exportLine = `export * from \"./${toSnakeCase(options.name)}.js\";`;
      let indexContents = "";
      if (await pathExists(indexPath)) {
        indexContents = await fs.readFile(indexPath, "utf8");
      }
      if (!indexContents.includes(exportLine)) {
        const updated = indexContents.trim().length > 0 ? `${indexContents.trim()}\n${exportLine}\n` : `${exportLine}\n`;
        await fs.writeFile(indexPath, updated, "utf8");
      }

      console.log(`Added contract ${options.name}.`);
      console.log(`- ABI copied to ${abiDestPath}`);
      console.log(`- Migration written to ${migrationPath}`);
      console.log(`- Types written to ${typeFilePath}`);
    });

  return command;
}
