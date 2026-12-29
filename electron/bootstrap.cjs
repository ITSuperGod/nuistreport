// 启动引导器：优先加载用户数据目录中的热更新层，找不到或加载失败时回退到安装包内置版本。
const fs = require("node:fs");
const path = require("node:path");
const { app } = require("electron");

const baseRoot = app.getAppPath();
let baseVersion = "";
try {
  const packageText = fs.readFileSync(path.join(baseRoot, "package.json"), "utf8");
  baseVersion = String(JSON.parse(packageText).version || "");
} catch { /* ignore */ }

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

function safeInside(root, target) {
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(target);
  return resolvedTarget.startsWith(resolvedRoot + path.sep) ? resolvedTarget : "";
}

let hotRoot = "";
let hotVersion = "";
try {
  const updateRoot = path.join(app.getPath("userData"), "hot-updates");
  const state = readJson(path.join(updateRoot, "current.json"));
  if (state && typeof state.version === "string" && typeof state.dir === "string") {
    if (!state.base_version || state.base_version === baseVersion) {
      const root = safeInside(updateRoot, path.join(updateRoot, state.dir));
      if (root) {
        const marker = readJson(path.join(root, ".ready.json"));
        if (marker && marker.format === "nuist-report-hot-update" && marker.version === state.version && marker.base_version === baseVersion) {
          hotRoot = root;
          hotVersion = marker.version;
        }
      }
    }
  }
} catch { /* ignore broken update state */ }

if (hotRoot) {
  process.env.NUIST_HOT_ROOT = hotRoot;
  process.env.NUIST_RUNNING_VERSION = hotVersion;
  process.env.NUIST_BASE_VERSION = baseVersion;
} else {
  delete process.env.NUIST_HOT_ROOT;
  delete process.env.NUIST_RUNNING_VERSION;
  delete process.env.NUIST_BASE_VERSION;
  hotVersion = "";
}

const builtInMain = path.join(baseRoot, "dist-electron", "main.cjs");
const hotMain = hotRoot ? path.join(hotRoot, "dist-electron", "main.cjs") : "";

if (hotMain && fs.existsSync(hotMain)) {
  try {
    require(hotMain);
  } catch (error) {
    // 热更新主进程无法加载时自动回退到内置版本，并把损坏的更新标记为失败。
    console.error("[hot-update] 加载热更新主进程失败，回退到内置版本：", error);
    delete process.env.NUIST_HOT_ROOT;
    delete process.env.NUIST_RUNNING_VERSION;
    delete process.env.NUIST_BASE_VERSION;
    try {
      const pointer = path.join(app.getPath("userData"), "hot-updates", "current.json");
      if (fs.existsSync(pointer)) fs.renameSync(pointer, pointer + ".failed-" + Date.now());
    } catch { /* ignore */ }
    require(builtInMain);
  }
} else {
  require(builtInMain);
}
