import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "dist-electron");
fs.rmSync(outDir, { recursive: true, force: true });

// 先做 TypeScript 类型检查（不输出文件），再用 esbuild 把主进程及依赖打成单文件。
// 打包成单文件后，热更新层里的 dist-electron/main.cjs 无需依赖安装目录中的 node_modules 即可运行。
const tscBin = path.join(root, "node_modules", "typescript", "bin", "tsc");
execFileSync(process.execPath, [tscBin, "-p", "tsconfig.electron.json"], { stdio: "inherit", cwd: root });

await build({
  entryPoints: [path.join(root, "electron", "main.cts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["electron"],
  outfile: path.join(root, "dist-electron", "main.cjs"),
  legalComments: "none",
  logLevel: "info"
});
