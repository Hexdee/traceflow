import { promises as fs } from "node:fs";
import path from "node:path";

const distPath = path.join(process.cwd(), "dist", "index.js");
const shebang = "#!/usr/bin/env node\n";

try {
  const content = await fs.readFile(distPath, "utf8");
  if (!content.startsWith(shebang)) {
    await fs.writeFile(distPath, shebang + content, "utf8");
  }
} catch (error) {
  console.error("Failed to add shebang to dist/index.js", error);
  process.exitCode = 1;
}
