import { BookOpen, CheckCircle2, Columns2, FileText, Loader2, RotateCw, Sun, Upload, XCircle } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type BookPageItem, BookPageSidebar } from "@/components/ocr/BookPageSidebar";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

interface Chapter {
  chapter_number: number;
  title: string;
  start_page: number;
  end_page: number | null;
  confidence: number;
}

interface BackendOption {
  name: string;
  available: boolean;
}

export function BookPipeline() {
  const [pages, setPages] = useState<BookPageItem[]>([]);
  const [activePageId, setActivePageId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [lastSelectedId, setLastSelectedId] = useState<string | null>(null);
  const [backends, setBackends] = useState<BackendOption[]>([]);
  const [backend, setBackend] = useState("auto");
  const [title, setTitle] = useState("");
  const [author, setAuthor] = useState("");
  const [running, setRunning] = useState(false);
  const [splittingId, setSplittingId] = useState<string | null>(null);
  const [cleaningId, setCleaningId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [epubPath, setEpubPath] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [detectedTitle, setDetectedTitle] = useState("");
  const [detectedAuthor, setDetectedAuthor] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetch("/api/backends")
      .then((r) => (r.ok ? r.json() : { backends: [] }))
      .then((d) => setBackends(d.backends || []))
      .catch(() => {});
  }, []);

  const activePage = useMemo(() => pages.find((p) => p.id === activePageId) || pages[0] || null, [pages, activePageId]);

  const handleFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files || []).sort((a, b) => a.name.localeCompare(b.name));
    if (picked.length === 0) return;

    const newItems: BookPageItem[] = picked.map((file, idx) => ({
      id: `pg-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
      file,
      previewUrl: URL.createObjectURL(file),
      rotation: 0,
      status: "idle",
      ocrText: "",
      confidence: 0,
    }));

    setPages((prev) => {
      const next = [...prev, ...newItems];
      if (!activePageId && next.length > 0) setActivePageId(next[0].id);
      return next;
    });
    setChapters([]);
    setEpubPath(null);
    setStatus(`Added ${newItems.length} page(s)`);
    setError(null);
    if (fileRef.current) fileRef.current.value = "";
  };

  const handleToggleSelect = (id: string, shiftKey: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (shiftKey && lastSelectedId) {
        const idxA = pages.findIndex((p) => p.id === lastSelectedId);
        const idxB = pages.findIndex((p) => p.id === id);
        if (idxA !== -1 && idxB !== -1) {
          const [lo, hi] = idxA < idxB ? [idxA, idxB] : [idxB, idxA];
          for (let i = lo; i <= hi; i++) next.add(pages[i].id);
          return next;
        }
      }
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setLastSelectedId(id);
  };

  const handleReorder = (fromIndex: number, toIndex: number) => {
    setPages((prev) => {
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next;
    });
  };

  const handleRotatePage = (id: string) => {
    setPages((prev) => prev.map((p) => (p.id === id ? { ...p, rotation: (p.rotation + 90) % 360 } : p)));
  };

  const handleDeletePages = (ids: string[]) => {
    const idSet = new Set(ids);
    setPages((prev) => {
      for (const p of prev) {
        if (idSet.has(p.id)) URL.revokeObjectURL(p.previewUrl);
      }
      const remaining = prev.filter((p) => !idSet.has(p.id));
      if (activePageId && idSet.has(activePageId)) {
        setActivePageId(remaining[0]?.id ?? null);
      }
      return remaining;
    });
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.delete(id);
      return next;
    });
  };

  const handleSplitSpread = async (id: string) => {
    const target = pages.find((p) => p.id === id);
    if (!target || splittingId) return;
    setError(null);
    setSplittingId(id);
    try {
      const fd = new FormData();
      fd.append("file", target.file);
      const res = await fetch("/api/image/split-spread", { method: "POST", body: fd });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || `Split spread failed (${res.status})`);
      }
      const data = await res.json();
      const [leftRes, rightRes] = await Promise.all([fetch(data.left_url), fetch(data.right_url)]);
      if (!leftRes.ok || !rightRes.ok) throw new Error("Failed to fetch split page images");
      const [leftBlob, rightBlob] = await Promise.all([leftRes.blob(), rightRes.blob()]);
      const stem = target.file.name.replace(/\.[^.]+$/, "");
      const leftFile = new File([leftBlob], `${stem}_left.png`, { type: leftBlob.type || "image/png" });
      const rightFile = new File([rightBlob], `${stem}_right.png`, { type: rightBlob.type || "image/png" });

      const leftItem: BookPageItem = {
        id: `pg-${Date.now()}-L-${Math.random().toString(36).slice(2, 6)}`,
        file: leftFile,
        previewUrl: URL.createObjectURL(leftFile),
        rotation: 0,
        status: "idle",
        ocrText: "",
        confidence: 0,
      };
      const rightItem: BookPageItem = {
        id: `pg-${Date.now()}-R-${Math.random().toString(36).slice(2, 6)}`,
        file: rightFile,
        previewUrl: URL.createObjectURL(rightFile),
        rotation: 0,
        status: "idle",
        ocrText: "",
        confidence: 0,
      };

      setPages((prev) => {
        const idx = prev.findIndex((p) => p.id === id);
        if (idx === -1) return prev;
        URL.revokeObjectURL(prev[idx].previewUrl);
        const next = [...prev];
        next.splice(idx, 1, leftItem, rightItem);
        return next;
      });
      setActivePageId(leftItem.id);
      setStatus(`Split "${target.file.name}" into 2 facing pages`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Split spread failed");
    } finally {
      setSplittingId(null);
    }
  };

  const handleCleanShadow = async (id: string) => {
    const target = pages.find((p) => p.id === id);
    if (!target || cleaningId) return;
    setError(null);
    setCleaningId(id);
    try {
      const fd = new FormData();
      fd.append("file", target.file);
      const res = await fetch("/api/image/clean-shadow", { method: "POST", body: fd });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || `Shadow cleanup failed (${res.status})`);
      }
      const data = await res.json();
      const imgRes = await fetch(data.output_url);
      if (!imgRes.ok) throw new Error("Failed to load cleaned image");
      const blob = await imgRes.blob();
      const cleanFile = new File([blob], `clean-${target.file.name}`, { type: blob.type || "image/png" });
      const newUrl = URL.createObjectURL(cleanFile);

      setPages((prev) =>
        prev.map((p) => {
          if (p.id !== id) return p;
          URL.revokeObjectURL(p.previewUrl);
          return { ...p, file: cleanFile, previewUrl: newUrl };
        }),
      );
      setStatus(`Cleaned gutter shadows on "${target.file.name}"`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Shadow cleanup failed");
    } finally {
      setCleaningId(null);
    }
  };

  const runPipeline = useCallback(async () => {
    if (pages.length === 0) return;
    setRunning(true);
    setError(null);
    setStatus("Starting book pipeline...");
    setProgress(0);
    setChapters([]);
    setEpubPath(null);

    try {
      const pageTexts: { page_number: number; text: string; confidence: number }[] = [];

      for (let i = 0; i < pages.length; i++) {
        const pg = pages[i];
        setActivePageId(pg.id);
        setPages((prev) => prev.map((p) => (p.id === pg.id ? { ...p, status: "processing" } : p)));
        setStatus(`OCR page ${i + 1}/${pages.length} (${pg.file.name})...`);
        setProgress(Math.round((i / pages.length) * 80));

        const formData = new FormData();
        formData.append("file", pg.file);
        formData.append("ocr_mode", "text");
        formData.append("backend", backend);

        const res = await fetch("/api/upload", { method: "POST", body: formData });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.detail || `Upload failed on page ${i + 1}`);
        }
        const uploadData = await res.json();
        const jobId = uploadData.job_id;
        if (!jobId) throw new Error(`No job_id for page ${i + 1}`);

        let text = "";
        let jobConfidence = 0;
        let failed = false;
        for (let poll = 0; poll < 60; poll++) {
          await new Promise((r) => setTimeout(r, 1500));
          const jobRes = await fetch(`/api/job/${jobId}`);
          if (!jobRes.ok) break;
          const jobData = await jobRes.json();
          if (jobData.status === "completed") {
            text = jobData.result?.text || jobData.result?.markdown || jobData.text || "";
            jobConfidence = jobData.result?.confidence || 0.85;
            break;
          }
          if (jobData.status === "failed") {
            failed = true;
            break;
          }
        }

        const conf = text ? jobConfidence : 0;
        setPages((prev) =>
          prev.map((p) =>
            p.id === pg.id ? { ...p, status: failed ? "failed" : "done", ocrText: text, confidence: conf } : p,
          ),
        );
        pageTexts.push({ page_number: i + 1, text, confidence: conf });
      }

      setProgress(82);
      setStatus("Detecting chapters...");

      let detectedChapters: Chapter[] = [];
      const chapterRes = await fetch("/api/ocr/detect-chapters", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pages: pageTexts }),
      });
      if (chapterRes.ok) {
        const chapterData = await chapterRes.json();
        if (Array.isArray(chapterData.chapters)) {
          detectedChapters = chapterData.chapters;
          setChapters(detectedChapters);
        }
      }

      let foundTitle = detectedTitle;
      let foundAuthor = detectedAuthor;
      const metaRes = await fetch("/api/ocr/detect-metadata", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pages: pageTexts.slice(0, 3) }),
      });
      if (metaRes.ok) {
        const metaData = await metaRes.json();
        if (metaData.title) {
          foundTitle = metaData.title;
          setDetectedTitle(metaData.title);
        }
        if (metaData.author) {
          foundAuthor = metaData.author;
          setDetectedAuthor(metaData.author);
        }
      }

      setProgress(92);
      setStatus("Assembling EPUB...");

      const epubRes = await fetch("/api/ocr/assemble-epub", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title || foundTitle || "Untitled Book",
          author: author || foundAuthor || "Unknown Author",
          chapters:
            detectedChapters.length > 0
              ? detectedChapters.map((ch) => {
                  const start = ch.start_page;
                  const end = ch.end_page ?? pageTexts.length;
                  const chText = pageTexts
                    .slice(start - 1, end)
                    .map((p) => p.text)
                    .join("\n");
                  return { chapter_number: ch.chapter_number, title: ch.title, text: chText };
                })
              : [{ chapter_number: 1, title: "Chapter 1", text: pageTexts.map((p) => p.text).join("\n") }],
        }),
      });

      if (epubRes.ok) {
        const epubData = await epubRes.json();
        if (epubData.path) setEpubPath(epubData.path);
      }

      setProgress(100);
      setStatus("Book pipeline complete!");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Pipeline failed");
    } finally {
      setRunning(false);
    }
  }, [pages, backend, title, author, detectedTitle, detectedAuthor]);

  return (
    <div className="space-y-5" data-testid="book-pipeline">
      <input ref={fileRef} type="file" multiple accept="image/*" className="hidden" onChange={handleFiles} />

      {/* Top Header & Run Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4" data-testid="book-pipeline-page">
        <div className="flex items-center gap-3">
          <BookOpen className="h-8 w-8 text-amber-400" />
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-100" data-testid="book-pipeline-title">
              Book Scan Studio
            </h1>
            <p className="text-sm text-slate-300">
              Drag &amp; reorder page cards &rarr; split spreads / clean shadows &rarr; OCR &rarr; detect chapters
              &rarr; assemble EPUB
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={backend}
            onChange={(e) => setBackend(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-200"
            title="Select OCR backend"
          >
            <option value="auto">Auto (best available)</option>
            {backends.map((b) => (
              <option key={b.name} value={b.name}>
                {b.name}
                {b.available ? "" : " (offline)"}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={runPipeline}
            disabled={running || pages.length === 0}
            data-testid="book-run-pipeline-btn"
            className="inline-flex items-center gap-2 rounded-lg bg-amber-600 px-5 py-2 text-sm font-semibold text-white shadow-md transition-colors hover:bg-amber-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <BookOpen className="h-4 w-4" />}
            {running ? status : `Run Pipeline (${pages.length} pages)`}
          </button>
        </div>
      </div>

      {(running || progress > 0) && (
        <div className="h-2 overflow-hidden rounded-full bg-slate-800">
          <div className="h-full bg-amber-500 transition-all duration-500" style={{ width: `${progress}%` }} />
        </div>
      )}

      {status && !running && !error && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/10 p-3 text-sm text-emerald-300">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          {status}
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">
          <XCircle className="h-4 w-4 shrink-0" />
          {error}
        </div>
      )}

      {/* FineReader-style 2-pane workspace: Left Draggable Page Cards + Right Inspector */}
      <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
        <BookPageSidebar
          pages={pages}
          activePageId={activePage?.id ?? null}
          selectedIds={selectedIds}
          running={running}
          splittingId={splittingId}
          onSelectActive={setActivePageId}
          onToggleSelect={handleToggleSelect}
          onSelectAll={() => setSelectedIds(new Set(pages.map((p) => p.id)))}
          onClearSelection={() => setSelectedIds(new Set())}
          onReorder={handleReorder}
          onRotatePage={handleRotatePage}
          onSplitSpread={(id) => void handleSplitSpread(id)}
          onDeletePages={handleDeletePages}
          onAddFilesClick={() => fileRef.current?.click()}
        />

        {/* Right Main Pane */}
        <div className="min-w-0 flex-1 space-y-5">
          {/* Metadata Strip */}
          <Card className="border-slate-800 bg-slate-900/50">
            <CardContent className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">Book Title</label>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={detectedTitle || "Book title"}
                  className="w-full rounded-md border-0 bg-slate-950 px-3 py-2 text-sm text-slate-100 ring-1 ring-inset ring-slate-700 focus:ring-2 focus:ring-blue-600"
                />
                {detectedTitle && !title && <p className="mt-1 text-xs text-emerald-400">Detected: {detectedTitle}</p>}
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">Author</label>
                <input
                  value={author}
                  onChange={(e) => setAuthor(e.target.value)}
                  placeholder={detectedAuthor || "Author name"}
                  className="w-full rounded-md border-0 bg-slate-950 px-3 py-2 text-sm text-slate-100 ring-1 ring-inset ring-slate-700 focus:ring-2 focus:ring-blue-600"
                />
                {detectedAuthor && !author && (
                  <p className="mt-1 text-xs text-emerald-400">Detected: {detectedAuthor}</p>
                )}
              </div>
            </CardContent>
          </Card>

          {/* Active Page Preview & Live Editable OCR */}
          {activePage ? (
            <div className="grid gap-4 xl:grid-cols-2">
              <Card className="overflow-hidden border-slate-800 bg-slate-950/70">
                <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/60 p-3">
                  <span className="truncate text-xs font-semibold text-slate-200">{activePage.file.name}</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleRotatePage(activePage.id)}
                      disabled={running}
                      className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                    >
                      <RotateCw className="h-3 w-3" />
                      Rotate
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSplitSpread(activePage.id)}
                      disabled={running || splittingId !== null}
                      className="inline-flex items-center gap-1 rounded border border-amber-700/60 bg-amber-950/30 px-2 py-1 text-[11px] text-amber-200 hover:bg-amber-900/40"
                    >
                      {splittingId === activePage.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Columns2 className="h-3 w-3" />
                      )}
                      Split Spread
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCleanShadow(activePage.id)}
                      disabled={running || cleaningId !== null}
                      className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                    >
                      {cleaningId === activePage.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Sun className="h-3 w-3" />
                      )}
                      Clean Shadow
                    </button>
                  </div>
                </CardHeader>
                <CardContent className="flex h-[420px] items-center justify-center overflow-auto bg-slate-950 p-3">
                  <img
                    src={activePage.previewUrl}
                    alt={activePage.file.name}
                    style={{ transform: `rotate(${activePage.rotation}deg)` }}
                    className="max-h-full max-w-full object-contain transition-transform"
                  />
                </CardContent>
              </Card>

              <Card className="flex flex-col border-slate-800 bg-slate-950/70">
                <CardHeader className="flex flex-row items-center justify-between border-b border-slate-800 bg-slate-900/60 p-3">
                  <CardTitle className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                    <FileText className="h-4 w-4 text-blue-400" />
                    Page OCR Text
                  </CardTitle>
                  {activePage.status === "done" && (
                    <span className="text-xs text-emerald-400">{Math.round(activePage.confidence * 100)}% conf</span>
                  )}
                </CardHeader>
                <CardContent className="flex-1 p-3">
                  <textarea
                    value={activePage.ocrText}
                    onChange={(e) => {
                      const val = e.target.value;
                      setPages((prev) => prev.map((p) => (p.id === activePage.id ? { ...p, ocrText: val } : p)));
                    }}
                    placeholder="Run the pipeline to extract text for this page (or edit OCR output here)..."
                    className="h-[396px] w-full resize-none rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-xs leading-relaxed text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                  />
                </CardContent>
              </Card>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="flex w-full cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-800 bg-slate-950/50 p-16 text-slate-300 transition-colors hover:border-amber-500/60 hover:bg-slate-900/40"
            >
              <Upload className="mb-3 h-10 w-10 text-amber-400" />
              <p className="text-base font-semibold text-slate-100">Add scanned book pages</p>
              <p className="mt-1 text-sm text-slate-400">
                Select page_001.png, page_002.png, ... -- drag page cards in the left sidebar to reorder or split
                spreads
              </p>
            </button>
          )}

          {/* Detected Chapters (clickable to jump to page) */}
          {chapters.length > 0 && (
            <Card className="border-slate-800 bg-slate-900/50">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-sm text-slate-100">
                  <BookOpen className="h-4 w-4 text-amber-400" /> Chapters ({chapters.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-1">
                {chapters.map((ch) => (
                  <button
                    type="button"
                    key={ch.chapter_number}
                    onClick={() => {
                      const target = pages[ch.start_page - 1];
                      if (target) setActivePageId(target.id);
                    }}
                    className="flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-slate-800/70"
                  >
                    <span className="w-8 font-mono text-xs text-slate-400">{ch.chapter_number}.</span>
                    <span className="flex-1 text-slate-200">{ch.title}</span>
                    <span className="text-xs text-slate-400">p.{ch.start_page}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-xs ${
                        ch.confidence > 0.7 ? "bg-emerald-500/10 text-emerald-400" : "bg-amber-500/10 text-amber-400"
                      }`}
                    >
                      {Math.round(ch.confidence * 100)}%
                    </span>
                  </button>
                ))}
              </CardContent>
            </Card>
          )}

          {epubPath && (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/10 p-3 text-sm text-emerald-300">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              EPUB ready: <span className="font-mono">{epubPath}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
