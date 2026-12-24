import {
  Activity,
  BookOpen,
  ClipboardPaste,
  Cloud,
  Columns2,
  Cpu,
  Database,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FileStack,
  FileText,
  GitCompareArrows,
  Loader2,
  Printer,
  RefreshCw,
  Rows3,
  Scan,
  ScanLine,
  Server,
  Sparkles,
  Trash2,
  Upload,
  Zap,
} from "lucide-react";

export interface ScannerInfo {
  device_id: string;
  name: string;
  type: string;
}

export interface BackendInfo {
  name: string;
  available: boolean;
}

export interface HealthInfo {
  status: string;
  server: string;
  version: string;
  uptime_seconds: number;
  tool_count: number;
}

interface DashboardHeroProps {
  health: HealthInfo | null;
  backends: BackendInfo[];
  scanners: ScannerInfo[];
  selectedScanner: string;
  onSelectScanner: (id: string) => void;
  selectedBackend: string;
  effectiveBackend: string;
  onSelectBackend: (id: string) => void;
  ocrMode: "markdown" | "text";
  onChangeOcrMode: (mode: "markdown" | "text") => void;
  mathMode: boolean;
  onChangeMathMode: (enabled: boolean) => void;
  preservePhotocopyScan: boolean;
  onChangePreservePhotocopy: (enabled: boolean) => void;
  autoRunOnDrop: boolean;
  onChangeAutoRunOnDrop: (enabled: boolean) => void;
  splitView: boolean;
  onToggleSplitView: () => void;
  hasActiveImage: boolean;
  hasDroppedFile: boolean;
  hasWorkspaceContent: boolean;
  refreshing: boolean;
  scanning: boolean;
  ocrJobId: string | null;
  ocrStatus: string;
  watcherActive: boolean;
  watcherScans: number;
  onUploadClick: () => void;
  onPasteClick: () => void;
  onRefreshClick: () => void;
  onClearWorkspace: () => void;
  onQuickScanOcr: () => void;
  onQuickScanRaw: () => void;
  onPhotocopy: () => void;
  onToggleWatcher: () => void;
  onNavigate: (path: string) => void;
}

const QUICK_ENGINES = [
  { id: "indra-ocr", label: "Indra OCR", desc: "1M CPU ONNX (v1.1)", icon: Zap },
  { id: "auto", label: "Auto", desc: "Best available engine", icon: Sparkles },
  { id: "tesseract", label: "Tesseract", desc: "CPU standard", icon: FileText },
  { id: "mistral-ocr", label: "Mistral VL", desc: "Cloud / Layout", icon: Cpu },
  { id: "deepseek-api", label: "DeepSeek API", desc: "Cloud page OCR", icon: Cloud },
];

export function DashboardHero({
  health,
  backends,
  scanners,
  selectedScanner,
  onSelectScanner,
  selectedBackend,
  effectiveBackend,
  onSelectBackend,
  ocrMode,
  onChangeOcrMode,
  mathMode,
  onChangeMathMode,
  preservePhotocopyScan,
  onChangePreservePhotocopy,
  autoRunOnDrop,
  onChangeAutoRunOnDrop,
  splitView,
  onToggleSplitView,
  hasActiveImage,
  hasDroppedFile,
  hasWorkspaceContent,
  refreshing,
  scanning,
  ocrJobId,
  ocrStatus,
  watcherActive,
  watcherScans,
  onUploadClick,
  onPasteClick,
  onRefreshClick,
  onClearWorkspace,
  onQuickScanOcr,
  onQuickScanRaw,
  onPhotocopy,
  onToggleWatcher,
  onNavigate,
}: DashboardHeroProps) {
  const availableCount = backends.filter((b) => b.available).length;
  const backendOk = availableCount > 0;
  const hasScanner = scanners.length > 0;

  return (
    <section
      data-testid="dashboard-hero"
      className="relative overflow-hidden rounded-2xl border border-slate-800/90 bg-gradient-to-br from-slate-950 via-slate-900/95 to-blue-950/40 p-6 shadow-2xl"
    >
      {/* Subtle decorative radial glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-blue-600/15 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-24 left-1/3 h-64 w-64 rounded-full bg-emerald-500/10 blur-3xl"
      />

      <div className="relative space-y-5">
        {/* Top Hero Row: Identity + Live Telemetry Pills */}
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span
                data-testid="kpi-jobs"
                className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold ${
                  backendOk
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                    : "border-red-500/30 bg-red-500/10 text-red-300"
                }`}
              >
                <span
                  data-testid="backend-dot"
                  className={`relative flex h-2 w-2 rounded-full ${backendOk ? "bg-emerald-400" : "bg-red-400"}`}
                >
                  <span
                    className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-75 ${
                      backendOk ? "bg-emerald-400" : "bg-red-400"
                    }`}
                  />
                </span>
                {backendOk ? "Engines Ready" : "No Engine Online"}
              </span>

              <span
                data-testid="kpi-server"
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-800 bg-slate-900/80 px-3 py-1 text-xs font-medium text-slate-300"
              >
                <Server className="h-3.5 w-3.5 text-blue-400" />
                {health?.server || "ocr-mcp"} {health?.version ? `v${health.version}` : ""}
              </span>

              <span
                data-testid="kpi-tools"
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-800 bg-slate-900/80 px-3 py-1 text-xs font-medium text-slate-300"
              >
                <Cpu className="h-3.5 w-3.5 text-purple-400" />
                {health?.tool_count ?? "-"} MCP tools
              </span>

              <button
                type="button"
                data-testid="kpi-backends"
                onClick={() => onNavigate("/status")}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-800 bg-slate-900/80 px-3 py-1 text-xs font-medium text-slate-300 transition-colors hover:border-slate-700 hover:text-white"
              >
                <Activity className="h-3.5 w-3.5 text-emerald-400" />
                {availableCount}/{backends.length} backends
              </button>

              <button
                type="button"
                onClick={onRefreshClick}
                disabled={refreshing}
                data-testid="hero-refresh-btn"
                title="Refresh scanners, backends, and server status"
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-800 bg-slate-900/80 px-2.5 py-1 text-xs font-medium text-slate-300 transition-colors hover:border-slate-700 hover:text-white disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 text-blue-400 ${refreshing ? "animate-spin" : ""}`} />
                <span>Refresh</span>
              </button>
            </div>

            <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">OCR-MCP Document Studio</h1>
            <p className="max-w-2xl text-sm text-slate-300">
              Extract text, Markdown, tables, and formulas from scans, images, and PDFs using local ONNX/VLM or cloud
              engines -- or launch hardware WIA scanning, form extraction, and book assembly in one click.
            </p>
          </div>

          {/* Active State Summary Box */}
          <div className="flex shrink-0 flex-wrap items-center gap-3 rounded-xl border border-slate-800/80 bg-slate-950/70 px-4 py-3 text-xs backdrop-blur-sm">
            <div>
              <div className="text-slate-400">Active Engine</div>
              <div className="font-mono text-sm font-semibold text-blue-300">{effectiveBackend}</div>
            </div>
            <div className="h-7 w-px bg-slate-800" />
            <div>
              <div className="text-slate-400">Scanner</div>
              <div className="font-semibold text-slate-200">{hasScanner ? `${scanners.length} ready` : "None"}</div>
            </div>
            <div className="h-7 w-px bg-slate-800" />
            <div>
              <div className="text-slate-400">Job</div>
              <div className="font-semibold text-slate-200">{ocrJobId ? ocrStatus : "Idle"}</div>
            </div>
          </div>
        </div>

        {/* Hero Action Buttons Grid */}
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-11">
          <button
            type="button"
            onClick={onQuickScanOcr}
            disabled={scanning}
            data-testid="quick-scan-ocr"
            title="Shortcut: Ctrl+Enter"
            className="col-span-2 inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-3 text-sm font-semibold text-white shadow-lg shadow-blue-600/20 transition-all hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {scanning ? <Loader2 className="h-4 w-4 animate-spin" /> : <ScanLine className="h-4 w-4" />}
            {scanning ? "Processing..." : hasDroppedFile ? "Run OCR on File" : "Quick Scan & OCR"}
          </button>

          <button
            type="button"
            onClick={onUploadClick}
            data-testid="hero-upload-btn"
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-indigo-500/40 bg-indigo-600/20 px-3 py-3 text-xs font-semibold text-indigo-200 transition-all hover:border-indigo-400/60 hover:bg-indigo-600/30 hover:text-white"
          >
            <Upload className="h-4 w-4 shrink-0" />
            <span>Upload</span>
          </button>

          <button
            type="button"
            onClick={onPasteClick}
            data-testid="hero-paste-btn"
            title="Paste screenshot or image from clipboard (Ctrl+V)"
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-cyan-500/35 bg-cyan-600/15 px-3 py-3 text-xs font-semibold text-cyan-200 transition-all hover:border-cyan-400/60 hover:bg-cyan-600/25 hover:text-white"
          >
            <ClipboardPaste className="h-4 w-4 shrink-0" />
            <span>Paste</span>
          </button>

          <button
            type="button"
            onClick={onQuickScanRaw}
            disabled={scanning || !hasScanner}
            data-testid="quick-scan-raw"
            title="Perform raw scan and open in Raw Scan Viewer"
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-500/35 bg-emerald-600/15 px-3 py-3 text-xs font-semibold text-emerald-200 transition-all hover:border-emerald-400/60 hover:bg-emerald-600/25 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Scan className="h-4 w-4 shrink-0" />
            <span>Raw Scan</span>
          </button>

          <button
            type="button"
            onClick={onPhotocopy}
            disabled={scanning || !hasScanner}
            data-testid="photocopy-btn"
            title="Photocopy: Scan page via WIA and print immediately"
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-amber-500/35 bg-amber-600/15 px-3 py-3 text-xs font-semibold text-amber-200 transition-all hover:border-amber-400/60 hover:bg-amber-600/25 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Printer className="h-4 w-4 shrink-0" />
            <span>Photocopy</span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate("/forms")}
            data-testid="hero-forms-btn"
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-700/80 bg-slate-900/80 px-3 py-3 text-xs font-semibold text-slate-200 transition-all hover:border-purple-500/50 hover:bg-purple-500/10 hover:text-white"
          >
            <FileSpreadsheet className="h-4 w-4 shrink-0 text-purple-400" />
            <span>Forms</span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate("/book-pipeline")}
            data-testid="hero-books-btn"
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-700/80 bg-slate-900/80 px-3 py-3 text-xs font-semibold text-slate-200 transition-all hover:border-sky-500/50 hover:bg-sky-500/10 hover:text-white"
          >
            <BookOpen className="h-4 w-4 shrink-0 text-sky-400" />
            <span>Books</span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate("/depot")}
            data-testid="hero-depot-btn"
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-700/80 bg-slate-900/80 px-3 py-3 text-xs font-semibold text-slate-200 transition-all hover:border-teal-500/50 hover:bg-teal-500/10 hover:text-white"
          >
            <Database className="h-4 w-4 shrink-0 text-teal-400" />
            <span>Depot</span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate("/diff")}
            data-testid="hero-diff-btn"
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-700/80 bg-slate-900/80 px-3 py-3 text-xs font-semibold text-slate-200 transition-all hover:border-rose-500/50 hover:bg-rose-500/10 hover:text-white"
          >
            <GitCompareArrows className="h-4 w-4 shrink-0 text-rose-400" />
            <span>Compare</span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate("/pdf-studio")}
            data-testid="hero-pdf-studio-btn"
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-700/80 bg-slate-900/80 px-3 py-3 text-xs font-semibold text-slate-200 transition-all hover:border-orange-500/50 hover:bg-orange-500/10 hover:text-white"
          >
            <FileStack className="h-4 w-4 shrink-0 text-orange-400" />
            <span>PDF Studio</span>
          </button>
        </div>

        {/* Engine Pills + Hardware/Mode Controls */}
        <div className="space-y-3 rounded-xl border border-slate-800/80 bg-slate-950/65 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800/80">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">Quick Engine:</span>
              <div className="flex flex-wrap items-center gap-1.5">
                {QUICK_ENGINES.map((engine) => {
                  const isSelected = selectedBackend === engine.id;
                  const isAvail = engine.id === "auto" || backends.some((b) => b.name === engine.id && b.available);
                  const Icon = engine.icon;

                  return (
                    <button
                      type="button"
                      key={engine.id}
                      onClick={() => onSelectBackend(engine.id)}
                      className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-all ${
                        isSelected
                          ? "border-blue-500 bg-blue-600 text-white shadow-md ring-1 ring-blue-400/40"
                          : "border-slate-800 bg-slate-900/80 text-slate-300 hover:border-slate-700 hover:text-white"
                      }`}
                      title={`${engine.label}: ${engine.desc} ${isAvail ? "(Ready)" : "(Not installed)"}`}
                    >
                      <Icon className={`h-3.5 w-3.5 ${isSelected ? "text-white" : "text-slate-400"}`} />
                      <span>{engine.label}</span>
                      <span className={`h-1.5 w-1.5 rounded-full ${isAvail ? "bg-emerald-400" : "bg-amber-500"}`} />
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => onChangeOcrMode("markdown")}
                  className={`rounded-md px-2.5 py-1 font-medium transition-all ${
                    ocrMode === "markdown" ? "bg-slate-800 text-white shadow-sm" : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Markdown
                </button>
                <button
                  type="button"
                  onClick={() => onChangeOcrMode("text")}
                  className={`rounded-md px-2.5 py-1 font-medium transition-all ${
                    ocrMode === "text" ? "bg-slate-800 text-white shadow-sm" : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Plain Text
                </button>
              </div>

              <label
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-all ${
                  mathMode
                    ? "border-amber-700/60 bg-amber-950/40 text-amber-300"
                    : "border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700"
                }`}
                title="Enable math formula recognition ($...$ / LaTeX)"
              >
                <input
                  type="checkbox"
                  checked={mathMode}
                  onChange={(e) => onChangeMathMode(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-700 bg-slate-950 text-amber-500 focus:ring-amber-500"
                />
                <span>Math ($)</span>
              </label>

              <label
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-all ${
                  autoRunOnDrop
                    ? "border-emerald-700/60 bg-emerald-950/40 text-emerald-300"
                    : "border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700"
                }`}
                title="Automatically run OCR when you drop or paste a file"
              >
                <input
                  type="checkbox"
                  checked={autoRunOnDrop}
                  onChange={(e) => onChangeAutoRunOnDrop(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-700 bg-slate-950 text-emerald-500 focus:ring-emerald-500"
                />
                <span>Auto-OCR</span>
              </label>

              {hasActiveImage && (
                <button
                  type="button"
                  onClick={onToggleSplitView}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1 text-xs text-slate-300 transition-all hover:text-white"
                  title="Toggle Split-Screen vs Stacked Layout"
                >
                  {splitView ? (
                    <Rows3 className="h-3.5 w-3.5 text-blue-400" />
                  ) : (
                    <Columns2 className="h-3.5 w-3.5 text-blue-400" />
                  )}
                  <span>{splitView ? "Stacked" : "Split View"}</span>
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[180px] flex-1">
              <label className="mb-1 block text-xs font-medium text-slate-300">Hardware Scanner</label>
              <select
                value={selectedScanner}
                onChange={(e) => onSelectScanner(e.target.value)}
                className="w-full rounded-md border-0 bg-slate-900 py-2 pl-3 pr-8 text-xs text-slate-100 ring-1 ring-inset ring-slate-800 focus:ring-2 focus:ring-blue-600"
                title="Select scanner"
                data-testid="scanner-select"
              >
                {scanners.length === 0 && <option value="">No scanner detected</option>}
                {scanners.map((s) => (
                  <option key={s.device_id} value={s.device_id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-[180px] flex-1">
              <label className="mb-1 block text-xs font-medium text-slate-300">Backend Engine</label>
              <select
                value={selectedBackend}
                onChange={(e) => onSelectBackend(e.target.value)}
                className="w-full rounded-md border-0 bg-slate-900 py-2 pl-3 pr-8 text-xs text-slate-100 ring-1 ring-inset ring-slate-800 focus:ring-2 focus:ring-purple-600"
                title="Select OCR backend"
                data-testid="backend-select"
              >
                <option value="auto">Auto (best available)</option>
                {backends.map((b) => (
                  <option key={b.name} value={b.name}>
                    {b.name}
                    {b.available ? "" : " (offline)"}
                  </option>
                ))}
              </select>
            </div>

            <label
              className="inline-flex cursor-pointer select-none items-center gap-1.5 rounded-md border border-slate-800 bg-slate-900/70 px-3 py-2 text-xs font-medium text-slate-300"
              title="Save photocopy image in Depot scans directory"
            >
              <input
                type="checkbox"
                checked={preservePhotocopyScan}
                onChange={(e) => onChangePreservePhotocopy(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-700 bg-slate-950 text-amber-500 focus:ring-amber-500"
              />
              <span>Keep Photocopy</span>
            </label>

            <button
              type="button"
              onClick={onToggleWatcher}
              disabled={!hasScanner}
              data-testid="auto-scan-toggle"
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                watcherActive
                  ? "border-emerald-600 bg-emerald-600/20 text-emerald-300 hover:bg-emerald-600/30"
                  : "border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700"
              } disabled:cursor-not-allowed disabled:opacity-40`}
              title={watcherActive ? `Auto-scan active (${watcherScans} triggered)` : "Auto-scan: watch for documents"}
            >
              {watcherActive ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
              {watcherActive ? `Watching (${watcherScans})` : "Auto-Scan"}
            </button>

            {hasWorkspaceContent && (
              <button
                type="button"
                onClick={onClearWorkspace}
                data-testid="clear-workspace-btn"
                title="Clear loaded document and OCR output (Esc)"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-300 transition-colors hover:border-red-700/70 hover:bg-red-950/30 hover:text-red-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Clear</span>
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-slate-400">
            <span>Tip: Press Ctrl+V anywhere to paste a screenshot, Ctrl+Enter to run OCR, Esc to clear alerts.</span>
          </div>
        </div>
      </div>
    </section>
  );
}
