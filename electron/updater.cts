import { app } from "electron";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const UPDATE_REPO = "ITSuperGod/nuistreport";
const UPDATE_BRANCH = "main";
export const UPDATE_REPO_URL = "https://github.com/" + UPDATE_REPO;
// 默认优先走 GitHub API 的 Raw 内容接口（国内网络通常可以访问），限流或失败时再尝试 raw.githubusercontent.com。
export const DEFAULT_UPDATE_FEED = "https://api.github.com/repos/" + UPDATE_REPO + "/contents/updates/latest.json?ref=" + UPDATE_BRANCH;
export const DEFAULT_UPDATE_FEED_FALLBACK = "https://raw.githubusercontent.com/" + UPDATE_REPO + "/" + UPDATE_BRANCH + "/updates/latest.json";
const GITHUB_API_HOST = "api.github.com";

const UPDATE_FORMAT = "nuist-report-hot-update";
const UPDATE_SCHEMA = 1;
const MANAGED_PREFIXES = ["dist/", "dist-electron/"];
const MANAGED_EXACT = ["electron/preload.cjs"];
const MAX_FILES = 800;
const MAX_FILE_BYTES = 160 * 1024 * 1024;
const MAX_TOTAL_BYTES = 480 * 1024 * 1024;
const AUTO_CHECK_INTERVAL = 6 * 60 * 60 * 1000;
const AUTO_CHECK_DELAY = 3000;

type Data = Record<string, any>;

export type UpdateFile = { path: string; sha256: string; size: number; url: string };
export type UpdateManifest = {
  format: string; schema: number; version: string; published_at?: string; notes?: string;
  files: UpdateFile[]; removed?: string[];
};
type Pointer = {
  version: string; dir: string; base_version: string; applied_at?: string; notes?: string; published_at?: string;
};
type PointerInfo = { pointer: Pointer; dir: string; marker: Data };
type UpdatePlan = {
  downloads: UpdateFile[];
  copies: Array<{ file: UpdateFile; from: string }>;
};

export type UpdateStatus = "idle" | "checking" | "up_to_date" | "available" | "downloading" | "ready" | "error";
export type UpdateState = {
  status: UpdateStatus;
  currentVersion: string;
  baseVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  restartRequired: boolean;
  notes: string;
  publishedAt: string;
  lastCheckedAt: string;
  feedUrl: string;
  repoUrl: string;
  error: string;
  changedFiles: Array<{ path: string; size: number }>;
  changedCount: number;
  changedBytes: number;
  totalFiles: number;
  progress: number;
  downloadedFiles: number;
  downloadedBytes: number;
  hotUpdated: boolean;
  hotRoot: string;
  runtimeMain: string;
  autoCheck: boolean;
};

type FeedConfig = { feed: string; autoCheck: boolean };
type InitOptions = {
  runtimeMain: string;
  getFeed: () => Promise<FeedConfig>;
  onState: (state: UpdateState) => void;
};

let baseVersion = "";
let runningVersion = "";
let hotRoot = "";
let runtimeMain = "";
let getFeedConfig: () => Promise<FeedConfig> = async () => ({ feed: "", autoCheck: true });
let onStateChange: (state: UpdateState) => void = () => undefined;
let initialized = false;
let availableManifest: UpdateManifest | null = null;
let availableFeedUrl = "";
let checkPromise: Promise<UpdateState> | null = null;
let installPromise: Promise<UpdateState> | null = null;
let autoTimer: NodeJS.Timeout | null = null;
let autoKickoff: NodeJS.Timeout | null = null;
let state: UpdateState = {
  status: "idle", currentVersion: "", baseVersion: "", latestVersion: "", hasUpdate: false, restartRequired: false,
  notes: "", publishedAt: "", lastCheckedAt: "", feedUrl: DEFAULT_UPDATE_FEED, repoUrl: UPDATE_REPO_URL, error: "",
  changedFiles: [], changedCount: 0, changedBytes: 0, totalFiles: 0, progress: 0, downloadedFiles: 0, downloadedBytes: 0,
  hotUpdated: false, hotRoot: "", runtimeMain: "", autoCheck: true
};

function stamp() { return new Date().toISOString().slice(0, 19); }
function errorText(error: unknown) { return String(error instanceof Error ? error.message : error).replace(/^Error:\s*/, ""); }

function hotUpdateRoot() { return path.join(app.getPath("userData"), "hot-updates"); }
function pointerFile() { return path.join(hotUpdateRoot(), "current.json"); }
function statusFile() { return path.join(hotUpdateRoot(), "status.json"); }

function getBaseRoot() { return app.getAppPath(); }

/** 当前进程实际生效的热更新根目录（由启动引导器通过环境变量传入）。 */
export function getActiveHotRoot() { return hotRoot; }

/** 按“热更新层 → 安装包内置文件”的顺序查找应用文件，返回第一个存在的绝对路径。 */
export function resolveAppFile(relative: string): string {
  const clean = String(relative || "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!clean || clean.split("/").some(part => part === "..")) return "";
  const candidates = [
    hotRoot ? path.join(hotRoot, clean) : "",
    path.join(getBaseRoot(), clean)
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try { if (fsSync.existsSync(candidate)) return candidate; } catch { /* ignore */ }
  }
  return "";
}

function normalizeVersion(input: string): string {
  const value = String(input || "").trim().replace(/^v/i, "");
  const m = value.match(/^(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$/);
  if (!m) return "";
  return value;
}
function numericVersion(input: string): number[] | null {
  const value = normalizeVersion(input);
  if (!value) return null;
  const m = value.match(/^(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
export function compareVersions(a: string, b: string): number {
  const av = numericVersion(a), bv = numericVersion(b);
  if (!av || !bv) return 0;
  for (let i = 0; i < 3; i++) if (av[i] !== bv[i]) return av[i] > bv[i] ? 1 : -1;
  return 0;
}

function isManagedPath(relative: string): boolean {
  if (!relative || relative.startsWith("/") || relative.includes("\\") || relative.includes("\0")) return false;
  const parts = relative.split("/");
  if (parts.some(part => !part || part === "." || part === "..")) return false;
  if (MANAGED_EXACT.includes(relative)) return true;
  return MANAGED_PREFIXES.some(prefix => relative.startsWith(prefix));
}

function validateRemoteUrl(input: string, feedUrl: string, what: string): string {
  let url: URL;
  try { url = new URL(input, feedUrl); } catch { throw Error(what + "地址无效"); }
  if (url.protocol === "https:") return url.toString();
  if (url.protocol === "http:" && ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname)) return url.toString();
  throw Error(what + "必须使用 HTTPS（本机测试允许 localhost）");
}

function validateFeedUrl(input: string): string {
  let url: URL;
  try { url = new URL(String(input || "").trim()); } catch { throw Error("更新源地址格式不正确"); }
  if (url.protocol === "https:") return url.toString();
  if (url.protocol === "http:" && ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname)) return url.toString();
  throw Error("更新源必须使用 HTTPS（本机测试允许 localhost）");
}

function validateManifest(raw: any, feedUrl: string): UpdateManifest {
  if (!raw || typeof raw !== "object") throw Error("更新清单不是有效的 JSON 对象");
  if (raw.format !== UPDATE_FORMAT) throw Error("更新清单格式不匹配");
  if (Number(raw.schema) !== UPDATE_SCHEMA) throw Error("更新清单版本不受支持（schema " + String(raw.schema) + "）");
  const version = normalizeVersion(String(raw.version || ""));
  if (!version) throw Error("更新清单中的版本号无效：" + String(raw.version || ""));
  if (!Array.isArray(raw.files) || raw.files.length === 0) throw Error("更新清单没有文件列表");
  if (raw.files.length > MAX_FILES) throw Error("更新清单文件数量异常");
  const seen = new Set<string>();
  let total = 0;
  const files: UpdateFile[] = raw.files.map((item: any, index: number) => {
    const relative = String(item?.path || "").replace(/\\/g, "/");
    if (!isManagedPath(relative)) throw Error("更新清单包含不允许更新的路径：" + relative);
    if (seen.has(relative)) throw Error("更新清单包含重复路径：" + relative);
    seen.add(relative);
    const sha256 = String(item?.sha256 || "").toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw Error("文件校验值无效：" + relative);
    const size = Number(item?.size);
    if (!Number.isFinite(size) || size < 0 || size > MAX_FILE_BYTES) throw Error("文件大小无效：" + relative);
    total += size;
    if (total > MAX_TOTAL_BYTES) throw Error("更新内容总大小超出限制");
    if (typeof item?.url !== "string" || !item.url.trim()) throw Error("文件下载地址为空：" + relative);
    const url = validateRemoteUrl(item.url.trim(), feedUrl, "文件下载");
    return { path: relative, sha256, size, url };
  });
  const notes = typeof raw.notes === "string" ? raw.notes.slice(0, 4000) : "";
  const published_at = typeof raw.published_at === "string" ? raw.published_at : "";
  const removed = Array.isArray(raw.removed) ? raw.removed.map(String).filter(isManagedPath) : [];
  return { format: UPDATE_FORMAT, schema: UPDATE_SCHEMA, version, published_at, notes, files, removed };
}

async function readJson(file: string): Promise<any> {
  try { return JSON.parse(await fs.readFile(file, "utf8")); } catch { return null; }
}
async function saveJsonAtomic(file: string, value: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const text = JSON.stringify(value, null, 2);
  const tmp = file + "." + crypto.randomBytes(4).toString("hex") + ".tmp";
  try {
    await fs.writeFile(tmp, text, "utf8");
    await fs.rename(tmp, file);
  } catch {
    await fs.unlink(tmp).catch(() => undefined);
    await fs.writeFile(file, text, "utf8");
  }
}
async function pathExists(file: string) {
  try { await fs.access(file); return true; } catch { return false; }
}
async function sha256File(file: string): Promise<string> {
  if (!file) return "";
  try {
    const data = await fs.readFile(file);
    return crypto.createHash("sha256").update(data).digest("hex");
  } catch { return ""; }
}

async function loadPointer(): Promise<PointerInfo | null> {
  const pointer = await readJson(pointerFile());
  if (!pointer || typeof pointer.version !== "string" || typeof pointer.dir !== "string") return null;
  if (normalizeVersion(pointer.version) !== pointer.version) return null;
  const root = path.resolve(hotUpdateRoot());
  const dir = path.resolve(root, pointer.dir);
  if (dir === root || !dir.startsWith(root + path.sep)) return null;
  const marker = await readJson(path.join(dir, ".ready.json"));
  if (!marker || marker.format !== UPDATE_FORMAT) return null;
  if (marker.version !== pointer.version || marker.base_version !== baseVersion) return null;
  if (pointer.base_version && pointer.base_version !== baseVersion) return null;
  return { pointer, dir, marker };
}

async function cleanupOldVersions(activeDir: string) {
  const root = hotUpdateRoot();
  const versions = path.join(root, "versions");
  const entries = await fs.readdir(versions, { withFileTypes: true }).catch(() => []);
  const activeName = activeDir ? path.basename(activeDir) : "";
  for (const entry of entries) {
    if (entry.name === activeName) continue;
    await fs.rm(path.join(versions, entry.name), { recursive: true, force: true }).catch(() => undefined);
  }
  const rootEntries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of rootEntries) {
    if (entry.name.startsWith(".staging-")) await fs.rm(path.join(root, entry.name), { recursive: true, force: true }).catch(() => undefined);
  }
}

async function planUpdate(manifest: UpdateManifest, active: PointerInfo | null): Promise<UpdatePlan> {
  const baseRoot = getBaseRoot();
  const baseHashCache = new Map<string, string>();
  const downloads: UpdateFile[] = [];
  const copies: Array<{ file: UpdateFile; from: string }> = [];
  for (const file of manifest.files) {
    const baseFile = path.join(baseRoot, file.path);
    let baseHash = baseHashCache.get(file.path);
    if (baseHash === undefined) {
      baseHash = await sha256File(baseFile);
      baseHashCache.set(file.path, baseHash);
    }
    // 内置安装包中的文件已经与目标一致时，无需放入热更新层。
    if (baseHash === file.sha256) continue;
    // 目标文件与内置文件不同，需要存在于新的热更新层；若当前生效的热更新层已有相同内容，只需本地复用，无需重新下载。
    const oldOverlayFile = active ? path.join(active.dir, file.path) : "";
    const oldOverlayHash = oldOverlayFile ? await sha256File(oldOverlayFile) : "";
    if (oldOverlayHash === file.sha256) copies.push({ file, from: oldOverlayFile });
    else downloads.push(file);
  }
  return { downloads, copies };
}

function updateSummary(manifest: UpdateManifest, plan: UpdatePlan) {
  return {
    changedFiles: plan.downloads.map(file => ({ path: file.path, size: file.size })),
    changedCount: plan.downloads.length,
    changedBytes: plan.downloads.reduce((sum, file) => sum + file.size, 0),
    totalFiles: manifest.files.length
  };
}

function emitState() {
  try { onStateChange({ ...state, changedFiles: state.changedFiles.map(file => ({ ...file })) }); } catch { /* ignore listener failures */ }
}

async function currentFeedConfig(): Promise<{ urls: string[]; autoCheck: boolean; primary: string; custom: boolean }> {
  const cfg = await getFeedConfig().catch(() => ({ feed: "", autoCheck: true }));
  const envFeed = String(process.env.NUIST_UPDATE_FEED || "").trim();
  const custom = envFeed || String(cfg.feed || "").trim();
  if (custom) {
    const url = validateFeedUrl(custom);
    return { urls: [url], autoCheck: cfg.autoCheck !== false, primary: url, custom: true };
  }
  return { urls: [DEFAULT_UPDATE_FEED, DEFAULT_UPDATE_FEED_FALLBACK], autoCheck: cfg.autoCheck !== false, primary: DEFAULT_UPDATE_FEED, custom: false };
}

function acceptFor(source: string): string {
  try { return new URL(source).hostname.toLowerCase() === GITHUB_API_HOST ? "application/vnd.github.raw" : "*/*"; }
  catch { return "*/*"; }
}

async function fetchManifest(urls: string[]): Promise<{ manifest: UpdateManifest; feedUrl: string }> {
  let lastError: unknown = null;
  for (const feedUrl of urls) {
    try {
      const target = new URL(feedUrl);
      target.searchParams.set("_", String(Date.now()));
      const response = await fetch(target, {
        headers: { "Cache-Control": "no-cache", "Accept": acceptFor(feedUrl) },
        signal: AbortSignal.timeout(20000)
      });
      if (!response.ok) throw Error("更新源返回 HTTP " + response.status);
      const text = await response.text();
      let data: any;
      try { data = JSON.parse(text); } catch { throw Error("更新源返回的不是有效 JSON"); }
      const manifest = validateManifest(data, feedUrl);
      return { manifest, feedUrl };
    } catch (error) {
      lastError = error;
      const detail = errorText(error);
      if (!/^更新清单|^更新源返回|^文件/.test(detail)) lastError = Error("无法连接更新源：" + detail);
      else lastError = Error(detail);
    }
  }
  throw lastError instanceof Error ? lastError : Error("无法连接更新源");
}

async function downloadVerified(file: UpdateFile): Promise<Buffer> {
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const response = await fetch(file.url, {
        headers: { "Cache-Control": "no-cache", "Accept": acceptFor(file.url) },
        signal: AbortSignal.timeout(120000)
      });
      if (!response.ok) throw Error("HTTP " + response.status);
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length !== file.size) throw Error("文件大小不一致（期望 " + file.size + " 字节，实际 " + buffer.length + " 字节）");
      const hash = crypto.createHash("sha256").update(buffer).digest("hex");
      if (hash !== file.sha256) throw Error("SHA-256 校验失败");
      return buffer;
    } catch (error) {
      lastError = error;
    }
  }
  throw Error("下载 " + file.path + " 失败：" + errorText(lastError));
}

async function copyOrLink(from: string, to: string) {
  await fs.mkdir(path.dirname(to), { recursive: true });
  try { await fs.link(from, to); }
  catch { await fs.copyFile(from, to); }
}

export async function initUpdater(options: InitOptions): Promise<void> {
  if (initialized) return;
  initialized = true;
  runtimeMain = options.runtimeMain;
  getFeedConfig = options.getFeed;
  onStateChange = options.onState;
  baseVersion = app.getVersion();
  runningVersion = normalizeVersion(process.env.NUIST_RUNNING_VERSION || "") || baseVersion;
  hotRoot = process.env.NUIST_HOT_ROOT && await pathExists(path.join(process.env.NUIST_HOT_ROOT, ".ready.json")) ? process.env.NUIST_HOT_ROOT : "";
  const pointerInfo = await loadPointer();
  const persisted = await readJson(statusFile());
  const restartRequired = !!pointerInfo && pointerInfo.pointer.version !== runningVersion;
  const cfg = await currentFeedConfig().catch(() => ({ urls: [DEFAULT_UPDATE_FEED], autoCheck: true, primary: DEFAULT_UPDATE_FEED, custom: false }));
  state = {
    status: restartRequired ? "ready" : "idle",
    currentVersion: runningVersion,
    baseVersion,
    latestVersion: restartRequired ? pointerInfo!.pointer.version : runningVersion,
    hasUpdate: false,
    restartRequired,
    notes: restartRequired ? String(pointerInfo!.pointer.notes || pointerInfo!.marker.notes || "") : "",
    publishedAt: restartRequired ? String(pointerInfo!.pointer.published_at || pointerInfo!.marker.published_at || "") : "",
    lastCheckedAt: String(persisted?.lastCheckedAt || ""),
    feedUrl: cfg.primary,
    repoUrl: UPDATE_REPO_URL,
    error: "",
    changedFiles: [], changedCount: 0, changedBytes: 0, totalFiles: 0, progress: restartRequired ? 100 : 0,
    downloadedFiles: 0, downloadedBytes: 0,
    hotUpdated: !!hotRoot, hotRoot, runtimeMain, autoCheck: cfg.autoCheck
  };
  void cleanupOldVersions(pointerInfo?.dir || "").catch(() => undefined);
  // 自动检查：启动后延迟检查一次，之后每 6 小时检查一次。
  autoKickoff = setTimeout(() => { void autoCheck(); }, AUTO_CHECK_DELAY);
  autoKickoff.unref?.();
  autoTimer = setInterval(() => { void autoCheck(); }, AUTO_CHECK_INTERVAL);
  autoTimer.unref?.();
}

async function autoCheck() {
  if (!initialized || installPromise || checkPromise) return;
  try {
    const cfg = await currentFeedConfig();
    if (!cfg.autoCheck) return;
    await checkForUpdates();
  } catch { /* 自动检查静默失败，结果记录在状态中 */ }
}

export async function getUpdateStatus(): Promise<UpdateState> {
  const cfg = await currentFeedConfig().catch(() => ({ primary: state.feedUrl || DEFAULT_UPDATE_FEED, autoCheck: true }));
  const pointerInfo = await loadPointer().catch(() => null);
  const restartRequired = !!pointerInfo && pointerInfo.pointer.version !== runningVersion;
  if (!checkPromise && !installPromise) {
    // 同步可能由磁盘状态变化导致的待重启标记（例如用户在设置中切换了更新源）。
    if (restartRequired && state.status !== "available" && state.status !== "downloading") {
      state.restartRequired = true;
      if (state.status === "idle" || state.status === "up_to_date" || state.status === "error") {
        state.status = "ready";
        state.latestVersion = pointerInfo!.pointer.version;
        state.notes = String(pointerInfo!.pointer.notes || pointerInfo!.marker.notes || state.notes || "");
        state.publishedAt = String(pointerInfo!.pointer.published_at || pointerInfo!.marker.published_at || state.publishedAt || "");
        state.progress = 100;
      }
    }
    state.autoCheck = cfg.autoCheck;
    state.feedUrl = state.feedUrl || cfg.primary;
  }
  state.currentVersion = runningVersion;
  state.baseVersion = baseVersion;
  state.hotUpdated = !!hotRoot;
  state.hotRoot = hotRoot;
  state.runtimeMain = runtimeMain;
  state.restartRequired = restartRequired;
  return { ...state, changedFiles: state.changedFiles.map(file => ({ ...file })) };
}

export async function checkForUpdates(manual = false): Promise<UpdateState> {
  if (installPromise) return getUpdateStatus();
  if (checkPromise) return checkPromise;
  checkPromise = (async () => {
    let cfg: Awaited<ReturnType<typeof currentFeedConfig>>;
    try { cfg = await currentFeedConfig(); }
    catch (error) {
      state = { ...state, status: state.restartRequired ? "ready" : "error", error: errorText(error), autoCheck: state.autoCheck };
      emitState();
      if (!manual) return getUpdateStatus();
      throw error;
    }
    const previous = { ...state };
    state = { ...state, status: "checking", error: "", autoCheck: cfg.autoCheck, feedUrl: cfg.primary };
    emitState();
    try {
      const { manifest, feedUrl } = await fetchManifest(cfg.urls);
      const pointerInfo = await loadPointer();
      const restartRequired = !!pointerInfo && pointerInfo.pointer.version !== runningVersion;
      const effectiveVersion = pointerInfo?.pointer.version || runningVersion;
      const checkedAt = stamp();
      await saveJsonAtomic(statusFile(), { lastCheckedAt: checkedAt, feedUrl, lastError: "" }).catch(() => undefined);
      // 若磁盘上已有等待重启的新版本，先提示重启生效；重启后会再检查是否有更新版本，避免同时叠加两次更新。
      if (!restartRequired && compareVersions(manifest.version, effectiveVersion) > 0) {
        const plan = await planUpdate(manifest, pointerInfo);
        availableManifest = manifest;
        availableFeedUrl = feedUrl;
        state = {
          ...state, status: "available", currentVersion: runningVersion, baseVersion, latestVersion: manifest.version,
          hasUpdate: true, restartRequired, notes: manifest.notes || "", publishedAt: manifest.published_at || "",
          lastCheckedAt: checkedAt, feedUrl, repoUrl: UPDATE_REPO_URL, error: "", ...updateSummary(manifest, plan),
          progress: 0, downloadedFiles: 0, downloadedBytes: 0, hotUpdated: !!hotRoot, hotRoot, runtimeMain, autoCheck: cfg.autoCheck
        };
      } else {
        availableManifest = null;
        availableFeedUrl = "";
        const pendingVersion = pointerInfo?.pointer.version || "";
        state = {
          ...state, status: restartRequired ? "ready" : "up_to_date",
          currentVersion: runningVersion, baseVersion,
          latestVersion: restartRequired ? pendingVersion : manifest.version,
          hasUpdate: false, restartRequired,
          notes: restartRequired ? String(pointerInfo?.pointer.notes || pointerInfo?.marker.notes || "") : "",
          publishedAt: restartRequired ? String(pointerInfo?.pointer.published_at || pointerInfo?.marker.published_at || "") : (manifest.published_at || ""),
          lastCheckedAt: checkedAt, feedUrl, repoUrl: UPDATE_REPO_URL, error: "",
          changedFiles: [], changedCount: 0, changedBytes: 0, totalFiles: manifest.files.length,
          progress: restartRequired ? 100 : 0, downloadedFiles: 0, downloadedBytes: 0,
          hotUpdated: !!hotRoot, hotRoot, runtimeMain, autoCheck: cfg.autoCheck
        };
      }
      emitState();
      return await getUpdateStatus();
    } catch (error) {
      const message = errorText(error);
      const pointerInfo = await loadPointer().catch(() => null);
      const restartRequired = !!pointerInfo && pointerInfo.pointer.version !== runningVersion;
      await saveJsonAtomic(statusFile(), { lastCheckedAt: stamp(), feedUrl: cfg.primary, lastError: message }).catch(() => undefined);
      if (availableManifest && previous.hasUpdate) {
        // 保留上一次已发现的更新，避免偶发网络错误让提示消失。
        state = { ...previous, status: "available", error: "检查更新失败：" + message, autoCheck: cfg.autoCheck };
      } else {
        state = {
          ...previous, status: restartRequired ? "ready" : "error", restartRequired,
          currentVersion: runningVersion, baseVersion, error: "检查更新失败：" + message,
          autoCheck: cfg.autoCheck, hotUpdated: !!hotRoot, hotRoot, runtimeMain
        };
      }
      emitState();
      if (manual) throw Error(message);
      return await getUpdateStatus();
    } finally {
      checkPromise = null;
    }
  })();
  return checkPromise;
}

export async function installUpdate(): Promise<UpdateState> {
  if (installPromise) return installPromise;
  installPromise = (async () => {
    let staging = "";
    try {
      if (!availableManifest) {
        await checkForUpdates(true).catch(() => undefined);
      }
      const pointerBefore = await loadPointer();
      if (pointerBefore && pointerBefore.pointer.version === state.latestVersion && pointerBefore.pointer.version !== runningVersion && !availableManifest) {
        return getUpdateStatus();
      }
      const manifest = availableManifest;
      if (!manifest) throw Error(state.error && !state.hasUpdate ? state.error : "当前没有可用更新，请先检查更新");
      if (!availableFeedUrl && state.feedUrl) availableFeedUrl = state.feedUrl;
      const plan = await planUpdate(manifest, pointerBefore);
      const root = hotUpdateRoot();
      const versionsDir = path.join(root, "versions");
      const dest = path.join(versionsDir, manifest.version);
      staging = path.join(root, ".staging-" + manifest.version + "-" + crypto.randomBytes(4).toString("hex"));
      await fs.mkdir(staging, { recursive: true });
      const totalBytes = plan.downloads.reduce((sum, file) => sum + file.size, 0);
      state = {
        ...state, status: "downloading", error: "", latestVersion: manifest.version, hasUpdate: true,
        notes: manifest.notes || "", publishedAt: manifest.published_at || "",
        ...updateSummary(manifest, plan), progress: 0, downloadedFiles: 0, downloadedBytes: 0
      };
      emitState();
      for (const copy of plan.copies) {
        const target = path.join(staging, copy.file.path);
        await copyOrLink(copy.from, target);
      }
      let downloadedBytes = 0, downloadedFiles = 0;
      for (const file of plan.downloads) {
        const data = await downloadVerified(file);
        const target = path.join(staging, file.path);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, data);
        downloadedBytes += data.length;
        downloadedFiles += 1;
        const progress = totalBytes > 0
          ? Math.min(99, Math.round(downloadedBytes / totalBytes * 100))
          : Math.round(downloadedFiles / Math.max(1, plan.downloads.length) * 100);
        state = { ...state, progress, downloadedFiles, downloadedBytes };
        emitState();
      }
      const now = stamp();
      const marker: Data = {
        format: UPDATE_FORMAT, schema: UPDATE_SCHEMA, version: manifest.version, base_version: baseVersion,
        applied_at: now, notes: manifest.notes || "", published_at: manifest.published_at || "",
        files: manifest.files.map(file => file.path)
      };
      await fs.writeFile(path.join(staging, ".ready.json"), JSON.stringify(marker, null, 2), "utf8");
      await fs.mkdir(versionsDir, { recursive: true });
      await fs.rm(dest, { recursive: true, force: true });
      await fs.rename(staging, dest);
      staging = "";
      const pointer: Pointer = {
        version: manifest.version, dir: "versions/" + manifest.version, base_version: baseVersion,
        applied_at: now, notes: manifest.notes || "", published_at: manifest.published_at || ""
      };
      await saveJsonAtomic(pointerFile(), pointer);
      const feedUrl = availableFeedUrl || state.feedUrl;
      availableManifest = null;
      state = {
        ...state, status: "ready", currentVersion: runningVersion, baseVersion, latestVersion: manifest.version,
        hasUpdate: false, restartRequired: manifest.version !== runningVersion, notes: manifest.notes || "",
        publishedAt: manifest.published_at || "", lastCheckedAt: now, feedUrl, error: "",
        progress: 100, downloadedFiles, downloadedBytes, hotUpdated: !!hotRoot, hotRoot, runtimeMain
      };
      await saveJsonAtomic(statusFile(), { lastCheckedAt: now, feedUrl, lastError: "" }).catch(() => undefined);
      emitState();
      return getUpdateStatus();
    } catch (error) {
      if (staging) await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
      const message = errorText(error);
      state = {
        ...state,
        status: availableManifest ? "available" : (state.restartRequired ? "ready" : "error"),
        error: "更新失败：" + message,
        progress: 0
      };
      emitState();
      throw Error(message);
    } finally {
      installPromise = null;
    }
  })();
  return installPromise;
}

export async function rollbackHotUpdate(): Promise<void> {
  const root = hotUpdateRoot();
  await fs.unlink(pointerFile()).catch(() => undefined);
  await fs.rm(path.join(root, "versions"), { recursive: true, force: true }).catch(() => undefined);
  const rootEntries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of rootEntries) {
    if (entry.name.startsWith(".staging-")) await fs.rm(path.join(root, entry.name), { recursive: true, force: true }).catch(() => undefined);
  }
  availableManifest = null;
  state = { ...state, status: "idle", restartRequired: false, hasUpdate: false, progress: 0 };
}

export function relaunchApp() {
  app.relaunch();
  app.exit(0);
}

export async function getHotUpdateInfo(): Promise<{ root: string; activeRoot: string; currentVersion: string; baseVersion: string }> {
  return { root: hotUpdateRoot(), activeRoot: hotRoot, currentVersion: runningVersion, baseVersion };
}
