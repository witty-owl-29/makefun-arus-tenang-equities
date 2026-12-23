// Sandbox entrypoint: copy the bound PREDICTED.json to /output.
// The output directory is provided by the grader and must never be removed;
// only the single file inside it is written.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, "PREDICTED.json");
const outDir = process.env.OUTPUT_DIR || "/output";
const dest = join(outDir, "PREDICTED.json");

if (!existsSync(source)) {
  console.error("PREDICTED.json not found next to main.ts");
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
copyFileSync(source, dest);
console.log(`copied PREDICTED.json to ${dest}`);
