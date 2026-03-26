import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("runtime entrypoints", () => {
  it("keeps package and Docker entrypoints aligned with the AppSignal loader", () => {
    const packageJson = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")) as {
      main?: string;
      scripts?: {dev?: string; start?: string};
    };
    const dockerfile = fs.readFileSync(path.join(repoRoot, "Dockerfile"), "utf8");
    const appsignalFile = path.join(repoRoot, "appsignal.cjs");

    expect(fs.existsSync(appsignalFile)).toBe(true);
    expect(packageJson.main).toBe("dist/src/server.js");
    expect(packageJson.scripts?.dev).toBe("NODE_OPTIONS='--require ./appsignal.cjs' tsx watch src/server.ts");
    expect(packageJson.scripts?.start).toBe("node --enable-source-maps --require ./appsignal.cjs dist/src/server.js");
    expect(dockerfile).toContain('CMD ["node", "--enable-source-maps", "--require", "./appsignal.cjs", "dist/src/server.js"]');
  });
});
