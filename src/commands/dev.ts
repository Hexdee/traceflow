import { Command } from "commander";
import { spawn } from "node:child_process";

export function buildDevCommand(): Command {
  const command = new Command("dev")
    .description("Run the indexer and API in dev mode")
    .action(() => {
      const child = spawn("npm", ["run", "dev"], { stdio: "inherit" });
      child.on("exit", (code) => {
        process.exit(code ?? 1);
      });
    });

  return command;
}
