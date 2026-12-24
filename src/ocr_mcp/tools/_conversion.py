# MIT License
#
# Copyright (c) 2025 OCR-MCP Project
#
# Permission is hereby granted, free of charge, to any person obtaining a copy
# of this software and associated documentation files (the "Software"), to deal
# in the Software without restriction, including without limitation the rights
# to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
# copies of the Software, and to permit persons to whom the Software is
# furnished to do so, subject to the following conditions:
#
# The above copyright notice and this permission notice shall be included in all
# copies or substantial portions of the Software.
#
# THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
# IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
# FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
# AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
# LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
# OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
# SOFTWARE.
#
#
#
#
#
#

"""
Document Format Conversion Helpers for OCR-MCP
"""

import logging
import os
from pathlib import Path
from typing import Any

from ..core.backend_manager import BackendManager
from ..core.config import OCRConfig
from ..core.error_handler import ErrorHandler

logger = logging.getLogger(__name__)


async def convert_image(
    source_path: str,
    target_path: str | None = None,
    format: str = "png",
    dpi: int | None = None,
    quality: int = 95,
    optimize: bool = False,
    backend_manager: BackendManager | None = None,
    config: OCRConfig | None = None,
) -> dict[str, Any]:
    """
    Convert image between different formats.
    """
    logger.info(f"Converting image {source_path} to {format}")

    try:
        from PIL import Image

        if not os.path.exists(source_path):
            return ErrorHandler.create_error("FILE_NOT_FOUND", f"File not found: {source_path}").to_dict()

        if not target_path:
            p = Path(source_path)
            target_path = str(p.with_suffix(f".{format.lower()}"))

        img = Image.open(source_path)

        # Handle transparency if converting to JPEG
        if format.upper() in ["JPG", "JPEG"] and img.mode in ("RGBA", "LA"):
            background = Image.new("RGB", img.size, (255, 255, 255))
            background.paste(img, mask=img.split()[-1])
            img = background
        elif format.upper() in ["JPG", "JPEG"] and img.mode == "P":
            img = img.convert("RGB")

        save_kwargs = {"format": format.upper()}
        if format.upper() in ["JPG", "JPEG", "WEBP"]:
            save_kwargs["quality"] = quality
            save_kwargs["optimize"] = optimize

        if dpi:
            save_kwargs["dpi"] = (dpi, dpi)

        img.save(target_path, **save_kwargs)

        return {
            "success": True,
            "source_path": source_path,
            "target_path": target_path,
            "format": format.upper(),
            "size_bytes": os.path.getsize(target_path),
        }

    except Exception as e:
        return ErrorHandler.handle_exception(e, context=f"convert_image_{source_path}")


async def convert_pdf_to_images(
    pdf_path: str,
    output_directory: str,
    dpi: int = 300,
    format: str = "PNG",
    first_page: int | None = None,
    last_page: int | None = None,
    backend_manager: BackendManager | None = None,
    config: OCRConfig | None = None,
) -> dict[str, Any]:
    """
    Convert PDF pages to individual images.
    """
    logger.info(f"Converting PDF {pdf_path} to images")

    try:
        from pdf2image import convert_from_path

        if not os.path.exists(pdf_path):
            return ErrorHandler.create_error("FILE_NOT_FOUND", f"PDF not found: {pdf_path}").to_dict()

        os.makedirs(output_directory, exist_ok=True)

        poppler_path = None
        if config and getattr(config, "poppler_path", None):
            poppler_path = config.poppler_path

        images = convert_from_path(
            pdf_path,
            dpi=dpi,
            first_page=first_page,
            last_page=last_page,
            fmt=format.lower(),
            poppler_path=poppler_path,
        )

        saved_files = []
        for i, img in enumerate(images):
            page_num = (first_page or 1) + i
            out_file = os.path.join(output_directory, f"page_{page_num:03d}.{format.lower()}")
            img.save(out_file, format.upper())
            saved_files.append(out_file)

        return {
            "success": True,
            "pdf_path": pdf_path,
            "output_directory": output_directory,
            "files_created": len(saved_files),
            "files": saved_files,
        }
    except Exception as e:
        return ErrorHandler.handle_exception(e, context=f"pdf_to_images_{pdf_path}")


def _normalize_bbox(raw_bbox: Any, width_px: float, height_px: float) -> tuple[float, float, float, float] | None:
    """Normalize a bbox (list/tuple/dict, pixel or 0..1 normalized) to pixel (x0, y0, x1, y1)."""
    x0 = y0 = x1 = y1 = None
    if isinstance(raw_bbox, (list, tuple)) and len(raw_bbox) >= 4:
        try:
            x0, y0, x1, y1 = float(raw_bbox[0]), float(raw_bbox[1]), float(raw_bbox[2]), float(raw_bbox[3])
        except (TypeError, ValueError):
            return None
    elif isinstance(raw_bbox, dict):
        if all(k in raw_bbox for k in ("x0", "y0", "x1", "y1")):
            x0, y0, x1, y1 = (
                float(raw_bbox["x0"]),
                float(raw_bbox["y0"]),
                float(raw_bbox["x1"]),
                float(raw_bbox["y1"]),
            )
        elif all(k in raw_bbox for k in ("x", "y", "width", "height")):
            x0, y0 = float(raw_bbox["x"]), float(raw_bbox["y"])
            x1, y1 = x0 + float(raw_bbox["width"]), y0 + float(raw_bbox["height"])
        elif all(k in raw_bbox for k in ("left", "top", "width", "height")):
            x0, y0 = float(raw_bbox["left"]), float(raw_bbox["top"])
            x1, y1 = x0 + float(raw_bbox["width"]), y0 + float(raw_bbox["height"])
    if x0 is None or y0 is None or x1 is None or y1 is None:
        return None

    # Normalized [0..1] coordinates -> scale to page pixels
    if 0.0 <= x0 <= 1.05 and 0.0 <= y0 <= 1.05 and 0.0 <= x1 <= 1.05 and 0.0 <= y1 <= 1.05 and (x1 > 0 or y1 > 0):
        x0, x1 = x0 * width_px, x1 * width_px
        y0, y1 = y0 * height_px, y1 * height_px

    x0, x1 = max(0.0, min(x0, x1)), min(width_px, max(x0, x1))
    y0, y1 = max(0.0, min(y0, y1)), min(height_px, max(y0, y1))
    if (x1 - x0) < 1.0 or (y1 - y0) < 1.0:
        return None
    return (x0, y0, x1, y1)


def _extract_positioned_spans(
    ocr_res: dict[str, Any], width_px: float, height_px: float
) -> list[tuple[float, float, float, float, str]]:
    """Extract (x0, y0, x1, y1, text) spans from OCR backend results (words, lines, blocks, regions)."""
    spans: list[tuple[float, float, float, float, str]] = []
    for key in ("words", "lines", "blocks", "regions"):
        items = ocr_res.get(key)
        if not isinstance(items, list) or not items:
            continue
        for item in items:
            if not isinstance(item, dict):
                continue
            text = str(item.get("text") or item.get("content") or "").strip()
            if not text:
                continue
            bbox = _normalize_bbox(item.get("bbox") or item.get("box") or item.get("rect"), width_px, height_px)
            if bbox:
                spans.append((*bbox, text))
        if spans:
            break
    return spans


async def embed_ocr_text(
    image_path: str,
    output_path: str,
    ocr_backend: str = "auto",
    title: str | None = None,
    include_original_image: bool = True,
    backend_manager: BackendManager | None = None,
    config: OCRConfig | None = None,
) -> dict[str, Any]:
    """Create a searchable PDF by running OCR and embedding a word/block-aligned invisible text layer via PyMuPDF."""
    if not backend_manager:
        return ErrorHandler.create_error("INTERNAL_ERROR", "Backend manager missing").to_dict()

    try:
        import fitz
        from PIL import Image

        src = Path(image_path)
        if not src.exists():
            return ErrorHandler.create_error(
                "FILE_NOT_FOUND", message_override=f"Image not found: {image_path}"
            ).to_dict()

        ocr_res = await backend_manager.process_with_backend(
            backend_name=ocr_backend,
            image_path=str(src),
            mode="text",
        )
        if not ocr_res.get("success", True) and not ocr_res.get("text"):
            return ErrorHandler.create_error(
                "PROCESSING_FAILED",
                message_override=f"OCR failed before PDF embedding: {ocr_res.get('error', 'unknown error')}",
            ).to_dict()

        extracted_text = str(ocr_res.get("text") or ocr_res.get("markdown") or "").strip()

        with Image.open(src) as img:
            width_px, height_px = img.size

        out = Path(output_path)
        out.parent.mkdir(parents=True, exist_ok=True)

        doc = fitz.open()
        page = doc.new_page(width=float(width_px), height=float(height_px))
        rect = fitz.Rect(0, 0, float(width_px), float(height_px))

        if include_original_image:
            page.insert_image(rect, filename=str(src))

        render_mode = 3 if include_original_image else 0
        positioned = _extract_positioned_spans(ocr_res, float(width_px), float(height_px))
        aligned_count = 0

        if positioned:
            for x0, y0, x1, y1, span_text in positioned:
                box_h = max(6.0, y1 - y0)
                span_rect = fitz.Rect(x0, y0, x1, y1)
                if "\n" in span_text or len(span_text) > 60:
                    fontsize = max(6.0, min(14.0, box_h / max(1, span_text.count("\n") + 1) * 0.8))
                    page.insert_textbox(span_rect, span_text, fontsize=fontsize, render_mode=render_mode)
                else:
                    fontsize = max(6.0, min(48.0, box_h * 0.8))
                    baseline_y = min(float(height_px) - 1.0, y1 - box_h * 0.15)
                    page.insert_text(
                        fitz.Point(x0, baseline_y),
                        span_text,
                        fontsize=fontsize,
                        render_mode=render_mode,
                    )
                aligned_count += 1
            alignment_mode = "bbox_aligned"
        elif extracted_text:
            page.insert_textbox(
                rect,
                extracted_text,
                fontsize=max(8.0, min(14.0, height_px / 80.0)),
                render_mode=render_mode,
            )
            alignment_mode = "page_fallback"
        else:
            alignment_mode = "empty"

        if title:
            doc.set_metadata({"title": title, "creator": "ocr-mcp"})

        doc.save(str(out), garbage=3, deflate=True)
        doc.close()

        return {
            "success": True,
            "source_path": str(src),
            "output_path": str(out),
            "backend_used": ocr_res.get("backend", ocr_backend),
            "characters_embedded": len(extracted_text),
            "alignment_mode": alignment_mode,
            "aligned_spans": aligned_count,
            "include_original_image": include_original_image,
            "message": f"Created searchable PDF ({alignment_mode}, {aligned_count} spans) -> {out.name}",
        }
    except Exception as e:
        return ErrorHandler.handle_exception(e, context=f"embed_ocr_text_{image_path}")


def _parse_markdown_tables(text: str) -> list[list[list[str]]]:
    """Extract Markdown pipe tables as lists of rows (each row is a list of cell strings)."""
    tables: list[list[list[str]]] = []
    lines = text.splitlines()
    i = 0
    while i < len(lines):
        line = lines[i].strip()
        if line.startswith("|") and line.endswith("|") and i + 1 < len(lines):
            sep = lines[i + 1].strip()
            if sep.startswith("|") and "-" in sep:
                rows: list[list[str]] = []
                header_cells = [c.strip() for c in line.strip("|").split("|")]
                rows.append(header_cells)
                i += 2
                while i < len(lines):
                    row_line = lines[i].strip()
                    if not (row_line.startswith("|") and row_line.endswith("|")):
                        break
                    cells = [c.strip() for c in row_line.strip("|").split("|")]
                    rows.append(cells)
                    i += 1
                tables.append(rows)
                continue
        i += 1
    return tables


def build_docx_bytes(text: str, title: str | None = None) -> bytes:
    """Render Markdown/plain OCR text (including headings, lists, and pipe tables) into .docx bytes."""
    import io

    from docx import Document

    doc = Document()
    if title:
        doc.core_properties.title = title
        doc.add_heading(title, level=0)

    lines = text.splitlines()
    i = 0
    while i < len(lines):
        raw = lines[i]
        stripped = raw.strip()

        if not stripped:
            i += 1
            continue

        # Markdown table block
        if stripped.startswith("|") and stripped.endswith("|") and i + 1 < len(lines):
            sep = lines[i + 1].strip()
            if sep.startswith("|") and "-" in sep:
                rows: list[list[str]] = [[c.strip() for c in stripped.strip("|").split("|")]]
                i += 2
                while i < len(lines):
                    rl = lines[i].strip()
                    if not (rl.startswith("|") and rl.endswith("|")):
                        break
                    rows.append([c.strip() for c in rl.strip("|").split("|")])
                    i += 1
                col_count = max(len(r) for r in rows)
                table = doc.add_table(rows=len(rows), cols=col_count)
                table.style = "Table Grid"
                for r_idx, row in enumerate(rows):
                    for c_idx in range(col_count):
                        cell = table.cell(r_idx, c_idx)
                        cell.text = row[c_idx] if c_idx < len(row) else ""
                        if r_idx == 0 and cell.paragraphs and cell.paragraphs[0].runs:
                            cell.paragraphs[0].runs[0].bold = True
                continue

        # Headings
        if stripped.startswith("### "):
            doc.add_heading(stripped[4:].strip(), level=3)
        elif stripped.startswith("## "):
            doc.add_heading(stripped[3:].strip(), level=2)
        elif stripped.startswith("# "):
            doc.add_heading(stripped[2:].strip(), level=1)
        elif stripped.startswith(("- ", "* ")):
            doc.add_paragraph(stripped[2:].strip(), style="List Bullet")
        else:
            doc.add_paragraph(stripped)
        i += 1

    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


async def export_text_to_docx(text: str, output_path: str, title: str | None = None) -> dict[str, Any]:
    """Write OCR text/Markdown to a formatted .docx file."""
    try:
        out = Path(output_path)
        out.parent.mkdir(parents=True, exist_ok=True)
        payload = build_docx_bytes(text, title=title)
        out.write_bytes(payload)
        return {
            "success": True,
            "output_path": str(out),
            "size_bytes": len(payload),
            "message": f"Exported DOCX ({len(payload)} bytes) -> {out.name}",
        }
    except Exception as e:
        return ErrorHandler.handle_exception(e, context=f"export_text_to_docx_{output_path}")


def build_xlsx_bytes(text: str, title: str | None = None) -> bytes:
    """Export Markdown tables (or structured lines fallback) from OCR text into .xlsx bytes."""
    import io

    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill

    wb = Workbook()
    tables = _parse_markdown_tables(text)
    header_font = Font(bold=True, color="FFFFFF")
    header_fill = PatternFill(start_color="1E3A8A", end_color="1E3A8A", fill_type="solid")

    if tables:
        for idx, rows in enumerate(tables):
            ws = wb.active if idx == 0 else wb.create_sheet(title=f"Table {idx + 1}")
            if idx == 0:
                ws.title = "Table 1"
            for r_idx, row in enumerate(rows, start=1):
                for c_idx, val in enumerate(row, start=1):
                    cell = ws.cell(row=r_idx, column=c_idx, value=val)
                    if r_idx == 1:
                        cell.font = header_font
                        cell.fill = header_fill
            for col in ws.columns:
                max_len = max((len(str(c.value or "")) for c in col), default=10)
                ws.column_dimensions[col[0].column_letter].width = min(60, max(12, max_len + 3))
    else:
        ws = wb.active
        ws.title = (title or "OCR Text")[:31]
        ws.cell(row=1, column=1, value="Line").font = header_font
        ws.cell(row=1, column=1).fill = header_fill
        ws.cell(row=1, column=2, value="Content").font = header_font
        ws.cell(row=1, column=2).fill = header_fill
        row_num = 2
        for line in text.splitlines():
            if line.strip():
                ws.cell(row=row_num, column=1, value=row_num - 1)
                ws.cell(row=row_num, column=2, value=line.strip())
                row_num += 1
        ws.column_dimensions["A"].width = 8
        ws.column_dimensions["B"].width = 80

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


async def export_text_to_xlsx(text: str, output_path: str, title: str | None = None) -> dict[str, Any]:
    """Write detected Markdown tables (or lines fallback) from OCR text to an .xlsx workbook."""
    try:
        out = Path(output_path)
        out.parent.mkdir(parents=True, exist_ok=True)
        payload = build_xlsx_bytes(text, title=title)
        out.write_bytes(payload)
        return {
            "success": True,
            "output_path": str(out),
            "size_bytes": len(payload),
            "tables_exported": len(_parse_markdown_tables(text)),
            "message": f"Exported XLSX ({len(payload)} bytes) -> {out.name}",
        }
    except Exception as e:
        return ErrorHandler.handle_exception(e, context=f"export_text_to_xlsx_{output_path}")
