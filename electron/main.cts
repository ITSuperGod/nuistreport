import { app, BrowserWindow, dialog, ipcMain, protocol, safeStorage, shell, WebContentsView } from "electron";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import mammoth from "mammoth";
import pdf from "pdf-parse";
import JSZip from "jszip";
import { Document, HeadingLevel, Packer, Paragraph } from "docx";
import { checkForUpdates, getUpdateStatus, initUpdater, installUpdate, relaunchApp, resolveAppFile, rollbackHotUpdate, UPDATE_REPO_URL } from "./updater.cts";

// 必须在 app ready 之前注册，用于从“热更新层 + 安装包内置文件”合并后的虚拟目录加载界面。
protocol.registerSchemesAsPrivileged([
  { scheme: "nuist", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }
]);

type Data = Record<string, any>;
const dataRoot = () => app.getPath("userData");
const tasksRoot = () => path.join(dataRoot(), "tasks");
const workflowsRoot = () => path.join(dataRoot(), "workflows");
const batchesRoot = () => path.join(dataRoot(), "batches");
const defaultOutputDir = () => path.join(app.getPath("documents"), "实验报告工作台");
const dirOf = (id: string) => path.join(tasksRoot(), path.basename(id));
const newId = () => Date.now() + "-" + crypto.randomUUID().slice(0, 6);
const json = async <T,>(file: string, fallback: T): Promise<T> => { try { return JSON.parse(await fs.readFile(file, "utf8")); } catch { return fallback; } };
const saveJson = async (file: string, value: unknown) => {
  const text = JSON.stringify(value, null, 2);
  const tmp = file + "." + crypto.randomUUID().slice(0, 6) + ".tmp";
  try { await fs.writeFile(tmp, text, "utf8"); await fs.rename(tmp, file); }
  catch { await fs.unlink(tmp).catch(() => undefined); await fs.writeFile(file, text, "utf8"); }
};
const stamp = () => new Date().toISOString().slice(0, 19);
const DEFAULT_RULES = "章节清晰，语言规范、简洁；区分理论值与实测值；只写材料能够支持的事实，不得编造数据、实验过程、仪器或结论；材料不足处写“待补充”。";
const IMAGE_EXTS = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg"];
let mainWindow: BrowserWindow | null = null;
let browserView: WebContentsView | null = null;
let browserAttached = false;
const runningBatches = new Set<string>();

function normalizeWebUrl(input: string) {
  let value = String(input || "").trim();
  if (!value) throw Error("请输入网址");
  if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) value = "https://" + value;
  if (!/^https?:\/\//i.test(value)) throw Error("内置浏览器只支持 http/https 网址");
  return value;
}
function browserState() {
  if (!browserView || browserView.webContents.isDestroyed()) return { url: "", title: "", loading: false, canGoBack: false, canGoForward: false, error: "" };
  const wc = browserView.webContents;
  return { url: wc.getURL(), title: wc.getTitle(), loading: wc.isLoading(), canGoBack: wc.canGoBack(), canGoForward: wc.canGoForward(), error: "" };
}
function sendBrowserState(extra?: Data) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send("browser_state", { ...browserState(), ...(extra || {}) });
}
function ensureBrowserView() {
  if (!mainWindow || mainWindow.isDestroyed()) throw Error("主窗口不可用");
  if (browserView && !browserView.webContents.isDestroyed()) return browserView;
  const view = new WebContentsView({ webPreferences: { partition: "persist:web", contextIsolation: true, nodeIntegration: false, sandbox: true } });
  const wc = view.webContents;
  const ua = wc.getUserAgent().replace(/\sElectron\/[\d.]+/i, "");
  wc.setUserAgent(ua);
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void wc.loadURL(url).catch(() => undefined);
    return { action: "deny" };
  });
  wc.on("did-start-loading", () => sendBrowserState());
  wc.on("did-stop-loading", () => sendBrowserState());
  wc.on("did-navigate", () => sendBrowserState());
  wc.on("did-navigate-in-page", () => sendBrowserState());
  wc.on("page-title-updated", () => sendBrowserState());
  wc.on("did-fail-load", (_event, code, description, validatedURL, isMainFrame) => {
    if (!isMainFrame || code === -3) return;
    sendBrowserState({ url: validatedURL || wc.getURL(), error: "网页加载失败（" + code + "）：" + description });
  });
  browserView = view;
  browserAttached = false;
  const startPage = "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>内置网页浏览器</title></head><body style=\"margin:0;font-family:'Microsoft YaHei',sans-serif;background:#f5f6fb;color:#4c5568;display:grid;place-items:center;height:100vh\"><div style=\"text-align:center;max-width:460px;padding:24px\"><div style=\"width:56px;height:56px;margin:0 auto 16px;border-radius:16px;background:#e9edff;color:#5366e9;display:grid;place-items:center;font-size:26px;font-weight:700\">W</div><h2 style=\"margin:0 0 8px;font-size:17px\">内置网页浏览器</h2><p style=\"margin:0;font-size:13px;line-height:1.8;color:#8d94a4\">在上方地址栏输入网址并登录。登录状态会保存在本机，之后可以点击“提取当前页面到材料”把网页正文加入当前任务。</p></div></body></html>";
  void wc.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(startPage)).catch(() => undefined);
  return view;
}
function hideBrowserView() {
  if (browserView && browserAttached && mainWindow && !mainWindow.isDestroyed()) {
    try { mainWindow.contentView.removeChildView(browserView); } catch { /* already removed */ }
  }
  browserAttached = false;
}
function attachBrowserView() {
  if (browserView && !browserAttached && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.contentView.addChildView(browserView);
    browserAttached = true;
  }
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".png": "image/png",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
  ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".map": "application/json",
  ".wasm": "application/wasm", ".txt": "text/plain; charset=utf-8"
};
function setupAppProtocol() {
  protocol.handle("nuist", async request => {
    try {
      const url = new URL(request.url);
      const raw = decodeURIComponent(url.pathname).replace(/^\/+/, "");
      if (!raw || raw.includes("\\") || raw.includes("\0")) return new Response("Not found", { status: 404 });
      const relative = path.posix.normalize("dist/" + raw);
      if (!relative.startsWith("dist/") || relative.split("/").some(part => part === "..")) return new Response("Not found", { status: 404 });
      const file = resolveAppFile(relative);
      if (!file) return new Response("Not found", { status: 404 });
      const data = await fs.readFile(file);
      const mime = MIME_TYPES[path.extname(relative).toLowerCase()] || "application/octet-stream";
      return new Response(new Uint8Array(data), { headers: { "content-type": mime, "cache-control": "no-store" } });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
}

function encrypt(value: string) { if (!value) return ""; if (!safeStorage.isEncryptionAvailable()) throw Error("Windows 本机密钥保护不可用"); return safeStorage.encryptString(value).toString("base64"); }
function decrypt(value: string) { if (!value) return ""; if (!safeStorage.isEncryptionAvailable()) throw Error("Windows 本机密钥保护不可用"); return safeStorage.decryptString(Buffer.from(value, "base64")); }
async function getSettings() {
  const s = await json<Data>(path.join(dataRoot(), "settings.json"), { provider: "OpenAI 兼容接口", base_url: "https://api.openai.com/v1", model: "", temperature: 0.3, api_key_protected: "" });
  const savedOutputDir = String(s.output_dir || "").trim();
  return {
    provider: s.provider, base_url: s.base_url, model: s.model, temperature: s.temperature,
    api_key: decrypt(s.api_key_protected), has_api_key: !!s.api_key_protected,
    output_dir: savedOutputDir || defaultOutputDir(), output_dir_custom: !!savedOutputDir, default_output_dir: defaultOutputDir(),
    update_feed: String(s.update_feed || ""), update_auto_check: s.update_auto_check !== false
  };
}
function safeFileName(input: string, fallback = "实验报告") {
  const clean = String(input || "").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/\s+/g, " ").replace(/[. ]+$/g, "").trim().slice(0, 90);
  return clean || fallback;
}
async function pathExists(file: string) {
  try { await fs.access(file); return true; } catch { return false; }
}
async function uniqueDocxPath(dir: string, baseName: string) {
  const base = safeFileName(baseName, "实验报告").replace(/\.docx$/i, "");
  let target = path.join(dir, base + ".docx"), n = 2;
  while (await pathExists(target)) { target = path.join(dir, base + "-" + n + ".docx"); n++; }
  return target;
}
async function dirSize(dir: string): Promise<{ bytes: number; files: number }> {
  let bytes = 0, files = 0;
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = await dirSize(full); bytes += sub.bytes; files += sub.files;
    } else if (entry.isFile()) {
      const st = await fs.stat(full).catch(() => null);
      if (st) { bytes += st.size; files++; }
    }
  }
  return { bytes, files };
}
async function extract(file: string) {
  const ext = path.extname(file).toLowerCase();
  if ([".txt", ".md", ".csv", ".log", ".py", ".m", ".c", ".h", ".cpp", ".json", ".html"].includes(ext)) return fs.readFile(file, "utf8");
  if (ext === ".docx") return (await mammoth.extractRawText({ path: file })).value;
  if (ext === ".pdf") return (await pdf(await fs.readFile(file))).text;
  if (ext === ".pptx") {
    const JSZip = (await import("jszip")).default, zip = await JSZip.loadAsync(await fs.readFile(file));
    const names = Object.keys(zip.files).filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => Number(a.match(/slide(\d+)/)?.[1]) - Number(b.match(/slide(\d+)/)?.[1]));
    const texts = await Promise.all(names.map(async n => (await zip.file(n)!.async("string")).match(/<a:t>(.*?)<\/a:t>/g)?.map(x => x.slice(5, -6)).join(" ") || ""));
    return texts.join("\n");
  }
  return "";
}
async function materialNames(dir: string) {
  const entries = await fs.readdir(path.join(dir, "材料"), { withFileTypes: true }).catch(() => []);
  const files = new Set(entries.filter(e => e.isFile()).map(e => e.name));
  return entries.filter(e => e.isFile() && !(e.name.endsWith(".txt") && files.has(e.name.slice(0, -4)))).map(e => e.name);
}
async function materialFile(id: string, name: string) {
  const base = path.basename(name), dir = dirOf(id);
  const names = await materialNames(dir);
  if (!names.includes(base)) throw Error("找不到这份材料：" + base);
  return { base, dir, file: path.join(dir, "材料", base) };
}
async function addMaterialFile(dir: string, source: string) {
  const matDir = path.join(dir, "材料");
  await fs.mkdir(matDir, { recursive: true });
  let name = path.basename(source), target = path.join(matDir, name);
  if (await pathExists(target)) {
    name = path.parse(name).name + "-" + crypto.randomUUID().slice(0, 4) + path.extname(name);
    target = path.join(matDir, name);
  }
  await fs.copyFile(source, target);
  let text = "";
  try { text = await extract(target); } catch (e) { text = "[文本提取失败：" + String(e) + "]"; }
  await fs.writeFile(target + ".txt", text, "utf8");
  return name;
}
async function getTask(id: string) {
  const d = dirOf(id), item = await json<Data>(path.join(d, "task.json"), {}), material = path.join(d, "材料");
  const names = await materialNames(d);
  item.materials = (await Promise.all(names.map(async name => {
    const st = await fs.stat(path.join(material, name)).catch(() => null);
    return st ? { name, size: st.size } : null;
  }))).filter(Boolean);
  item.report = await fs.readFile(path.join(d, "草稿.md"), "utf8").catch(() => item.report || "");
  item.final_report = await fs.readFile(path.join(d, "定稿.md"), "utf8").catch(() => item.final_report || "");
  item.step = item.step || "materials";
  item.outline = item.outline || "";
  item.instructions = item.instructions || "";
  return item;
}
function paragraphs(report: string) {
  return report.split(/\r?\n/).flatMap(raw => { const line = raw.trim(); if (!line) return []; const h = line.match(/^(#{1,3})\s+(.*)$/); if (h) return [new Paragraph({ text: h[2], heading: h[1].length === 1 ? HeadingLevel.TITLE : h[1].length === 2 ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2 })]; return [new Paragraph({ text: line.replace(/^[-*]\s+/, "• ").replace(/\*\*(.*?)\*\*/g, "$1").replace(/\|/g, "  ") })]; });
}

type TemplateBlock = { idx: number; tag: string; raw: string; text: string; norm: string; numId: string; hasNumPr: boolean; isParagraph: boolean; isFront: boolean; isPrompt: boolean; hasObject: boolean };
type ReportNode = { level: number; title: string; lines: string[] };
const PERSONAL_RE = /(姓\s*名|学\s*号|班\s*级|班\s*次|专\s*业|年\s*级|学\s*院|课\s*程|指导教师|指导老师|教\s*师|日\s*期|成\s*绩|得\s*分|实验名称|同组|实验地点|评语|签名)/;
const KEEP_PROMPT_RE = /(AI\s*助手|对话截图|学术诚信|独立完成|抄袭|剽窃)/i;
const PROMPT_RE = /(请(给出|简述|说明|描述|写出|列出|填写|粘贴|附上|结合|分析|讨论|回答|完成|绘制|画出)|说明你|请阐述|阐述(你|选择|实验)|描述(核心|你的|实验|一下)|写出(你|以下|实验)|列出|简述|回答(以下|问题)|复制|粘贴|在此处|此处填写|填写|要求[:：]|提示[:：]|注意[:：]|应该给出|应包含|需包含|通过动手实践|什么新认识|什么经验|如何优化|你会如何|有何(不同|作用|意义|体会)|为什么|哪些(方面|内容|步骤))/;
const QUESTION_RE = /[？?]\s*$/;
const FIXED_SECTION_RE = /^(实验目的|实验目标|实验要求|目的与要求|实验任务|实验目的与要求)$/;

function decodeXml(s: string) {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ""; } })
    .replace(/&#(\d+);/g, (_m, d) => { try { return String.fromCodePoint(Number(d)); } catch { return ""; } })
    .replace(/&amp;/g, "&");
}
function escapeXml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function blockText(xml: string) {
  let out = "";
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    if (m[0].startsWith("<w:tab")) out += "\t";
    else if (m[0].startsWith("<w:br")) out += "\n";
    else out += decodeXml(m[1] || "");
  }
  return out;
}
function splitBodyBlocks(inner: string) {
  const blocks: { tag: string; raw: string }[] = [];
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<\/?[^>]+>/g;
  let depth = 0, start = 0, topTag = "", m: RegExpExecArray | null;
  while ((m = re.exec(inner))) {
    const token = m[0];
    if (token.startsWith("<!--") || token.startsWith("<?")) continue;
    if (token.startsWith("</")) {
      if (depth > 0) depth--;
      if (depth === 0 && topTag) {
        blocks.push({ tag: topTag, raw: inner.slice(start, re.lastIndex) });
        topTag = ""; start = re.lastIndex;
      }
      continue;
    }
    const selfClosing = /\/>\s*$/.test(token);
    if (depth === 0) {
      start = m.index;
      topTag = (token.match(/^<\s*([^\s/>]+)/) || [])[1] || "";
      if (selfClosing) {
        blocks.push({ tag: topTag, raw: inner.slice(start, re.lastIndex) });
        topTag = ""; start = re.lastIndex;
      } else {
        depth = 1;
      }
    } else if (!selfClosing) {
      depth++;
    }
  }
  return blocks;
}
function normalizeHeading(input: string) {
  let s = String(input || "").trim().replace(/^#{1,6}\s*/, "").replace(/\*\*|__|`/g, "").replace(/\s+/g, " ");
  s = s.replace(/^[（(]?[一二三四五六七八九十百]+[）)、.．:：]\s*/, "");
  s = s.replace(/^第[一二三四五六七八九十百0-9]+[章节部分篇]\s*/, "");
  s = s.replace(/^[（(]?\d+(?:\.\d+)*[）).、．:：]\s*/, "");
  s = s.replace(/^[（(]?[a-zA-Z][）).、．]\s*/, "");
  s = s.replace(/[：:。.;；、，,\-—_()（）\[\]【】\s]/g, "");
  return s.toLowerCase();
}
function isFrontHeadingTitle(text: string) {
  const t = String(text || "").trim();
  if (!t) return false;
  if (PERSONAL_RE.test(t)) return true;
  if (/大学/.test(t) && /实验报告/.test(t)) return true;
  if (/实验报告$/.test(t) && t.length <= 24) return true;
  return false;
}
function isPromptText(text: string) {
  const t = String(text || "").trim();
  if (!t) return false;
  if (KEEP_PROMPT_RE.test(t)) return false;
  if (PROMPT_RE.test(t)) return true;
  if (QUESTION_RE.test(t) && t.length <= 60) return true;
  return false;
}
function analyzeTemplateXml(xml: string) {
  const open = xml.match(/<w:body[^>]*>/);
  if (!open || open.index === undefined) throw Error("教师模板不是有效的 DOCX：缺少 w:body");
  const start = open.index + open[0].length;
  const closeIdx = xml.lastIndexOf("</w:body>");
  if (closeIdx < start) throw Error("教师模板不是有效的 DOCX：w:body 未闭合");
  const inner = xml.slice(start, closeIdx);
  const rawBlocks = splitBodyBlocks(inner);
  const blocks: TemplateBlock[] = rawBlocks.map((b, idx) => {
    const text = b.tag === "w:p" ? blockText(b.raw).replace(/\s+/g, " ").trim() : "";
    const pPr = b.raw.match(/<w:pPr>([\s\S]*?)<\/w:pPr>/)?.[1] || "";
    const numId = pPr.match(/<w:numId w:val="(\d+)"/)?.[1] || "";
    const hasNumPr = /<w:numPr>/.test(pPr);
    const hasObject = /<w:drawing|<w:pict|<w:object/.test(b.raw);
    return {
      idx, tag: b.tag, raw: b.raw, text,
      norm: normalizeHeading(text),
      numId, hasNumPr,
      isParagraph: b.tag === "w:p",
      isFront: isFrontHeadingTitle(text),
      isPrompt: isPromptText(text),
      hasObject
    };
  });
  return { prefix: xml.slice(0, start), suffix: xml.slice(closeIdx), blocks };
}
function parseReportNodes(report: string): ReportNode[] {
  const rawLines = report.replace(/\r\n?/g, "\n").split("\n");
  const heads: { i: number; level: number; title: string }[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const m = rawLines[i].match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (m) heads.push({ i, level: m[1].length, title: m[2].trim() });
  }
  if (!heads.length) return [{ level: 1, title: "", lines: rawLines }];
  const minLevel = Math.min(...heads.map(h => h.level));
  const headMap = new Map<number, { level: number; title: string }>();
  heads.forEach(h => headMap.set(h.i, { level: h.level, title: h.title }));
  const nodes: ReportNode[] = [];
  let current: ReportNode | null = null;
  for (let i = 0; i < rawLines.length; i++) {
    const h = headMap.get(i);
    if (h) {
      current = { level: Math.min(3, Math.max(1, h.level - minLevel + 1)), title: h.title, lines: [] };
      nodes.push(current);
    } else if (current) {
      current.lines.push(rawLines[i]);
    }
  }
  return nodes;
}
function headingMatchScore(hNorm: string, pNorm: string) {
  if (!hNorm || !pNorm) return 0;
  if (hNorm === pNorm) return 100;
  const shorter = hNorm.length <= pNorm.length ? hNorm : pNorm;
  const longer = hNorm.length <= pNorm.length ? pNorm : hNorm;
  if (shorter.length >= 3 && longer.includes(shorter) && shorter.length / longer.length >= 0.5) {
    return 70 + Math.round(25 * shorter.length / longer.length);
  }
  return 0;
}
function stripMdInline(text: string) {
  return text
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/__(.*?)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^\s*>\s?/, "")
    .trim();
}
function runXml(text: string, opts: { bold?: boolean; code?: boolean; sz?: number } = {}) {
  const font = opts.code
    ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="宋体" w:cs="Consolas" w:hint="eastAsia"/>'
    : '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体" w:cs="Times New Roman" w:hint="eastAsia"/>';
  const bold = opts.bold ? "<w:b/><w:bCs/>" : '<w:b w:val="0"/>';
  const sz = opts.sz || 21;
  const parts = text.split("\t").map(p => `<w:t xml:space="preserve">${escapeXml(p)}</w:t>`).join("<w:tab/>");
  return `<w:r><w:rPr>${font}${bold}<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/></w:rPr>${parts}</w:r>`;
}
function normalParagraphXml(text: string) {
  const clean = stripMdInline(text);
  if (!clean) return "";
  const isList = /^(?:\(?\d+[.)、]|[•·])\s*/.test(clean);
  const content = clean.replace(/^[-*]\s+/, "• ");
  const ind = isList ? '<w:ind w:left="420" w:leftChars="200"/>' : '<w:ind w:firstLine="420" w:firstLineChars="200"/>';
  return `<w:p><w:pPr><w:spacing w:line="300" w:lineRule="auto" w:before="0" w:after="60"/>${ind}</w:pPr>${runXml(content)}</w:p>`;
}
function subheadingParagraphXml(text: string) {
  const clean = stripMdInline(text);
  if (!clean) return "";
  return `<w:p><w:pPr><w:keepNext/><w:spacing w:before="120" w:after="20"/></w:pPr>${runXml(clean, { bold: true })}</w:p>`;
}
function codeParagraphXml(line: string) {
  return `<w:p><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/><w:spacing w:line="228" w:lineRule="exact" w:before="0" w:after="0"/><w:ind w:left="80"/></w:pPr>${runXml(line || " ", { code: true, sz: 17 })}</w:p>`;
}
function generatedBlocksForLines(lines: string[], opts: { sectionTitle?: string } = {}) {
  const out: string[] = [];
  const hasFence = lines.some(l => /^\s*```/.test(l));
  const titleCompact = String(opts.sectionTitle || "").replace(/\s+/g, "");
  const forceCode = !hasFence && /(核心代码|源代码|源程序|完整代码|代码实现|程序代码)$/.test(titleCompact);
  let inCode = false;
  for (const raw of lines) {
    if (/^\s*```/.test(raw)) { inCode = !inCode; continue; }
    if (inCode) {
      if (raw.trim()) out.push(codeParagraphXml(raw.replace(/\s+$/, "")));
      continue;
    }
    if (forceCode) {
      if (raw.trim()) out.push(codeParagraphXml(raw.replace(/\s+$/, "")));
      continue;
    }
    const line = raw.trim();
    if (!line) continue;
    if (/^([-*_])\1{2,}$/.test(line)) continue;
    const sub = line.match(/^#{1,6}\s+(.+)$/);
    if (sub) { const x = subheadingParagraphXml(sub[1]); if (x) out.push(x); continue; }
    if (/^\s*\|.*\|\s*$/.test(raw)) {
      const inner = line.replace(/^\|/, "").replace(/\|$/, "");
      if (/^\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*$/.test(inner)) continue;
      const cells = inner.split("|").map(c => c.trim()).filter(Boolean);
      const x = normalParagraphXml(cells.join("    "));
      if (x) out.push(x);
      continue;
    }
    const x = normalParagraphXml(line);
    if (x) out.push(x);
  }
  return out;
}
function plainForOverlap(text: string) {
  return text.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
}
function bigramOverlap(a: string, b: string) {
  const x = plainForOverlap(a), y = plainForOverlap(b);
  if (x.length < 8 || y.length < 8) return 0;
  const grams = (s: string) => { const set = new Set<string>(); for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2)); return set; };
  const ga = grams(x), gb = grams(y);
  if (!ga.size || !gb.size) return 0;
  let inter = 0;
  ga.forEach(g => { if (gb.has(g)) inter++; });
  return inter / Math.min(ga.size, gb.size);
}
function nextBoundaryAfter(idx: number, boundaries: number[], total: number) {
  for (const b of boundaries) if (b > idx) return b;
  return total;
}
function fillTemplateXml(xml: string, report: string) {
  const { prefix, suffix, blocks } = analyzeTemplateXml(xml);
  const nodes = parseReportNodes(report);
  const candidates = blocks.filter(b => b.isParagraph && !b.isFront && !b.hasObject && !!b.norm && b.text.length <= 40 && !b.isPrompt && !KEEP_PROMPT_RE.test(b.text));
  const anchorOf = new Map<number, number>();
  const claimed = new Set<number>();
  nodes.forEach((node, ni) => {
    if (!node.title || isFrontHeadingTitle(node.title)) return;
    const hNorm = normalizeHeading(node.title);
    if (!hNorm) return;
    let bestIdx = -1, bestScore = 0;
    for (const b of candidates) {
      if (claimed.has(b.idx)) continue;
      const sc = headingMatchScore(hNorm, b.norm);
      if (sc > bestScore) { bestScore = sc; bestIdx = b.idx; }
    }
    if (bestIdx >= 0 && bestScore >= 70) { anchorOf.set(ni, bestIdx); claimed.add(bestIdx); }
  });
  const anchorBlocks = new Set<number>(anchorOf.values());
  const mainNumIds = new Set<string>();
  nodes.forEach((node, ni) => {
    const idx = anchorOf.get(ni);
    if (idx !== undefined && node.level <= 1) {
      const numId = blocks[idx].numId;
      if (numId) mainNumIds.add(numId);
    }
  });
  const boundarySet = new Set<number>(anchorBlocks);
  for (const b of blocks) {
    if (b.idx === 0 || !b.isParagraph || b.isFront || !b.text || b.hasObject || anchorBlocks.has(b.idx)) continue;
    if (KEEP_PROMPT_RE.test(b.text) || isPromptText(b.text)) continue;
    if (isFrontHeadingTitle(b.text) || /[。；;]/.test(b.text) || b.text.length > 24) continue;
    if (mainNumIds.size > 0) {
      if (b.hasNumPr && mainNumIds.has(b.numId)) boundarySet.add(b.idx);
    } else if (/^[（(]?[一二三四五六七八九十]+[）)、.．]/.test(b.text) || /^第[一二三四五六七八九十0-9]+[章节部分篇]/.test(b.text) || /^\d+(?:\.\d+)*[.、．]\s*\S/.test(b.text)) {
      boundarySet.add(b.idx);
    } else if (b.text.length <= 12 && !/^[（(]?\d/.test(b.text) && !/[，,：:]/.test(b.text)) {
      boundarySet.add(b.idx);
    }
  }
  const boundaries = [...boundarySet].sort((a, b) => a - b);
  const groupMap = new Map<string, string[]>();
  const addToGroup = (key: string, list: string[]) => {
    if (!list.length) return;
    const cur = groupMap.get(key) || [];
    cur.push(...list);
    groupMap.set(key, cur);
  };
  const keyForAnchor = (idx: number) => "a:" + idx;
  const groupByLevel: Record<number, string> = {};
  nodes.forEach((node, ni) => {
    if (node.title && isFrontHeadingTitle(node.title)) return;
    const level = Math.max(1, Math.min(3, node.level || 1));
    const anchor = anchorOf.get(ni);
    const key = anchor !== undefined
      ? keyForAnchor(anchor)
      : (level <= 1 ? "tail" : (groupByLevel[level - 1] || groupByLevel[1] || "tail"));
    groupByLevel[level] = key;
    for (let l = level + 1; l <= 3; l++) delete groupByLevel[l];
    if (anchor !== undefined) {
      let body = generatedBlocksForLines(node.lines, { sectionTitle: node.title });
      if (body.length) {
        const end = nextBoundaryAfter(anchor, boundaries, blocks.length);
        const fixed = blocks.slice(anchor + 1, end)
          .filter(b => b.isParagraph && !isPromptText(b.text) && !b.isFront && !!b.text && !b.hasObject)
          .map(b => b.text).join("");
        const genText = node.lines.join("\n");
        if (fixed && ((FIXED_SECTION_RE.test(normalizeHeading(node.title)) && fixed.length >= 8) || bigramOverlap(fixed, genText) >= 0.5)) body = [];
      }
      addToGroup(key, body);
    } else {
      const head = node.title ? [subheadingParagraphXml(node.title)].filter(Boolean) : [];
      const body = generatedBlocksForLines(node.lines, { sectionTitle: node.title });
      addToGroup(key, [...head, ...body]);
    }
  });
  const removable = new Set<number>();
  const insertAfter = new Map<number, string[]>();
  const appendAt = (idx: number, list: string[]) => {
    if (!list.length) return;
    const cur = insertAfter.get(idx) || [];
    cur.push(...list);
    insertAfter.set(idx, cur);
  };
  const nodeHasGeneratedContent = (index: number) => {
    const node = nodes[index];
    if (node.lines.some(l => l.trim())) return true;
    for (let j = index + 1; j < nodes.length; j++) {
      if (nodes[j].level <= node.level) break;
      if (nodes[j].title || nodes[j].lines.some(l => l.trim())) return true;
    }
    return false;
  };
  nodes.forEach((_node, ni) => {
    const anchor = anchorOf.get(ni);
    if (anchor === undefined) return;
    const list = groupMap.get(keyForAnchor(anchor)) || [];
    if (!list.length && !nodeHasGeneratedContent(ni)) return;
    const end = nextBoundaryAfter(anchor, boundaries, blocks.length);
    let lastFixed = -1;
    for (let bi = anchor + 1; bi < end; bi++) {
      const b = blocks[bi];
      if (b.isParagraph && !b.hasObject && isPromptText(b.text)) { removable.add(bi); continue; }
      const nonEmpty = b.tag !== "w:p" || !!b.text || b.hasObject;
      if (nonEmpty && !isPromptText(b.text)) lastFixed = bi;
    }
    appendAt(lastFixed >= 0 ? lastFixed : anchor, list);
  });
  const tail = groupMap.get("tail") || [];
  const out: string[] = [];
  let tailDone = false;
  for (const b of blocks) {
    if (b.tag === "w:sectPr" && tail.length && !tailDone) { out.push(...tail); tailDone = true; }
    if (!removable.has(b.idx)) out.push(b.raw);
    const injected = insertAfter.get(b.idx);
    if (injected) out.push(...injected);
  }
  if (tail.length && !tailDone) out.push(...tail);
  return prefix + out.join("") + suffix;
}
async function resolveTemplateName(dir: string, requested: string) {
  const names = await materialNames(dir);
  const req = path.basename(String(requested || "").trim());
  if (req && names.includes(req)) return req;
  return names.find(n => n.toLowerCase().endsWith(".docx")) || "";
}
function extractTemplateHeadings(xml: string) {
  const { blocks } = analyzeTemplateXml(xml);
  const raw: { text: string; numId: string; hasNumPr: boolean }[] = [];
  for (const b of blocks) {
    if (!b.isParagraph || b.hasObject) continue;
    let t = b.text.trim();
    if (!t || t.length > 30) continue;
    if (isFrontHeadingTitle(t)) continue;
    if (/[，,；;。]/.test(t) || /[？?]/.test(t)) continue;
    if (KEEP_PROMPT_RE.test(t) || (PROMPT_RE.test(t) && !KEEP_PROMPT_RE.test(t))) continue;
    t = t.replace(/[：:]\s*$/, "");
    if (!t || raw.some(x => x.text === t)) continue;
    raw.push({ text: t, numId: b.numId, hasNumPr: b.hasNumPr });
  }
  const mainNumId = (raw.find(x => x.hasNumPr && x.numId) || {}).numId || "";
  return raw.slice(0, 40).map(x => (mainNumId && x.hasNumPr && x.numId === mainNumId ? "# " : "## ") + x.text);
}
async function templateInfo(dir: string, requested: string) {
  const name = await resolveTemplateName(dir, requested);
  if (!name) return null;
  const file = path.join(dir, "材料", name);
  let headings: string[] = [];
  if (name.toLowerCase().endsWith(".docx")) {
    try {
      const zip = await JSZip.loadAsync(await fs.readFile(file));
      const docFile = zip.file("word/document.xml");
      if (docFile) headings = extractTemplateHeadings(await docFile.async("string"));
    } catch { /* template text is still included in material context */ }
  }
  return { name, file, headings };
}
async function exportDocx(dir: string, report: string, templatePath = "", options: { outputDir?: string; fileName?: string; overwritePath?: string } = {}) {
  const out = options.outputDir || path.join(dir, "输出");
  await fs.mkdir(out, { recursive: true });
  let target = "";
  if (options.overwritePath && path.resolve(path.dirname(options.overwritePath)) === path.resolve(out)) target = options.overwritePath;
  if (!target) target = await uniqueDocxPath(out, options.fileName || (path.basename(dir) + "-实验报告"));
  if (templatePath && templatePath.toLowerCase().endsWith(".docx")) {
    const zip = await JSZip.loadAsync(await fs.readFile(templatePath));
    const docFile = zip.file("word/document.xml");
    if (!docFile) throw Error("教师模板 DOCX 缺少 word/document.xml，无法按模板导出");
    const xml = await docFile.async("string");
    const newXml = fillTemplateXml(xml, report);
    zip.file("word/document.xml", newXml);
    const buf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    await fs.writeFile(target, buf);
    return target;
  }
  const doc = new Document({ sections: [{ children: paragraphs(report) }] });
  await fs.writeFile(target, await Packer.toBuffer(doc));
  return target;
}
async function readWorkflow(id: string) {
  const wf = await json<Data | null>(path.join(workflowsRoot(), path.basename(id) + ".json"), null);
  if (wf && !Array.isArray(wf.examples)) wf.examples = [];
  return wf;
}
function cleanExamples(value: any) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 30).map((e: any) => ({ id: String(e?.id || newId()), title: String(e?.title || "未命名范例").slice(0, 160), content: String(e?.content || "").slice(0, 60000) })).filter((e: any) => e.content.trim());
}
async function workflowExamples(id?: string) {
  if (!id) return [];
  const wf = await readWorkflow(id).catch(() => null);
  return wf ? cleanExamples(wf.examples) : [];
}
function exampleBlock(examples: any[]) {
  if (!examples.length) return "";
  return "\n以下是已完成的报告范例，仅供学习章节结构、行文风格和详略程度，不要照抄其中的实验数据、过程或结论，不要把范例当作本次实验的证据，也不要在正文中提到范例：\n" +
    examples.map((e, i) => "【范例 " + (i + 1) + "：" + (e.title || "未命名") + "】\n" + String(e.content).slice(0, 8000)).join("\n\n").slice(0, 28000) + "\n";
}
async function loadWorkflow(id: string) {
  const wf = await readWorkflow(id);
  if (!wf) throw Error("找不到这个工作流，可能已被删除");
  return wf;
}
async function materialContext(p: Data) {
  const dir = dirOf(p.id), names = await materialNames(dir);
  const templateName = await resolveTemplateName(dir, String(p.template_name || ""));
  const parts = await Promise.all(names.map(async (n, i) => {
    const content = await fs.readFile(path.join(dir, "材料", n + ".txt"), "utf8").catch(() => "");
    const isTemplate = n === templateName;
    return (isTemplate ? "【教师模板】\n" : "【实验材料 " + (i + 1) + "】\n") + content.slice(0, isTemplate ? 14000 : 18000);
  }));
  return parts.join("\n\n").slice(0, 65000);
}
async function callModel(system: string, user: string) {
  const s = await getSettings();
  if (!s.model || !s.api_key) throw Error("请先在模型设置中填写模型 ID 和 API Key。");
  const r = await fetch(s.base_url.replace(/\/$/, "") + "/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + s.api_key },
    body: JSON.stringify({ model: s.model, temperature: Number(s.temperature), messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
    signal: AbortSignal.timeout(240000)
  });
  const raw = await r.text();
  let data: any = {};
  try { data = JSON.parse(raw); } catch { /* keep raw for error message */ }
  if (!r.ok) throw Error("模型接口返回 " + r.status + "：" + (raw || JSON.stringify(data)).slice(0, 1200));
  const text = data.choices?.[0]?.message?.content;
  if (typeof text !== "string" || !text.trim()) throw Error("模型响应中没有文本");
  return text;
}
async function run(action: string, p: Data): Promise<any> {
  await fs.mkdir(tasksRoot(), { recursive: true });
  if (action === "settings_get") return getSettings();
  if (action === "settings_save") {
    const file = path.join(dataRoot(), "settings.json"), old = await json<Data>(file, {});
    const outputDir = p.output_dir_custom === false ? "" : (typeof p.output_dir === "string" ? p.output_dir.trim() : (old.output_dir || ""));
    const updateFeed = typeof p.update_feed === "string" ? p.update_feed.trim() : String(old.update_feed || "");
    if (updateFeed) {
      let feedUrl: URL;
      try { feedUrl = new URL(updateFeed); } catch { throw Error("更新源地址格式不正确"); }
      const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(feedUrl.hostname);
      if (!(feedUrl.protocol === "https:" || (feedUrl.protocol === "http:" && local))) throw Error("更新源必须使用 HTTPS（本机测试允许 localhost）");
    }
    const updateAutoCheck = typeof p.update_auto_check === "boolean" ? p.update_auto_check : old.update_auto_check !== false;
    await saveJson(file, {
      ...old, provider: p.provider, base_url: p.base_url, model: p.model, temperature: p.temperature,
      api_key_protected: p.api_key ? encrypt(p.api_key) : old.api_key_protected || "", output_dir: outputDir,
      update_feed: updateFeed, update_auto_check: updateAutoCheck
    });
    return { ok: true };
  }
  if (action === "update_status") return getUpdateStatus();
  if (action === "update_check") return checkForUpdates(true);
  if (action === "update_install") return installUpdate();
  if (action === "update_restart") { setTimeout(() => relaunchApp(), 350); return { ok: true }; }
  if (action === "update_rollback") { await rollbackHotUpdate(); setTimeout(() => relaunchApp(), 350); return { ok: true }; }
  if (action === "update_open_repo") { await shell.openExternal(UPDATE_REPO_URL); return { ok: true }; }
  if (action === "choose_output_dir") {
    const s = await getSettings();
    const res = await dialog.showOpenDialog({ title: "选择报告输出目录", defaultPath: s.output_dir, properties: ["openDirectory", "createDirectory"] });
    return { canceled: res.canceled, path: res.filePaths[0] || "" };
  }
  if (action === "output_dir_open") {
    const s = await getSettings();
    await fs.mkdir(s.output_dir, { recursive: true });
    const err = await shell.openPath(s.output_dir);
    return { ok: !err, path: s.output_dir, message: err || ("已打开输出目录：" + s.output_dir) };
  }
  if (action === "output_open") {
    const target = path.resolve(String(p.path || ""));
    const s = await getSettings();
    const allowed = [s.output_dir, tasksRoot(), batchesRoot(), dataRoot()].map(x => path.resolve(x));
    const inside = allowed.some(root => target === root || target.startsWith(root + path.sep));
    if (!inside) throw Error("只能打开工作台自己的输出文件或目录");
    if (!(await pathExists(target))) throw Error("文件或目录不存在，可能已被删除：" + target);
    const st = await fs.stat(target);
    const err = st.isDirectory() ? await shell.openPath(target) : (shell.showItemInFolder(target), "");
    return { ok: !err, path: target, message: err || "已打开：" + target };
  }
  if (action === "settings_test") {
    const saved = await getSettings(), baseUrl = String(p.base_url || saved.base_url).replace(/\/$/, ""), apiKey = String(p.api_key || saved.api_key);
    const r = await fetch(baseUrl + "/models", { headers: apiKey ? { Authorization: "Bearer " + apiKey } : {}, signal: AbortSignal.timeout(20000) });
    const text = await r.text();
    if (!r.ok) throw Error("接口返回 " + r.status + "：" + text.slice(0, 600));
    return { ok: true, message: "接口连接成功" };
  }
  if (action === "models_list") {
    const baseUrl = String(p.base_url || "").replace(/\/$/, ""), apiKey = String(p.api_key || "");
    const r = await fetch(baseUrl + "/models", { headers: apiKey ? { Authorization: "Bearer " + apiKey } : {}, signal: AbortSignal.timeout(20000) });
    const data: any = await r.json().catch(() => ({}));
    if (!r.ok) throw Error("模型接口返回 " + r.status + "：" + JSON.stringify(data).slice(0, 1000));
    return (Array.isArray(data.data) ? data.data : []).map((model: any) => String(model.id)).filter(Boolean).sort();
  }
  if (action === "task_list") {
    const names = await fs.readdir(tasksRoot()), items = await Promise.all(names.map(n => json<Data | null>(path.join(tasksRoot(), n, "task.json"), null)));
    return items.filter((item): item is Data => item !== null).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }
  if (action === "task_create") {
    const id = newId(), d = dirOf(id);
    await fs.mkdir(path.join(d, "材料"), { recursive: true }); await fs.mkdir(path.join(d, "输出"));
    const item: Data = { id, title: (p.title || "").trim() || "未命名实验", course: p.course || "", status: "准备材料", created_at: stamp(), updated_at: stamp(), files: [], report: "", final_report: "", outline: "", instructions: "", step: "materials", workflow_id: "" };
    if (p.batch_id) Object.assign(item, { batch_id: String(p.batch_id), batch_name: String(p.batch_name || "") });
    if (p.workflow_id) {
      const wf = await readWorkflow(p.workflow_id);
      if (wf) { Object.assign(item, { workflow_id: wf.id, workflow_name: wf.name, outline: wf.outline, instructions: wf.rules || DEFAULT_RULES, step: "materials", status: "准备材料" }); }
    }
    await saveJson(path.join(d, "task.json"), item); return item;
  }
  if (action === "task_update") {
    const f = path.join(dirOf(p.id), "task.json"), item = await json<Data>(f, {});
    Object.assign(item, { title: p.title ?? item.title, course: p.course ?? item.course, updated_at: stamp() });
    await saveJson(f, item); return item;
  }
  if (action === "task_get") return getTask(p.id);
  if (action === "task_step_save") {
    const d = dirOf(p.id), f = path.join(d, "task.json"), item = await json<Data>(f, {});
    if (typeof p.step === "string") item.step = p.step;
    if (typeof p.outline === "string") item.outline = p.outline;
    if (typeof p.instructions === "string") item.instructions = p.instructions;
    if (typeof p.report === "string") { item.report = p.report; await fs.writeFile(path.join(d, "草稿.md"), p.report, "utf8"); }
    if (typeof p.final_report === "string") { item.final_report = p.final_report; await fs.writeFile(path.join(d, "定稿.md"), p.final_report, "utf8"); }
    if (typeof p.template_name === "string") item.template_name = p.template_name;
    if (p.step === "final" && !item.status) item.status = "已定稿";
    item.updated_at = stamp();
    await saveJson(f, item);
    return getTask(p.id);
  }
  if (action === "material_add") {
    const dir = dirOf(p.id), added: string[] = [];
    for (const source of p.paths || []) added.push(await addMaterialFile(dir, source));
    const f = path.join(dir, "task.json"), item = await json<Data>(f, {});
    item.files = await materialNames(dir); item.updated_at = stamp();
    await saveJson(f, item); return { added, task: item };
  }
  if (action === "material_delete") {
    const { base, dir, file } = await materialFile(p.id, p.name);
    await fs.unlink(file).catch(() => undefined);
    await fs.unlink(file + ".txt").catch(() => undefined);
    const f = path.join(dir, "task.json"), item = await json<Data>(f, {});
    item.files = await materialNames(dir);
    if (item.template_name === base) item.template_name = "";
    item.updated_at = stamp();
    await saveJson(f, item);
    return { ok: true, removed: base, task: await getTask(p.id) };
  }
  if (action === "material_preview") {
    const { base, file } = await materialFile(p.id, p.name), ext = path.extname(base).toLowerCase(), stat = await fs.stat(file);
    if (IMAGE_EXTS.includes(ext) && stat.size < 15 * 1024 * 1024) {
      const data = await fs.readFile(file);
      const mime = ext === ".svg" ? "image/svg+xml" : ext === ".png" ? "image/png" : ext === ".gif" ? "image/gif" : ext === ".webp" ? "image/webp" : ext === ".bmp" ? "image/bmp" : "image/jpeg";
      return { name: base, kind: "image", dataUrl: "data:" + mime + ";base64," + data.toString("base64"), size: stat.size };
    }
    const text = await fs.readFile(file + ".txt", "utf8").catch(() => "");
    return { name: base, kind: "text", text, size: stat.size };
  }
  if (action === "material_text_save") {
    const { base, file } = await materialFile(p.id, p.name);
    await fs.writeFile(file + ".txt", String(p.text || ""), "utf8");
    return { ok: true, name: base };
  }
  if (action === "material_open") {
    const { file, base } = await materialFile(p.id, p.name);
    const err = await shell.openPath(file);
    return { ok: !err, message: err || ("已用系统程序打开：" + base) };
  }
  if (action === "material_reveal") {
    const { file } = await materialFile(p.id, p.name);
    shell.showItemInFolder(file); return { ok: true };
  }
  if (action === "report_outline") {
    const d = dirOf(p.id), item = await json<Data>(path.join(d, "task.json"), {}), context = await materialContext(p);
    const feedback = String(p.feedback || "").trim(), previous = String(p.outline ?? item.outline ?? "").trim();
    const examples = await workflowExamples(item.workflow_id);
    const tpl = await templateInfo(d, String(p.template_name ?? item.template_name ?? ""));
    const headingList = tpl?.headings?.length ? tpl.headings.join("\n") : "";
    const prompt = "请为以下实验任务拟定实验报告提纲。\n实验名称：" + item.title + "\n课程：" + (item.course || "未填写") +
      (tpl
        ? "\n本任务有教师模板，必须严格使用模板已有结构：\n" + (headingList ? "教师模板章节与子标题（已按模板层级列出，必须逐字采用，不得改名、增删或调整顺序）：\n" + headingList + "\n" : "") +
          "提纲只能包含模板里已有的章节，不允许新增、删除、合并、拆分、改名或重排章节；只写章节/子标题，不得把模板中的姓名、学号、班级、专业、年级、学院、课程、指导教师、日期、成绩、实验名称等封面或个人信息写进提纲，也不要复述模板中的提示语。\n"
        : "\n要求：章节名称和顺序按照实验材料合理组织，可采用实验目的、实验原理、实验仪器与环境、实验内容与步骤、实验结果与分析、问题与讨论、实验结论；提纲只列章节和小节标题，不写正文、不写材料来源。\n") +
      "模板和实验材料：\n" + context + "\n" + exampleBlock(examples) +
      (previous ? "当前提纲：\n" + previous + "\n" : "") +
      (feedback ? "用户修改意见：\n" + feedback + "\n请按意见修改提纲，但不得违反教师模板的章节名称和顺序。\n" : "") +
      "请直接输出 Markdown 提纲。";
    const outline = await callModel("你是实验报告写作助手，负责根据证据规划报告提纲。", prompt);
    item.outline = outline; item.updated_at = stamp(); await saveJson(path.join(d, "task.json"), item);
    return { outline, task: await getTask(p.id) };
  }
  if (action === "report_generate") {
    const d = dirOf(p.id), item = await json<Data>(path.join(d, "task.json"), {}), context = await materialContext(p);
    const outline = String(p.outline ?? item.outline ?? "").trim(), instructions = String(p.instructions ?? item.instructions ?? "").trim() || DEFAULT_RULES;
    const feedback = String(p.feedback || "").trim(), previous = String(p.report ?? item.report ?? "").trim();
    const examples = await workflowExamples(item.workflow_id);
    const tpl = await templateInfo(d, String(p.template_name ?? item.template_name ?? ""));
    const headingList = tpl?.headings?.length ? tpl.headings.join("\n") : "";
    const templateBlock = tpl
      ? "本任务有教师模板，必须严格按模板结构和顺序填写正文：\n" + (headingList ? "教师模板章节与子标题（已按模板层级列出，正文标题必须与它们逐字一致、顺序一致，不得新增、删除、改名、合并、拆分或重排）：\n" + headingList + "\n" : "") +
        "只输出各章节需要填写的正文内容，使用 Markdown 标题（# 为模板主章节，## 为模板子标题/子小节）。禁止输出封面、学校名、报告标题、实验名称、姓名、学号、班级、专业、年级、学院、课程、指导教师、日期、成绩、评语等模板已有的前置或个人信息，禁止编造、修改或删除这些信息；不要重复或改写模板中已经给出的固定内容（如已列出的实验目的）；模板中只有提示语或空白的章节，必须根据材料补写完整正文；模板中的提示语不要原样照抄，要改写成符合本次材料的具体正文；代码请使用 ``` 代码块。\n"
      : "章节名称和顺序按确认提纲组织。\n";
    const prompt = "请根据以下实验任务、确认后的提纲和材料，撰写可直接提交的中文实验报告正文。\n实验名称：" + item.title +
      "\n课程：" + (item.course || "未填写") + "\n确认提纲：\n" + (outline || "未单独确认提纲，请按模板或通用实验报告结构组织。") +
      "\n写作要求：" + instructions +
      "\n写作原则：以输入材料中的题目、要求、数据、步骤、代码片段和模板为依据，尽量把每个章节写完整、具体，不要因为材料没有逐字给出成稿就只写“待补充”。材料已经给出的题目、要求或数据，要直接整理进对应章节；材料要求设计算法、编写代码、分析复杂度、总结体会的，要实际完成算法设计、完整代码、复杂度分析和总结体会，不能以“待补充”代替。不得编造真实的实验测量数据、仪器型号、日期等材料未提供的具体事实；只有确实没有任何依据的具体事实才写简短的“待补充”。\n" +
      "正文中不得出现材料来源、参考材料、引用说明、证据说明、文件名、模板名称、生成说明或对用户的提示，也不要另加材料来源章节。\n" +
      templateBlock +
      "模板和实验材料：\n" + context + "\n" + exampleBlock(examples) +
      (feedback ? "用户修改意见：\n" + feedback + "\n" + (previous ? "当前草稿（仅供修改参考）：\n" + previous.slice(0, 24000) + "\n" : "") + "请按意见修改，并保持其余内容准确；不得改变教师模板的章节名称和顺序。\n" : "") +
      "请直接输出报告正文（Markdown）。";
    let draft = await callModel("你是实验报告写作助手。请依据给定材料、题目要求和模板，撰写准确、完整、可直接提交的中文实验报告正文；需要设计、代码、分析和总结的内容要实际完成。", prompt);
    const allMaterials = await materialNames(d);
    const hasRealMaterials = allMaterials.some(n => n !== (tpl?.name || ""));
    if (hasRealMaterials && /待补充/.test(draft)) {
      const completePrompt = "下面是一份实验报告草稿，其中部分内容写了“待补充”。请根据实验任务、确认提纲和输入材料，把能够合理补全的章节全部补全，输出完整报告正文（Markdown）。\n" +
        "要求：\n1. 材料已经给出题目、要求、数据或步骤的，直接整理成对应章节正文，不要写“待补充”。\n2. 材料要求设计算法、编写代码、分析复杂度、总结体会的，要实际完成这些内容，代码用 ``` 代码块给出完整、可编译的实现，不要以“待补充”代替。\n3. 只有材料确实没有提供的真实测量数据、个人姓名学号日期等具体事实才保留“待补充”。\n4. 保持原有章节标题、层级和顺序不变；遵守模板对封面和个人信息的限制。\n" +
        "实验名称：" + item.title + "\n课程：" + (item.course || "未填写") + "\n确认提纲：\n" + (outline || "按模板结构") + "\n写作要求：" + instructions + "\n" +
        templateBlock +
        "模板和实验材料：\n" + context + "\n" + exampleBlock(examples) +
        "\n当前草稿：\n" + draft.slice(0, 30000) + "\n请直接输出补全后的完整报告正文（Markdown）。";
      try {
        const completed = await callModel("你是实验报告写作助手。请依据给定材料和题目要求，把草稿中的待补充内容补全为可直接提交的实验报告正文，不能补全的具体事实才保留待补充。", completePrompt);
        if (completed && /^\s*#{1,6}\s+/m.test(completed) && completed.trim().length >= draft.trim().length * 0.6) draft = completed;
      } catch { /* keep first draft if completion pass fails */ }
    }
    await fs.writeFile(path.join(d, "草稿.md"), draft, "utf8");
    Object.assign(item, { outline, instructions, report: draft, step: "draft", status: "已生成草稿", updated_at: stamp() });
    await saveJson(path.join(d, "task.json"), item);
    return { report: draft, task: await getTask(p.id) };
  }
  if (action === "report_save") {
    const d = dirOf(p.id); await fs.writeFile(path.join(d, "草稿.md"), p.report || "", "utf8");
    const f = path.join(d, "task.json"), item = await json<Data>(f, {});
    Object.assign(item, { report: p.report || "", updated_at: stamp() }); await saveJson(f, item);
    return { ok: true };
  }
  if (action === "report_export") {
    const d = dirOf(p.id), f = path.join(d, "task.json"), item = await json<Data>(f, {});
    const report = String(p.report || item.final_report || item.report || "");
    await fs.writeFile(path.join(d, "定稿.md"), report, "utf8");
    const templateName = await resolveTemplateName(d, String(p.template_name ?? item.template_name ?? ""));
    const isDocxTemplate = !!templateName && templateName.toLowerCase().endsWith(".docx");
    const settings = await getSettings();
    const outputDir = String(p.output_dir || settings.output_dir);
    await fs.mkdir(outputDir, { recursive: true });
    const fileName = String(p.file_name || (safeFileName(item.title || path.basename(d)) + "-实验报告"));
    const oldPath = String(item.output_path || "");
    const overwritePath = !p.force_unique && oldPath && path.resolve(path.dirname(oldPath)) === path.resolve(outputDir) ? oldPath : "";
    const output_path = await exportDocx(d, report, isDocxTemplate ? path.join(d, "材料", templateName) : "", { outputDir, fileName, overwritePath });
    const template_used = isDocxTemplate ? templateName : "";
    Object.assign(item, { final_report: report, output_path, template_name: templateName, template_used, step: "final", status: "已定稿", updated_at: stamp() });
    await saveJson(f, item);
    return { output_path, template_used, task: await getTask(p.id) };
  }
  if (action === "workflow_list") {
    await fs.mkdir(workflowsRoot(), { recursive: true });
    const names = (await fs.readdir(workflowsRoot())).filter(n => n.endsWith(".json"));
    const items = await Promise.all(names.map(n => json<Data | null>(path.join(workflowsRoot(), n), null)));
    return items.filter((item): item is Data => item !== null).map((item: Data): Data => ({ ...item, examples: Array.isArray(item.examples) ? item.examples : [] })).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  }
  if (action === "workflow_save") {
    await fs.mkdir(workflowsRoot(), { recursive: true });
    const name = String(p.name || "").trim(), outline = String(p.outline || "").trim();
    if (!name) throw Error("请填写工作流名称");
    if (!outline) throw Error("提纲为空，无法保存工作流");
    const old = p.id ? await readWorkflow(p.id) : null, id = old?.id || newId();
    const wf = { id, name, description: String(p.description || ""), outline, rules: String(p.rules || DEFAULT_RULES), examples: cleanExamples(p.examples), created_at: old?.created_at || stamp(), updated_at: stamp() };
    await saveJson(path.join(workflowsRoot(), id + ".json"), wf);
    return wf;
  }
  if (action === "example_import_file") {
    const res = await dialog.showOpenDialog({ title: "导入范文文件", properties: ["openFile"], filters: [{ name: "报告或文本", extensions: ["txt", "md", "docx", "pdf"] }] });
    if (res.canceled || !res.filePaths[0]) return { canceled: true };
    const file = res.filePaths[0];
    let content = "";
    try { content = await extract(file); } catch (e) { throw Error("无法读取范文：" + String(e)); }
    if (!String(content).trim()) throw Error("没有从文件中提取到文本");
    return { canceled: false, title: path.parse(file).name, content: String(content).trim() };
  }
  if (action === "workflow_from_task") {
    await fs.mkdir(workflowsRoot(), { recursive: true });
    const item = await getTask(p.id), name = String(p.name || "").trim() || item.title + " 工作流";
    let outline = String(item.outline || "").trim();
    if (!outline) {
      const text = String(item.final_report || item.report || "");
      outline = text.split(/\r?\n/).filter((l: string) => /^#{1,3}\s+/.test(l.trim())).map((l: string) => l.trim()).join("\n");
    }
    if (!outline) throw Error("当前任务还没有提纲或正文，请先完成提纲确认或生成草稿");
    const id = newId(), examples: any[] = [];
    if (p.include_report) {
      const content = String(item.final_report || item.report || "").trim();
      if (content) examples.push({ id: newId(), title: item.title + " 范例", content });
    }
    const wf = { id, name, description: String(p.description || ""), outline, rules: String(item.instructions || "").trim() || DEFAULT_RULES, examples, created_at: stamp(), updated_at: stamp() };
    await saveJson(path.join(workflowsRoot(), id + ".json"), wf);
    return wf;
  }
  if (action === "workflow_apply") {
    const wf = await loadWorkflow(p.workflow_id), d = dirOf(p.task_id), f = path.join(d, "task.json"), item = await json<Data>(f, {});
    if (!item.id) throw Error("找不到这个任务");
    Object.assign(item, { workflow_id: wf.id, workflow_name: wf.name, outline: wf.outline, instructions: wf.rules || DEFAULT_RULES, step: "materials", status: "准备材料", updated_at: stamp() });
    await saveJson(f, item);
    return getTask(p.task_id);
  }
  if (action === "workflow_delete") {
    await fs.unlink(path.join(workflowsRoot(), path.basename(p.id) + ".json")).catch(() => undefined);
    return { ok: true };
  }
  if (action === "workflow_export_file") {
    const wf = await loadWorkflow(p.id);
    const safeName = String(wf.name || "工作流").replace(/[<>:"/\\|?*]/g, "_");
    const res = await dialog.showSaveDialog({ title: "导出工作流", defaultPath: safeName + ".nuist-workflow.json", filters: [{ name: "工作流文件", extensions: ["json"] }] });
    if (res.canceled || !res.filePath) return { canceled: true };
    const pack = { format: "nuist-report-workflow", version: 1, name: wf.name, description: wf.description || "", outline: wf.outline, rules: wf.rules || DEFAULT_RULES, examples: cleanExamples(wf.examples), created_at: wf.created_at || stamp() };
    await fs.writeFile(res.filePath, JSON.stringify(pack, null, 2), "utf8");
    return { canceled: false, file_path: res.filePath };
  }
  if (action === "workflow_import_file") {
    const res = await dialog.showOpenDialog({ title: "导入工作流", properties: ["openFile"], filters: [{ name: "工作流文件", extensions: ["json"] }] });
    if (res.canceled || !res.filePaths[0]) return { canceled: true };
    let parsed: any;
    try { parsed = JSON.parse(await fs.readFile(res.filePaths[0], "utf8")); } catch { throw Error("工作流文件不是有效的 JSON"); }
    if (parsed.format !== "nuist-report-workflow" || parsed.version !== 1 || !parsed.name || !parsed.outline) throw Error("不是本软件导出的工作流文件");
    await fs.mkdir(workflowsRoot(), { recursive: true });
    const id = newId();
    const wf = { id, name: String(parsed.name), description: String(parsed.description || ""), outline: String(parsed.outline), rules: String(parsed.rules || DEFAULT_RULES), examples: cleanExamples(parsed.examples), created_at: stamp(), updated_at: stamp(), imported_from: path.basename(res.filePaths[0]) };
    await saveJson(path.join(workflowsRoot(), id + ".json"), wf);
    return { canceled: false, workflow: wf };
  }
  if (action === "storage_summary") return getStorageSummary();
  if (action === "task_delete") {
    const id = path.basename(String(p.id || "")), d = dirOf(id);
    if (!id || !(await pathExists(d))) throw Error("任务不存在或已删除");
    const item = await json<Data>(path.join(d, "task.json"), {});
    await fs.rm(d, { recursive: true, force: true });
    const batchNames = (await fs.readdir(batchesRoot()).catch(() => [])).filter((n: string) => n.endsWith(".json"));
    for (const n of batchNames) {
      const batch = await json<Data | null>(path.join(batchesRoot(), n), null);
      if (!batch || !Array.isArray(batch.items)) continue;
      let changed = false;
      for (const it of batch.items) if (it.task_id === id) { it.task_id = ""; it.task_removed = true; changed = true; }
      if (changed) await saveJson(path.join(batchesRoot(), n), batch);
    }
    return { ok: true, id, title: item.title || "" };
  }
  if (action === "task_reveal") {
    const dir = dirOf(p.id), f = path.join(dir, "task.json");
    if (!(await pathExists(f))) throw Error("任务不存在或已删除");
    shell.showItemInFolder(f);
    return { ok: true };
  }
  if (action === "batch_pick") {
    const isTemplate = p.type === "templates";
    const res = await dialog.showOpenDialog({
      title: isTemplate ? "选择多份教师模板（可多选）" : "选择公共实验材料（可多选）",
      properties: ["openFile", "multiSelections"],
      filters: isTemplate
        ? [{ name: "Word 模板", extensions: ["docx"] }]
        : [{ name: "实验材料", extensions: ["pdf", "docx", "pptx", "txt", "md", "csv", "log", "py", "m", "c", "cpp", "h", "json", "html", "png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"] }, { name: "所有文件", extensions: ["*"] }]
    });
    if (res.canceled) return { canceled: true, files: [] };
    const files = await Promise.all(res.filePaths.map(async file => {
      const st = await fs.stat(file).catch(() => null);
      return { path: file, name: path.basename(file), size: st?.size || 0 };
    }));
    return { canceled: false, files };
  }
  if (action === "batch_list") {
    await fs.mkdir(batchesRoot(), { recursive: true });
    const names = (await fs.readdir(batchesRoot())).filter((n: string) => n.endsWith(".json"));
    const items = await Promise.all(names.map(n => getBatch(String(n).replace(/\.json$/i, ""))));
    return (items.filter(Boolean) as Data[]).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  }
  if (action === "batch_get") {
    const batch = await getBatch(p.id);
    if (!batch) throw Error("找不到这个批量任务，可能已被删除");
    return batch;
  }
  if (action === "batch_start") return startBatch(p);
  if (action === "batch_delete") {
    const id = path.basename(String(p.id || ""));
    if (runningBatches.has(id)) throw Error("批量任务正在运行，暂时不能删除批次记录");
    await fs.unlink(path.join(batchesRoot(), id + ".json")).catch(() => undefined);
    return { ok: true };
  }
  if (action === "browser_show") {
    if (p.visible && mainWindow && !mainWindow.isDestroyed()) {
      const view = ensureBrowserView();
      const b = p.bounds || {};
      view.setBounds({ x: Math.max(0, Math.round(Number(b.x) || 0)), y: Math.max(0, Math.round(Number(b.y) || 0)), width: Math.max(0, Math.round(Number(b.width) || 0)), height: Math.max(0, Math.round(Number(b.height) || 0)) });
      attachBrowserView();
      if (p.url) void view.webContents.loadURL(normalizeWebUrl(p.url)).catch(e => sendBrowserState({ error: String(e) }));
      sendBrowserState();
    } else hideBrowserView();
    return browserState();
  }
  if (action === "browser_navigate") {
    const view = ensureBrowserView();
    attachBrowserView();
    const url = normalizeWebUrl(p.url);
    void view.webContents.loadURL(url).catch(e => sendBrowserState({ error: "无法打开该网页：" + String(e) }));
    return browserState();
  }
  if (action === "browser_action") {
    if (!browserView || browserView.webContents.isDestroyed()) return browserState();
    const wc = browserView.webContents;
    if (p.action === "back" && wc.canGoBack()) wc.goBack();
    else if (p.action === "forward" && wc.canGoForward()) wc.goForward();
    else if (p.action === "reload") wc.reload();
    else if (p.action === "stop") wc.stop();
    return browserState();
  }
  if (action === "browser_extract") {
    if (!browserView || browserView.webContents.isDestroyed()) throw Error("请先打开并登录网页，再提取内容");
    const currentUrl = browserView.webContents.getURL();
    if (!/^https?:\/\//i.test(currentUrl)) throw Error("请先在地址栏打开并登录目标网页");
    const page = await browserView.webContents.executeJavaScript("({ url: location.href, title: document.title || '', text: (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n').trim() })", true);
    const text = String(page?.text || "").trim();
    if (!text) throw Error("当前页面没有可提取的正文文本");
    if (!p.task_id) throw Error("请先在工作台选择或新建一个任务，再提取网页内容");
    const dir = dirOf(p.task_id), f = path.join(dir, "task.json"), item = await json<Data>(f, {});
    if (!item.id) throw Error("找不到当前任务");
    const matDir = path.join(dir, "材料"); await fs.mkdir(matDir, { recursive: true });
    const title = String(page.title || "网页内容").replace(/[<>:"/\\|?*\r\n]/g, "_").slice(0, 60) || "网页内容";
    const name = "网页-" + title + "-" + Date.now().toString().slice(-6) + ".md";
    const original = "来源网页：" + page.url + "\n标题：" + (page.title || "") + "\n\n" + text;
    await fs.writeFile(path.join(matDir, name), original, "utf8");
    await fs.writeFile(path.join(matDir, name + ".txt"), text, "utf8");
    item.files = await materialNames(dir); item.updated_at = stamp();
    await saveJson(f, item);
    return { name, title: page.title || "", url: page.url, chars: text.length };
  }
  throw Error("未知操作：" + action);
}

async function getStorageSummary() {
  const s = await getSettings();
  const names = await fs.readdir(tasksRoot()).catch(() => []);
  const tasks: Data[] = [];
  for (const n of names) {
    const dir = path.join(tasksRoot(), n), item = await json<Data | null>(path.join(dir, "task.json"), null);
    if (!item) continue;
    const local = await dirSize(dir), mat = await dirSize(path.join(dir, "材料")), out = await dirSize(path.join(dir, "输出"));
    const material_count = (await materialNames(dir)).length;
    const exportedPath = String(item.output_path || "");
    let externalOutputBytes = 0;
    if (exportedPath) {
      const st = await fs.stat(exportedPath).catch(() => null);
      if (st?.isFile()) {
        const rel = path.relative(dir, exportedPath);
        if (rel.startsWith("..") || path.isAbsolute(rel)) externalOutputBytes = st.size;
      }
    }
    tasks.push({
      id: item.id || n, title: item.title || "未命名任务", status: item.status || "",
      created_at: item.created_at || "", updated_at: item.updated_at || "", batch_id: item.batch_id || "",
      local_bytes: local.bytes, material_bytes: mat.bytes, material_count, output_bytes: out.bytes,
      other_bytes: Math.max(0, local.bytes - mat.bytes - out.bytes), external_output_bytes: externalOutputBytes,
      exported_path: exportedPath, size: local.bytes + externalOutputBytes
    });
  }
  tasks.sort((a, b) => Number(b.size) - Number(a.size));
  const wf = await dirSize(workflowsRoot()), bt = await dirSize(batchesRoot());
  const tasksBytes = tasks.reduce((sum, t) => sum + Number(t.size), 0);
  const localBytes = tasks.reduce((sum, t) => sum + Number(t.local_bytes), 0);
  const externalBytes = tasks.reduce((sum, t) => sum + Number(t.external_output_bytes), 0);
  return {
    tasks, task_count: tasks.length, tasks_bytes: tasksBytes, local_tasks_bytes: localBytes,
    exported_total_bytes: externalBytes, workflows_bytes: wf.bytes, batches_bytes: bt.bytes,
    total_bytes: localBytes + externalBytes + wf.bytes + bt.bytes,
    output_dir: s.output_dir, output_dir_custom: s.output_dir_custom, data_root: dataRoot()
  };
}

function batchTitleFromTemplate(file: string) {
  const raw = path.parse(file).name.replace(/[-_（( ]*(教师)?模板[）)]?$/i, "").trim();
  return raw || path.parse(file).name || "未命名实验";
}
async function readBatch(id: string) {
  return json<Data | null>(path.join(batchesRoot(), path.basename(id) + ".json"), null);
}
async function saveBatch(batch: Data) {
  await fs.mkdir(batchesRoot(), { recursive: true });
  const items: Data[] = Array.isArray(batch.items) ? batch.items : [];
  batch.total = items.length;
  batch.done = items.filter(i => i.status === "done").length;
  batch.failed = items.filter(i => i.status === "error").length;
  batch.updated_at = stamp();
  await saveJson(path.join(batchesRoot(), batch.id + ".json"), batch);
}
async function getBatch(id: string) {
  const batch = await readBatch(id);
  if (!batch) return null;
  if ((batch.status === "queued" || batch.status === "running") && !runningBatches.has(batch.id)) {
    batch.status = "error";
    batch.error = "应用已重启，批量任务中断，请重新开始尚未完成的模板。";
    for (const item of batch.items || []) {
      if (item.status === "running") { item.status = "error"; item.stage = "已中断"; item.error = item.error || batch.error; }
    }
    await saveBatch(batch);
  }
  return batch;
}
async function startBatch(p: Data) {
  const templatePaths = (Array.isArray(p.template_paths) ? p.template_paths : []).map(String).filter(Boolean);
  if (!templatePaths.length) throw Error("请至少上传一份教师模板");
  for (const file of templatePaths) {
    if (!file.toLowerCase().endsWith(".docx")) throw Error("批量模板目前只支持 DOCX 文件：" + path.basename(file));
    if (!(await pathExists(file))) throw Error("模板文件不存在：" + file);
  }
  const materialPaths = (Array.isArray(p.material_paths) ? p.material_paths : []).map(String).filter(Boolean);
  for (const file of materialPaths) if (!(await pathExists(file))) throw Error("公共材料不存在：" + file);
  const wf = p.workflow_id ? await loadWorkflow(p.workflow_id) : null;
  const s = await getSettings();
  const id = newId();
  const name = String(p.name || "").trim() || ("批量报告 " + new Date().toLocaleString("zh-CN", { hour12: false }).replace(/[/:]/g, "-"));
  const outputDir = path.join(s.output_dir, "批量-" + safeFileName(name, "批量报告") + "-" + id.slice(-4));
  await fs.mkdir(outputDir, { recursive: true });
  const batch: Data = {
    id, name, course: String(p.course || "").trim(), workflow_id: wf?.id || "", workflow_name: wf?.name || "",
    created_at: stamp(), updated_at: stamp(), status: "queued", output_dir: outputDir,
    material_paths: materialPaths, items: templatePaths.map((file, index) => ({
      index: index + 1, id: newId(), source_path: file, template_name: path.basename(file), title: batchTitleFromTemplate(file),
      status: "pending", stage: "等待开始", task_id: "", output_path: "", template_used: "", error: ""
    }))
  };
  await saveBatch(batch);
  void runBatch(id).catch(e => console.error("batch run failed", e));
  return batch;
}
async function runBatch(id: string) {
  if (runningBatches.has(id)) return;
  runningBatches.add(id);
  const batch = await readBatch(id);
  if (!batch) { runningBatches.delete(id); return; }
  batch.status = "running";
  batch.error = "";
  await saveBatch(batch);
  try {
    await fs.mkdir(batch.output_dir, { recursive: true });
    for (const item of batch.items) {
      item.status = "running"; item.stage = "创建任务"; item.error = "";
      await saveBatch(batch);
      try {
        const templatePath = String(item.source_path || "");
        if (!(await pathExists(templatePath))) throw Error("模板文件不存在：" + templatePath);
        const title = String(item.title || batchTitleFromTemplate(templatePath));
        const created = await run("task_create", { title, course: batch.course || "", workflow_id: batch.workflow_id || undefined, batch_id: batch.id, batch_name: batch.name });
        const taskId = created.id;
        item.task_id = taskId;
        item.stage = "准备模板与材料";
        await saveBatch(batch);
        const taskDir = dirOf(taskId);
        const templateName = await addMaterialFile(taskDir, templatePath);
        item.template_file = templateName;
        const taskJsonPath = path.join(taskDir, "task.json");
        const taskItem = await json<Data>(taskJsonPath, {});
        taskItem.template_name = templateName;
        taskItem.files = await materialNames(taskDir);
        taskItem.updated_at = stamp();
        await saveJson(taskJsonPath, taskItem);
        for (const materialPath of batch.material_paths || []) {
          if (!(await pathExists(String(materialPath)))) throw Error("公共材料不存在：" + materialPath);
          await addMaterialFile(taskDir, String(materialPath));
          taskItem.files = await materialNames(taskDir);
          await saveJson(taskJsonPath, taskItem);
        }
        item.stage = "生成提纲";
        await saveBatch(batch);
        const outlineRes = await run("report_outline", { id: taskId, template_name: templateName });
        item.stage = "生成正文";
        await saveBatch(batch);
        const draftRes = await run("report_generate", { id: taskId, template_name: templateName, outline: outlineRes.outline, instructions: taskItem.instructions || DEFAULT_RULES });
        item.stage = "按模板导出 Word";
        await saveBatch(batch);
        const exportRes = await run("report_export", { id: taskId, template_name: templateName, report: draftRes.report, output_dir: batch.output_dir, file_name: title + "-实验报告", force_unique: true });
        item.output_path = exportRes.output_path;
        item.template_used = exportRes.template_used || "";
        item.status = "done"; item.stage = "已完成";
      } catch (e) {
        item.status = "error"; item.stage = "失败";
        item.error = String(e).replace(/^Error:\s*/, "");
      }
      await saveBatch(batch);
    }
    const doneCount = batch.items.filter((i: Data) => i.status === "done").length;
    const failedCount = batch.items.filter((i: Data) => i.status === "error").length;
    batch.status = failedCount === 0 ? "done" : (doneCount > 0 ? "partial" : "error");
    batch.finished_at = stamp();
  } catch (e) {
    batch.status = "error";
    batch.error = String(e).replace(/^Error:\s*/, "");
  } finally {
    runningBatches.delete(id);
    await saveBatch(batch).catch(() => undefined);
  }
}

function openWindow() {
  const icon = resolveAppFile("dist/icon.ico") || path.join(__dirname, "../dist/icon.ico");
  const preload = resolveAppFile("electron/preload.cjs") || path.join(app.getAppPath(), "electron", "preload.cjs");
  const w = new BrowserWindow({ width: 1180, height: 800, minWidth: 980, minHeight: 680, title: "实验报告工作台", icon, webPreferences: { preload, contextIsolation: true, nodeIntegration: false } });
  mainWindow = w;
  w.on("closed", () => {
    if (mainWindow === w) mainWindow = null;
    if (browserView) { try { browserView.webContents.close(); } catch { /* already closed */ } browserView = null; browserAttached = false; }
  });
  w.webContents.on("preload-error", (_e, preloadPath, error) => console.error("preload-error", preloadPath, error));
  w.webContents.on("did-fail-load", (_e, code, description) => console.error("did-fail-load", code, description));
  if (process.env.VITE_DEV_SERVER_URL) void w.loadURL(process.env.VITE_DEV_SERVER_URL); else void w.loadURL("nuist://app/index.html");
}
app.whenReady().then(async () => {
  if (process.platform === "win32") app.setAppUserModelId("cn.nuist.reportstudio");
  setupAppProtocol();
  await initUpdater({
    runtimeMain: __dirname,
    getFeed: async () => {
      const s = await getSettings();
      return { feed: s.update_feed || "", autoCheck: s.update_auto_check !== false };
    },
    onState: updateState => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("update_state", updateState);
    }
  });
  ipcMain.handle("backend_call", (_e, a: string, p: Data) => run(a, p || {}));
  ipcMain.handle("select_files", async () => (await dialog.showOpenDialog({ properties: ["openFile", "multiSelections"], title: "选择实验材料" })).filePaths);
  openWindow();
  app.on("activate", () => { if (!BrowserWindow.getAllWindows().length) openWindow(); });
});
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
