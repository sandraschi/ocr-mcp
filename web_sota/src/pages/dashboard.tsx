import {
  CheckCircle2,
  Columns2,
  FileDown,
  Loader2,
  RefreshCw,
  RotateCcw,
  Scan,
  Sun,
  Upload,
  X,
  XCircle,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { LlmOnboarding } from "@/components/llm/LlmOnboarding";
import { type BackendInfo, DashboardHero, type HealthInfo, type ScannerInfo } from "@/components/ocr/DashboardHero";
import { OcrResultPanel } from "@/components/ocr/OcrResultPanel";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { useOcrTextStore, useScanStore } from "@/store";

const DEFAULT_BACKEND_KEY = "ocr_default_backend";
const AUTO_RUN_OCR_KEY = "ocr_auto_run_on_drop";

export function Dashboard() {
  const navigate = useNavigate();
  const { ocrText, setOcrText, ocrJobId, setOcrJobId, ocrStatus, setOcrStatus, ocrResult, setOcrResult } =
    useOcrTextStore();
  const { lastScan, setLastScan, setLastOcrJobId } = useScanStore();

  const [scanners, setScanners] = useState<ScannerInfo[]>([]);
  const [backends, setBackends] = useState<BackendInfo[]>([]);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [selectedScanner, setSelectedScanner] = useState("");
  const [selectedBackend, setSelectedBackend] = useState(() => localStorage.getItem(DEFAULT_BACKEND_KEY) || "auto");
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [droppedFile, setDroppedFile] = useState<File | null>(null);
  const [droppedFilePreview, setDroppedFilePreview] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [watcherActive, setWatcherActive] = useState(false);
  const [watcherScans, setWatcherScans] = useState(0);
  const [preservePhotocopyScan, setPreservePhotocopyScan] = useState(true);
  const [autoRunOnDrop, setAutoRunOnDrop] = useState(() => localStorage.getItem(AUTO_RUN_OCR_KEY) === "1");
  const [refreshing, setRefreshing] = useState(false);
  const [savingToDepot, setSavingToDepot] = useState(false);
  const [savedToDepot, setSavedToDepot] = useState(false);
  const [docToolBusy, setDocToolBusy] = useState<"pdf" | "split" | "shadow" | null>(null);

  const [splitView, setSplitView] = useState<boolean>(true);
  const [zoomLevel, setZoomLevel] = useState<number>(100);
  const [ocrMode, setOcrMode] = useState<"markdown" | "text">("markdown");
  const [mathMode, setMathMode] = useState<boolean>(false);
  const [lastResultData, setLastResultData] = useState<any>(ocrResult || null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (droppedFile?.type.startsWith("image/")) {
      const url = URL.createObjectURL(droppedFile);
      setDroppedFilePreview(url);
      return () => URL.revokeObjectURL(url);
    }
    setDroppedFilePreview(null);
  }, [droppedFile]);

  const activeImageUrl = droppedFilePreview || lastScan.imageUrl;

  const effectiveBackend = useMemo(() => {
    if (selectedBackend === "auto") {
      if (backends.some((b) => b.name === "indra-ocr" && b.available)) return "indra-ocr";
      if (backends.some((b) => b.name === "unlimited-ocr" && b.available)) return "unlimited-ocr";
      return "auto";
    }
    return selectedBackend;
  }, [selectedBackend, backends]);

  const handleSelectBackend = useCallback((id: string) => {
    setSelectedBackend(id);
    localStorage.setItem(DEFAULT_BACKEND_KEY, id);
  }, []);

  const handleToggleAutoRun = useCallback((enabled: boolean) => {
    setAutoRunOnDrop(enabled);
    localStorage.setItem(AUTO_RUN_OCR_KEY, enabled ? "1" : "0");
  }, []);

  const fetchScanners = useCallback(async () => {
    try {
      const res = await fetch("/api/scanners");
      const data = await res.json().catch(() => ({}));
      const list = data.scanners || [];
      setScanners(list);
      if (data.error) setError(data.error);
      if (data.default_scanner && !selectedScanner) {
        setSelectedScanner(data.default_scanner);
      } else if (list.length > 0 && !selectedScanner) {
        setSelectedScanner(list[0].device_id);
      }
    } catch {
      setError("Failed to reach backend -- is it running?");
    }
  }, [selectedScanner]);

  const fetchBackends = useCallback(async () => {
    try {
      const res = await fetch("/api/backends");
      if (!res.ok) {
        setError(`Backend API error: ${res.status}`);
        return;
      }
      const data = await res.json();
      setBackends(data.backends || []);
    } catch {
      setError("Failed to reach backend -- is it running?");
    }
  }, []);

  const fetchHealth = useCallback(async () => {
    try {
      const res = await fetch("/api/health");
      if (res.ok) {
        const data = await res.json();
        setHealth(data);
      }
    } catch {
      /* noop */
    }
  }, []);

  const fetchWatcherStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/scanner/watch/status");
      if (res.ok) {
        const data = await res.json();
        setWatcherActive(data.running);
        setWatcherScans(data.scans_triggered || 0);
      }
    } catch {
      /* noop */
    }
  }, []);

  const toggleWatcher = useCallback(async () => {
    if (watcherActive) {
      await fetch("/api/scanner/watch/stop", { method: "POST" });
      setWatcherActive(false);
    } else {
      const deviceId = selectedScanner || (scanners.length > 0 ? scanners[0].device_id : "");
      if (!deviceId) return;
      await fetch("/api/scanner/watch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ device_id: deviceId, mode: "preview", backend: effectiveBackend }),
      });
      setWatcherActive(true);
    }
  }, [watcherActive, selectedScanner, scanners, effectiveBackend]);

  useEffect(() => {
    fetchScanners();
    fetchBackends();
    fetchHealth();
    fetchWatcherStatus();
    const interval = setInterval(fetchHealth, 30000);
    const watcherInterval = setInterval(fetchWatcherStatus, 5000);
    return () => {
      clearInterval(interval);
      clearInterval(watcherInterval);
    };
  }, [fetchScanners, fetchBackends, fetchHealth, fetchWatcherStatus]);

  const stopPoll = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const pollJob = useCallback(
    (jobId: string) => {
      stopPoll();
      pollRef.current = setInterval(async () => {
        try {
          const res = await fetch(`/api/job/${jobId}`);
          if (!res.ok) {
            stopPoll();
            setOcrStatus("failed");
            setScanning(false);
            setError("Job not found");
            return;
          }
          const data = await res.json();
          if (data.status === "completed") {
            stopPoll();
            setOcrStatus("completed");
            setScanning(false);
            const text = data.result?.markdown || data.result?.text || data.text || "";
            if (text) setOcrText(text);
            if (data.result) {
              setLastResultData(data.result);
              setOcrResult(data.result);
            }
            setStatusMsg("OCR complete");
          } else if (data.status === "failed") {
            stopPoll();
            setOcrStatus("failed");
            setScanning(false);
            setError(data.error || "OCR failed");
          }
        } catch {
          stopPoll();
          setOcrStatus("failed");
          setScanning(false);
          setError("Network error polling job");
        }
      }, 1500);
    },
    [setOcrStatus, setOcrText, setOcrResult, stopPoll],
  );

  useEffect(() => () => stopPoll(), [stopPoll]);

  const runOcrOnFile = useCallback(
    async (file: File) => {
      setError(null);
      setStatusMsg(null);
      setSavedToDepot(false);
      setScanning(true);
      setOcrStatus("processing");
      setOcrText("");

      try {
        const formData = new FormData();
        formData.append("file", file);
        formData.append("ocr_mode", ocrMode);
        formData.append("backend", effectiveBackend);
        formData.append("math", String(mathMode));

        const res = await fetch("/api/upload", { method: "POST", body: formData });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.detail || `Upload failed (${res.status})`);
        }
        const data = await res.json();
        const jobId = data.job_id;
        if (!jobId) throw new Error("No job ID returned");
        setOcrJobId(jobId);
        setLastOcrJobId(jobId);
        setStatusMsg(`Processing ${file.name} with ${effectiveBackend}...`);
        pollJob(jobId);
      } catch (err: unknown) {
        setScanning(false);
        setOcrStatus("failed");
        setError(err instanceof Error ? err.message : "Unknown error");
      }
    },
    [ocrMode, effectiveBackend, mathMode, setOcrStatus, setOcrText, setOcrJobId, setLastOcrJobId, pollJob],
  );

  const acceptIncomingFile = useCallback(
    (file: File, sourceLabel?: string) => {
      setDroppedFile(file);
      setSavedToDepot(false);
      setError(null);
      if (autoRunOnDrop) {
        void runOcrOnFile(file);
      } else {
        setStatusMsg(sourceLabel ? `${sourceLabel}: ${file.name} ready (press Ctrl+Enter to OCR)` : null);
      }
    },
    [autoRunOnDrop, runOcrOnFile],
  );

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files[0];
    if (file) acceptIncomingFile(file, "Dropped");
  };

  const handleFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) acceptIncomingFile(file, "Selected");
  };

  const handlePasteFromClipboard = useCallback(async () => {
    setError(null);
    if (!navigator.clipboard?.read) {
      setStatusMsg("Press Ctrl+V to paste a screenshot or image directly into the workspace.");
      return;
    }
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const imageType = item.types.find((t) => t.startsWith("image/"));
        if (imageType) {
          const blob = await item.getType(imageType);
          const ext = imageType.split("/")[1] || "png";
          const pastedFile = new File([blob], `clipboard-${Date.now()}.${ext}`, { type: imageType });
          acceptIncomingFile(pastedFile, "Pasted screenshot");
          return;
        }
      }
      setError("No image found in clipboard. Copy a screenshot first, then click Paste or press Ctrl+V.");
    } catch {
      setStatusMsg("Clipboard access blocked by browser -- press Ctrl+V directly to paste an image.");
    }
  }, [acceptIncomingFile]);

  const handleRefreshAll = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    await Promise.all([fetchScanners(), fetchBackends(), fetchHealth(), fetchWatcherStatus()]);
    setRefreshing(false);
    setStatusMsg("Refreshed scanners, engines, and server status");
  }, [fetchScanners, fetchBackends, fetchHealth, fetchWatcherStatus]);

  const handleClearWorkspace = useCallback(() => {
    stopPoll();
    setDroppedFile(null);
    setDroppedFilePreview(null);
    setLastScan({ imageUrl: null, filename: null });
    setOcrText("");
    setOcrJobId(null);
    setOcrStatus("idle");
    setLastResultData(null);
    setOcrResult(null);
    setSavedToDepot(false);
    setError(null);
    setStatusMsg(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, [stopPoll, setLastScan, setOcrText, setOcrJobId, setOcrStatus, setOcrResult]);

  const handleSaveToDepot = useCallback(async () => {
    if (!ocrText.trim()) return;
    setSavingToDepot(true);
    setError(null);
    try {
      const title = droppedFile?.name || lastScan.filename || `OCR Capture ${new Date().toLocaleTimeString()}`;
      const res = await fetch("/api/corpus/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          source_path: lastScan.filename || droppedFile?.name || "dashboard-capture",
          ocr_text: ocrText,
          backend: lastResultData?.backend || effectiveBackend,
          tags: ["dashboard", ocrMode],
        }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || `Failed to save to Depot (${res.status})`);
      }
      setSavedToDepot(true);
      setStatusMsg(`Saved "${title}" to Corpus Depot`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to save to Corpus Depot");
    } finally {
      setSavingToDepot(false);
    }
  }, [ocrText, droppedFile, lastScan.filename, lastResultData, effectiveBackend, ocrMode]);

  const handleExportSearchablePdf = async () => {
    if (!droppedFile || docToolBusy) return;
    setError(null);
    setDocToolBusy("pdf");
    try {
      const fd = new FormData();
      fd.append("file", droppedFile);
      fd.append("backend", effectiveBackend);
      fd.append("title", droppedFile.name);
      const res = await fetch("/api/export/searchable-pdf", { method: "POST", body: fd });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || `Searchable PDF failed (${res.status})`);
      }
      const mode = res.headers.get("X-OCR-Alignment-Mode") || "embedded";
      const spans = res.headers.get("X-OCR-Aligned-Spans") || "0";
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${droppedFile.name.replace(/\.[^.]+$/, "")}-searchable.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setStatusMsg(`Downloaded searchable PDF (${mode}, ${spans} aligned spans)`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Searchable PDF export failed");
    } finally {
      setDocToolBusy(null);
    }
  };

  const handleSplitSpread = async () => {
    if (!droppedFile || docToolBusy) return;
    setError(null);
    setDocToolBusy("split");
    try {
      const fd = new FormData();
      fd.append("file", droppedFile);
      const res = await fetch("/api/image/split-spread", { method: "POST", body: fd });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || `Split spread failed (${res.status})`);
      }
      const data = await res.json();
      setStatusMsg(`Split facing pages at x=${data.split_x} -> saved left & right pages in scans/splits/`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Split spread failed");
    } finally {
      setDocToolBusy(null);
    }
  };

  const handleCleanShadow = async () => {
    if (!droppedFile || docToolBusy) return;
    setError(null);
    setDocToolBusy("shadow");
    try {
      const fd = new FormData();
      fd.append("file", droppedFile);
      const res = await fetch("/api/image/clean-shadow", { method: "POST", body: fd });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || `Shadow cleanup failed (${res.status})`);
      }
      const data = await res.json();
      if (data.output_url) {
        const imgRes = await fetch(data.output_url);
        if (imgRes.ok) {
          const blob = await imgRes.blob();
          const cleanedFile = new File([blob], `clean-${droppedFile.name}`, { type: blob.type || "image/png" });
          setDroppedFile(cleanedFile);
        }
      }
      setStatusMsg("Normalized page lighting & removed gutter shadows");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Shadow cleanup failed");
    } finally {
      setDocToolBusy(null);
    }
  };

  const handleClearDroppedFile = (e: React.MouseEvent) => {
    e.stopPropagation();
    setDroppedFile(null);
    setDroppedFilePreview(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleQuickScanOcr = useCallback(async () => {
    if (droppedFile) {
      await runOcrOnFile(droppedFile);
      return;
    }

    setError(null);
    setStatusMsg(null);
    setSavedToDepot(false);
    setScanning(true);
    setOcrStatus("processing");
    setOcrText("");

    try {
      if (selectedScanner && scanners.length > 0) {
        const scanForm = new FormData();
        scanForm.append("device_id", selectedScanner);
        scanForm.append("dpi", "300");
        scanForm.append("color_mode", "Color");
        scanForm.append("paper_size", "A4");

        const scanRes = await fetch("/api/scan", { method: "POST", body: scanForm });
        if (!scanRes.ok) throw new Error("Scan failed");
        const scanData = await scanRes.json();
        if (!scanData.success) throw new Error(scanData.message || "Scan failed");

        const filename = scanData.image_info?.filename || scanData.filename;
        setLastScan({ imageUrl: scanData.image_path, filename });

        const ocrForm = new FormData();
        ocrForm.append("filename", filename);
        ocrForm.append("ocr_mode", ocrMode);
        ocrForm.append("backend", effectiveBackend);
        ocrForm.append("math", String(mathMode));

        const ocrRes = await fetch("/api/ocr_scanned", { method: "POST", body: ocrForm });
        if (!ocrRes.ok) {
          const errData = await ocrRes.json().catch(() => ({}));
          throw new Error(errData.detail || `OCR request failed (${ocrRes.status})`);
        }
        const ocrData = await ocrRes.json();
        const jobId = ocrData.job_id;
        if (!jobId) throw new Error("No OCR job ID returned");
        setOcrJobId(jobId);
        setLastOcrJobId(jobId);
        setStatusMsg(`Scanning + OCR in progress with ${effectiveBackend}...`);
        pollJob(jobId);
      } else {
        setScanning(false);
        setOcrStatus("idle");
        setError("No scanner available and no file selected. Drop a file, click Upload, or press Ctrl+V to paste.");
      }
    } catch (err: unknown) {
      setScanning(false);
      setOcrStatus("failed");
      setError(err instanceof Error ? err.message : "Unknown error");
    }
  }, [
    droppedFile,
    runOcrOnFile,
    selectedScanner,
    scanners.length,
    ocrMode,
    effectiveBackend,
    mathMode,
    setOcrStatus,
    setOcrText,
    setLastScan,
    setOcrJobId,
    setLastOcrJobId,
    pollJob,
  ]);

  // Global clipboard paste (Ctrl+V) and keyboard shortcuts (Ctrl+Enter, Esc)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            const ext = item.type.split("/")[1] || "png";
            const named = new File([file], `clipboard-${Date.now()}.${ext}`, { type: item.type });
            acceptIncomingFile(named, "Pasted screenshot");
            return;
          }
        }
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !scanning) {
        e.preventDefault();
        void handleQuickScanOcr();
      } else if (e.key === "Escape") {
        setError(null);
        setStatusMsg(null);
      }
    };

    window.addEventListener("paste", onPaste);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [acceptIncomingFile, handleQuickScanOcr, scanning]);

  const handleQuickScanRaw = async () => {
    if (!selectedScanner || scanners.length === 0) {
      setError("No scanner selected or available. Please connect a scanner.");
      return;
    }
    setError(null);
    setStatusMsg("Scanning raw document...");
    setScanning(true);

    try {
      const scanForm = new FormData();
      scanForm.append("device_id", selectedScanner);
      scanForm.append("dpi", "300");
      scanForm.append("color_mode", "Color");
      scanForm.append("paper_size", "A4");

      const scanRes = await fetch("/api/scan", { method: "POST", body: scanForm });
      if (!scanRes.ok) throw new Error("Raw scan failed");
      const scanData = await scanRes.json();
      if (!scanData.success) throw new Error(scanData.message || "Scan failed");

      const filename = scanData.image_info?.filename || scanData.filename;
      setLastScan({ imageUrl: scanData.image_path, filename });
      setScanning(false);
      setStatusMsg("Raw scan complete");
      navigate("/scan-viewer");
    } catch (err: unknown) {
      setScanning(false);
      setError(err instanceof Error ? err.message : "Raw scan failed");
    }
  };

  const handlePhotocopy = async () => {
    if (!selectedScanner || scanners.length === 0) {
      setError("No scanner selected or available. Please connect a scanner.");
      return;
    }
    setError(null);
    setStatusMsg("Photocopying: scanning document...");
    setScanning(true);

    try {
      const scanForm = new FormData();
      scanForm.append("device_id", selectedScanner);
      scanForm.append("dpi", "300");
      scanForm.append("color_mode", "Color");
      scanForm.append("paper_size", "A4");

      const scanRes = await fetch("/api/scan", { method: "POST", body: scanForm });
      if (!scanRes.ok) throw new Error("Photocopy scan failed");
      const scanData = await scanRes.json();
      if (!scanData.success) throw new Error(scanData.message || "Photocopy scan failed");

      const filename = scanData.image_info?.filename || scanData.filename;
      const imageUrl = scanData.image_path;

      if (preservePhotocopyScan) {
        setLastScan({ imageUrl, filename });
      }

      setStatusMsg("Photocopy: sending to printer...");
      const printRes = await fetch("/api/photocopy/print", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename, copies: 1 }),
      });

      if (!printRes.ok) {
        window.open(imageUrl, "_blank");
        setStatusMsg("Photocopy: opened print preview in new tab");
      } else {
        const printData = await printRes.json();
        if (printData.success) {
          setStatusMsg("Photocopy sent to default printer");
        } else {
          window.open(imageUrl, "_blank");
          setStatusMsg(printData.message || "Photocopy: opened print preview in browser");
        }
      }
      setScanning(false);
    } catch (err: unknown) {
      setScanning(false);
      setError(err instanceof Error ? err.message : "Photocopy failed");
    }
  };

  const handleCopy = async () => {
    if (!ocrText) return;
    try {
      await navigator.clipboard.writeText(ocrText);
    } catch {
      /* noop */
    }
  };

  const handleDownloadTxt = () => {
    if (!ocrText) return;
    const blob = new Blob([ocrText], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ocr-result-${Date.now()}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleDownloadMd = () => {
    if (!ocrText) return;
    const blob = new Blob([ocrText], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ocr-result-${Date.now()}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div data-testid="dashboard" className="space-y-6">
      {/* Hidden file input shared by Hero Upload button and Drop Zone */}
      <input ref={fileInputRef} type="file" accept="image/*,.pdf" className="hidden" onChange={handleFilePick} />

      {/* Hero with Live Telemetry, Action Buttons, and Engine Controls */}
      <DashboardHero
        health={health}
        backends={backends}
        scanners={scanners}
        selectedScanner={selectedScanner}
        onSelectScanner={setSelectedScanner}
        selectedBackend={selectedBackend}
        effectiveBackend={effectiveBackend}
        onSelectBackend={handleSelectBackend}
        ocrMode={ocrMode}
        onChangeOcrMode={setOcrMode}
        mathMode={mathMode}
        onChangeMathMode={setMathMode}
        preservePhotocopyScan={preservePhotocopyScan}
        onChangePreservePhotocopy={setPreservePhotocopyScan}
        autoRunOnDrop={autoRunOnDrop}
        onChangeAutoRunOnDrop={handleToggleAutoRun}
        splitView={splitView}
        onToggleSplitView={() => setSplitView((v) => !v)}
        hasActiveImage={Boolean(activeImageUrl)}
        hasDroppedFile={Boolean(droppedFile)}
        hasWorkspaceContent={Boolean(activeImageUrl || ocrText || droppedFile)}
        refreshing={refreshing}
        scanning={scanning}
        ocrJobId={ocrJobId}
        ocrStatus={ocrStatus}
        watcherActive={watcherActive}
        watcherScans={watcherScans}
        onUploadClick={() => fileInputRef.current?.click()}
        onPasteClick={handlePasteFromClipboard}
        onRefreshClick={handleRefreshAll}
        onClearWorkspace={handleClearWorkspace}
        onQuickScanOcr={handleQuickScanOcr}
        onQuickScanRaw={handleQuickScanRaw}
        onPhotocopy={handlePhotocopy}
        onToggleWatcher={toggleWatcher}
        onNavigate={navigate}
      />

      {/* AI setup banner (renders only when unconfigured) */}
      <LlmOnboarding mode="banner" />

      {/* Processing indicator */}
      {scanning && (
        <div className="flex items-center gap-3 rounded-xl border border-blue-800 bg-blue-950/30 p-4 shadow-lg animate-pulse">
          <Loader2 className="h-5 w-5 shrink-0 animate-spin text-blue-400" />
          <div className="flex flex-col">
            <span className="text-sm font-semibold text-blue-200">{statusMsg || "Processing OCR..."}</span>
            <span className="text-xs text-blue-300">Running on engine: {effectiveBackend}</span>
          </div>
        </div>
      )}

      {/* Status Toast (non-scanning feedback) */}
      {!scanning && statusMsg && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-800/80 bg-emerald-950/25 p-3">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            <span className="text-sm text-emerald-200">{statusMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setStatusMsg(null)}
            className="rounded p-1 text-emerald-300 hover:bg-emerald-900/40 hover:text-white"
            aria-label="Dismiss status"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Error Message */}
      {error && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-red-800 bg-red-950/25 p-3.5">
          <div className="flex items-center gap-2">
            <XCircle className="h-4 w-4 shrink-0 text-red-400" />
            <span className="text-sm text-red-200">{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            className="rounded p-1 text-red-300 hover:bg-red-900/40 hover:text-white"
            aria-label="Dismiss error"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Document Workspace (Split or Stacked View) */}
      {activeImageUrl ? (
        <div className={`grid gap-6 ${splitView ? "lg:grid-cols-2" : "grid-cols-1"}`}>
          <Card className="flex flex-col overflow-hidden border-slate-800 bg-slate-900/60 shadow-xl backdrop-blur-md">
            <CardHeader className="flex flex-row items-center justify-between border-b border-slate-800 bg-slate-950/40 p-3.5">
              <div className="flex items-center gap-2">
                <Scan className="h-4 w-4 text-emerald-400" />
                <span className="max-w-[200px] truncate text-sm font-semibold text-slate-100">
                  {droppedFile ? droppedFile.name : lastScan.filename || "Scanned Document"}
                </span>
                {droppedFile && (
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-xs text-slate-300">
                    {(droppedFile.size / 1024).toFixed(0)} KB
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {droppedFile && (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleExportSearchablePdf()}
                      disabled={docToolBusy !== null}
                      data-testid="export-searchable-pdf-btn"
                      title="Generate word/block-aligned searchable PDF"
                      className="inline-flex items-center gap-1 rounded border border-blue-800/70 bg-blue-950/40 px-2 py-1 text-[11px] font-medium text-blue-200 hover:bg-blue-900/50 disabled:opacity-40"
                    >
                      {docToolBusy === "pdf" ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <FileDown className="h-3 w-3" />
                      )}
                      <span>Searchable PDF</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSplitSpread()}
                      disabled={docToolBusy !== null}
                      data-testid="split-spread-btn"
                      title="Split 2-page book spread along spine gutter"
                      className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                    >
                      {docToolBusy === "split" ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Columns2 className="h-3 w-3" />
                      )}
                      <span>Split Spread</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCleanShadow()}
                      disabled={docToolBusy !== null}
                      data-testid="clean-shadow-btn"
                      title="Normalize uneven book-spine lighting & gutter shadows"
                      className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                    >
                      {docToolBusy === "shadow" ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Sun className="h-3 w-3" />
                      )}
                      <span>Clean Shadow</span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setZoomLevel((z) => Math.max(50, z - 25))}
                  className="rounded p-1 text-slate-300 hover:bg-slate-800 hover:text-white"
                  title="Zoom Out"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <span className="px-1 font-mono text-xs text-slate-300">{zoomLevel}%</span>
                <button
                  type="button"
                  onClick={() => setZoomLevel((z) => Math.min(250, z + 25))}
                  className="rounded p-1 text-slate-300 hover:bg-slate-800 hover:text-white"
                  title="Zoom In"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoomLevel(100)}
                  className="rounded p-1 text-slate-300 hover:bg-slate-800 hover:text-white"
                  title="Reset Zoom"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
                {droppedFile && (
                  <button
                    type="button"
                    onClick={handleClearDroppedFile}
                    className="ml-1 rounded p-1 text-red-400 hover:bg-slate-800 hover:text-red-300"
                    title="Remove file"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </CardHeader>

            <CardContent className="flex max-h-[600px] min-h-[380px] flex-1 items-center justify-center overflow-auto bg-slate-950/80 p-0">
              <img
                src={activeImageUrl}
                alt="Document preview"
                style={{ width: `${zoomLevel}%` }}
                className="max-h-[580px] object-contain transition-all duration-200"
              />
            </CardContent>
          </Card>

          <div className="flex flex-col">
            <OcrResultPanel
              text={ocrText}
              onChangeText={setOcrText}
              resultData={lastResultData}
              jobId={ocrJobId}
              status={ocrStatus}
              onCopyText={handleCopy}
              onDownloadTxt={handleDownloadTxt}
              onDownloadMd={handleDownloadMd}
              onSaveToDepot={handleSaveToDepot}
              savingToDepot={savingToDepot}
              savedToDepot={savedToDepot}
            />
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          <button
            type="button"
            data-testid="drop-zone"
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            className={`flex w-full cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-12 transition-all ${
              dragOver
                ? "border-blue-500 bg-blue-500/10 shadow-lg shadow-blue-500/10"
                : "border-slate-800 bg-slate-950/50 hover:border-slate-600 hover:bg-slate-900/30"
            }`}
          >
            <div className="mb-4 rounded-full border border-slate-800 bg-slate-900 p-4 shadow-inner">
              <Upload className="h-8 w-8 text-blue-400" />
            </div>
            <p className="text-base font-semibold text-slate-100">
              {droppedFile ? droppedFile.name : "Drop an image or PDF document here, or click to browse"}
            </p>
            <p className="mt-1.5 max-w-md text-center text-sm text-slate-400">
              Supports PNG, JPG, TIFF, and multi-page PDFs. Fast on-device parsing via Indra OCR 1.1 or auto-selected
              engine.
            </p>
          </button>

          {ocrText && (
            <OcrResultPanel
              text={ocrText}
              onChangeText={setOcrText}
              resultData={lastResultData}
              jobId={ocrJobId}
              status={ocrStatus}
              onCopyText={handleCopy}
              onDownloadTxt={handleDownloadTxt}
              onDownloadMd={handleDownloadMd}
              onSaveToDepot={handleSaveToDepot}
              savingToDepot={savingToDepot}
              savedToDepot={savedToDepot}
            />
          )}
        </div>
      )}

      {/* Recent Activity Strip */}
      {ocrJobId && (
        <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/40 p-3 text-sm text-slate-300">
          <div className="flex items-center gap-2">
            <RefreshCw className="h-4 w-4 text-blue-400" />
            <span>Latest Job:</span>
            <span className="font-mono font-semibold text-slate-100">{ocrJobId}</span>
          </div>
          <button
            type="button"
            onClick={() => navigate("/status")}
            className="flex items-center gap-1 text-blue-400 hover:text-blue-300 hover:underline"
          >
            <span>View activity logs</span>
            <span>&rarr;</span>
          </button>
        </div>
      )}
    </div>
  );
}
