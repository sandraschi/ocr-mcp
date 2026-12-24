import {
  CheckCircle2,
  CheckSquare,
  Columns2,
  GripVertical,
  Loader2,
  Plus,
  RotateCw,
  Square,
  Trash2,
  XCircle,
} from "lucide-react";
import { useState } from "react";

export interface BookPageItem {
  id: string;
  file: File;
  previewUrl: string;
  rotation: number;
  status: "idle" | "processing" | "done" | "failed";
  ocrText: string;
  confidence: number;
}

interface BookPageSidebarProps {
  pages: BookPageItem[];
  activePageId: string | null;
  selectedIds: Set<string>;
  running: boolean;
  splittingId: string | null;
  onSelectActive: (id: string) => void;
  onToggleSelect: (id: string, shiftKey: boolean) => void;
  onSelectAll: () => void;
  onClearSelection: () => void;
  onReorder: (fromIndex: number, toIndex: number) => void;
  onRotatePage: (id: string) => void;
  onSplitSpread: (id: string) => void;
  onDeletePages: (ids: string[]) => void;
  onAddFilesClick: () => void;
}

export function BookPageSidebar({
  pages,
  activePageId,
  selectedIds,
  running,
  splittingId,
  onSelectActive,
  onToggleSelect,
  onSelectAll,
  onClearSelection,
  onReorder,
  onRotatePage,
  onSplitSpread,
  onDeletePages,
  onAddFilesClick,
}: BookPageSidebarProps) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);

  const allSelected = pages.length > 0 && selectedIds.size === pages.length;

  return (
    <aside
      data-testid="book-page-sidebar"
      className="flex w-full flex-col overflow-hidden rounded-xl border border-slate-800 bg-slate-950/75 shadow-xl lg:w-72 lg:shrink-0"
    >
      {/* Sidebar Header */}
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/70 px-3 py-2.5">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-200">Pages ({pages.length})</span>
          {selectedIds.size > 0 && (
            <span className="rounded-full bg-blue-600/30 px-2 py-0.5 text-[11px] font-semibold text-blue-200">
              {selectedIds.size} sel
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onAddFilesClick}
          disabled={running}
          data-testid="sidebar-add-pages-btn"
          className="inline-flex items-center gap-1 rounded-md border border-indigo-600/50 bg-indigo-600/20 px-2 py-1 text-xs font-semibold text-indigo-200 hover:bg-indigo-600/30 disabled:opacity-40"
        >
          <Plus className="h-3.5 w-3.5" />
          Add
        </button>
      </div>

      {/* Bulk Selection Bar */}
      {pages.length > 0 && (
        <div className="flex items-center justify-between border-b border-slate-800/80 bg-slate-950/60 px-3 py-1.5 text-[11px]">
          <button
            type="button"
            onClick={allSelected ? onClearSelection : onSelectAll}
            className="inline-flex items-center gap-1 text-slate-300 hover:text-white"
          >
            {allSelected ? (
              <CheckSquare className="h-3.5 w-3.5 text-blue-400" />
            ) : (
              <Square className="h-3.5 w-3.5 text-slate-500" />
            )}
            <span>{allSelected ? "Deselect all" : "Select all"}</span>
          </button>

          {selectedIds.size > 0 && (
            <button
              type="button"
              disabled={running}
              onClick={() => onDeletePages(Array.from(selectedIds))}
              data-testid="sidebar-delete-selected-btn"
              className="inline-flex items-center gap-1 text-red-400 hover:text-red-300 disabled:opacity-40"
            >
              <Trash2 className="h-3 w-3" />
              Remove ({selectedIds.size})
            </button>
          )}
        </div>
      )}

      {/* Draggable Page Cards List */}
      <div className="max-h-[680px] flex-1 space-y-2 overflow-y-auto p-2.5">
        {pages.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-slate-800 p-6 text-center text-xs text-slate-400">
            <p className="font-medium text-slate-300">No pages loaded</p>
            <p className="mt-1">Add scanned pages to drag, reorder, split spreads, and run OCR.</p>
          </div>
        ) : (
          pages.map((page, index) => {
            const isActive = page.id === activePageId;
            const isSelected = selectedIds.has(page.id);
            const isDragOver = overIndex === index && dragIndex !== null && dragIndex !== index;

            return (
              <div
                key={page.id}
                role="option"
                aria-selected={isActive || isSelected}
                tabIndex={0}
                draggable={!running}
                data-testid={`book-page-card-${index}`}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    if (e.ctrlKey || e.metaKey || e.shiftKey) {
                      onToggleSelect(page.id, e.shiftKey);
                    } else {
                      onSelectActive(page.id);
                    }
                  }
                }}
                onDragStart={(e) => {
                  setDragIndex(index);
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", String(index));
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  if (overIndex !== index) setOverIndex(index);
                }}
                onDragLeave={() => {
                  if (overIndex === index) setOverIndex(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const from = dragIndex ?? Number(e.dataTransfer.getData("text/plain"));
                  if (!Number.isNaN(from) && from !== index) {
                    onReorder(from, index);
                  }
                  setDragIndex(null);
                  setOverIndex(null);
                }}
                onDragEnd={() => {
                  setDragIndex(null);
                  setOverIndex(null);
                }}
                onClick={(e) => {
                  if (e.ctrlKey || e.metaKey || e.shiftKey) {
                    onToggleSelect(page.id, e.shiftKey);
                  } else {
                    onSelectActive(page.id);
                  }
                }}
                className={`group relative cursor-pointer select-none rounded-lg border p-2 transition-all ${
                  isDragOver
                    ? "border-blue-400 bg-blue-950/40 ring-2 ring-blue-500/70"
                    : isActive
                      ? "border-blue-500 bg-blue-950/30 shadow-md ring-1 ring-blue-500/40"
                      : isSelected
                        ? "border-indigo-500/70 bg-indigo-950/25"
                        : "border-slate-800 bg-slate-900/60 hover:border-slate-700 hover:bg-slate-900"
                } ${dragIndex === index ? "opacity-50" : ""}`}
              >
                <div className="flex items-start gap-2">
                  {/* Drag Handle + Checkbox */}
                  <div className="flex flex-col items-center gap-1.5 pt-0.5">
                    <GripVertical className="h-4 w-4 cursor-grab text-slate-500 group-hover:text-slate-300" />
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleSelect(page.id, e.shiftKey);
                      }}
                      aria-label={`Select page ${index + 1}`}
                      className="text-slate-400 hover:text-white"
                    >
                      {isSelected ? (
                        <CheckSquare className="h-3.5 w-3.5 text-blue-400" />
                      ) : (
                        <Square className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>

                  {/* Thumbnail */}
                  <div className="flex h-20 w-16 shrink-0 items-center justify-center overflow-hidden rounded border border-slate-800 bg-slate-950">
                    <img
                      src={page.previewUrl}
                      alt={`Page ${index + 1}`}
                      style={{ transform: `rotate(${page.rotation}deg)` }}
                      className="max-h-full max-w-full object-contain transition-transform"
                    />
                  </div>

                  {/* Metadata & Actions */}
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-200">
                        p.{index + 1}
                      </span>
                      {page.status === "processing" && <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-400" />}
                      {page.status === "done" && (
                        <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-emerald-400">
                          <CheckCircle2 className="h-3 w-3" />
                          {Math.round(page.confidence * 100)}%
                        </span>
                      )}
                      {page.status === "failed" && <XCircle className="h-3.5 w-3.5 text-red-400" />}
                    </div>

                    <p className="truncate text-xs font-medium text-slate-200" title={page.file.name}>
                      {page.file.name}
                    </p>

                    <div className="flex items-center gap-1 pt-0.5">
                      <button
                        type="button"
                        disabled={running}
                        onClick={(e) => {
                          e.stopPropagation();
                          onRotatePage(page.id);
                        }}
                        title="Rotate 90°"
                        className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-blue-300 disabled:opacity-40"
                      >
                        <RotateCw className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        disabled={running || splittingId !== null}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSplitSpread(page.id);
                        }}
                        title="Split 2-page spread into Left & Right pages"
                        className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-amber-300 disabled:opacity-40"
                      >
                        {splittingId === page.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Columns2 className="h-3 w-3" />
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={running}
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeletePages([page.id]);
                        }}
                        title="Remove page"
                        className="ml-auto rounded p-1 text-slate-500 hover:bg-red-950/40 hover:text-red-400 disabled:opacity-40"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {pages.length > 1 && (
        <div className="border-t border-slate-800 bg-slate-950/80 px-3 py-1.5 text-[11px] text-slate-400">
          Drag cards to reorder • Shift/Ctrl-click to multi-select
        </div>
      )}
    </aside>
  );
}
