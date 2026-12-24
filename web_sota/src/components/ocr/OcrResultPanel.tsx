import {
  BookOpen,
  Check,
  Clock,
  Code2,
  Copy,
  Database,
  Download,
  ExternalLink,
  FileCode,
  FileText,
  Gauge,
  Layers,
  Loader2,
  ShieldCheck,
  Sparkles,
  Zap,
} from "lucide-react";
import type React from "react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { LayoutBlocksView, type OcrBlock } from "./LayoutBlocksView";
import { MarkdownPreview } from "./MarkdownPreview";

interface OcrResultPanelProps {
  text: string;
  onChangeText: (newText: string) => void;
  resultData?: any;
  jobId?: string | null;
  status: "idle" | "processing" | "completed" | "failed";
  onCopyText?: () => void;
  onDownloadTxt?: () => void;
  onDownloadMd?: () => void;
  onSaveToDepot?: () => void;
  savingToDepot?: boolean;
  savedToDepot?: boolean;
}

export const OcrResultPanel: React.FC<OcrResultPanelProps> = ({
  text,
  onChangeText,
  resultData,
  jobId,
  status,
  onCopyText,
  onDownloadTxt,
  onDownloadMd,
  onSaveToDepot,
  savingToDepot = false,
  savedToDepot = false,
}) => {
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<string>("formatted");
  const [copiedKind, setCopiedKind] = useState<string | null>(null);
  const [exportingOffice, setExportingOffice] = useState<"docx" | "xlsx" | null>(null);
  const [onlyLowConf, setOnlyLowConf] = useState(false);
  const [acceptedIdx, setAcceptedIdx] = useState<Record<number, boolean>>({});
  const [draftEdits, setDraftEdits] = useState<Record<number, string>>({});

  // Compute document metrics
  const metrics = useMemo(() => {
    if (!text) return { words: 0, chars: 0, readTimeMinutes: 0 };
    const words = text.trim() ? text.trim().split(/\s+/).length : 0;
    const chars = text.length;
    const readTimeMinutes = Math.max(1, Math.ceil(words / 200));
    return { words, chars, readTimeMinutes };
  }, [text]);

  const backendName = resultData?.backend || resultData?.model || "OCR";
  const confidence = resultData?.confidence;
  const processingTime = resultData?.processing_time;
  const blocks: OcrBlock[] = resultData?.blocks || [];

  // Build proofread items from blocks (with per-block confidence) or fallback to text lines
  const verifyItems = useMemo(() => {
    if (blocks.length > 0) {
      return blocks
        .map((b, idx) => {
          const blockConf = (b as OcrBlock & { confidence?: number }).confidence;
          const rawConf = typeof blockConf === "number" ? blockConf : typeof confidence === "number" ? confidence : 1;
          const normConf = rawConf > 1 ? rawConf / 100 : rawConf;
          return { idx, text: b.text || "", label: b.label || "Block", conf: normConf };
        })
        .filter((item) => item.text.trim().length > 0);
    }
    return text
      .split("\n")
      .map((line, idx) => {
        const rawConf = typeof confidence === "number" ? confidence : 1;
        const normConf = rawConf > 1 ? rawConf / 100 : rawConf;
        // Flag lines containing unusual replacement/OCR noise chars
        const noisy = /[|~^_]{2,}/.test(line) ? Math.min(normConf, 0.55) : normConf;
        return { idx, text: line, label: `Line ${idx + 1}`, conf: noisy };
      })
      .filter((item) => item.text.trim().length > 0);
  }, [blocks, text, confidence]);

  const lowConfCount = useMemo(
    () => verifyItems.filter((item) => item.conf < 0.8 && !acceptedIdx[item.idx]).length,
    [verifyItems, acceptedIdx],
  );

  const visibleVerifyItems = useMemo(
    () => (onlyLowConf ? verifyItems.filter((item) => item.conf < 0.8 && !acceptedIdx[item.idx]) : verifyItems),
    [verifyItems, onlyLowConf, acceptedIdx],
  );

  const handleApplyVerifyFix = (idx: number, original: string) => {
    const replacement = draftEdits[idx];
    if (replacement !== undefined && replacement !== original) {
      onChangeText(text.replace(original, replacement));
    }
    setAcceptedIdx((prev) => ({ ...prev, [idx]: true }));
  };

  const handleCopyKind = (kind: "raw" | "markdown" | "llm" | "json") => {
    let contentToCopy = text;
    if (kind === "llm") {
      contentToCopy = `Below is the OCR text extracted from the document:\n\n\`\`\`markdown\n${text}\n\`\`\``;
    } else if (kind === "json") {
      contentToCopy = JSON.stringify(resultData || { text }, null, 2);
    }

    navigator.clipboard.writeText(contentToCopy);
    setCopiedKind(kind);
    if (onCopyText && kind === "raw") onCopyText();
    setTimeout(() => setCopiedKind(null), 2000);
  };

  const handleDownloadJson = () => {
    const payload = JSON.stringify(resultData || { text }, null, 2);
    const blob = new Blob([payload], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ocr-result-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleDownloadOffice = async (kind: "docx" | "xlsx") => {
    if (!text.trim() || exportingOffice) return;
    setExportingOffice(kind);
    try {
      const res = await fetch(`/api/export/${kind}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, filename: `ocr-result-${Date.now()}` }),
      });
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `ocr-result-${Date.now()}.${kind}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } finally {
      setExportingOffice(null);
    }
  };

  const getConfidenceBadge = (conf: number) => {
    const pct = Math.round(conf * (conf <= 1 ? 100 : 1));
    let color = "bg-emerald-950/60 border-emerald-700/60 text-emerald-300";
    if (pct < 75) color = "bg-amber-950/60 border-amber-700/60 text-amber-300";
    if (pct < 50) color = "bg-red-950/60 border-red-700/60 text-red-300";

    return (
      <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium border ${color}`}>
        <Gauge className="w-3 h-3" />
        {pct}% Confidence
      </span>
    );
  };

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/60 backdrop-blur-md overflow-hidden shadow-xl">
      {/* Top Header & Stat Badges */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-b border-slate-800 bg-slate-950/40">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 text-slate-100 font-semibold text-base mr-2">
            <FileText className="h-5 w-5 text-blue-400" />
            <span>OCR Result</span>
          </div>

          {/* Engine Tag */}
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md text-xs font-mono font-medium bg-blue-950/50 border border-blue-800/60 text-blue-300">
            {backendName.toLowerCase().includes("indra") ? (
              <Zap className="w-3.5 h-3.5 text-amber-400" />
            ) : (
              <Sparkles className="w-3 h-3 text-blue-400" />
            )}
            {backendName}
          </span>

          {/* Confidence Badge */}
          {typeof confidence === "number" && confidence > 0 && getConfidenceBadge(confidence)}

          {/* Latency */}
          {typeof processingTime === "number" && (
            <span className="inline-flex items-center gap-1 text-xs text-slate-400 font-mono">
              <Clock className="w-3 h-3" />
              {processingTime < 1 ? `${Math.round(processingTime * 1000)}ms` : `${processingTime.toFixed(2)}s`}
            </span>
          )}

          {/* Reading Time & Words */}
          {metrics.words > 0 && (
            <span className="inline-flex items-center gap-1 text-xs text-slate-400 font-sans hidden sm:inline-flex">
              <BookOpen className="w-3 h-3" />
              {metrics.words.toLocaleString()} words ({metrics.chars.toLocaleString()} chars)
            </span>
          )}
        </div>

        {/* Action Toolbar */}
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Copy Plain Text / Markdown */}
          <button
            onClick={() => handleCopyKind("raw")}
            disabled={!text}
            data-testid="export-copy"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-800 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-40 transition-colors shadow-sm"
            title="Copy document text"
          >
            {copiedKind === "raw" ? (
              <Check className="w-3.5 h-3.5 text-emerald-400" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            <span>{copiedKind === "raw" ? "Copied!" : "Copy"}</span>
          </button>

          {/* Copy Prompt for LLM */}
          <button
            onClick={() => handleCopyKind("llm")}
            disabled={!text}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-purple-800/80 bg-purple-950/40 text-xs text-purple-300 hover:bg-purple-900/50 disabled:opacity-40 transition-colors shadow-sm hidden md:inline-flex"
            title="Copy as Markdown Prompt block for LLM"
          >
            {copiedKind === "llm" ? (
              <Check className="w-3.5 h-3.5 text-purple-300" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
            <span>For LLM</span>
          </button>

          {/* Download TXT */}
          <button
            onClick={onDownloadTxt}
            disabled={!text}
            data-testid="export-txt"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-800 text-xs text-slate-300 hover:bg-slate-700 disabled:opacity-40 transition-colors shadow-sm"
          >
            <Download className="w-3.5 h-3.5" />
            .txt
          </button>

          {/* Download MD */}
          <button
            type="button"
            onClick={onDownloadMd}
            disabled={!text}
            data-testid="export-md"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-800 text-xs text-slate-300 hover:bg-slate-700 disabled:opacity-40 transition-colors shadow-sm"
          >
            <Download className="w-3.5 h-3.5" />
            .md
          </button>

          {/* Download DOCX */}
          <button
            type="button"
            onClick={() => void handleDownloadOffice("docx")}
            disabled={!text || exportingOffice !== null}
            data-testid="export-docx"
            title="Export formatted Word document (.docx)"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-blue-800/70 bg-blue-950/40 text-xs text-blue-200 hover:bg-blue-900/50 disabled:opacity-40 transition-colors shadow-sm"
          >
            {exportingOffice === "docx" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            .docx
          </button>

          {/* Download XLSX */}
          <button
            type="button"
            onClick={() => void handleDownloadOffice("xlsx")}
            disabled={!text || exportingOffice !== null}
            data-testid="export-xlsx"
            title="Export tables/lines to Excel (.xlsx)"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-emerald-800/70 bg-emerald-950/40 text-xs text-emerald-200 hover:bg-emerald-900/50 disabled:opacity-40 transition-colors shadow-sm"
          >
            {exportingOffice === "xlsx" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            .xlsx
          </button>

          {/* Download JSON */}
          {resultData && (
            <button
              onClick={handleDownloadJson}
              disabled={!text}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-800 text-xs text-slate-300 hover:bg-slate-700 disabled:opacity-40 transition-colors shadow-sm hidden sm:inline-flex"
            >
              <Code2 className="w-3.5 h-3.5" />
              .json
            </button>
          )}

          {/* Save to Corpus Depot */}
          {onSaveToDepot && (
            <button
              type="button"
              onClick={onSaveToDepot}
              disabled={!text || savingToDepot}
              data-testid="save-to-depot-btn"
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border text-xs transition-colors shadow-sm disabled:opacity-40 ${
                savedToDepot
                  ? "border-emerald-700/80 bg-emerald-950/50 text-emerald-300"
                  : "border-teal-700/80 bg-teal-950/40 text-teal-200 hover:bg-teal-900/50"
              }`}
              title="Save extracted text into the searchable Corpus Depot"
            >
              {savingToDepot ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : savedToDepot ? (
                <Check className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <Database className="w-3.5 h-3.5" />
              )}
              <span>{savedToDepot ? "Saved" : "Save to Depot"}</span>
            </button>
          )}

          {/* Full Editor */}
          {jobId && (
            <button
              onClick={() => navigate(`/editor?job_id=${jobId}`)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-blue-700/80 bg-blue-900/40 text-xs text-blue-200 hover:bg-blue-800/60 transition-colors shadow-sm ml-1"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Full Editor
            </button>
          )}
        </div>
      </div>

      {/* Tabs Bar & Content Area */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
        <div className="px-4 pt-3 pb-1 border-b border-slate-800/80 bg-slate-950/20">
          <TabsList className="bg-slate-950 border border-slate-800/80 p-0.5 rounded-lg">
            <TabsTrigger
              value="formatted"
              className="flex items-center gap-1.5 text-xs data-[state=active]:bg-slate-800 data-[state=active]:text-white data-[state=active]:shadow-sm px-3 py-1.5"
            >
              <FileText className="w-3.5 h-3.5 text-blue-400" />
              <span>Formatted Document</span>
            </TabsTrigger>
            <TabsTrigger
              value="raw"
              className="flex items-center gap-1.5 text-xs data-[state=active]:bg-slate-800 data-[state=active]:text-white data-[state=active]:shadow-sm px-3 py-1.5"
            >
              <FileCode className="w-3.5 h-3.5 text-emerald-400" />
              <span>Raw / Editor</span>
            </TabsTrigger>
            {blocks && blocks.length > 0 && (
              <TabsTrigger
                value="blocks"
                className="flex items-center gap-1.5 text-xs data-[state=active]:bg-slate-800 data-[state=active]:text-white data-[state=active]:shadow-sm px-3 py-1.5"
              >
                <Layers className="w-3.5 h-3.5 text-amber-400" />
                <span>Layout Blocks ({blocks.length})</span>
              </TabsTrigger>
            )}
            <TabsTrigger
              value="verify"
              data-testid="tab-verify"
              className="flex items-center gap-1.5 text-xs data-[state=active]:bg-slate-800 data-[state=active]:text-white data-[state=active]:shadow-sm px-3 py-1.5"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-cyan-400" />
              <span>Verify{lowConfCount > 0 ? ` (${lowConfCount})` : ""}</span>
            </TabsTrigger>
            <TabsTrigger
              value="json"
              className="flex items-center gap-1.5 text-xs data-[state=active]:bg-slate-800 data-[state=active]:text-white data-[state=active]:shadow-sm px-3 py-1.5 hidden sm:flex"
            >
              <Code2 className="w-3.5 h-3.5 text-purple-400" />
              <span>JSON Tree</span>
            </TabsTrigger>
          </TabsList>
        </div>

        {/* Tab 1: Formatted Document */}
        <TabsContent value="formatted" className="p-4 focus:outline-none">
          <div className="min-h-[220px] max-h-[550px] overflow-y-auto p-4 rounded-lg bg-slate-950/50 border border-slate-800/60">
            <MarkdownPreview content={text} />
          </div>
        </TabsContent>

        {/* Tab 2: Raw / Editor */}
        <TabsContent value="raw" className="p-4 focus:outline-none">
          <textarea
            data-testid="ocr-result"
            className="w-full min-h-[220px] max-h-[550px] rounded-lg border border-slate-800 bg-slate-950 p-4 text-slate-100 font-mono text-xs sm:text-sm resize-y focus:outline-none focus:ring-2 focus:ring-blue-600 transition-all leading-relaxed"
            value={text}
            onChange={(e) => onChangeText(e.target.value)}
            placeholder={
              status === "completed" && !text
                ? "OCR completed but no text was extracted."
                : "Scan or upload a document, then click Quick Scan & OCR. Result appears here."
            }
          />
        </TabsContent>

        {/* Tab 3: Layout Blocks */}
        {blocks && blocks.length > 0 && (
          <TabsContent value="blocks" className="p-4 focus:outline-none">
            <div className="min-h-[220px] max-h-[550px] overflow-y-auto p-2">
              <LayoutBlocksView blocks={blocks} />
            </div>
          </TabsContent>
        )}

        {/* Tab 4: Verify / Proofread */}
        <TabsContent value="verify" className="p-4 focus:outline-none space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-slate-300">
              {lowConfCount > 0
                ? `${lowConfCount} span(s) below 80% confidence -- edit inline and click Accept.`
                : "All extracted spans passed confidence check (or accepted)."}
            </span>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-300">
              <input
                type="checkbox"
                checked={onlyLowConf}
                onChange={(e) => setOnlyLowConf(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-700 bg-slate-950 text-cyan-500"
              />
              <span>Show low-confidence only (&lt;80%)</span>
            </label>
          </div>

          <div className="max-h-[480px] space-y-2 overflow-y-auto pr-1">
            {visibleVerifyItems.length === 0 ? (
              <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-6 text-center text-xs text-slate-400">
                No items to review.
              </div>
            ) : (
              visibleVerifyItems.map((item) => {
                const pct = Math.round(item.conf * 100);
                const isAccepted = Boolean(acceptedIdx[item.idx]);
                const badgeCls = isAccepted
                  ? "border-emerald-700/60 bg-emerald-950/50 text-emerald-300"
                  : pct < 60
                    ? "border-red-700/70 bg-red-950/50 text-red-300"
                    : pct < 80
                      ? "border-amber-700/70 bg-amber-950/50 text-amber-300"
                      : "border-slate-700 bg-slate-900 text-slate-300";

                return (
                  <div
                    key={item.idx}
                    className={`rounded-lg border p-2.5 space-y-2 ${
                      isAccepted
                        ? "border-emerald-900/50 bg-emerald-950/10"
                        : pct < 80
                          ? "border-amber-800/60 bg-amber-950/15"
                          : "border-slate-800 bg-slate-950/50"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-mono text-slate-400">{item.label}</span>
                      <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${badgeCls}`}>
                        {isAccepted ? "Verified" : `${pct}% conf`}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={draftEdits[item.idx] ?? item.text}
                        onChange={(e) => setDraftEdits((prev) => ({ ...prev, [item.idx]: e.target.value }))}
                        className="flex-1 rounded-md border border-slate-800 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => handleApplyVerifyFix(item.idx, item.text)}
                        className="inline-flex items-center gap-1 rounded-md border border-emerald-700/70 bg-emerald-950/40 px-2.5 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-900/50"
                      >
                        <Check className="h-3.5 w-3.5" />
                        Accept
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </TabsContent>

        {/* Tab 5: JSON Tree */}
        <TabsContent value="json" className="p-4 focus:outline-none">
          <pre className="min-h-[220px] max-h-[550px] overflow-auto p-4 rounded-lg bg-slate-950 border border-slate-800 font-mono text-xs text-slate-300">
            {JSON.stringify(resultData || { text }, null, 2)}
          </pre>
        </TabsContent>
      </Tabs>
    </div>
  );
};
