// Builds the optional Rust N-API accelerator and stages it for source/package loading.
import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const targetDir = process.env.CARGO_TARGET_DIR || path.join(root, "rust", "target");
const result = spawnSync("cargo", ["build", "--release", "--manifest-path", "rust/Cargo.toml"], {
  cwd: root,
  env: { ...process.env, CARGO_TARGET_DIR: targetDir },
  stdio: "inherit",
});
if (result.status !== 0) process.exit(result.status ?? 1);

const libraryName =
  process.platform === "win32"
    ? "iishko_performance.dll"
    : process.platform === "darwin"
      ? "libiishko_performance.dylib"
      : "libiishko_performance.so";
const source = path.join(targetDir, "release", libraryName);
const destination = path.join(root, "rust", "iishko-performance.node");
mkdirSync(path.dirname(destination), { recursive: true });
copyFileSync(source, destination);
console.log(`Staged native performance addon: ${path.relative(root, destination)}`);
