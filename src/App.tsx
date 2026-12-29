import { useEffect, useMemo, useRef, useState } from "react";
import { Activity, ArrowLeft, ArrowRight, BookOpen, Check, ChevronDown, CircleHelp, Download, Eye, FileText, FolderOpen, Globe, HardDrive, KeyRound, LayoutDashboard, Layers, ListChecks, LoaderCircle, Play, Plus, RefreshCw, RotateCcw, Save, Settings2, ShieldCheck, Sparkles, Trash2, Upload, X } from "lucide-react";
import { call, selectFiles, type Batch, type BrowserState, type Settings, type StorageSummary, type Task, type UpdateState, type Workflow } from "./types";

type WorkflowForm = { id?: string; name: string; description: string; outline: string; rules: string; examples: { id: string; title: string; content: string }[] };

const DEFAULT_UPDATE_FEED = "https://api.github.com/repos/ITSuperGod/nuistreport/contents/updates/latest.json?ref=main";
const DEFAULT_UPDATE_FEED_FALLBACK = "https://raw.githubusercontent.com/ITSuperGod/nuistreport/main/updates/latest.json";
const cleanError = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+':\s*/i, "").replace(/^Error:\s*/, "");
const initialSettings: Settings = { provider: "OpenAI 兼容接口", base_url: "https://api.openai.com/v1", model: "", temperature: 0.3, api_key: "", output_dir: "", output_dir_custom: false, default_output_dir: "", update_feed: "", update_auto_check: true };
const fmtSize = (n: number) => n < 1024 ? n + " B" : n < 1024 * 1024 ? (n / 1024).toFixed(1) + " KB" : (n / 1024 / 1024).toFixed(1) + " MB";
const iconFor = (name: string) => name.toLowerCase().endsWith(".pdf") ? "PDF" : name.toLowerCase().endsWith(".docx") ? "DOC" : name.split(".").pop()?.toUpperCase() || "FILE";
const baseName = (p: string) => p.split(/[\\/]/).pop() || p;
const batchStatusLabel: Record<string, string> = { queued: "排队中", running: "生成中", done: "已完成", partial: "部分完成", error: "失败 / 中断" };
const batchItemStatusLabel: Record<string, string> = { pending: "等待开始", running: "进行中", done: "已完成", error: "失败", canceled: "已取消" };
const DEFAULT_RULES = "章节清晰，语言规范、简洁；区分理论值与实测值；只写材料能够支持的事实，不得编造数据、实验过程、仪器或结论；材料不足处写“待补充”。";

const STEPS = [
  { key: "materials", label: "材料校对", hint: "打开材料、更正提取文本" },
  { key: "outline", label: "提纲确认", hint: "检查并修改报告提纲" },
  { key: "draft", label: "正文草稿", hint: "生成、审阅并修改正文" },
  { key: "final", label: "定稿导出", hint: "最终检查并导出 Word" }
];
const stepIndex = (key?: string) => Math.max(0, STEPS.findIndex(s => s.key === key));

export default function App() {
  const [page, setPage] = useState<"workspace" | "settings" | "workflows" | "storage" | "batch">("workspace");
  const [tasks, setTasks] = useState<Task[]>([]);
  const [active, setActive] = useState<Task | null>(null);
  const [settings, setSettings] = useState<Settings>(initialSettings);
  const [storage, setStorage] = useState<StorageSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [modal, setModal] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newCourse, setNewCourse] = useState("");
  const [report, setReport] = useState("");
  const [finalReport, setFinalReport] = useState("");
  const [outline, setOutline] = useState("");
  const [instructions, setInstructions] = useState("");
  const [feedback, setFeedback] = useState("");
  const [templateName, setTemplateName] = useState("");
  const [editingTask, setEditingTask] = useState(false);
  const [modelOptions, setModelOptions] = useState<string[]>([]);
  const [step, setStep] = useState(0);
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState("");
  const [newWorkflowId, setNewWorkflowId] = useState("");
  const [workflowName, setWorkflowName] = useState("");
  const [workflowDesc, setWorkflowDesc] = useState("");
  const [preview, setPreview] = useState<{ name: string; kind: "image" | "text"; dataUrl?: string; text: string } | null>(null);
  const [includeReportExample, setIncludeReportExample] = useState(false);
  const [wfModal, setWfModal] = useState(false);
  const [wfError, setWfError] = useState("");
  const [wfForm, setWfForm] = useState<WorkflowForm>({ name: "", description: "", outline: "", rules: DEFAULT_RULES, examples: [] });
  const [browserUrl, setBrowserUrl] = useState("");
  const [browserState, setBrowserState] = useState<BrowserState>({ url: "", title: "", loading: false, canGoBack: false, canGoForward: false, error: "" });
  const [browserNote, setBrowserNote] = useState("");
  const [taskBrowserOpen, setTaskBrowserOpen] = useState(false);
  const browserHostRef = useRef<HTMLDivElement | null>(null);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [selectedBatchId, setSelectedBatchId] = useState("");
  const [batchName, setBatchName] = useState("");
  const [batchCourse, setBatchCourse] = useState("");
  const [batchWorkflowId, setBatchWorkflowId] = useState("");
  const [batchTemplates, setBatchTemplates] = useState<string[]>([]);
  const [batchMaterials, setBatchMaterials] = useState<string[]>([]);
  const [updateState, setUpdateState] = useState<UpdateState | null>(null);
  const [updateModal, setUpdateModal] = useState(false);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateNote, setUpdateNote] = useState("");
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState("");
  const [updateFeedInput, setUpdateFeedInput] = useState("");
  const [updateAutoCheck, setUpdateAutoCheck] = useState(true);
  const [updateSaving, setUpdateSaving] = useState(false);

  function applyTask(t: Task) {
    setActive(t);
    setReport(t.report || "");
    setFinalReport(t.final_report || t.report || "");
    setOutline(t.outline || "");
    setInstructions(t.instructions || "");
    const savedTpl = typeof t.template_name === "string" && t.materials?.some(x => x.name === t.template_name) ? t.template_name : "";
    setTemplateName(savedTpl || t.materials?.find(x => x.name.toLowerCase().endsWith(".docx"))?.name || "");
    setStep(stepIndex(t.step));
  }

  async function refresh() {
    try {
      const [t, s, w, b, st] = await Promise.all([call<Task[]>("task_list"), call<Settings>("settings_get"), call<Workflow[]>("workflow_list"), call<Batch[]>("batch_list"), call<StorageSummary>("storage_summary")]);
      setTasks(t); setSettings(s); setWorkflows(w); setBatches(b); setStorage(st);
      setSelectedWorkflowId(prev => prev || w[0]?.id || "");
      setSelectedBatchId(prev => (prev && b.some(x => x.id === prev)) ? prev : (b[0]?.id || ""));
      const target = (active && t.find(x => x.id === active.id)) || t[0];
      if (target) applyTask(await call<Task>("task_get", { id: target.id }));
      else setActive(null);
    } catch (e) { setMessage(String(e)); }
  }
  async function refreshUpdate() {
    try { setUpdateState(await call<UpdateState>("update_status")); } catch { /* 桌面桥接不可用时忽略 */ }
  }
  async function checkUpdates() {
    if (updateBusy) return;
    setUpdateBusy(true); setUpdateNote("");
    try {
      const s = await call<UpdateState>("update_check");
      setUpdateState(s);
      if (s.hasUpdate) {
        setUpdateBannerDismissed("");
        setUpdateNote("发现新版本 v" + s.latestVersion + "，将只下载 " + s.changedCount + " 个改动文件（" + fmtSize(s.changedBytes) + "）");
        setUpdateModal(true);
      } else if (s.restartRequired) {
        setUpdateNote("新版本 v" + s.latestVersion + " 已下载完成，重启后生效");
        setUpdateModal(true);
      } else {
        setUpdateNote("当前已是最新版本 v" + s.currentVersion);
      }
    } catch (e) {
      setUpdateNote("检查更新失败：" + cleanError(e));
      await refreshUpdate();
    } finally { setUpdateBusy(false); }
  }
  async function downloadUpdate() {
    if (updateBusy) return;
    setUpdateBusy(true); setUpdateNote("");
    try {
      const s = await call<UpdateState>("update_install");
      setUpdateState(s); setUpdateModal(true);
    } catch (e) {
      setUpdateNote("更新失败：" + cleanError(e));
      await refreshUpdate();
    } finally { setUpdateBusy(false); }
  }
  async function restartForUpdate() {
    setUpdateBusy(true); setUpdateNote("正在重启并应用更新…");
    try { await call("update_restart"); }
    catch (e) { setUpdateBusy(false); setUpdateNote("重启失败：" + cleanError(e)); }
  }
  async function rollbackUpdate() {
    if (!window.confirm("恢复为安装包内置版本？热更新下载的文件会被清理，软件将自动重启。")) return;
    setUpdateBusy(true); setUpdateNote("正在恢复内置版本…");
    try { await call("update_rollback"); }
    catch (e) { setUpdateBusy(false); setUpdateNote("恢复失败：" + cleanError(e)); }
  }
  async function openUpdateRepo() {
    try { await call("update_open_repo"); } catch (e) { setUpdateNote(cleanError(e)); }
  }
  async function saveUpdateSettings() {
    if (updateSaving) return;
    setUpdateSaving(true); setUpdateNote("");
    try {
      await call("settings_save", { ...settings, update_feed: updateFeedInput.trim(), update_auto_check: updateAutoCheck });
      const s = await call<Settings>("settings_get");
      setSettings(s);
      setUpdateNote("更新设置已保存，正在检查更新…");
      try {
        const st = await call<UpdateState>("update_check");
        setUpdateState(st);
        if (st.hasUpdate) setUpdateNote("更新设置已保存。发现新版本 v" + st.latestVersion + "，将只下载 " + st.changedCount + " 个改动文件（" + fmtSize(st.changedBytes) + "）。");
        else if (st.restartRequired) setUpdateNote("更新设置已保存。新版本 v" + st.latestVersion + " 已就绪，重启后生效。");
        else setUpdateNote("更新设置已保存，当前已是最新版本。");
      } catch (e) {
        await refreshUpdate();
        setUpdateNote("更新设置已保存，但检查更新失败：" + cleanError(e));
      }
    } catch (e) { setUpdateNote(cleanError(e)); }
    finally { setUpdateSaving(false); }
  }
  useEffect(() => { void refresh(); void refreshUpdate(); }, []);
  useEffect(() => {
    window.reportApi?.onUpdateState?.(state => {
      setUpdateState(state);
      if (state.hasUpdate) setUpdateBannerDismissed(prev => prev === state.latestVersion ? "" : prev);
    });
    return () => window.reportApi?.offUpdateState?.();
  }, []);
  useEffect(() => {
    setUpdateFeedInput(settings.update_feed || "");
    setUpdateAutoCheck(settings.update_auto_check !== false);
  }, [settings.update_feed, settings.update_auto_check]);
  useEffect(() => {
    window.reportApi?.onBrowserState?.(state => {
      setBrowserState(state);
      if (state.url && !/^(about:blank|data:)/i.test(state.url) && document.activeElement?.id !== "browser-address") setBrowserUrl(state.url);
      if (state.error) setBrowserNote(state.error);
    });
    return () => window.reportApi?.offBrowserState?.();
  }, []);
  useEffect(() => { setTaskBrowserOpen(false); setBrowserNote(""); }, [active?.id]);
  const overlayOpen = modal || wfModal || !!preview || updateModal;
  useEffect(() => {
    const shouldShow = page === "workspace" && taskBrowserOpen && !!active && !overlayOpen;
    if (!shouldShow) {
      void call("browser_show", { visible: false }).catch(() => undefined);
      return;
    }
    let disposed = false;
    const sync = () => {
      const el = browserHostRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const left = Math.max(0, r.left), top = Math.max(0, r.top);
      const right = Math.min(window.innerWidth, r.right), bottom = Math.min(window.innerHeight, r.bottom);
      const bounds = { x: Math.round(left), y: Math.round(top), width: Math.max(0, Math.round(right - left)), height: Math.max(0, Math.round(bottom - top)) };
      const visible = bounds.width > 20 && bounds.height > 20;
      void call<BrowserState>("browser_show", { visible, bounds })
        .then(s => { if (!disposed && s) setBrowserState(s); })
        .catch(e => setBrowserNote(String(e)));
    };
    sync();
    const el = browserHostRef.current;
    const ro = el ? new ResizeObserver(sync) : null;
    if (el && ro) ro.observe(el);
    window.addEventListener("resize", sync);
    window.addEventListener("scroll", sync, true);
    return () => { disposed = true; ro?.disconnect(); window.removeEventListener("resize", sync); window.removeEventListener("scroll", sync, true); void call("browser_show", { visible: false }).catch(() => undefined); };
  }, [page, taskBrowserOpen, active?.id, overlayOpen]);
  const pollingBatch = batches.find(b => b.id === selectedBatchId);
  const batchActive = pollingBatch?.status === "queued" || pollingBatch?.status === "running";
  useEffect(() => {
    if (!selectedBatchId || !batchActive) return;
    let disposed = false;
    const tick = async () => {
      try {
        const fresh = await call<Batch>("batch_get", { id: selectedBatchId });
        if (disposed) return;
        setBatches(prev => prev.map(x => x.id === fresh.id ? fresh : x));
        if (fresh.status !== "queued" && fresh.status !== "running") {
          const [t, st] = await Promise.all([call<Task[]>("task_list"), call<StorageSummary>("storage_summary")]);
          if (!disposed) { setTasks(t); setStorage(st); }
        }
      } catch { /* polling retries */ }
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 1500);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [selectedBatchId, batchActive]);

  async function openTask(task: Task) {
    try {
      const full = await call<Task>("task_get", { id: task.id });
      applyTask(full); setFeedback("");
    } catch (e) { setMessage(String(e)); }
  }
  async function createTask() {
    if (!newTitle.trim()) return;
    setBusy(true);
    try {
      const t = await call<Task>("task_create", { title: newTitle.trim(), course: newCourse.trim(), workflow_id: newWorkflowId || undefined });
      setTasks([t, ...tasks]); applyTask(t); setStep(0); setPage("workspace"); setNewTitle(""); setNewCourse(""); setNewWorkflowId(""); setModal(false);
      setMessage(t.workflow_id ? "任务已创建并套用工作流，请先上传材料，再进入下一步确认提纲" : "任务已创建，请上传实验材料");
    } catch (e) { setMessage(String(e)); } finally { setBusy(false); }
  }
  async function addFiles() {
    if (!active) { setMessage("请先新建或选择一个报告任务"); return; }
    setBusy(true);
    try {
      const selected = await selectFiles();
      if (!selected?.length) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      await call("material_add", { id: active.id, paths });
      await openTask(active);
      setTasks(await call<Task[]>("task_list"));
      setStorage(await call<StorageSummary>("storage_summary"));
      setMessage("材料已导入，可点击材料查看或更正文本");
    } catch (e) { setMessage(String(e)); } finally { setBusy(false); }
  }
  async function removeMaterial(name: string) {
    if (!active) return;
    if (!window.confirm("移除材料「" + name + "」？\n移除后这份材料不再用于当前任务生成报告，已导入到任务里的副本也会被删除。")) return;
    setBusy(true);
    try {
      const r = await call<{ task: Task }>("material_delete", { id: active.id, name });
      if (preview?.name === name) setPreview(null);
      applyTask(r.task); setFeedback("");
      setTasks(await call<Task[]>("task_list"));
      setStorage(await call<StorageSummary>("storage_summary"));
      setMessage("已移除材料：" + name);
    } catch (e) { setMessage(String(e)); } finally { setBusy(false); }
  }
  async function saveTask() {
    if (!active || !newTitle.trim()) return;
    setBusy(true);
    try {
      const updated = await call<Task>("task_update", { id: active.id, title: newTitle.trim(), course: newCourse.trim() });
      setTasks(tasks.map(t => t.id === updated.id ? updated : t));
      setActive({ ...active, ...updated }); setEditingTask(false); setModal(false); setMessage("任务信息已更新");
    } catch (e) { setMessage(String(e)); } finally { setBusy(false); }
  }
  async function saveSettings() {
    setBusy(true);
    try {
      await call("settings_save", settings); const s = await call<Settings>("settings_get"); setSettings(s);
      setStorage(await call<StorageSummary>("storage_summary"));
      setMessage("设置已保存");
    } catch (e) { setMessage(String(e)); } finally { setBusy(false); }
  }
  async function chooseOutputDir() {
    setBusy(true);
    try {
      const r = await call<{ canceled: boolean; path?: string }>("choose_output_dir", {});
      if (r.canceled || !r.path) return;
      const next = { ...settings, output_dir: r.path, output_dir_custom: true };
      await call("settings_save", next);
      const s = await call<Settings>("settings_get"); setSettings(s);
      setStorage(await call<StorageSummary>("storage_summary"));
      setMessage("报告输出目录已设置为：" + s.output_dir);
    } catch (e) { setMessage(String(e)); } finally { setBusy(false); }
  }
  async function resetOutputDir() {
    setBusy(true);
    try {
      const next = { ...settings, output_dir: settings.default_output_dir || "", output_dir_custom: false };
      await call("settings_save", next);
      const s = await call<Settings>("settings_get"); setSettings(s);
      setStorage(await call<StorageSummary>("storage_summary"));
      setMessage("已恢复默认输出目录：" + s.output_dir + "（建议仍可自定义为常用文件夹）");
    } catch (e) { setMessage(String(e)); } finally { setBusy(false); }
  }
  async function openOutputDir() {
    try { const r = await call<{ message: string }>("output_dir_open", {}); setMessage(r.message); }
    catch (e) { setMessage(String(e)); }
  }
  async function openOutputPath(path: string) {
    try { const r = await call<{ message: string }>("output_open", { path }); setMessage(r.message); }
    catch (e) { setMessage(String(e)); }
  }
  async function fetchModels() {
    setBusy(true);
    try {
      const models = await call<string[]>("models_list", { base_url: settings.base_url, api_key: settings.api_key });
      setModelOptions(models);
      setMessage(models.length ? `获取到 ${models.length} 个模型` : "接口没有返回模型列表");
    } catch (e) { setMessage(String(e)); } finally { setBusy(false); }
  }
  async function testSettings() {
    setBusy(true);
    try { const r = await call<{ ok: boolean; message: string }>("settings_test", { base_url: settings.base_url, api_key: settings.api_key }); setMessage(r.message); }
    catch (e) { setMessage(String(e)); } finally { setBusy(false); }
  }

  async function goStep(index: number) {
    if (busy) return;
    if (!active) { setStep(index); return; }
    setBusy(true);
    try {
      const finalVal = index === 3 && !finalReport.trim() ? report : finalReport;
      const full = await call<Task>("task_step_save", { id: active.id, step: STEPS[index].key, outline, instructions, report, final_report: finalVal });
      setFinalReport(finalVal);
      applyTask(full);
    } catch (e) { setMessage(String(e)); } finally { setBusy(false); }
  }
  async function makeOutline(withFeedback: boolean) {
    if (!active) return;
    setBusy(true); setMessage(withFeedback ? "正在按修改意见调整提纲…" : "正在根据材料拟定提纲…");
    try {
      const r = await call<{ outline: string }>("report_outline", { id: active.id, template_name: templateName, outline, feedback: withFeedback ? feedback : "" });
      setOutline(r.outline); setFeedback(""); setStep(1);
      setActive(prev => prev ? { ...prev, outline: r.outline, step: "outline" } : prev);
      setMessage("提纲已更新，可直接修改后再生成正文");
    } catch (e) { setMessage(String(e)); } finally { setBusy(false); }
  }
  async function saveOutline() {
    if (!active) return;
    try {
      const full = await call<Task>("task_step_save", { id: active.id, step: "outline", outline, instructions, report, final_report: finalReport });
      applyTask(full); setMessage("提纲已保存");
    } catch (e) { setMessage(String(e)); }
  }
  async function makeDraft(withFeedback: boolean) {
    if (!active) return;
    setBusy(true); setMessage(withFeedback ? "正在按修改意见重写草稿…" : "正在根据提纲和材料生成草稿…");
    try {
      const r = await call<{ report: string }>("report_generate", { id: active.id, template_name: templateName, outline, instructions, feedback: withFeedback ? feedback : "", report });
      setReport(r.report); setFinalReport(""); setFeedback(""); setStep(2);
      setActive(prev => prev ? { ...prev, report: r.report, outline, instructions, step: "draft", status: "已生成草稿" } : prev);
      setTasks(await call<Task[]>("task_list"));
      setMessage("草稿已生成，可直接修改或填写意见重写");
    } catch (e) { setMessage(String(e)); } finally { setBusy(false); }
  }
  async function saveDraft() {
    if (!active) return;
    try {
      const full = await call<Task>("task_step_save", { id: active.id, step: "draft", outline, instructions, report, final_report: finalReport });
      applyTask(full); setMessage("草稿已保存");
    } catch (e) { setMessage(String(e)); }
  }
  async function saveFinal() {
    if (!active) return;
    try {
      const full = await call<Task>("task_step_save", { id: active.id, step: "final", outline, instructions, report, final_report: finalReport });
      applyTask(full); setMessage("定稿已保存");
    } catch (e) { setMessage(String(e)); }
  }
  async function exportReport() {
    if (!active) return;
    setBusy(true);
    try {
      const r = await call<{ output_path: string; template_used?: string }>("report_export", { id: active.id, report: finalReport || report, outline, instructions, template_name: templateName });
      setMessage((r.template_used ? "已按教师模板导出 Word（保留模板封面、个人信息和章节结构）：" : "Word 已导出（未使用教师模板）：") + r.output_path + (!settings.output_dir_custom ? "。建议到“模型设置”中自定义报告输出目录。" : ""));
      setTasks(await call<Task[]>("task_list"));
      setStorage(await call<StorageSummary>("storage_summary"));
      applyTask(await call<Task>("task_get", { id: active.id }));
    } catch (e) { setMessage(String(e)); } finally { setBusy(false); }
  }
  function toggleTemplate(name: string) {
    const next = templateName === name ? "" : name;
    setTemplateName(next);
    if (active) {
      void call<Task>("task_step_save", { id: active.id, template_name: next })
        .then(t => { if (t) setActive(t); })
        .catch(() => undefined);
    }
  }

  async function openMaterial(name: string) {
    if (!active) return;
    try {
      const r = await call<{ name: string; kind: "image" | "text"; dataUrl?: string; text?: string }>("material_preview", { id: active.id, name });
      setPreview({ name: r.name, kind: r.kind, dataUrl: r.dataUrl, text: r.text || "" });
    } catch (e) { setMessage(String(e)); }
  }
  async function openExternal(name: string) {
    if (!active) return;
    try { const r = await call<{ ok: boolean; message: string }>("material_open", { id: active.id, name }); setMessage(r.message); }
    catch (e) { setMessage(String(e)); }
  }
  async function saveMaterialText() {
    if (!active || !preview) return;
    setBusy(true);
    try { await call("material_text_save", { id: active.id, name: preview.name, text: preview.text }); setMessage("提取文本已保存，后续生成会使用更正后的内容"); }
    catch (e) { setMessage(String(e)); } finally { setBusy(false); }
  }
  function browserGo(input?: string) {
    const target = (input ?? browserUrl).trim();
    if (!target) { setBrowserNote(browserState.url ? "当前已打开页面" : "请输入网址"); return; }
    setBrowserNote("");
    void call<BrowserState>("browser_navigate", { url: target })
      .then(s => { if (s) setBrowserState(s); })
      .catch(e => setBrowserNote(String(e)));
  }
  function browserAct(action: string) {
    setBrowserNote("");
    void call<BrowserState>("browser_action", { action })
      .then(s => { if (s) setBrowserState(s); })
      .catch(e => setBrowserNote(String(e)));
  }
  async function extractWebPage() {
    if (!active) { setBrowserNote("请先在工作台选择或新建一个报告任务"); setMessage("请先在工作台选择或新建一个报告任务"); return; }
    setBusy(true);
    try {
      const r = await call<{ name: string; title: string; url: string; chars: number }>("browser_extract", { task_id: active.id });
      await openTask(active);
      setTasks(await call<Task[]>("task_list"));
      setStorage(await call<StorageSummary>("storage_summary"));
      const text = `已提取 ${r.chars} 字并保存到当前任务材料：${r.name}`;
      setBrowserNote(text); setMessage(text);
    } catch (e) { setBrowserNote(String(e)); setMessage(String(e)); } finally { setBusy(false); }
  }

  async function applyWorkflow(id: string) {
    if (!active) { setMessage("请先在工作台选择或新建一个任务"); return; }
    const wf = workflows.find(w => w.id === id);
    setBusy(true);
    try {
      const full = await call<Task>("workflow_apply", { task_id: active.id, workflow_id: id });
      applyTask(full); setStep(0); setSelectedWorkflowId(id); setPage("workspace"); setTaskBrowserOpen(false);
      setTasks(await call<Task[]>("task_list"));
      setMessage("已套用工作流" + (wf ? "「" + wf.name + "」" : "") + "，已打开任务的材料页，请上传或检查材料后进入下一步");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) { setMessage(String(e)); } finally { setBusy(false); }
  }
  async function deleteTask(id: string, title: string, size: number) {
    if (!window.confirm("删除任务「" + title + "」？\n将删除该任务的材料、草稿、定稿和任务内输出，预计释放 " + fmtSize(size) + "。\n已导出到输出目录的 Word 报告不会被删除。")) return;
    setBusy(true);
    try {
      await call("task_delete", { id });
      const [t, st, b] = await Promise.all([call<Task[]>("task_list"), call<StorageSummary>("storage_summary"), call<Batch[]>("batch_list")]);
      setTasks(t); setStorage(st); setBatches(b);
      if (active?.id === id) {
        if (t[0]) applyTask(await call<Task>("task_get", { id: t[0].id }));
        else setActive(null);
      }
      setMessage("任务已删除，当前存储占用 " + fmtSize(st.total_bytes));
    } catch (e) { setMessage(String(e)); } finally { setBusy(false); }
  }
  async function revealTask(id: string) {
    try { await call("task_reveal", { id }); }
    catch (e) { setMessage(String(e)); }
  }
  async function openTaskById(id: string) {
    try {
      const full = await call<Task>("task_get", { id });
      applyTask(full); setFeedback(""); setPage("workspace"); window.scrollTo({ top: 0 });
    } catch (e) { setMessage(String(e)); }
  }
  async function pickBatchFiles(type: "templates" | "materials") {
    try {
      const r = await call<{ canceled: boolean; files: { path: string; name: string; size: number }[] }>("batch_pick", { type });
      if (r.canceled || !r.files?.length) return;
      const incoming = r.files.map(f => f.path);
      if (type === "templates") setBatchTemplates(prev => [...prev, ...incoming.filter(p => !prev.some(x => x.toLowerCase() === p.toLowerCase()))]);
      else setBatchMaterials(prev => [...prev, ...incoming.filter(p => !prev.some(x => x.toLowerCase() === p.toLowerCase()))]);
    } catch (e) { setMessage(String(e)); }
  }
  async function startBatch() {
    if (!batchTemplates.length) { setMessage("请先上传至少一份教师模板"); return; }
    if (!ready) { setMessage("请先到模型设置填写模型 ID 和 API Key"); return; }
    setBusy(true);
    try {
      const b = await call<Batch>("batch_start", {
        name: batchName.trim(), course: batchCourse.trim(), workflow_id: batchWorkflowId || undefined,
        template_paths: batchTemplates, material_paths: batchMaterials
      });
      setBatches(prev => [b, ...prev.filter(x => x.id !== b.id)]);
      setSelectedBatchId(b.id);
      setBatchName(""); setBatchTemplates([]); setBatchMaterials([]);
      setMessage("批量任务已开始，共 " + b.total + " 份，将在后台逐份生成并导出到：" + b.output_dir);
    } catch (e) { setMessage(String(e)); } finally { setBusy(false); }
  }
  async function deleteBatchRecord(id: string) {
    if (!window.confirm("删除这条批次记录？\n不会删除已经生成的任务和已导出的 Word 文件。")) return;
    try {
      await call("batch_delete", { id });
      const rest = batches.filter(x => x.id !== id);
      setBatches(rest);
      if (selectedBatchId === id) setSelectedBatchId(rest[0]?.id || "");
      setMessage("批次记录已删除");
    } catch (e) { setMessage(String(e)); }
  }
  async function saveCurrentAsWorkflow() {
    if (!active) return;
    setBusy(true);
    try {
      const wf = await call<Workflow>("workflow_from_task", { id: active.id, name: workflowName.trim() || active.title + " 工作流", description: workflowDesc.trim(), include_report: includeReportExample });
      setWorkflows(await call<Workflow[]>("workflow_list"));
      setSelectedWorkflowId(wf.id); setWorkflowName(""); setWorkflowDesc(""); setIncludeReportExample(false);
      setMessage(wf.examples?.length ? "工作流已保存，并把当前正文存为范例" : "工作流已保存，可在后续任务中直接套用，也可到工作流页导出分享");
    } catch (e) { setMessage(String(e)); } finally { setBusy(false); }
  }
  function openNewWorkflow() {
    setWfForm({ name: "", description: "", outline: "", rules: DEFAULT_RULES, examples: [] });
    setWfError(""); setWfModal(true);
  }
  function openEditWorkflow(wf: Workflow) {
    setWfForm({ id: wf.id, name: wf.name, description: wf.description || "", outline: wf.outline, rules: wf.rules || DEFAULT_RULES, examples: (wf.examples || []).map(e => ({ ...e })) });
    setWfError(""); setWfModal(true);
  }
  function addExample() {
    setWfForm(prev => ({ ...prev, examples: [...prev.examples, { id: "", title: "", content: "" }] }));
  }
  function updateExample(index: number, patch: Partial<{ title: string; content: string }>) {
    setWfForm(prev => ({ ...prev, examples: prev.examples.map((e, i) => i === index ? { ...e, ...patch } : e) }));
  }
  function removeExample(index: number) {
    setWfForm(prev => ({ ...prev, examples: prev.examples.filter((_, i) => i !== index) }));
  }
  async function importExampleFile() {
    try {
      const r = await call<{ canceled: boolean; title?: string; content?: string }>("example_import_file", {});
      if (r.canceled || !r.content) return;
      setWfForm(prev => ({ ...prev, examples: [...prev.examples, { id: "", title: r.title || "导入范例", content: r.content || "" }] }));
    } catch (e) { setWfError(String(e)); }
  }
  function importCurrentExample() {
    const content = (finalReport || report).trim();
    if (!active || !content) { setWfError("当前任务还没有正文内容"); return; }
    setWfForm(prev => ({ ...prev, examples: [...prev.examples, { id: "", title: active.title + " 范例", content }] }));
  }
  async function saveWorkflowForm() {
    setBusy(true); setWfError("");
    try {
      await call<Workflow>("workflow_save", wfForm);
      setWorkflows(await call<Workflow[]>("workflow_list"));
      setWfModal(false); setMessage("工作流和范例已保存");
    } catch (e) { setWfError(String(e)); } finally { setBusy(false); }
  }
  async function exportWorkflow(id: string) {
    try {
      const r = await call<{ canceled: boolean; file_path?: string }>("workflow_export_file", { id });
      if (r.canceled) return;
      setMessage("工作流已导出，可发给别人导入：" + r.file_path);
    } catch (e) { setMessage(String(e)); }
  }
  async function importWorkflow() {
    setBusy(true);
    try {
      const r = await call<{ canceled: boolean; workflow?: Workflow }>("workflow_import_file", {});
      if (r.canceled || !r.workflow) return;
      setWorkflows(prev => [r.workflow!, ...prev]);
      setSelectedWorkflowId(r.workflow.id); setPage("workflows");
      setMessage("已导入工作流「" + r.workflow.name + "」");
    } catch (e) { setMessage(String(e)); } finally { setBusy(false); }
  }
  async function deleteWorkflow(id: string) {
    if (!window.confirm("删除这个工作流？已经套用它的任务内容不会受影响。")) return;
    try {
      await call("workflow_delete", { id });
      setWorkflows(prev => prev.filter(w => w.id !== id));
      setSelectedWorkflowId(prev => prev === id ? "" : prev);
      setMessage("工作流已删除");
    } catch (e) { setMessage(String(e)); }
  }

  const currentMaterials = active?.materials || [];
  const ready = !!settings.model && !!settings.has_api_key;
  const activeWorkflow = active ? workflows.find(w => w.id === active.workflow_id) : undefined;
  const activeExampleCount = activeWorkflow?.examples?.length || 0;
  const stats = useMemo(() => ({ total: tasks.length, ready: tasks.filter(t => t.status === "已生成草稿" || t.status === "已定稿").length }), [tasks]);
  const currentStep = STEPS[step];
  const selectedBatch = batches.find(b => b.id === selectedBatchId) || null;
  const pageTitle = page === "settings" ? "模型设置" : page === "workflows" ? "工作流" : page === "batch" ? "批量模式" : page === "storage" ? "存储管理" : (active?.title || "工作台");
  const updateVersion = updateState?.currentVersion || "0.2.0";
  const hasUpdate = !!updateState?.hasUpdate;
  const restartRequired = !!updateState?.restartRequired;
  const downloading = updateState?.status === "downloading";
  const checkingUpdate = updateBusy || updateState?.status === "checking";
  const showUpdateBanner = !!updateState && (hasUpdate || restartRequired || downloading) && updateBannerDismissed !== updateState.latestVersion;
  const sidebarUpdateLabel = downloading ? "正在下载更新 " + (updateState?.progress || 0) + "%" : restartRequired ? "新版本 " + updateState?.latestVersion + " 待重启" : hasUpdate ? "发现新版本 " + updateState?.latestVersion : checkingUpdate ? "正在检查更新" : "检查更新";

  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark brand-logo"><img src="./logo.png" alt="实验报告工作台"/></div><div><b>实验报告</b><span>NUST REPORT STUDIO</span></div></div>
      <button className={page === "workspace" ? "nav-item selected" : "nav-item"} onClick={() => setPage("workspace")}><LayoutDashboard size={17}/>工作台</button>
      <button className={page === "batch" ? "nav-item selected" : "nav-item"} onClick={() => setPage("batch")}><Layers size={17}/>批量模式</button>
      <button className={page === "workflows" ? "nav-item selected" : "nav-item"} onClick={() => setPage("workflows")}><ListChecks size={17}/>工作流</button>
      <button className={page === "storage" ? "nav-item selected" : "nav-item"} onClick={() => setPage("storage")}><HardDrive size={17}/>存储管理</button>
      <button className={page === "settings" ? "nav-item selected" : "nav-item"} onClick={() => setPage("settings")}><Settings2 size={17}/>模型设置</button>
      <div className="side-label">最近任务 <button className="tiny-add" onClick={() => { setEditingTask(false); setNewTitle(""); setNewCourse(""); setNewWorkflowId(""); setModal(true); }} title="新建任务"><Plus size={15}/></button></div>
      <div className="task-nav">{tasks.map(t => <button key={t.id} className={"task-nav-item " + (active?.id === t.id && page === "workspace" ? "active" : "")} onClick={() => { setPage("workspace"); void openTask(t); }}><FileText size={15}/><span>{t.title}</span></button>)}</div>
      <div className="sidebar-bottom"><div className="local-note"><ShieldCheck size={16}/><span><b>本地优先</b><small>文件保存在此设备</small></span></div><div className="version">NUST REPORT STUDIO <span>v{updateVersion}</span></div><button className={"version-update " + (hasUpdate && !restartRequired && !downloading ? "available " : "") + (restartRequired ? "ready " : "") + (downloading ? "downloading " : "")} disabled={checkingUpdate && !downloading && !hasUpdate && !restartRequired} title={"当前版本 v" + updateVersion + "，点击" + (hasUpdate || restartRequired || downloading ? "查看更新" : "检查更新")} onClick={() => { if (hasUpdate || restartRequired || downloading) setUpdateModal(true); else void checkUpdates(); }}>{checkingUpdate && !downloading ? <LoaderCircle className="spin" size={12}/> : restartRequired ? <RefreshCw size={12}/> : <Download size={12}/>}<span>{sidebarUpdateLabel}</span></button></div>
    </aside>
    <main className="main">
      <header className="topbar"><div className="crumb"><span>实验报告工作台</span><span className="slash">/</span><b>{pageTitle}</b></div><div className="top-actions"><span className={"api-state " + (ready ? "connected" : "")}><i/>{ready ? settings.model : "尚未配置模型"}</span><button className="avatar">N</button></div></header>

      {showUpdateBanner && updateState && <div className={"update-banner " + (restartRequired ? "ready " : "") + (downloading ? "downloading" : "")}>
        <div className="update-banner-icon">{downloading ? <LoaderCircle className="spin" size={18}/> : restartRequired ? <RefreshCw size={18}/> : <Download size={18}/>}</div>
        <div className="update-banner-main">
          <b>{downloading ? "正在下载新版本 v" + updateState.latestVersion : restartRequired ? "新版本 v" + updateState.latestVersion + " 已就绪" : "发现新版本 v" + updateState.latestVersion}</b>
          <span>{downloading ? "已下载 " + updateState.downloadedFiles + "/" + updateState.changedCount + " 个改动文件 · " + updateState.progress + "%" : restartRequired ? "热更新文件已校验并应用，重启软件后生效" : "当前 v" + updateState.currentVersion + " · 将只下载 " + updateState.changedCount + " 个改动文件（" + fmtSize(updateState.changedBytes) + "），重启后生效"}</span>
          {downloading && <div className="update-progress"><i style={{ width: updateState.progress + "%" }}/></div>}
        </div>
        <div className="update-banner-actions">
          {restartRequired ? <button className="btn primary small" disabled={updateBusy} onClick={() => void restartForUpdate()}><RefreshCw size={13}/>立即重启</button> : downloading ? <button className="btn secondary small" onClick={() => setUpdateModal(true)}>查看进度</button> : <><button className="btn primary small" onClick={() => setUpdateModal(true)}><Download size={13}/>查看并更新</button><button className="btn secondary small" onClick={() => setUpdateBannerDismissed(updateState.latestVersion)}>稍后</button></>}
        </div>
      </div>}

      {page === "settings" ? <section className="content settings-page">
        <div className="page-heading"><div><div className="eyebrow">PREFERENCES</div><h1>模型设置</h1><p>配置你自己的模型服务，密钥将加密保存在本机。</p></div></div>
        <div className="settings-layout"><div className="settings-card"><div className="card-heading"><div className="heading-icon purple"><KeyRound size={17}/></div><div><h2>API 连接</h2><p>支持 OpenAI 兼容的聊天接口</p></div><span className="secure-pill"><ShieldCheck size={13}/>本机加密</span></div>
          <label className="field-label">服务商名称</label><input value={settings.provider} onChange={e => setSettings({ ...settings, provider: e.target.value })} placeholder="例如：OpenAI 兼容接口"/>
          <label className="field-label">API 地址</label><input value={settings.base_url} onChange={e => setSettings({ ...settings, base_url: e.target.value })} placeholder="https://api.example.com/v1"/>
          <div className="form-row"><div><label className="field-label">模型 ID</label><div className="model-picker"><input list="available-models" value={settings.model} onChange={e => setSettings({ ...settings, model: e.target.value })} placeholder="可手动填写或获取列表"/><datalist id="available-models">{modelOptions.map(model => <option key={model} value={model}/>)}</datalist><button className="btn secondary" onClick={() => void fetchModels()} disabled={busy}>获取模型</button></div></div><div><label className="field-label">温度 <span className="inline-value">{settings.temperature}</span></label><input type="range" min="0" max="1" step="0.1" value={settings.temperature} onChange={e => setSettings({ ...settings, temperature: Number(e.target.value) })}/></div></div>
          <label className="field-label">API Key</label><div className="secret-input"><input type="password" value={settings.api_key} onChange={e => setSettings({ ...settings, api_key: e.target.value })} placeholder={settings.has_api_key ? "已保存密钥，留空则保持不变" : "输入 API Key"}/><KeyRound size={16}/></div>
          <div className="form-foot"><span><ShieldCheck size={14}/>通过 Windows DPAPI 保护</span><div><button className="btn secondary" onClick={() => void testSettings()} disabled={busy}>测试连接</button><button className="btn primary" onClick={() => void saveSettings()} disabled={busy}><Save size={15}/>保存设置</button></div></div>
        </div><div className="tip-card"><div className="heading-icon amber"><CircleHelp size={17}/></div><h3>连接说明</h3><p>地址填写服务商提供的 API 根地址，通常以 <code>/v1</code> 结尾。模型 ID 可手动填写，也可点击“获取模型”读取服务商列表。</p><div className="tip-divider"/><p>生成报告时，材料文本会发送到这里配置的模型服务。图片和原始文件只保存在本机；工作流分享文件不包含材料和密钥。</p></div></div>
        <div className="panel output-dir-card">
          <div className="panel-title"><div><div className="heading-icon green"><FolderOpen size={17}/></div><h2>报告输出目录</h2></div><span className="status-pill">{settings.output_dir_custom ? "已自定义" : "默认目录 · 建议自定义"}</span></div>
          <div className="step-body">
            <p className="step-help">导出的 Word 报告和批量生成的报告都会保存到这里。建议选择自己容易找到的文件夹（例如桌面、课程资料目录或移动硬盘），方便提交、整理和备份。</p>
            <div className="output-dir-row">
              <input value={settings.output_dir} readOnly title={settings.output_dir}/>
              <button className="btn primary" onClick={() => void chooseOutputDir()} disabled={busy}><FolderOpen size={14}/>选择目录</button>
              <button className="btn secondary" onClick={() => void openOutputDir()} disabled={busy}><Eye size={14}/>打开目录</button>
              {settings.output_dir_custom && <button className="btn secondary" onClick={() => void resetOutputDir()} disabled={busy}><RotateCcw size={14}/>恢复默认</button>}
            </div>
            {!settings.output_dir_custom && <div className="suggest-note">当前使用默认输出目录。建议点击“选择目录”设置成你自己的文件夹，之后导出的报告会放在那里。</div>}
            <p className="step-help output-dir-foot">选择目录后会立即保存；导出的报告不会上传到网络。需要清理旧任务释放空间时，请到侧边栏的“存储管理”。</p>
          </div>
        </div>
        <div className="panel update-settings-card">
          <div className="panel-title"><div><div className="heading-icon blue"><RefreshCw size={17}/></div><h2>仓库更新与热更新</h2></div><span className="status-pill">当前 v{updateVersion}{updateState?.hotUpdated ? " · 热更新层" : " · 内置版本"}</span></div>
          <div className="step-body">
            <p className="step-help">软件会自动检查 GitHub 仓库中的更新清单，发现新版本时在界面顶部提示。更新采用热更新：只下载有改动的文件，校验后写入热更新层，重启软件即可使用新版本，无需重新下载和安装整个安装包。</p>
            <div className="update-info-grid">
              <div><span>当前运行版本</span><b>v{updateVersion}</b><small>{updateState?.hotUpdated ? "来自热更新层" : "来自安装包内置版本"}</small></div>
              <div><span>安装包内置版本</span><b>v{updateState?.baseVersion || updateVersion}</b><small>热更新层基于此版本叠加</small></div>
              <div><span>最近检查时间</span><b>{updateState?.lastCheckedAt ? updateState.lastCheckedAt.replace("T", " ") : "尚未检查"}</b><small>自动检查：{updateAutoCheck ? "已开启" : "已关闭"}</small></div>
              <div><span>更新状态</span><b>{!updateState ? "未知" : restartRequired ? "v" + updateState.latestVersion + " 待重启" : downloading ? "下载中 " + updateState.progress + "%" : hasUpdate ? "发现 v" + updateState.latestVersion : updateState.status === "checking" ? "正在检查" : updateState.status === "error" ? "检查失败" : "已是最新版本"}</b><small>热更新只替换改动文件</small></div>
            </div>
            {(hasUpdate || restartRequired || downloading) && <div className="update-inline-card">
              <div><b>{restartRequired ? "新版本 v" + updateState?.latestVersion + " 已准备好" : "发现新版本 v" + updateState?.latestVersion}</b><span>{restartRequired ? "热更新文件已下载并应用，重启软件后生效。" : downloading ? "正在下载 " + updateState?.downloadedFiles + "/" + updateState?.changedCount + " 个改动文件（" + updateState?.progress + "%）。" : "将只下载 " + updateState?.changedCount + " 个改动文件，共 " + fmtSize(updateState?.changedBytes || 0) + "；其余文件直接保留，不重新下载整个安装包。"}</span></div>
              <div className="update-inline-actions">
                {restartRequired ? <button className="btn primary small" disabled={updateBusy} onClick={() => void restartForUpdate()}><RefreshCw size={13}/>立即重启</button> : downloading ? <button className="btn secondary small" onClick={() => setUpdateModal(true)}>查看进度</button> : <><button className="btn secondary small" onClick={() => setUpdateModal(true)}>查看详情</button><button className="btn primary small" disabled={updateBusy} onClick={() => void downloadUpdate()}><Download size={13}/>立即更新</button></>}
              </div>
            </div>}
            <div className="update-form-grid">
              <div>
                <label className="field-label">自动检查更新 <span>启动后自动检查一次，之后每 6 小时检查</span></label>
                <label className="inline-check update-check-toggle"><input type="checkbox" checked={updateAutoCheck} onChange={e => setUpdateAutoCheck(e.target.checked)}/><span>{updateAutoCheck ? "已开启：发现新版本时自动在界面顶部提示" : "已关闭：仅在你点击“检查更新”时检查"}</span></label>
              </div>
              <div>
                <label className="field-label">更新源地址 <span>选填，留空使用默认仓库更新源</span></label>
                <input value={updateFeedInput} onChange={e => setUpdateFeedInput(e.target.value)} placeholder={DEFAULT_UPDATE_FEED}/>
              </div>
            </div>
            <p className="step-help update-feed-help">默认更新源：<code>{DEFAULT_UPDATE_FEED}</code>（GitHub API Raw 内容接口，失败或限流时自动尝试备用地址 <code>{DEFAULT_UPDATE_FEED_FALLBACK}</code>）；当前生效：<code>{updateState?.feedUrl || DEFAULT_UPDATE_FEED}</code>。更新源必须使用 HTTPS（本机测试允许 localhost），清单和每个文件都会做 SHA-256 校验。</p>
            {updateNote && <div className="update-note">{updateNote}</div>}
            {updateState?.error && !updateNote && <div className="update-note error">{updateState.error}</div>}
            <div className="update-settings-actions">
              <button className="btn secondary small" disabled={checkingUpdate || updateSaving || downloading} onClick={() => void checkUpdates()}>{checkingUpdate && !downloading ? <LoaderCircle className="spin" size={13}/> : <RefreshCw size={13}/>}检查更新</button>
              <button className="btn primary small" disabled={updateSaving || downloading} onClick={() => void saveUpdateSettings()}>{updateSaving ? <LoaderCircle className="spin" size={13}/> : <Save size={13}/>}保存更新设置</button>
              <button className="btn secondary small" onClick={() => void openUpdateRepo()}><Globe size={13}/>打开 GitHub 仓库</button>
              {updateState?.hotUpdated && <button className="btn secondary small danger" disabled={updateBusy} onClick={() => void rollbackUpdate()}><RotateCcw size={13}/>恢复内置版本 v{updateState.baseVersion}</button>}
              <span className="update-runtime-path" title={updateState?.runtimeMain || ""}>运行位置：{updateState?.hotUpdated ? "热更新层" : "安装包内置"}</span>
            </div>
          </div>
        </div>
      </section> : page === "workflows" ? <section className="content workflows-page">
        <div className="page-heading"><div><div className="eyebrow">REUSABLE WORKFLOWS</div><h1>工作流</h1><p>保存一次成功的提纲、写作规则和范文，后续任务直接套用，也能导出文件分享给别人导入。</p></div><div className="heading-actions"><button className="btn secondary new-task" onClick={openNewWorkflow} disabled={busy}><Plus size={15}/>新建工作流</button><button className="btn primary new-task" onClick={() => void importWorkflow()} disabled={busy}><Upload size={15}/>导入工作流</button></div></div>
        {workflows.length === 0 ? <div className="empty-workspace"><div className="empty-illustration"><ListChecks size={30}/></div><h2>还没有保存的工作流</h2><p>在工作台完成一个任务的提纲或正文后，点击右侧“保存为工作流”。</p></div> : <div className="workflow-grid">
          {workflows.map(wf => <div className="panel workflow-item" key={wf.id}>
            <div className="workflow-item-head"><div><h2>{wf.name}</h2>{wf.description && <p>{wf.description}</p>}</div><div className="workflow-badges"><span className="status-pill">{(wf.examples || []).length} 个范例</span>{wf.imported_from && <span className="status-pill">导入</span>}</div></div>
            <div className="workflow-item-body"><label className="field-label">提纲</label><pre className="workflow-outline">{wf.outline}</pre><label className="field-label">写作规则</label><p className="workflow-rules">{wf.rules}</p><label className="field-label">范例</label><p className="workflow-rules">{(wf.examples || []).length ? (wf.examples || []).map(e => e.title).join("、") : "暂无范例，点击“编辑 / 范例”可添加"}</p></div>
            <div className="workflow-item-actions"><button className="btn secondary small" disabled={!active || busy} title={!active ? "请先在工作台选择任务" : "套用到当前任务"} onClick={() => void applyWorkflow(wf.id)}><Play size={13}/>套用到当前任务</button><button className="btn secondary small" onClick={() => openEditWorkflow(wf)}><FileText size={13}/>编辑 / 范例</button><button className="btn secondary small" onClick={() => void exportWorkflow(wf.id)}><Download size={13}/>导出分享</button><button className="btn secondary small danger" onClick={() => void deleteWorkflow(wf.id)}><Trash2 size={13}/>删除</button></div>
          </div>)}
        </div>}
        <p className="workflow-note">分享说明：导出的 JSON 文件包含工作流名称、提纲、写作规则和范例，不包含上传的原始材料、任务记录或 API Key。范例在生成时只用于参考结构和行文风格，不会照抄其中的实验数据。对方在“工作流”页点击“导入工作流”即可使用。</p>
      </section> : page === "storage" ? <section className="content storage-page">
        <div className="page-heading"><div><div className="eyebrow">STORAGE MANAGER</div><h1>存储管理</h1><p>查看每个任务占用的空间，删除不再需要的任务以释放容量。删除任务会移除应用内保存的材料、草稿、定稿和任务内输出。</p></div><div className="heading-actions"><button className="btn secondary new-task" onClick={() => void refresh()} disabled={busy}><RotateCcw size={15}/>刷新</button></div></div>
        {!settings.output_dir_custom && <div className="suggest-banner"><div><b>建议设置自己的报告输出目录</b><span>当前使用默认目录：{settings.output_dir}。改成常用文件夹后，提交报告和备份会更方便。</span></div><button className="btn primary small" onClick={() => setPage("settings")}><FolderOpen size={14}/>去设置输出目录</button></div>}
        <div className="stats-row storage-stats">
          <div className="stat-card"><div className="stat-icon blue"><HardDrive size={17}/></div><div><span>应用数据占用</span><b>{fmtSize(storage?.total_bytes || 0)}</b></div><small>含输出报告</small></div>
          <div className="stat-card"><div className="stat-icon violet"><FileText size={17}/></div><div><span>任务数量</span><b>{storage?.task_count ?? tasks.length}</b></div><small>可逐个删除</small></div>
          <div className="stat-card"><div className="stat-icon green"><FolderOpen size={17}/></div><div><span>输出目录报告</span><b>{fmtSize(storage?.exported_total_bytes || 0)}</b></div><small>任务外导出</small></div>
          <div className="stat-card"><div className="stat-icon orange"><Activity size={17}/></div><div><span>本地任务数据</span><b>{fmtSize(storage?.local_tasks_bytes || 0)}</b></div><small>材料/草稿/输出</small></div>
        </div>
        <div className="panel storage-output-card"><div className="panel-title"><div><div className="heading-icon green"><FolderOpen size={17}/></div><h2>报告输出目录</h2></div><div className="editor-actions"><button className="btn secondary small" onClick={() => setPage("settings")}><Settings2 size={14}/>修改目录</button><button className="btn secondary small" onClick={() => void openOutputDir()}><Eye size={14}/>打开目录</button></div></div><div className="storage-output-path">{settings.output_dir}{settings.output_dir_custom ? "" : "（默认目录，建议自定义）"}</div></div>
        <div className="panel storage-list-card">
          <div className="panel-title"><div><div className="heading-icon amber"><HardDrive size={17}/></div><h2>各任务占用</h2><span className="count">{storage?.tasks.length || 0}</span></div><span className="storage-note">按占用从大到小排列</span></div>
          {(!storage || storage.tasks.length === 0) ? <div className="no-materials storage-empty">还没有任务数据。</div> : <div className="storage-list">{storage.tasks.map(t => <div className="storage-row" key={t.id}>
            <div className="storage-main">
              <div className="material-name"><b>{t.title}{t.batch_id ? <span className="storage-batch-tag">批量</span> : null}</b><span>{t.status || "未知状态"} · {t.updated_at?.replace("T", " ")}</span></div>
              <div className="storage-breakdown">材料 {fmtSize(t.material_bytes)}（{t.material_count} 个）· 任务内输出 {fmtSize(t.output_bytes)} · 草稿/配置 {fmtSize(t.other_bytes)}{t.external_output_bytes > 0 ? " · 输出目录报告 " + fmtSize(t.external_output_bytes) : ""}</div>
            </div>
            <div className="storage-size"><b>{fmtSize(t.size)}</b><span>任务占用</span></div>
            <div className="storage-actions"><button className="btn secondary small" onClick={() => void openTaskById(t.id)}><FileText size={13}/>打开任务</button><button className="btn secondary small" onClick={() => void revealTask(t.id)}><FolderOpen size={13}/>文件夹</button><button className="btn secondary small danger" disabled={busy} onClick={() => void deleteTask(t.id, t.title, t.local_bytes)}><Trash2 size={13}/>删除</button></div>
          </div>)}</div>}
        </div>
        <p className="workflow-note">说明：删除任务会删除应用内保存的该任务材料、草稿、定稿和“任务内输出”，释放的容量按任务本地数据计算。已经导出到输出目录的 Word 报告会保留，不会被删除。</p>
      </section> : page === "batch" ? <section className="content batch-page">
        <div className="page-heading"><div><div className="eyebrow">BATCH REPORTS</div><h1>批量模式</h1><p>一次上传多份 Word 模板，逐份生成实验报告并分别导出。每份模板都会单独创建一个任务，生成后仍可在工作台打开、修改和回退。</p></div></div>
        <div className="batch-grid">
          <div className="panel batch-setup-card">
            <div className="panel-title"><div><div className="heading-icon blue"><Layers size={17}/></div><h2>新建批量生成</h2></div><span className="status-pill">已选 {batchTemplates.length} 份模板</span></div>
            <div className="step-body">
              <div className="form-row batch-meta-row">
                <div><label className="field-label">批次名称 <span>选填</span></label><input value={batchName} onChange={e => setBatchName(e.target.value)} placeholder="例如：数据结构实验报告批量生成"/></div>
                <div><label className="field-label">课程名称 <span>选填</span></label><input value={batchCourse} onChange={e => setBatchCourse(e.target.value)} placeholder="例如：数据结构实验"/></div>
              </div>
              <label className="field-label">套用工作流 <span>选填；所有模板共用，生成时仍严格保留各自模板的章节结构</span></label>
              <select className="modal-select" value={batchWorkflowId} onChange={e => setBatchWorkflowId(e.target.value)}><option value="">不使用工作流，按每份模板和公共材料生成</option>{workflows.map(wf => <option key={wf.id} value={wf.id}>{wf.name}</option>)}</select>
              <div className="batch-output-hint"><span>报告将导出到：<b>{settings.output_dir}</b>（每批会在此目录下新建一个批次文件夹）</span><button className="btn link-btn" onClick={() => setPage("settings")}>修改输出目录</button></div>
              <div className="batch-upload-section">
                <div className="batch-upload-head"><div><b>1. 上传教师模板（可多选）</b><span>只支持 DOCX；每份模板生成一份报告，可点右侧 × 不上传某份</span></div><button className="btn secondary small" onClick={() => void pickBatchFiles("templates")}><Upload size={13}/>添加模板</button></div>
                {batchTemplates.length === 0 ? <div className="batch-empty">还没有模板。点击“添加模板”，一次选择多份 .docx 文件。</div> : <div className="batch-file-list">{batchTemplates.map(p => <div className="batch-file-row" key={p}><div className="file-type">DOC</div><div className="material-name"><b>{baseName(p)}</b><span>{p}</span></div><button className="material-remove" title="叉掉，不上传这个模板" onClick={() => setBatchTemplates(prev => prev.filter(x => x !== p))}><X size={14}/></button></div>)}</div>}
              </div>
              <div className="batch-upload-section">
                <div className="batch-upload-head"><div><b>2. 上传公共材料（可选，可多选）</b><span>会加入每份模板对应的任务，例如实验要求、题目、数据或代码片段</span></div><button className="btn secondary small" onClick={() => void pickBatchFiles("materials")}><Upload size={13}/>添加公共材料</button></div>
                {batchMaterials.length === 0 ? <div className="batch-empty">可选。不上传时主要根据每份模板里的题目和要求生成；建议上传题目或实验要求，方便补全正文。</div> : <div className="batch-file-list">{batchMaterials.map(p => <div className="batch-file-row" key={p}><div className="file-type">{iconFor(p)}</div><div className="material-name"><b>{baseName(p)}</b><span>{p}</span></div><button className="material-remove" title="叉掉，不上传这份材料" onClick={() => setBatchMaterials(prev => prev.filter(x => x !== p))}><X size={14}/></button></div>)}</div>}
              </div>
              {!ready && <div className="suggest-note">开始前请先到“模型设置”填写模型 ID 和 API Key。</div>}
              <div className="step-actions batch-start-row"><span className="step-help batch-start-help">将逐份生成 {batchTemplates.length} 份报告；批量任务在后台运行，可以离开本页，完成后在下方或“工作台”查看。</span><button className="btn primary" disabled={busy || !batchTemplates.length || !ready} onClick={() => void startBatch()}><Play size={14}/>开始批量生成（{batchTemplates.length} 份）</button></div>
            </div>
          </div>
          <div className="batch-side">
            <div className="panel batch-progress-card">
              <div className="panel-title"><div><div className="heading-icon violet"><Activity size={17}/></div><h2>当前批次进度</h2></div>{selectedBatch && <span className={"status-pill batch-status-" + selectedBatch.status}>{batchStatusLabel[selectedBatch.status] || selectedBatch.status}</span>}</div>
              <div className="step-body">
                {!selectedBatch ? <div className="no-materials">还没有批量任务。上传模板后开始生成。</div> : <>
                  <div className="batch-progress-head"><div><b>{selectedBatch.name}</b><span>{selectedBatch.created_at?.replace("T", " ")} · 成功 {selectedBatch.done}/{selectedBatch.total}{selectedBatch.failed ? " · 失败 " + selectedBatch.failed : ""}</span></div><div className="editor-actions"><button className="btn secondary small" onClick={() => void openOutputPath(selectedBatch.output_dir)}><FolderOpen size={13}/>输出文件夹</button>{!batchActive && <button className="btn secondary small" onClick={() => void deleteBatchRecord(selectedBatch.id)}><Trash2 size={13}/>删除记录</button>}</div></div>
                  <div className="batch-output-path">输出：{selectedBatch.output_dir}</div>
                  {selectedBatch.error && <div className="form-error">{selectedBatch.error}</div>}
                  <div className="batch-item-list">{selectedBatch.items.map(item => <div className={"batch-item-row " + item.status} key={item.id}>
                    <div className="batch-item-index">{item.status === "done" ? <Check size={13}/> : item.status === "running" ? <LoaderCircle className="spin" size={13}/> : item.status === "error" ? <X size={13}/> : item.index}</div>
                    <div className="batch-item-main"><b>{item.title}</b><span>{item.template_name} · {item.error || item.stage}</span>{item.output_path && <small title={item.output_path}>{baseName(item.output_path)}</small>}</div>
                    <div className="batch-item-actions">{item.output_path && <button className="btn secondary small" onClick={() => void openOutputPath(item.output_path)}><Eye size={13}/>打开报告</button>}{item.task_id && <button className="btn secondary small" disabled={busy} onClick={() => void openTaskById(item.task_id)}><FileText size={13}/>查看任务</button>}</div>
                  </div>)}</div>
                </>}
              </div>
            </div>
            <div className="panel batch-history-card">
              <div className="panel-title"><div><div className="heading-icon amber"><ListChecks size={17}/></div><h2>批次记录</h2><span className="count">{batches.length}</span></div></div>
              {batches.length === 0 ? <div className="no-materials">暂无批次记录</div> : <div className="batch-history-list">{batches.map(b => <button key={b.id} className={"batch-history-row " + (selectedBatchId === b.id ? "active" : "")} onClick={() => setSelectedBatchId(b.id)}><span><b>{b.name}</b><small>{b.created_at?.replace("T", " ")} · {b.done}/{b.total} 成功</small></span><i className={"batch-dot " + b.status}>{batchStatusLabel[b.status] || b.status}</i></button>)}</div>}
            </div>
          </div>
        </div>
      </section> : <section className="content">
        <div className="page-heading"><div><div className="eyebrow">YOUR REPORT WORKSPACE</div><h1>实验报告工作台</h1><p>每一步都可以查看、修改和返回；跑通后可保存为工作流复用和分享。</p></div><button className="btn primary new-task" onClick={() => { setEditingTask(false); setNewTitle(""); setNewCourse(""); setNewWorkflowId(""); setModal(true); }}><Plus size={16}/>新建报告任务</button></div>
        {!active ? <div className="empty-workspace"><div className="empty-illustration logo-illustration"><img src="./logo.png" alt="实验报告工作台"/></div><h2>开始整理你的实验报告</h2><p>新建一个任务，导入模板和实验记录，然后按步骤生成报告。</p><button className="btn primary" onClick={() => setModal(true)}><Plus size={16}/>新建第一个任务</button></div> : <>
          <div className="stats-row"><div className="stat-card"><div className="stat-icon blue"><BookOpen size={17}/></div><div><span>报告任务</span><b>{stats.total}</b></div><small>全部任务</small></div><div className="stat-card"><div className="stat-icon green"><Check size={17}/></div><div><span>已生成 / 定稿</span><b>{stats.ready}</b></div><small>可继续编辑</small></div><div className="stat-card"><div className="stat-icon violet"><FileText size={17}/></div><div><span>当前材料</span><b>{currentMaterials.length}</b></div><small>个文件</small></div><div className="stat-card status-stat"><div className="stat-icon orange"><Activity size={17}/></div><div><span>当前状态</span><b>{active.status}</b></div><small>{active.course || "未设置课程"}</small></div></div>

          <div className="panel flow-panel">
            <div className="flow-head"><div className="flow-heading"><div className="heading-icon blue"><ListChecks size={17}/></div><div><h2>报告工作流</h2><p>{active.workflow_name ? "当前工作流：" + active.workflow_name + " · 含 " + activeExampleCount + " 个范例" : "每一步都会自动保存，点击任意步骤可回看和更正。"}</p></div></div>
              <div className="flow-apply"><select value={selectedWorkflowId} onChange={e => setSelectedWorkflowId(e.target.value)}><option value="">选择已保存的工作流</option>{workflows.map(wf => <option key={wf.id} value={wf.id}>{wf.name}</option>)}</select><button className="btn secondary small" disabled={!selectedWorkflowId || busy} onClick={() => void applyWorkflow(selectedWorkflowId)}><Play size={13}/>套用</button></div>
            </div>
            <div className="flow-steps">{STEPS.map((s, i) => { const done = i < step || (i === 0 && currentMaterials.length > 0); return <button key={s.key} className={"flow-step " + (step === i ? "current " : "") + (done ? "done" : "")} disabled={busy} onClick={() => void goStep(i)}><i>{done && step !== i ? <Check size={11}/> : i + 1}</i><span><b>{s.label}</b><small>{s.hint}</small></span></button>; })}</div>
          </div>

          {taskBrowserOpen && <div className="panel task-browser-panel">
            <div className="panel-title"><div><div className="heading-icon blue"><Globe size={17}/></div><h2>任务内浏览器</h2><span className="status-pill">{active.title}</span></div><button className="btn secondary small" onClick={() => setTaskBrowserOpen(false)}><X size={13}/>收起浏览器</button></div>
            <div className="browser-taskbar">
              <span className="browser-current">在软件内登录网站并提取正文，正文会保存到当前任务的材料中。</span>
              <button className="btn primary small" disabled={busy || !active} onClick={() => void extractWebPage()}><Download size={14}/>提取当前页面到材料</button>
            </div>
            {browserNote && <div className="browser-note"><span>{browserNote}</span><button onClick={() => setBrowserNote("")}><X size={12}/></button></div>}
            <div className="browser-toolbar">
              <button className="browser-icon-btn" title="后退" disabled={!browserState.canGoBack} onClick={() => browserAct("back")}><ArrowLeft size={15}/></button>
              <button className="browser-icon-btn" title="前进" disabled={!browserState.canGoForward} onClick={() => browserAct("forward")}><ArrowRight size={15}/></button>
              <button className="browser-icon-btn" title="刷新" onClick={() => browserAct("reload")}><RotateCcw size={15} className={browserState.loading ? "spin" : ""}/></button>
              <input id="browser-address" value={browserUrl} onChange={e => setBrowserUrl(e.target.value)} onKeyDown={e => { if (e.key === "Enter") browserGo(); }} placeholder="输入网址，例如 https://www.example.com"/>
              <button className="btn primary small" onClick={() => browserGo()}><Play size={13}/>打开</button>
            </div>
            <div className="browser-view-host task-browser-host" ref={browserHostRef}><div className="browser-placeholder"><Globe size={28}/><b>内置网页视图</b><span>在上方输入网址并登录，然后点击“提取当前页面到材料”。</span></div></div>
            <p className="browser-tip">提示：请自行在网页中完成登录，软件不会保存你的账号密码；登录 Cookie 保存在本机浏览器会话中。提取后可在下方材料列表查看和修改。</p>
          </div>}

          <div className="workspace-grid"><div className="left-column">
            {step === 0 && <div className="panel materials-panel"><div className="panel-title"><div><div className="heading-icon blue"><FolderOpen size={17}/></div><h2>第 1 步 · 实验材料</h2><span className="count">{currentMaterials.length}</span></div><div className="editor-actions"><button className={"btn secondary small " + (taskBrowserOpen ? "active-soft" : "")} onClick={() => setTaskBrowserOpen(v => !v)} disabled={busy}><Globe size={14}/>{taskBrowserOpen ? "收起浏览器" : "内置浏览器"}</button><button className="btn secondary small" onClick={() => void addFiles()} disabled={busy}><Upload size={14}/>添加材料</button></div></div>
              <div className="flow-help-row">点击任意材料即可在软件内查看内容；文档类可更正提取出的文本，后续生成会使用更正后的内容。点右侧 × 可移除不需要的材料；内置浏览器打开的网页正文也会加入当前任务材料。</div>
              <button className="dropzone dropzone-button" onClick={() => void addFiles()} disabled={busy}><span className="upload-icon"><Upload size={20}/></span><b>点击选择实验材料</b><span>PDF、DOCX、PPTX、TXT、Markdown、代码与图片</span></button>
              <div className="materials-list">{currentMaterials.length ? currentMaterials.map(file => <div className="material-row clickable" key={file.name} onClick={() => void openMaterial(file.name)}><div className="file-type">{iconFor(file.name)}</div><div className="material-name"><b>{file.name}</b><span>{fmtSize(file.size)}</span></div><span className="material-tag">{file.name.toLowerCase().endsWith(".docx") ? "模板 / 文档" : "已导入"}</span>{file.name.toLowerCase().endsWith(".docx") && <button className={"template-select " + (templateName === file.name ? "checked" : "")} onClick={e => { e.stopPropagation(); toggleTemplate(file.name); }}>{templateName === file.name ? "作为模板" : "设为模板"}</button>}<button className="material-open" title="在软件中查看" onClick={e => { e.stopPropagation(); void openMaterial(file.name); }}><Eye size={13}/>查看</button><button className="material-open" title="用系统程序打开" onClick={e => { e.stopPropagation(); void openExternal(file.name); }}>打开</button><button className="material-remove" title="叉掉，不再使用这份材料" onClick={e => { e.stopPropagation(); void removeMaterial(file.name); }}><X size={13}/></button></div>) : <div className="no-materials">还没有材料，导入实验指导书或记录开始；也可以点上方“内置浏览器”从网页提取正文。</div>}</div>
              <div className="step-actions pad"><button className="btn primary" disabled={busy || !currentMaterials.length} onClick={() => void goStep(1)}>下一步：确认提纲</button></div>
            </div>}

            {step === 1 && <div className="panel step-panel"><div className="panel-title"><div><div className="heading-icon violet"><FileText size={17}/></div><h2>第 2 步 · 确认提纲</h2></div><div className="editor-actions"><button className="btn secondary small" disabled={busy || !ready} onClick={() => void makeOutline(false)}>{busy ? <LoaderCircle className="spin" size={14}/> : <Sparkles size={14}/>}根据材料生成提纲</button></div></div>
              <div className="step-body"><p className="step-help">检查章节顺序和标题。你可以直接编辑下方提纲，也可以填写意见让模型修改；确认后才会用于生成正文。</p>
                <textarea className="report-editor outline-editor" value={outline} onChange={e => setOutline(e.target.value)} placeholder={"例如：\n# 实验目的\n# 实验原理\n# 实验仪器与环境\n# 实验内容与步骤\n# 实验结果与分析\n# 问题与讨论\n# 实验结论"}/>
                <label className="field-label">对提纲的修改意见 <span>选填</span></label>
                <div className="feedback-row"><input value={feedback} onChange={e => setFeedback(e.target.value)} placeholder="例如：增加误差分析小节，实验步骤按老师模板的顺序调整"/><button className="btn secondary" disabled={busy || !ready || !outline.trim() || !feedback.trim()} onClick={() => void makeOutline(true)}>按意见修改提纲</button></div>
                <label className="field-label">写作规则 <span>会随工作流一起保存和分享</span></label>
                <textarea className="rules-editor" value={instructions} onChange={e => setInstructions(e.target.value)} placeholder={DEFAULT_RULES}/>
                <div className="step-actions"><button className="btn secondary" disabled={busy} onClick={() => void goStep(0)}><ArrowLeft size={14}/>返回材料</button><span className="step-spacer"/><button className="btn secondary" disabled={busy} onClick={() => void saveOutline()}><Save size={14}/>保存提纲</button><button className="btn primary" disabled={busy || !outline.trim()} onClick={() => void goStep(2)}>下一步：生成正文</button></div>
                {!ready && <small className="setup-hint">先到模型设置填写模型 ID 和 API Key</small>}
              </div>
            </div>}

            {step === 2 && <div className="panel step-panel"><div className="panel-title"><div><div className="heading-icon violet"><FileText size={17}/></div><h2>第 3 步 · 报告草稿</h2>{report && <span className="draft-pill"><i/>草稿</span>}</div><div className="editor-actions"><button className="btn secondary small" disabled={busy} onClick={() => void saveDraft()}><Save size={14}/>保存草稿</button></div></div>
              <div className="step-body"><p className="step-help">正文按已确认的提纲生成，只依据材料内容，不写材料来源。生成后可以直接修改，或在下方填写意见让模型重写。</p>
                <div className="feedback-row"><input value={feedback} onChange={e => setFeedback(e.target.value)} placeholder="例如：实验原理再详细一点，结论不要写材料里没有的数据"/><button className="btn primary" disabled={busy || !ready || !outline.trim()} onClick={() => void makeDraft(false)}>{busy ? <LoaderCircle className="spin" size={14}/> : <Sparkles size={14}/>}生成草稿</button><button className="btn secondary" disabled={busy || !ready || !report.trim() || !feedback.trim()} onClick={() => void makeDraft(true)}>按意见重写</button></div>
                <textarea className="report-editor draft-editor" value={report} onChange={e => setReport(e.target.value)} placeholder="生成的报告草稿会显示在这里，可以直接编辑。"/>
                <div className="step-actions"><button className="btn secondary" disabled={busy} onClick={() => void goStep(1)}><ArrowLeft size={14}/>返回提纲</button><span className="step-spacer"/><button className="btn secondary" disabled={busy} onClick={() => void saveDraft()}><Save size={14}/>保存草稿</button><button className="btn primary" disabled={busy || !report.trim()} onClick={() => void goStep(3)}>下一步：定稿</button></div>
              </div>
            </div>}

            {step === 3 && <div className="panel step-panel"><div className="panel-title"><div><div className="heading-icon violet"><FileText size={17}/></div><h2>第 4 步 · 定稿导出</h2></div><div className="editor-actions"><button className="btn secondary small" disabled={busy} onClick={() => void saveFinal()}><Save size={14}/>保存定稿</button><button className="btn primary small" disabled={busy || !(finalReport || report).trim()} onClick={() => void exportReport()}><Download size={14}/>导出 Word</button></div></div>
              <div className="step-body"><p className="step-help">{templateName ? "当前教师模板：" + templateName + "。导出会以该 DOCX 为底稿，完整保留模板原有的封面、个人信息、章节标题和顺序，只把定稿正文填入对应章节。" : currentMaterials.some(x => x.name.toLowerCase().endsWith(".docx")) ? "材料中有 DOCX 文档，导出时会自动以第一个 DOCX 作为教师模板并保留其原有结构。" : "当前材料中没有 DOCX 模板，导出会按通用格式生成 Word。"}定稿可继续修改，导出文件会保存到：<b>{settings.output_dir}</b>{settings.output_dir_custom ? "" : "（默认目录，建议到模型设置中自定义）"}。<button className="btn link-btn inline-link" onClick={() => setPage("settings")}>修改输出目录</button></p>
                <textarea className="report-editor draft-editor" value={finalReport} onChange={e => setFinalReport(e.target.value)} placeholder="此处显示最终定稿，可直接编辑。"/>
                <div className="step-actions"><button className="btn secondary" disabled={busy} onClick={() => void goStep(2)}><ArrowLeft size={14}/>返回草稿</button><span className="step-spacer"/><button className="btn secondary" disabled={busy} onClick={() => void saveFinal()}><Save size={14}/>保存定稿</button><button className="btn primary" disabled={busy || !(finalReport || report).trim()} onClick={() => void exportReport()}><Download size={14}/>导出 Word</button></div>
              </div>
            </div>}
          </div><div className="right-column">
            <div className="panel task-info"><div className="panel-title"><div><div className="heading-icon amber"><FileText size={17}/></div><h2>任务信息</h2></div><span className="status-pill">{active.status}</span></div><div className="info-line"><span>实验名称</span><b>{active.title}</b></div><div className="info-line"><span>课程</span><b>{active.course || "未填写"}</b></div><div className="info-line"><span>当前步骤</span><b>{step + 1}. {currentStep.label}</b></div><div className="info-line"><span>创建时间</span><b>{active.created_at?.replace("T", " ")}</b></div><button className="edit-meta" onClick={() => { setNewTitle(active.title); setNewCourse(active.course); setEditingTask(true); setModal(true); }}>编辑任务信息 <ChevronDown size={14}/></button></div>
            <div className="panel workflow-save-card"><div className="panel-title"><div><div className="heading-icon blue"><ListChecks size={17}/></div><h2>复用这个工作流</h2></div></div><div className="step-body">
              <p className="step-help">把当前提纲、写作规则和可选的范例正文保存为工作流，后续新任务可直接套用；也能导出文件给别人导入。分享内容不包含原始材料和密钥。</p>
              <label className="field-label">工作流名称</label><input value={workflowName} onChange={e => setWorkflowName(e.target.value)} placeholder={active.title + " 工作流"}/>
              <label className="field-label">说明 <span>选填</span></label><input value={workflowDesc} onChange={e => setWorkflowDesc(e.target.value)} placeholder="例如：物理实验报告通用模板"/>
              <label className="inline-check"><input type="checkbox" checked={includeReportExample} disabled={!(finalReport || report).trim()} onChange={e => setIncludeReportExample(e.target.checked)}/><span>把当前正文同时保存为范例，供后续参考结构和写法{!(finalReport || report).trim() ? "（当前还没有正文）" : ""}</span></label>
              <button className="btn secondary full-btn" disabled={busy} onClick={() => void saveCurrentAsWorkflow()}><Save size={14}/>保存为工作流</button>
              <button className="btn link-btn" onClick={() => setPage("workflows")}>打开工作流库（{workflows.length}）</button>
            </div></div>
            <div className="panel task-info"><div className="panel-title"><div><div className="heading-icon green"><ShieldCheck size={17}/></div><h2>提交前检查</h2></div></div><div className="check-list"><span>正文不含材料来源和文件名</span><span>数据均可由材料支持</span><span>缺失内容已标注“待补充”</span><span>章节与老师模板一致</span></div></div>
          </div></div>
        </>}
        {message && <div className="toast" onClick={() => setMessage("")}>{message}<button><X size={13}/></button></div>}
      </section>}
    </main>

    {updateModal && updateState && <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !downloading) setUpdateModal(false); }}><div className="modal update-modal">
      <div className="modal-head"><div><h2>{restartRequired ? "更新已就绪" : "发现新版本"}</h2><p>v{updateState.currentVersion} → v{updateState.latestVersion} · 热更新只下载有改动的文件</p></div><button onClick={() => setUpdateModal(false)} disabled={downloading}><X size={18}/></button></div>
      <div className="update-modal-versions"><div><span>当前版本</span><b>v{updateState.currentVersion}</b></div><i>→</i><div><span>最新版本</span><b>v{updateState.latestVersion}</b></div><em>{updateState.hotUpdated ? "热更新层" : "内置版本"}</em></div>
      {restartRequired ? <div className="update-ready-box"><div className="update-ready-icon"><RefreshCw size={20}/></div><div><b>新版本已下载并应用，重启后生效</b><span>改动文件已校验并写入热更新层。当前窗口仍然运行旧版本，点击下方按钮重启即可使用新版本；任务、材料和设置都不会受到影响。</span></div></div> : <>
        {updateState.notes && <><label className="field-label">更新说明</label><pre className="update-notes">{updateState.notes}</pre></>}
        <div className="update-plan-summary"><b>本次更新内容</b><span>共检查 {updateState.totalFiles} 个文件，其中 {updateState.changedCount} 个有改动，需要下载 {fmtSize(updateState.changedBytes)}；其余文件直接保留，不重复下载。</span></div>
        {updateState.changedFiles.length > 0 && <div className="update-file-list">{updateState.changedFiles.map(file => <div key={file.path}><code>{file.path}</code><span>{fmtSize(file.size)}</span></div>)}</div>}
        {downloading && <div className="update-download-box"><div><span>正在下载并校验改动文件</span><b>{updateState.downloadedFiles}/{updateState.changedCount} · {updateState.progress}%</b></div><div className="update-progress"><i style={{ width: updateState.progress + "%" }}/></div><small>已下载 {fmtSize(updateState.downloadedBytes)} / {fmtSize(updateState.changedBytes)}</small></div>}
      </>}
      {updateNote && <div className="update-note">{updateNote}</div>}
      {updateState.error && !downloading && <div className="update-note error">{updateState.error}</div>}
      <div className="modal-actions">
        {restartRequired ? <><button className="btn secondary" disabled={updateBusy} onClick={() => setUpdateModal(false)}>稍后重启</button><button className="btn primary" disabled={updateBusy} onClick={() => void restartForUpdate()}><RefreshCw size={14}/>立即重启并应用</button></> : <><button className="btn secondary" disabled={updateBusy} onClick={() => { setUpdateModal(false); if (!hasUpdate) setUpdateBannerDismissed(updateState.latestVersion); }}>稍后</button><button className="btn primary" disabled={updateBusy || downloading || !updateState.hasUpdate} onClick={() => void downloadUpdate()}>{downloading ? <LoaderCircle className="spin" size={14}/> : <Download size={14}/>}{downloading ? "正在下载…" : "立即更新（" + updateState.changedCount + " 个文件）"}</button></>}
      </div>
    </div></div>}

    {wfModal && <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) setWfModal(false); }}><div className="modal workflow-modal"><div className="modal-head"><div><h2>{wfForm.id ? "编辑工作流与范例" : "新建工作流"}</h2><p>提纲和写作规则会被后续任务套用；范例用于参考章节结构、语气和详略，不会照抄数据。</p></div><button onClick={() => setWfModal(false)}><X size={18}/></button></div>
      <label className="field-label">工作流名称</label><input value={wfForm.name} onChange={e => setWfForm({ ...wfForm, name: e.target.value })} placeholder="例如：大学物理实验报告工作流"/>
      <label className="field-label">说明 <span>选填</span></label><input value={wfForm.description} onChange={e => setWfForm({ ...wfForm, description: e.target.value })} placeholder="例如：适用于物理实验，含范例"/>
      <label className="field-label">提纲</label><textarea className="rules-editor outline-editor" value={wfForm.outline} onChange={e => setWfForm({ ...wfForm, outline: e.target.value })} placeholder={"# 实验目的\n# 实验原理\n# 实验仪器与环境\n# 实验内容与步骤\n# 实验结果与分析\n# 问题与讨论\n# 实验结论"}/>
      <label className="field-label">写作规则</label><textarea className="rules-editor" value={wfForm.rules} onChange={e => setWfForm({ ...wfForm, rules: e.target.value })} placeholder={DEFAULT_RULES}/>
      <label className="field-label">报告范例 <span>可自由添加、修改或删除；生成时只参考结构和写法</span></label>
      {wfForm.examples.length === 0 && <div className="no-materials">还没有范例。可以手动添加、导入范文文件，或从当前任务导入正文。</div>}
      {wfForm.examples.map((ex, idx) => <div className="example-edit-card" key={idx}><div className="example-edit-head"><input value={ex.title} onChange={e => updateExample(idx, { title: e.target.value })} placeholder="范例标题，例如：RC 实验报告范例"/><button className="btn secondary small danger" title="删除范例" onClick={() => removeExample(idx)}><Trash2 size={13}/></button></div><textarea className="rules-editor example-content" value={ex.content} onChange={e => updateExample(idx, { content: e.target.value })} placeholder="粘贴或输入一份已完成的报告作为范例…"/></div>)}
      <div className="examples-actions"><button className="btn secondary small" onClick={addExample}><Plus size={13}/>手动添加范例</button><button className="btn secondary small" onClick={() => void importExampleFile()}><Upload size={13}/>导入范文文件</button>{active && (finalReport || report).trim() && <button className="btn secondary small" onClick={importCurrentExample}><FileText size={13}/>从当前任务导入正文</button>}</div>
      {wfError && <div className="form-error">{wfError}</div>}
      <div className="modal-actions"><button className="btn secondary" onClick={() => setWfModal(false)}>取消</button><button className="btn primary" disabled={busy || !wfForm.name.trim() || !wfForm.outline.trim()} onClick={() => void saveWorkflowForm()}><Save size={14}/>保存工作流</button></div>
    </div></div>}

    {preview && <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) setPreview(null); }}><div className="modal preview-modal"><div className="modal-head"><div><h2>{preview.name}</h2><p>在软件内查看材料{preview.kind === "text" ? "，可直接更正提取文本" : ""}</p></div><button onClick={() => setPreview(null)}><X size={18}/></button></div>
      {preview.kind === "image" ? <div className="preview-image-wrap"><img src={preview.dataUrl} alt={preview.name} className="preview-image"/></div> : <textarea className="report-editor preview-text" value={preview.text} onChange={e => setPreview({ ...preview, text: e.target.value })} placeholder="没有可提取的文本。可以点击下方按钮用系统程序打开原文件。"/>}
      <div className="preview-actions"><button className="btn secondary" onClick={() => void openExternal(preview.name)}>用系统程序打开原文件</button>{preview.kind === "text" && <button className="btn primary" disabled={busy} onClick={() => void saveMaterialText()}><Save size={14}/>保存提取文本</button>}</div>
    </div></div>}

    {modal && <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) { setModal(false); setEditingTask(false); } }}><div className="modal"><div className="modal-head"><div><h2>{editingTask ? "编辑任务信息" : "新建报告任务"}</h2><p>填写基本信息，之后可以随时补充或修改。</p></div><button onClick={() => { setModal(false); setEditingTask(false); }}><X size={18}/></button></div><label className="field-label">实验名称</label><input autoFocus value={newTitle} onChange={e => setNewTitle(e.target.value)} placeholder="例如：RC 一阶电路响应实验"/><label className="field-label">课程名称 <span>选填</span></label><input value={newCourse} onChange={e => setNewCourse(e.target.value)} placeholder="例如：电路分析实验"/>{!editingTask && workflows.length > 0 && <><label className="field-label">套用工作流 <span>选填，可创建后直接使用</span></label><select className="modal-select" value={newWorkflowId} onChange={e => setNewWorkflowId(e.target.value)}><option value="">不使用，按材料重新生成</option>{workflows.map(wf => <option key={wf.id} value={wf.id}>{wf.name}</option>)}</select></>}<div className="modal-actions"><button className="btn secondary" onClick={() => { setModal(false); setEditingTask(false); }}>取消</button><button className="btn primary" disabled={busy || !newTitle.trim()} onClick={() => editingTask ? void saveTask() : void createTask()}>{editingTask ? "保存修改" : "创建任务"}</button></div></div></div>}
  </div>;
}
