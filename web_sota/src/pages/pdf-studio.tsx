import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Download,
  Eraser,
  FileStack,
  Loader2,
  RotateCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  Undo2,
  Upload,
  XCircle,
} from "lucide-react";
import { useRef, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

interface PdfPageItem {
  id: string;
  index: number;
  width: number;
  height: number;
  rotation: number;
  addedRotation: number;
  char_count: number;
  text_preview: string;
  is_blank: boolean;
  thumbnail: string;
}

export function PdfStudio() {
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [originalPages, setOriginalPages] = useState<PdfPageItem[]>([]);
  const [pages, setPages] = useState<PdfPageItem[]>([]);
  const [inspecting, setInspecting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [redacting, setRedacting] = useState(false);
  const [redactTerms, setRedactTerms] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleInspectPdf = async (file: File) => {
    setError(null);
    setStatusMsg(null);
    setInspecting(true);
    setPdfFile(file);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/pdf/inspect", { method: "POST", body: fd });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || `Inspect failed (${res.status})`);
      }
      const data = await res.json();
      const loaded: PdfPageItem[] = (data.pages || []).map((p: any) => ({
        ...p,
        id: `p-${p.index}-${Math.random().toString(36).slice(2, 7)}`,
        addedRotation: 0,
      }));
      setOriginalPages(loaded);
      setPages(loaded);
      setStatusMsg(
        `Loaded ${loaded.length} page(s)${data.blank_count ? ` - ${data.blank_count} blank page(s) detected` : ""}`,
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to inspect PDF");
    } finally {
      setInspecting(false);
    }
  };

  const movePage = (pos: number, dir: -1 | 1) => {
    const target = pos + dir;
    if (target < 0 || target >= pages.length) return;
    const next = [...pages];
    [next[pos], next[target]] = [next[target], next[pos]];
    setPages(next);
  };

  const rotatePage = (pos: number) => {
    setPages((prev) => prev.map((p, i) => (i === pos ? { ...p, addedRotation: (p.addedRotation + 90) % 360 } : p)));
  };

  const deletePage = (pos: number) => {
    setPages((prev) => prev.filter((_, i) => i !== pos));
  };

  const dropBlankPages = () => {
    const before = pages.length;
    const kept = pages.filter((p) => !p.is_blank);
    setPages(kept);
    setStatusMsg(`Removed ${before - kept.length} blank page(s)`);
  };

  const resetPages = () => {
    setPages(originalPages.map((p) => ({ ...p, addedRotation: 0 })));
    setStatusMsg("Reset page order and rotations");
  };

  const handleExportPdf = async () => {
    if (!pdfFile || pages.length === 0) return;
    setError(null);
    setExporting(true);
    try {
      const fd = new FormData();
      fd.append("file", pdfFile);
      fd.append("plan", JSON.stringify(pages.map((p) => ({ index: p.index, rotation: p.addedRotation }))));
      const res = await fetch("/api/pdf/transform", { method: "POST", body: fd });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || `Export failed (${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${pdfFile.name.replace(/\.pdf$/i, "")}-edited.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setStatusMsg(`Exported modified PDF (${pages.length} pages)`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "PDF export failed");
    } finally {
      setExporting(false);
    }
  };

  const handleRedactPdf = async () => {
    if (!pdfFile || !redactTerms.trim()) return;
    setError(null);
    setRedacting(true);
    try {
      const fd = new FormData();
      fd.append("file", pdfFile);
      fd.append("terms", redactTerms);
      const res = await fetch("/api/pdf/redact", { method: "POST", body: fd });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || `Redaction failed (${res.status})`);
      }
      const hits = res.headers.get("X-Redaction-Count") || "0";
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${pdfFile.name.replace(/\.pdf$/i, "")}-redacted.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setStatusMsg(`Permanently redacted ${hits} match(es) and downloaded redacted PDF`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "PDF redaction failed");
    } finally {
      setRedacting(false);
    }
  };

  const blankCount = pages.filter((p) => p.is_blank).length;

  return (
    <div data-testid="pdf-studio-page" className="space-y-6">
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,application/pdf"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleInspectPdf(f);
        }}
      />

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-white">
            <FileStack className="h-6 w-6 text-blue-400" />
            PDF Studio
          </h1>
          <p className="mt-1 text-sm text-slate-300">
            Organize multi-page PDFs: reorder, rotate, auto-drop blank pages, and apply irreversible PyMuPDF redactions.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={inspecting}
            data-testid="pdf-upload-btn"
            className="inline-flex items-center gap-2 rounded-lg border border-indigo-500/50 bg-indigo-600/20 px-3.5 py-2 text-xs font-semibold text-indigo-200 hover:bg-indigo-600/30"
          >
            {inspecting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            {pdfFile ? "Load Another PDF" : "Open PDF"}
          </button>

          {pages.length > 0 && (
            <>
              <button
                type="button"
                onClick={dropBlankPages}
                disabled={blankCount === 0}
                data-testid="pdf-drop-blanks-btn"
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-600/50 bg-amber-950/30 px-3 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-900/40 disabled:opacity-40"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Drop Blank ({blankCount})
              </button>

              <button
                type="button"
                onClick={resetPages}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
              >
                <Undo2 className="h-3.5 w-3.5" />
                Reset
              </button>

              <button
                type="button"
                onClick={handleExportPdf}
                disabled={exporting || pages.length === 0}
                data-testid="pdf-export-btn"
                className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white shadow-md hover:bg-blue-500 disabled:opacity-50"
              >
                {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                Export PDF ({pages.length})
              </button>
            </>
          )}
        </div>
      </div>

      {statusMsg && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-800/80 bg-emerald-950/25 p-3 text-sm text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          <span>{statusMsg}</span>
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-red-800 bg-red-950/30 p-3 text-sm text-red-200">
          <XCircle className="h-4 w-4 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      {pages.length === 0 ? (
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="flex w-full cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-800 bg-slate-950/50 p-14 transition-all hover:border-blue-500/60 hover:bg-slate-900/40"
        >
          <FileStack className="mb-3 h-10 w-10 text-blue-400" />
          <p className="text-base font-semibold text-slate-100">Click to open a PDF document</p>
          <p className="mt-1 text-sm text-slate-400">
            Inspect thumbnails, reorder/rotate pages, remove blank scans, or permanently redact sensitive terms.
          </p>
        </button>
      ) : (
        <>
          {/* Permanent Redaction Panel */}
          <Card className="border-red-900/50 bg-slate-950/70">
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-sm font-semibold text-red-200">
                <ShieldAlert className="h-4 w-4 text-red-400" />
                Permanent Redaction (Irreversible PyMuPDF Text Removal)
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center gap-3">
              <input
                type="text"
                value={redactTerms}
                onChange={(e) => setRedactTerms(e.target.value)}
                data-testid="pdf-redact-input"
                placeholder="Comma-separated terms to redact permanently (e.g., John Doe, 123-45-6789, Confidential)..."
                className="min-w-[260px] flex-1 rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-red-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={handleRedactPdf}
                disabled={redacting || !redactTerms.trim()}
                data-testid="pdf-redact-btn"
                className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-40"
              >
                {redacting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Eraser className="h-3.5 w-3.5" />}
                Redact & Download
              </button>
            </CardContent>
          </Card>

          {/* Thumbnail Grid */}
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
            {pages.map((page, pos) => (
              <Card
                key={page.id}
                className={`flex flex-col overflow-hidden border ${
                  page.is_blank ? "border-amber-600/60 bg-amber-950/10" : "border-slate-800 bg-slate-950/70"
                }`}
              >
                <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/70 px-2.5 py-1.5 text-xs">
                  <span className="font-mono font-semibold text-slate-200">
                    #{pos + 1} <span className="text-slate-500">(src {page.index + 1})</span>
                  </span>
                  {page.is_blank && (
                    <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                      Blank
                    </span>
                  )}
                </div>

                <div className="flex h-44 items-center justify-center overflow-hidden bg-slate-900/40 p-2">
                  <img
                    src={page.thumbnail}
                    alt={`Page ${page.index + 1}`}
                    style={{ transform: `rotate(${page.addedRotation}deg)` }}
                    className="max-h-40 max-w-full rounded border border-slate-800 object-contain transition-transform"
                  />
                </div>

                <div className="flex items-center justify-between border-t border-slate-800 bg-slate-950 px-2 py-1.5">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => movePage(pos, -1)}
                      disabled={pos === 0}
                      className="rounded p-1 text-slate-300 hover:bg-slate-800 disabled:opacity-30"
                      title="Move Left"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => movePage(pos, 1)}
                      disabled={pos === pages.length - 1}
                      className="rounded p-1 text-slate-300 hover:bg-slate-800 disabled:opacity-30"
                      title="Move Right"
                    >
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => rotatePage(pos)}
                      className="rounded p-1 text-blue-300 hover:bg-slate-800"
                      title="Rotate 90°"
                    >
                      <RotateCw className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => deletePage(pos)}
                    className="rounded p-1 text-red-400 hover:bg-red-950/40 hover:text-red-300"
                    title="Remove Page"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </Card>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
