#!/usr/bin/env node
import { Command } from "commander";
import { buildAddContractCommand } from "./commands/addContract.js";
import { buildConfigCommand } from "./commands/config.js";
import { buildDevCommand } from "./commands/dev.js";
import { buildInitCommand } from "./commands/init.js";
import { buildUpCommand } from "./commands/up.js";

const program = new Command();

program
  .name("traceflow")
  .description("TraceFlow CLI - indexer in a box for Mantle")
  .version("0.1.0");

program.addCommand(buildInitCommand());
program.addCommand(buildAddContractCommand());
program.addCommand(buildConfigCommand());
program.addCommand(buildDevCommand());
program.addCommand(buildUpCommand());

program.parse();
