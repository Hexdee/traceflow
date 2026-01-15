import { promises as fs } from "node:fs";
import path from "node:path";

export async function findProjectRoot(startDir = process.cwd()): Promise<string> {
  let current = startDir;
  while (true) {
    try {
      await fs.access(path.join(current, "traceflow.config.json"));
      return current;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        throw new Error("traceflow.config.json not found");
      }
      current = parent;
    }
  }
}
