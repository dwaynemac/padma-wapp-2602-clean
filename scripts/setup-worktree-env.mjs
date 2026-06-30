import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function git(args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  }).trim();
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

const repoRoot = git(["rev-parse", "--path-format=absolute", "--show-toplevel"]);
const commonGitDir = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
const mainCheckoutRoot = path.dirname(commonGitDir);

const targetNodeModules = path.join(repoRoot, "node_modules");
const sourceNodeModules = path.join(mainCheckoutRoot, "node_modules");

if (repoRoot === mainCheckoutRoot) {
  if (fs.existsSync(targetNodeModules)) {
    console.log(`Main checkout already has dependencies at ${targetNodeModules}`);
    process.exit(0);
  }

  fail("node_modules is missing. Run `asdf exec npm install` from the main checkout first.");
}

if (!fs.existsSync(sourceNodeModules)) {
  fail(
    `Main checkout dependencies were not found at ${sourceNodeModules}.\n` +
      "Run `asdf exec npm install` from the main checkout first, then rerun this command in the worktree."
  );
}

if (fs.existsSync(targetNodeModules)) {
  const stat = fs.lstatSync(targetNodeModules);

  if (!stat.isSymbolicLink()) {
    console.log(`Worktree already has its own dependencies at ${targetNodeModules}`);
    process.exit(0);
  }

  const linkedPath = fs.realpathSync(targetNodeModules);
  const expectedPath = fs.realpathSync(sourceNodeModules);

  if (linkedPath === expectedPath) {
    console.log(`Worktree dependencies already link to ${sourceNodeModules}`);
    process.exit(0);
  }

  fail(
    `node_modules already points to ${linkedPath}, not ${sourceNodeModules}.\n` +
      "Remove or replace that symlink before rerunning setup."
  );
}

// Keep local worktrees lightweight while using the exact dependency tree installed in the main checkout.
fs.symlinkSync(sourceNodeModules, targetNodeModules, process.platform === "win32" ? "junction" : "dir");

console.log(`Linked worktree dependencies: ${targetNodeModules} -> ${sourceNodeModules}`);
