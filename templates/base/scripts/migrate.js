import { promises as fs } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import dotenv from "dotenv";

const rootDir = await (async () => {
  let current = process.cwd();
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
})();

dotenv.config({ path: path.join(rootDir, ".env") });

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is not set in .env");
}

const migrationsDir = path.join(rootDir, "migrations");
const files = (await fs.readdir(migrationsDir))
  .filter((file) => file.endsWith(".sql"))
  .sort();

const client = new Client({ connectionString: process.env.DATABASE_URL });
await client.connect();

await client.query(`
  CREATE TABLE IF NOT EXISTS schema_migrations (
    filename text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  );
`);

for (const file of files) {
  const existing = await client.query("SELECT 1 FROM schema_migrations WHERE filename = $1", [file]);
  if (existing.rowCount > 0) {
    continue;
  }

  const sql = await fs.readFile(path.join(migrationsDir, file), "utf8");
  await client.query(sql);
  await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [file]);
  console.log(`Applied ${file}`);
}

await client.end();
