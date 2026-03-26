import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("runtime entrypoints", () => {
  it("keeps the Docker runtime aligned with the compiled bootstrap entrypoint", () => {
    const packageJson = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")) as {
      scripts?: {start?: string};
    };
    const dockerfile = fs.readFileSync(path.join(repoRoot, "Dockerfile"), "utf8");
    const dockerCmdMatch = dockerfile.match(/^CMD \["node", "(.+)"\]$/m);

    expect(packageJson.scripts?.start).toBe("node dist/src/bootstrap.js");
    expect(dockerCmdMatch?.[1]).toBe("dist/src/bootstrap.js");
  });
});
