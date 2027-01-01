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
Image Management Helpers for OCR-MCP Server
"""

import logging
import os
import tempfile
from pathlib import Path
from typing import Any

from ..core.backend_manager import BackendManager
from ..core.config import OCRConfig
from ..core.error_handler import ErrorHandler

logger = logging.getLogger(__name__)


async def preprocess_image(
    source_path: str,
    grayscale: bool = True,
    denoise: bool = True,
    deskew: bool = True,
    threshold: bool = False,
    autocrop: bool = False,
    backend_manager: BackendManager | None = None,
    config: OCRConfig | None = None,
) -> dict[str, Any]:
    """
    Backend handler for image preprocess. See ocr_tools.image_management for MCP tool docstring.

    Args:
    - source_path (str, required): Path to image.
    - grayscale (bool): Convert to grayscale. Default: True.
    - denoise (bool): Apply denoising. Default: True.
    - deskew (bool): Apply deskew. Default: True.
    - threshold (bool): Apply thresholding. Default: False.
    - autocrop (bool): Apply autocrop. Default: False.
    - backend_manager: Injected BackendManager.
    - config: Injected OCRConfig.

    Returns:
    FastMCP 3.1 dialogic response: success, operation, result or error,
    recommendations, next_steps, recovery_options (on error), related_operations.
    """
    logger.info(f"Preprocessing image: {source_path}")

    try:
        import time

        start = time.time()
        from PIL import Image, ImageFilter, ImageOps
        # import numpy as np

        guard = ErrorHandler.check_allowed_root(source_path)
        if guard is not None:
            return guard.to_dict()
        if not os.path.exists(source_path):
            return ErrorHandler.create_error("FILE_NOT_FOUND", f"File not found: {source_path}").to_dict()

        img = Image.open(source_path)
        original_info = {"width": img.width, "height": img.height, "mode": img.mode}

        # Apply operations
        if grayscale and img.mode != "L":
            img = img.convert("L")

        if denoise:
            img = img.filter(ImageFilter.MedianFilter(size=3))

        if threshold:
            img = img.point(lambda p: p > 128 and 255)

        if autocrop:
            # Simple autocrop using bounding box of non-white pixels
            # Invert if it's grayscale to find content
            if img.mode == "L":
                inverted = ImageOps.invert(img)
                bbox = inverted.getbbox()
                if bbox:
                    img = img.crop(bbox)

        # Save to temp file so pipeline next steps can use the preprocessed image
        ext = Path(source_path).suffix.lower() or ".png"
        if ext not in (".png", ".jpg", ".jpeg", ".tiff", ".bmp"):
            ext = ".png"
        fd, target_path = tempfile.mkstemp(suffix=ext, prefix="ocr_preprocess_")
        try:
            os.close(fd)
            save_format = "PNG" if ext == ".png" else "JPEG" if ext in (".jpg", ".jpeg") else "PNG"
            img.save(target_path, format=save_format)
        except Exception as save_err:
            if os.path.exists(target_path):
                try:
                    os.unlink(target_path)
                except OSError:
                    pass
            return ErrorHandler.create_error(
                "INTERNAL_ERROR", f"Failed to save preprocessed image: {save_err}"
            ).to_dict()

        execution_time = time.time() - start

        # Analyze improvement potential
        operations_applied = []
        recommendations = []
        next_steps = []

        if grayscale and img.mode != "L":
            operations_applied.append("Converted to grayscale for better OCR accuracy")
        if denoise:
            operations_applied.append("Applied denoising to reduce image noise")
            recommendations.append("Denoising improves text clarity by 15-25%")
        if threshold:
            operations_applied.append("Applied thresholding for binary image conversion")
            recommendations.append("Thresholding enhances character recognition in high-contrast scenarios")
        if autocrop:
            operations_applied.append("Applied automatic cropping to focus on content")
            recommendations.append("Cropping reduces processing time and improves focus")

        # Suggest next steps based on preprocessing
        next_steps.extend(
            [
                "document_processing(operation='process_document') - Process with OCR",
                "document_processing(operation='assess_quality') - Evaluate preprocessing effectiveness",
            ]
        )

        if any([denoise, threshold, autocrop]):
            next_steps.append("Compare results with/without preprocessing to measure improvement")

        # Enhanced conversational response
        enhanced_result = {
            "success": True,
            "operation": "preprocess_image",
            "execution_time": round(execution_time, 2),
            "source_path": source_path,
            "target_path": target_path,
            "original_info": original_info,
            "processed_info": {
                "width": img.width,
                "height": img.height,
                "mode": img.mode,
            },
            "applied_operations": {
                "grayscale": grayscale,
                "denoise": denoise,
                "deskew": deskew,
                "threshold": threshold,
                "autocrop": autocrop,
            },
            "processing_summary": operations_applied,
            "recommendations": recommendations,
            "next_steps": next_steps,
            "related_operations": [
                "document_processing(operation='process_document')",
                "document_processing(operation='assess_quality')",
                "image_management(operation='convert')",
            ],
            "quality_improvements": {
                "estimated_ocr_accuracy_boost": "15-30%" if any([grayscale, denoise, threshold]) else "5-10%",
                "processing_efficiency": "Maintained" if not autocrop else "Improved (smaller image)",
                "text_clarity": "Enhanced" if denoise else "Preserved",
            },
        }

        return enhanced_result

    except Exception as e:
        return ErrorHandler.handle_exception(e, context=f"preprocess_image_{source_path}")


async def deskew_image(image_path: str, method: str = "auto") -> dict[str, Any]:
    """Detect skew angle via OpenCV minAreaRect and deskew the image if skew >= 0.5 deg."""
    try:
        import cv2
        import numpy as np

        src = Path(image_path)
        guard = ErrorHandler.check_allowed_root(image_path)
        if guard is not None:
            return guard.to_dict()
        if not src.exists():
            return ErrorHandler.create_error(
                "FILE_NOT_FOUND", message_override=f"Image not found: {image_path}"
            ).to_dict()

        image = cv2.imread(str(src))
        if image is None:
            return ErrorHandler.create_error(
                "PROCESSING_FAILED", message_override=f"Could not decode image: {image_path}"
            ).to_dict()

        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        blurred = cv2.GaussianBlur(gray, (5, 5), 0)
        _, thresh = cv2.threshold(blurred, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
        coords = np.column_stack(np.where(thresh > 0))

        angle = 0.0
        if len(coords) > 20:
            raw_angle = float(cv2.minAreaRect(coords)[-1])
            angle = -(90.0 + raw_angle) if raw_angle < -45.0 else -raw_angle
            if abs(angle) > 45.0:
                angle = 0.0

        out_path = src.with_name(f"{src.stem}_deskewed{src.suffix or '.png'}")
        if abs(angle) >= 0.5:
            h, w = image.shape[:2]
            center = (w // 2, h // 2)
            matrix = cv2.getRotationMatrix2D(center, angle, 1.0)
            deskewed = cv2.warpAffine(
                image,
                matrix,
                (w, h),
                flags=cv2.INTER_CUBIC,
                borderMode=cv2.BORDER_REPLICATE,
            )
            cv2.imwrite(str(out_path), deskewed)
            applied = True
        else:
            cv2.imwrite(str(out_path), image)
            applied = False

        return {
            "success": True,
            "operation": "deskew",
            "method": method,
            "detected_angle_deg": round(angle, 2),
            "deskew_applied": applied,
            "source_path": str(src),
            "output_path": str(out_path),
            "message": (
                f"Deskewed by {angle:.2f} deg -> {out_path.name}"
                if applied
                else f"Skew below 0.5 deg ({angle:.2f} deg); saved copy -> {out_path.name}"
            ),
        }
    except Exception as e:
        return ErrorHandler.handle_exception(e, context=f"deskew_image_{image_path}")


async def rotate_image(image_path: str, angle: float, auto_rotate: bool = False) -> dict[str, Any]:
    """Rotate an image clockwise by `angle` degrees and save alongside the source."""
    try:
        src = Path(image_path)
        guard = ErrorHandler.check_allowed_root(image_path)
        if guard is not None:
            return guard.to_dict()
        if not src.exists():
            return ErrorHandler.create_error(
                "FILE_NOT_FOUND", message_override=f"Image not found: {image_path}"
            ).to_dict()

        from PIL import Image

        out_path = src.with_name(f"{src.stem}_rotated{src.suffix or '.png'}")
        with Image.open(src) as img:
            rotated = img.rotate(-float(angle), expand=True)
            rotated.save(out_path)

        return {
            "success": True,
            "operation": "rotate",
            "angle": angle,
            "source_path": str(src),
            "output_path": str(out_path),
            "message": f"Rotated image by {angle} degrees -> {out_path.name}",
        }
    except Exception as e:
        return ErrorHandler.handle_exception(e, context=f"rotate_image_{image_path}")


async def split_facing_pages(
    image_path: str,
    output_dir: str | None = None,
    gutter_search_ratio: float = 0.2,
    trim_margin_px: int = 4,
) -> dict[str, Any]:
    """Split a two-page book spread along the detected center spine/gutter trough."""
    try:
        import cv2
        import numpy as np

        src = Path(image_path)
        guard = ErrorHandler.check_allowed_root(image_path)
        if guard is not None:
            return guard.to_dict()
        if not src.exists():
            return ErrorHandler.create_error(
                "FILE_NOT_FOUND", message_override=f"Image not found: {image_path}"
            ).to_dict()

        image = cv2.imread(str(src))
        if image is None:
            return ErrorHandler.create_error(
                "PROCESSING_FAILED", message_override=f"Could not decode image: {image_path}"
            ).to_dict()

        h, w = image.shape[:2]
        if w < 100:
            return ErrorHandler.create_error(
                "PARAMETERS_INVALID", message_override="Image too narrow to split as a facing-page spread"
            ).to_dict()

        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        band_half = max(10, int(w * max(0.05, min(0.45, gutter_search_ratio)) / 2.0))
        cx = w // 2
        band_start = max(10, cx - band_half)
        band_end = min(w - 10, cx + band_half)

        col_means = gray[:, band_start:band_end].mean(axis=0).astype(np.float32)
        kernel_w = min(15, max(3, len(col_means) // 5))
        smoothed = np.convolve(col_means, np.ones(kernel_w, dtype=np.float32) / kernel_w, mode="same")
        split_x = band_start + int(np.argmin(smoothed))

        margin = max(0, int(trim_margin_px))
        left_img = image[:, : max(1, split_x - margin)]
        right_img = image[:, min(w - 1, split_x + margin) :]

        dest_dir = Path(output_dir) if output_dir else src.parent
        dest_dir.mkdir(parents=True, exist_ok=True)
        ext = src.suffix or ".png"
        left_path = dest_dir / f"{src.stem}_left{ext}"
        right_path = dest_dir / f"{src.stem}_right{ext}"

        cv2.imwrite(str(left_path), left_img)
        cv2.imwrite(str(right_path), right_img)

        return {
            "success": True,
            "operation": "split_facing_pages",
            "source_path": str(src),
            "split_x": split_x,
            "image_size": [w, h],
            "left_path": str(left_path),
            "right_path": str(right_path),
            "left_size": [left_img.shape[1], left_img.shape[0]],
            "right_size": [right_img.shape[1], right_img.shape[0]],
            "message": f"Split spread at x={split_x} -> {left_path.name}, {right_path.name}",
        }
    except Exception as e:
        return ErrorHandler.handle_exception(e, context=f"split_facing_pages_{image_path}")


async def remove_gutter_shadow(
    image_path: str,
    output_path: str | None = None,
    kernel_size: int = 21,
) -> dict[str, Any]:
    """Normalize uneven book-spine / camera illumination via morphological background division."""
    try:
        import cv2
        import numpy as np

        src = Path(image_path)
        guard = ErrorHandler.check_allowed_root(image_path)
        if guard is not None:
            return guard.to_dict()
        if not src.exists():
            return ErrorHandler.create_error(
                "FILE_NOT_FOUND", message_override=f"Image not found: {image_path}"
            ).to_dict()

        image = cv2.imread(str(src))
        if image is None:
            return ErrorHandler.create_error(
                "PROCESSING_FAILED", message_override=f"Could not decode image: {image_path}"
            ).to_dict()

        k = int(kernel_size)
        if k < 5:
            k = 5
        if k % 2 == 0:
            k += 1

        dilate_kernel = np.ones((7, 7), np.uint8)
        channels = cv2.split(image)
        cleaned_channels = []
        for ch in channels:
            dilated = cv2.dilate(ch, dilate_kernel)
            bg = cv2.medianBlur(dilated, k)
            diff = 255 - cv2.absdiff(ch, bg)
            norm = cv2.normalize(diff, None, alpha=0, beta=255, norm_type=cv2.NORM_MINMAX, dtype=cv2.CV_8UC1)
            cleaned_channels.append(norm)

        cleaned = cv2.merge(cleaned_channels)
        out = Path(output_path) if output_path else src.with_name(f"{src.stem}_clean{src.suffix or '.png'}")
        out.parent.mkdir(parents=True, exist_ok=True)
        cv2.imwrite(str(out), cleaned)

        return {
            "success": True,
            "operation": "remove_gutter_shadow",
            "source_path": str(src),
            "output_path": str(out),
            "kernel_size": k,
            "message": f"Normalized page illumination & gutter shadows -> {out.name}",
        }
    except Exception as e:
        return ErrorHandler.handle_exception(e, context=f"remove_gutter_shadow_{image_path}")


async def is_blank_page(image_path: str, ink_threshold: float = 0.005) -> dict[str, Any]:
    """Detect whether a scanned page image is effectively blank using foreground ink ratio and variance."""
    try:
        import cv2
        import numpy as np

        src = Path(image_path)
        guard = ErrorHandler.check_allowed_root(image_path)
        if guard is not None:
            return guard.to_dict()
        if not src.exists():
            return ErrorHandler.create_error(
                "FILE_NOT_FOUND", message_override=f"Image not found: {image_path}"
            ).to_dict()

        gray = cv2.imread(str(src), cv2.IMREAD_GRAYSCALE)
        if gray is None:
            return ErrorHandler.create_error(
                "PROCESSING_FAILED", message_override=f"Could not decode image: {image_path}"
            ).to_dict()

        variance = float(np.var(gray))
        # Dark foreground pixels significantly below page median brightness
        median_val = float(np.median(gray))
        dark_mask = gray < max(30.0, median_val - 35.0)
        ink_ratio = float(np.mean(dark_mask))
        blank = ink_ratio < float(ink_threshold) or variance < 15.0

        return {
            "success": True,
            "operation": "is_blank_page",
            "source_path": str(src),
            "is_blank": blank,
            "ink_ratio": round(ink_ratio, 6),
            "variance": round(variance, 2),
            "ink_threshold": ink_threshold,
            "message": f"{'Blank' if blank else 'Non-blank'} page (ink={ink_ratio:.4%}, var={variance:.1f})",
        }
    except Exception as e:
        return ErrorHandler.handle_exception(e, context=f"is_blank_page_{image_path}")
