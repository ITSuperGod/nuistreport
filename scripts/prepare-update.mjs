import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const updatesDir = path.join(root, "updates");
const filesDir = path.join(updatesDir, "files");
const latestPath = path.join(updatesDir, "latest.json");
const args = process.argv.slice(2);

function argValue(name) {
  const prefix = "--" + name + "=";
  const equals = args.find(item => item.startsWith(prefix));
  if (equals) return equals.slice(prefix.length);
  const index = args.indexOf("--" + name);
  if (index >= 0 && index + 1 < args.length && !args[index + 1].startsWith("--")) return args[index + 1];
  return "";
}
function normalizeVersion(value) {
  const text = String(value || "").trim().replace(/^v/i, "");
  return /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(text) ? text : "";
}
function numericVersion(value) {
  const match = normalizeVersion(value).match(/^(\d+)\.(\d+)\.(\d+)/);
  return match ? match.slice(1, 4).map(Number) : null;
}
function compareVersions(a, b) {
  const av = numericVersion(a), bv = numericVersion(b);
  if (!av || !bv) return 0;
  for (let i = 0; i < 3; i++) if (av[i] !== bv[i]) return av[i] > bv[i] ? 1 : -1;
  return 0;
}
function encodeUrlPath(relative) {
  return relative.split("/").map(part => encodeURIComponent(part)).join("/");
}
async function exists(file) {
  try { await fs.access(file); return true; } catch { return false; }
}
async function sha256(file) {
  const data = await fs.readFile(file);
  return { sha256: crypto.createHash("sha256").update(data).digest("hex"), size: data.length };
}
async function collect(dir, prefix) {
  const out = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    const rel = prefix + "/" + entry.name;
    if (entry.isDirectory()) out.push(...await collect(full, rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}
async function copyManaged(relative, version, baseUrl) {
  const target = path.join(filesDir, version, ...relative.split("/"));
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.copyFile(path.join(root, ...relative.split("/")), target);
  const relUrl = "files/" + encodeUrlPath(version) + "/" + encodeUrlPath(relative);
  return baseUrl ? baseUrl.replace(/\/+$/, "") + "/" + relUrl : relUrl;
}

const packageJson = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
const version = normalizeVersion(argValue("version") || packageJson.version);
if (!version) throw new Error("无效的版本号，需要形如 0.2.1 的版本");
let notes = argValue("notes") || process.env.UPDATE_NOTES || "";
const notesFile = argValue("notes-file");
if (notesFile) notes = await fs.readFile(path.resolve(root, notesFile), "utf8");
notes = notes.trim().slice(0, 4000);
const baseUrl = argValue("base-url");

const managed = [
  ...await collect(path.join(root, "dist"), "dist"),
  "dist-electron/main.cjs",
  "electron/preload.cjs"
].sort();

const currentFiles = [];
for (const relative of managed) {
  const full = path.join(root, ...relative.split("/"));
  if (!(await exists(full))) throw new Error("缺少构建产物：" + relative + "，请先执行 npm run build");
  const meta = await sha256(full);
  currentFiles.push({ path: relative, ...meta });
}

let previous = null;
try { previous = JSON.parse(await fs.readFile(latestPath, "utf8")); } catch { /* first release */ }
if (previous && previous.format !== "nuist-report-hot-update") throw new Error("updates/latest.json 不是本项目的热更新清单");
if (previous && compareVersions(previous.version, version) > 0) {
  throw new Error(`updates/latest.json 中的版本 ${previous.version} 高于准备发布的 ${version}，请先提升 package.json 版本号`);
}

const rebuiltSameVersion = !!previous && previous.version === version;
await fs.rm(path.join(filesDir, version), { recursive: true, force: true });
await fs.mkdir(path.join(filesDir, version), { recursive: true });

const previousFiles = new Map((rebuiltSameVersion ? [] : (previous?.files || [])).map(file => [file.path, file]));
const files = [];
let copied = 0, reused = 0;

for (const file of currentFiles) {
  const prev = previousFiles.get(file.path);
  let url = "";
  if (prev && prev.sha256 === file.sha256 && typeof prev.url === "string" && !/^[a-z][a-z0-9+.-]*:/i.test(prev.url)) {
    const prevRelative = decodeURIComponent(prev.url.split(/[?#]/)[0]).replace(/^\/+/, "");
    const prevFull = path.resolve(updatesDir, prevRelative);
    const inside = prevFull === updatesDir || prevFull.startsWith(updatesDir + path.sep);
    if (inside && await exists(prevFull)) {
      url = prev.url;
      reused += 1;
    }
  }
  if (!url) {
    url = await copyManaged(file.path, version, baseUrl);
    copied += 1;
    console.log((prev ? "更新" : "新增") + "  " + file.path);
  }
  files.push({ ...file, url });
}

const currentPaths = new Set(currentFiles.map(file => file.path));
const removed = rebuiltSameVersion ? [] : (previous?.files || []).map(file => file.path).filter(item => !currentPaths.has(item));
const manifest = {
  format: "nuist-report-hot-update",
  schema: 1,
  version,
  published_at: new Date().toISOString(),
  notes,
  repository: "https://github.com/ITSuperGod/nuistreport",
  files,
  removed
};
await fs.mkdir(updatesDir, { recursive: true });
await fs.writeFile(latestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
console.log(`\n热更新清单已生成：updates/latest.json`);
console.log(`版本：${version}${previous && !rebuiltSameVersion ? `（上一版本 ${previous.version}）` : ""}`);
console.log(`清单文件：${files.length} 个，总计 ${(totalBytes / 1024).toFixed(1)} KB；本次新复制 ${copied} 个，复用旧文件地址 ${reused} 个`);
if (removed.length) console.log("已移除路径：" + removed.join(", "));
console.log("发布方式：提交并推送 updates/ 目录（以及 package.json 版本号）到仓库 main 分支，旧版本客户端即可热更新，只会下载有改动的文件。");
