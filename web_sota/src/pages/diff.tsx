import {
  ArrowLeftRight,
  Check,
  Columns2,
  Copy,
  Download,
  FileDiff,
  GitCompareArrows,
  Loader2,
  Rows3,
  Upload,
  XCircle,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

interface CorpusEntry {
  id: string;
  title?: string;
  source_path?: string;
  ocr_text?: string;
}

interface DiffHunk {
  tag: "equal" | "replace" | "delete" | "insert";
  left_start: number;
  left_end: number;
  right_start: number;
  right_end: number;
  left_lines: string[];
  right_lines: string[];
}

interface DiffResult {
  left_label: string;
  right_label: string;
  similarity_percent: number;
  summary: {
    equal_lines: number;
    added_lines: number;
    removed_lines: number;
    changed_lines: number;
  };
  hunks: DiffHunk[];
  unified_diff: string;
}

export function DocumentDiff() {
  const [corpus, setCorpus] = useState<CorpusEntry[]>([]);
  const [leftLabel, setLeftLabel] = useState("Original");
  const [rightLabel, setRightLabel] = useState("Revised");
  const [leftText, setLeftText] = useState("");
  const [rightText, setRightText] = useState("");
  const [loadingSide, setLoadingSide] = useState<"left" | "right" | null>(null);
  const [comparing, setComparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<DiffResult | null>(null);
  const [viewMode, setViewMode] = useState<"side-by-side" | "unified">("side-by-side");
  const [copied, setCopied] = useState(false);

  const leftFileRef = useRef<HTMLInputElement>(null);
  const rightFileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetch("/api/corpus?limit=50")
      .then((r) => (r.ok ? r.json() : { documents: [] }))
      .then((data) => setCorpus(data.documents || data.items || []))
      .catch(() => {});
  }, []);

  const uploadAndOcrSide = async (side: "left" | "right", file: File) => {
    setError(null);
    setLoadingSide(side);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("ocr_mode", "text");
      fd.append("backend", "auto");
      const up = await fetch("/api/upload", { method: "POST", body: fd });
      if (!up.ok) {
        const errData = await up.json().catch(() => ({}));
        throw new Error(errData.detail || `Upload failed (${up.status})`);
      }
      const { job_id } = await up.json();
      if (!job_id) throw new Error("No job_id returned");

      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 1200));
        const jr = await fetch(`/api/job/${job_id}`);
        if (!jr.ok) throw new Error("Failed polling OCR job");
        const jd = await jr.json();
        if (jd.status === "completed") {
          const text = jd.result?.text || jd.result?.markdown || "";
          if (side === "left") {
            setLeftText(text);
            setLeftLabel(file.name);
          } else {
            setRightText(text);
            setRightLabel(file.name);
          }
          setLoadingSide(null);
          return;
        }
        if (jd.status === "failed") {
          throw new Error(jd.error || "OCR failed");
        }
      }
      throw new Error("OCR timed out");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "OCR upload failed");
      setLoadingSide(null);
    }
  };

  const handleLoadCorpus = async (side: "left" | "right", corpusId: string) => {
    if (!corpusId) return;
    setError(null);
    try {
      const res = await fetch(`/api/corpus/${encodeURIComponent(corpusId)}`);
      if (!res.ok) throw new Error("Failed to load corpus document");
      const doc = await res.json();
      const entry = doc.document || doc;
      const text = entry.ocr_text || entry.text || "";
      const label = entry.title || entry.source_path || corpusId;
      if (side === "left") {
        setLeftText(text);
        setLeftLabel(label);
      } else {
        setRightText(text);
        setRightLabel(label);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to load document");
    }
  };

  const handleCompare = async () => {
    if (!leftText.trim() && !rightText.trim()) {
      setError("Provide text or upload/select documents on both sides first.");
      return;
    }
    setError(null);
    setComparing(true);
    try {
      const res = await fetch("/api/diff", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          left_text: leftText,
          right_text: rightText,
          left_label: leftLabel,
          right_label: rightLabel,
        }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || `Compare failed (${res.status})`);
      }
      const data = await res.json();
      setResult(data);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Compare failed");
    } finally {
      setComparing(false);
    }
  };

  const handleSwap = () => {
    setLeftText(rightText);
    setRightText(leftText);
    setLeftLabel(rightLabel);
    setRightLabel(leftLabel);
    setResult(null);
  };

  const handleCopyDiff = async () => {
    if (!result?.unified_diff) return;
    await navigator.clipboard.writeText(result.unified_diff);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownloadDiff = () => {
    if (!result?.unified_diff) return;
    const blob = new Blob([result.unified_diff], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `document-diff-${Date.now()}.diff`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div data-testid="diff-page" className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-white">
            <GitCompareArrows className="h-6 w-6 text-blue-400" />
            Document Compare
          </h1>
          <p className="mt-1 text-sm text-slate-300">
            Compare two versions of a contract, scan, or Corpus Depot document side-by-side with line-level diffs.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleSwap}
            data-testid="diff-swap-btn"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
            Swap
          </button>
          <button
            type="button"
            onClick={handleCompare}
            disabled={comparing || loadingSide !== null}
            data-testid="diff-compare-btn"
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-md hover:bg-blue-500 disabled:opacity-50"
          >
            {comparing ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileDiff className="h-4 w-4" />}
            {comparing ? "Comparing..." : "Compare Documents"}
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-red-800 bg-red-950/30 p-3 text-sm text-red-200">
          <XCircle className="h-4 w-4 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      {/* Dual Input Panes */}
      <div className="grid gap-4 lg:grid-cols-2">
        {(
          [
            {
              side: "left" as const,
              title: "Original Document",
              label: leftLabel,
              setLabel: setLeftLabel,
              text: leftText,
              setText: setLeftText,
              ref: leftFileRef,
            },
            {
              side: "right" as const,
              title: "Revised Document",
              label: rightLabel,
              setLabel: setRightLabel,
              text: rightText,
              setText: setRightText,
              ref: rightFileRef,
            },
          ] as const
        ).map((pane) => (
          <Card key={pane.side} className="border-slate-800 bg-slate-950/60">
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
              <CardTitle className="text-sm font-semibold text-slate-100">{pane.title}</CardTitle>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  onChange={(e) => void handleLoadCorpus(pane.side, e.target.value)}
                  defaultValue=""
                  className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-200"
                  title="Load from Corpus Depot"
                >
                  <option value="">Load from Depot...</option>
                  {corpus.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title || c.source_path || c.id}
                    </option>
                  ))}
                </select>
                <input
                  ref={pane.ref}
                  type="file"
                  accept="image/*,.pdf"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void uploadAndOcrSide(pane.side, f);
                  }}
                />
                <button
                  type="button"
                  onClick={() => pane.ref.current?.click()}
                  disabled={loadingSide !== null}
                  className="inline-flex items-center gap-1 rounded-md border border-indigo-700/70 bg-indigo-950/40 px-2.5 py-1 text-xs font-medium text-indigo-200 hover:bg-indigo-900/50 disabled:opacity-40"
                >
                  {loadingSide === pane.side ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                  Upload & OCR
                </button>
              </div>
            </CardHeader>
            <CardContent className="space-y-2 pt-3">
              <input
                type="text"
                value={pane.label}
                onChange={(e) => pane.setLabel(e.target.value)}
                className="w-full rounded-md border border-slate-800 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-200"
                placeholder="Document label"
              />
              <textarea
                value={pane.text}
                onChange={(e) => pane.setText(e.target.value)}
                rows={10}
                data-testid={`diff-input-${pane.side}`}
                className="w-full rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-xs text-slate-200 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                placeholder={`Paste ${pane.title.toLowerCase()} text here, load from Depot, or Upload & OCR a scan/PDF...`}
              />
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Diff Output */}
      {result && (
        <Card className="border-slate-800 bg-slate-950/70" data-testid="diff-result">
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 border-b border-slate-800">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full border border-blue-700/60 bg-blue-950/50 px-3 py-1 text-xs font-semibold text-blue-200">
                {result.similarity_percent}% match
              </span>
              <span className="rounded-full border border-emerald-700/60 bg-emerald-950/40 px-2.5 py-1 text-xs text-emerald-300">
                +{result.summary.added_lines} added
              </span>
              <span className="rounded-full border border-red-700/60 bg-red-950/40 px-2.5 py-1 text-xs text-red-300">
                -{result.summary.removed_lines} removed
              </span>
              <span className="rounded-full border border-amber-700/60 bg-amber-950/40 px-2.5 py-1 text-xs text-amber-300">
                ~{result.summary.changed_lines} changed
              </span>
            </div>

            <div className="flex items-center gap-2">
              <div className="flex rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setViewMode("side-by-side")}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 ${
                    viewMode === "side-by-side" ? "bg-slate-800 text-white" : "text-slate-400"
                  }`}
                >
                  <Columns2 className="h-3.5 w-3.5" />
                  Side-by-Side
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("unified")}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 ${
                    viewMode === "unified" ? "bg-slate-800 text-white" : "text-slate-400"
                  }`}
                >
                  <Rows3 className="h-3.5 w-3.5" />
                  Unified
                </button>
              </div>
              <button
                type="button"
                onClick={handleCopyDiff}
                className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? "Copied" : "Copy"}
              </button>
              <button
                type="button"
                onClick={handleDownloadDiff}
                className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
              >
                <Download className="h-3.5 w-3.5" />
                .diff
              </button>
            </div>
          </CardHeader>

          <CardContent className="p-0">
            {viewMode === "unified" ? (
              <pre className="max-h-[560px] overflow-auto p-4 font-mono text-xs leading-relaxed text-slate-200">
                {result.unified_diff || "No differences detected -- documents are identical."}
              </pre>
            ) : (
              <div className="max-h-[560px] overflow-auto divide-y divide-slate-800/80 font-mono text-xs">
                {result.hunks.map((hunk, idx) => {
                  const rowCount = Math.max(hunk.left_lines.length, hunk.right_lines.length);
                  return Array.from({ length: rowCount }).map((_, rIdx) => {
                    const lText = hunk.left_lines[rIdx] ?? "";
                    const rText = hunk.right_lines[rIdx] ?? "";
                    const leftBg =
                      hunk.tag === "delete" || hunk.tag === "replace" ? "bg-red-950/35 text-red-200" : "text-slate-300";
                    const rightBg =
                      hunk.tag === "insert" || hunk.tag === "replace"
                        ? "bg-emerald-950/35 text-emerald-200"
                        : "text-slate-300";
                    return (
                      <div key={`${idx}-${rIdx}`} className="grid grid-cols-2 divide-x divide-slate-800/80">
                        <div className={`px-3 py-1 whitespace-pre-wrap break-words ${leftBg}`}>
                          <span className="mr-2 select-none text-slate-500">
                            {rIdx < hunk.left_lines.length ? hunk.left_start + rIdx : ""}
                          </span>
                          {lText}
                        </div>
                        <div className={`px-3 py-1 whitespace-pre-wrap break-words ${rightBg}`}>
                          <span className="mr-2 select-none text-slate-500">
                            {rIdx < hunk.right_lines.length ? hunk.right_start + rIdx : ""}
                          </span>
                          {rText}
                        </div>
                      </div>
                    );
                  });
                })}
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
