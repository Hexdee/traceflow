import { Command } from "commander";
import path from "node:path";
import { copyDir, ensureDir, isDirEmpty, pathExists, readJson, resolveTemplatePath, writeJson } from "../utils/fs.js";

export function buildInitCommand(): Command {
  const command = new Command("init")
    .argument("[dir]", "target directory", ".")
    .option("--force", "overwrite existing directory")
    .description("Initialize a TraceFlow project")
    .action(async (dir: string, options: { force?: boolean }) => {
      const targetDir = path.resolve(dir);
      const exists = await pathExists(targetDir);
      if (exists && !(await isDirEmpty(targetDir)) && !options.force) {
        throw new Error(`Target directory is not empty: ${targetDir}`);
      }

      await ensureDir(targetDir);
      const templateDir = resolveTemplatePath("base");
      await copyDir(templateDir, targetDir);

      const packageJsonPath = path.join(targetDir, "package.json");
      if (await pathExists(packageJsonPath)) {
        const pkg = await readJson<{ name?: string }>(packageJsonPath);
        pkg.name = path.basename(targetDir);
        await writeJson(packageJsonPath, pkg);
      }

      console.log("TraceFlow project initialized.");
      console.log(`Next steps:`);
      console.log(`  cd ${path.relative(process.cwd(), targetDir) || "."}`);
      console.log("  npm install");
      console.log("  cp .env.example .env");
      console.log("  npm run migrate");
      console.log("  npm run dev");
    });

  return command;
}
