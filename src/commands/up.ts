import { Command } from "commander";
import { spawn } from "node:child_process";

export function buildUpCommand(): Command {
  const command = new Command("up")
    .description("Run the Docker Compose stack")
    .action(() => {
      const child = spawn("docker", ["compose", "up", "--build"], { stdio: "inherit" });
      child.on("exit", (code) => {
        process.exit(code ?? 1);
      });
    });

  return command;
}
