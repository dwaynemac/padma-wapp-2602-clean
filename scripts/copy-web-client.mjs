import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, "..");
const sourceDir = path.join(projectRoot, "web-client");
const targetDir = path.join(projectRoot, "dist", "web-client");

if (!fs.existsSync(sourceDir)) {
  console.warn(`[copy-web-client] source directory not found: ${sourceDir}`);
  process.exit(0);
}

fs.rmSync(targetDir, {recursive: true, force: true});
fs.cpSync(sourceDir, targetDir, {recursive: true});
console.log(`[copy-web-client] copied ${sourceDir} -> ${targetDir}`);
