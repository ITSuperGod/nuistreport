export type BrowserState = { url: string; title: string; loading: boolean; canGoBack: boolean; canGoForward: boolean; error: string };
export type UpdateState = {
  status: "idle" | "checking" | "up_to_date" | "available" | "downloading" | "ready" | "error" | string;
  currentVersion: string; baseVersion: string; latestVersion: string; hasUpdate: boolean; restartRequired: boolean;
  notes: string; publishedAt: string; lastCheckedAt: string; feedUrl: string; repoUrl: string; error: string;
  changedFiles: { path: string; size: number }[]; changedCount: number; changedBytes: number; totalFiles: number;
  progress: number; downloadedFiles: number; downloadedBytes: number;
  hotUpdated: boolean; hotRoot: string; runtimeMain: string; autoCheck: boolean;
};
declare global { interface Window { reportApi: { invoke<T>(action: string, payload: unknown): Promise<T>; selectFiles(): Promise<string[]>; onBrowserState(callback: (state: BrowserState) => void): void; offBrowserState(): void; onUpdateState(callback: (state: UpdateState) => void): void; offUpdateState(): void } } }

function bridge() { if (!window.reportApi) throw new Error("桌面桥接未加载，请关闭旧程序并重新打开最新版"); return window.reportApi; }
export async function selectFiles(): Promise<string[]> { return bridge().selectFiles(); }

export type Settings = { provider: string; base_url: string; model: string; temperature: number; api_key: string; has_api_key?: boolean; output_dir: string; output_dir_custom?: boolean; default_output_dir?: string; update_feed?: string; update_auto_check?: boolean };
export type Task = {
  id: string; title: string; course: string; status: string; created_at: string; updated_at: string; files: string[];
  report?: string; output_path?: string; materials?: { name: string; size: number }[];
  step?: string; outline?: string; instructions?: string; final_report?: string; workflow_id?: string; workflow_name?: string;
  template_name?: string; template_used?: string; batch_id?: string; batch_name?: string;
};
export type WorkflowExample = { id: string; title: string; content: string };
export type Workflow = { id: string; name: string; description?: string; outline: string; rules: string; examples?: WorkflowExample[]; created_at: string; updated_at: string; imported_from?: string };
export type BatchItem = {
  index: number; id: string; source_path: string; template_name: string; title: string;
  status: "pending" | "running" | "done" | "error" | "canceled" | string;
  stage: string; task_id: string; output_path: string; template_used?: string; error: string; task_removed?: boolean;
};
export type Batch = {
  id: string; name: string; course: string; workflow_id?: string; workflow_name?: string;
  created_at: string; updated_at: string; finished_at?: string;
  status: "queued" | "running" | "done" | "partial" | "error" | string;
  output_dir: string; material_paths: string[]; items: BatchItem[];
  total: number; done: number; failed: number; error?: string;
};
export type StorageTask = {
  id: string; title: string; status: string; created_at: string; updated_at: string; batch_id?: string;
  local_bytes: number; material_bytes: number; material_count: number; output_bytes: number;
  other_bytes: number; external_output_bytes: number; exported_path?: string; size: number;
};
export type StorageSummary = {
  tasks: StorageTask[]; task_count: number; tasks_bytes: number; local_tasks_bytes: number;
  exported_total_bytes: number; workflows_bytes: number; batches_bytes: number; total_bytes: number;
  output_dir: string; output_dir_custom: boolean; data_root: string;
};

export async function call<T>(action: string, payload: unknown = {}): Promise<T> {
  return bridge().invoke<T>(action, payload);
}
