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
OCR-MCP Web Application Backend
FastAPI server providing web interface for OCR-MCP functionality
"""

import asyncio
import collections
import concurrent.futures
import json
import logging
import os
import tempfile
import time
import uuid
from contextlib import AsyncExitStack, asynccontextmanager
from pathlib import Path
from typing import Any

import httpx
import uvicorn
from fastapi import APIRouter, BackgroundTasks, FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image
from pydantic import BaseModel, Field


class MistralSettingsUpdate(BaseModel):
    """``api_key``: omit to leave unchanged; send empty string to clear."""

    api_key: str | None = None
    base_url: str | None = None


class MistralTestRequest(BaseModel):
    """Optional overrides for a one-off test (unsaved key in the form)."""

    api_key: str | None = None
    base_url: str | None = None


class BackendProbeRequest(BaseModel):
    """Probe one OCR backend: availability, optional model load, tiny sample image."""

    backend: str


# Single-thread executor for WIA: COM is thread-affine; one STA thread for all scanner ops.
_wia_executor = concurrent.futures.ThreadPoolExecutor(max_workers=1, thread_name_prefix="wia_sta")

# Module-level singleton variables for FastAPI dependencies
FILE_DEPENDENCY = File()
FILE_LIST_DEPENDENCY = File()

# Max jobs to retain (prevents unbounded growth)
MAX_PROCESSING_JOBS = 500

# Server start timestamp for uptime reporting
_SERVER_START_TS = time.time()


def _prune_old_jobs():
    """Remove oldest completed/failed jobs when over limit."""
    if len(processing_jobs) <= MAX_PROCESSING_JOBS:
        return
    completed = [k for k, v in processing_jobs.items() if v.get("status") in ("completed", "failed")]
    to_remove = min(len(completed), len(processing_jobs) - MAX_PROCESSING_JOBS)
    if to_remove <= 0:
        return
    for k in completed[:to_remove]:
        processing_jobs.pop(k, None)


def _silence_third_party_loggers() -> None:
    """Raise log level for chatty libraries (HF, httpx, comtypes, …) on console and parents.

    Set ``OCR_VERBOSE_THIRD_PARTY_LOGS=1`` to keep their default verbosity.
    """
    if os.environ.get("OCR_VERBOSE_THIRD_PARTY_LOGS", "").strip().lower() in (
        "1",
        "true",
        "yes",
    ):
        return
    level = logging.WARNING
    for name in (
        "comtypes",
        "comtypes.client",
        "comtypes.client._code_cache",
        "httpx",
        "httpcore",
        "h11",
        "huggingface_hub",
        "transformers",
        "urllib3",
        "filelock",
        "PIL",
        "Pillow",
        "sentence_transformers",
        "torch",
        "torchvision",
        "accelerate",
        "bitsandbytes",
        "safetensors",
        "uvicorn.access",
        "multipart",
    ):
        logging.getLogger(name).setLevel(level)


class _RingNoiseFilter(logging.Filter):
    """Keep the webapp log ring focused on this app (not HF/httpx/comtypes spam)."""

    _DENY_PREFIXES = (
        "httpx",
        "httpcore",
        "huggingface_hub",
        "transformers",
        "urllib3",
        "comtypes",
        "h11",
        "filelock",
        "PIL",
        "Pillow",
        "sentence_transformers",
        "torch",
        "torchvision",
        "accelerate",
        "bitsandbytes",
        "safetensors",
        "uvicorn.access",
        "multipart",
    )

    def filter(self, record: logging.LogRecord) -> bool:
        if os.environ.get("OCR_WEBAPP_LOG_RING_ALL", "").strip().lower() in (
            "1",
            "true",
            "yes",
        ):
            return True
        name = record.name or ""
        for p in self._DENY_PREFIXES:
            if name == p or name.startswith(f"{p}."):
                return False
        return True


# Configure logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)
_silence_third_party_loggers()

# In-memory ring buffer for the webapp Logger page (last N formatted lines)
MAX_SERVER_LOG_LINES = 500
_server_log_lines: collections.deque[str] = collections.deque(maxlen=MAX_SERVER_LOG_LINES)


class _RingMemoryHandler(logging.Handler):
    """Append formatted log records to an in-memory deque for /api/server_logs."""

    def emit(self, record: logging.LogRecord) -> None:
        try:
            _server_log_lines.append(self.format(record))
        except Exception:
            # Stderr via logging internals; avoids recursion into this handler
            self.handleError(record)


_mem_handler = _RingMemoryHandler()
_mem_handler.setLevel(logging.INFO)
_mem_handler.addFilter(_RingNoiseFilter())
_mem_handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
logging.getLogger().addHandler(_mem_handler)


@asynccontextmanager
async def app_lifespan(app_instance: FastAPI):
    """FastAPI lifespan manager replacing deprecated on_event handlers."""
    if demo_mode:
        logger.info("Running in demo mode")
    else:
        _silence_third_party_loggers()
        logger.info("Backend starting (real mode)...")

    # Compose the mounted MCP sub-app lifespan so its session manager starts.
    # Mounting alone never runs it (fleet BUG-038; pattern matches arxiv-mcp:
    # `async with mcp_http.lifespan(app):`). _mcp_http is bound at import time
    # below; the lifespan executes later, so the late binding is safe. A compose
    # failure only warns and serves REST (status quo, never a new crash).
    stack = AsyncExitStack()
    mcp_http = globals().get("_mcp_http")
    if mcp_http is not None:
        try:
            await stack.enter_async_context(mcp_http.lifespan(app_instance))
            logger.info("MCP sub-app lifespan composed")
        except Exception as _mcp_ls_err:
            logger.warning("MCP sub-app lifespan not composed, serving REST only: %s", _mcp_ls_err)
    try:
        yield
    finally:
        # Cleanup on shutdown
        for _jid, job in list(processing_jobs.items()):
            for key in ("file_path", "file_paths"):
                paths = job.get(key)
                if paths is None:
                    continue
                for path in paths if isinstance(paths, list) else [paths]:
                    try:
                        if path and os.path.exists(path):
                            os.unlink(path)
                    except OSError:
                        logger.debug("suppressed OSError in app_lifespan", exc_info=True)
        await stack.aclose()


# Initialize FastAPI app
app = FastAPI(
    title="OCR-MCP Web Interface",
    description="Web interface for OCR-MCP document processing",
    version="0.1.0",
    lifespan=app_lifespan,
)

# Mount FastMCP streamable HTTP endpoint (dual transport: REST + MCP on one port)
_mcp_http = None
try:
    from ocr_mcp.server import app as _mcp

    # path="/": the sub-app serves the MCP endpoint at its own root; the parent
    # mount point supplies the /mcp prefix. Without it the endpoint lands at
    # /mcp/mcp while clients call /mcp (fleet BUG-008).
    _mcp_http = _mcp.http_app(path="/")
    app.mount("/mcp", _mcp_http, name="mcp")
    logger.info("MCP streamable HTTP mounted at /mcp")
except Exception as _mcp_err:
    logger.warning("Failed to mount MCP HTTP endpoint: %s", _mcp_err)


class _McpBarePathMiddleware:
    """Rewrite the bare `/mcp` path to `/mcp/` before routing.

    A Starlette Mount("/mcp") only matches `/mcp/*`; the bare client URL falls
    through to unrelated handlers (405). The middleware fixes that without
    touching any route table.
    """

    def __init__(self, inner):
        self.inner = inner

    async def __call__(self, scope, receive, send):
        if scope.get("type") == "http" and scope.get("path") == "/mcp":
            scope = dict(scope)
            scope["path"] = "/mcp/"
        await self.inner(scope, receive, send)


app.add_middleware(_McpBarePathMiddleware)

# Fleet Apps hub (APPS_PAGE_STANDARD.md v3 — vendored, do not hand-edit the
# modules). Standard /api/apps* live alongside the legacy custom
# /api/fleet/apps endpoint below. Router (not bare app) so the /api prefix
# matches the frontend + Vite proxy, same as the arxiv-mcp pilot.
from ocr_mcp.services.apps_routes import register_apps_routes as _register_apps_routes

_apps_router = APIRouter(prefix="/api")
_register_apps_routes(_apps_router)
app.include_router(_apps_router)

# Configure CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:10858",
        "http://127.0.0.1:10858",
        "http://tauri.localhost",
        "https://tauri.localhost",
        "tauri://localhost",
    ],
    allow_origin_regex=r"https?://(?:[a-zA-Z0-9-]+\.ts\.net|.*?\.tail-[a-f0-9]+\.ts\.net|tauri\.localhost|localhost|127\.0\.0\.1|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|100\.\d{1,3}\.\d{1,3}\.\d{1,3})(?::\d+)?$|^tauri://localhost$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Mount static files and React app
# Get the correct path relative to this script's location
script_dir = Path(__file__).parent
project_root = script_dir.parent
dist_dir = project_root / "web_sota" / "dist"

# React app will be mounted at the end of the file after all API routes

# Keep templates as None since we're serving the React app directly
templates = None

# Initialize MCP client

demo_mode = False  # Real scanner functionality enabled

# Global state for processing jobs
processing_jobs: dict[str, dict[str, Any]] = {}

# Initialize BackendManager globally
backend_manager = None
scanner_manager = None

# Pip auto-install for torch/transformers/Paddle runs inside run_ocr_startup_bootstrap when
# OCR_AUTO_INSTALL_DEPS=1 (see ocr_mcp.utils.startup_bootstrap).

try:
    from ocr_mcp.backends.scanner.scanner_manager import ScannerManager
    from ocr_mcp.backends.scanner.wia_scanner import ScanSettings
    from ocr_mcp.core.backend_manager import BackendManager
    from ocr_mcp.core.config import OCRConfig
    from ocr_mcp.utils.startup_bootstrap import run_ocr_startup_bootstrap

    config = OCRConfig()
    try:
        run_ocr_startup_bootstrap(config)
    except Exception as boot_e:
        logger.debug("OCR startup bootstrap: %s", boot_e)
    backend_manager = BackendManager(config)

    # Initialize Scanner Manager
    scanner_manager = ScannerManager()

    logger.info("Global BackendManager and ScannerManager initialized")
except Exception as e:
    import traceback

    logger.error("Failed to initialize global managers: %s", e)
    traceback.print_exc()


# Remove the home route since the React app is now served statically
# The frontend will handle all non-API routes


@app.get("/api/health")
async def health_check():
    """Health check endpoint"""
    if demo_mode:
        return {
            "status": "healthy",
            "mcp_connected": True,
            "mcp_status": "demo_mode",
            "demo_mode": True,
            "instructions": (
                "Running in demo mode - start OCR-MCP server for full functionality: python -m src.ocr_mcp.server"
            ),
            "version": "0.1.0",
        }

    return {
        "status": "healthy" if backend_manager else "degraded",
        "backend_initialized": backend_manager is not None,
        "scanner_initialized": scanner_manager is not None,
        "demo_mode": False,
        "version": "0.1.0",
    }


@app.get("/api/v1/health")
async def health_check_v1():
    """Health check endpoint (CUA-NSIS smoke standard shape)."""
    if demo_mode:
        return {"status": "ok", "server": "ocr-mcp", "version": "0.1.0", "demo_mode": True}

    return {
        "status": "ok" if backend_manager else "degraded",
        "server": "ocr-mcp",
        "version": "0.1.0",
        "uptime_seconds": int(time.time() - _SERVER_START_TS),
        "tool_count": await _count_mcp_tools(),
        "providers": {
            "wia": bool(scanner_manager and scanner_manager.is_available()),
            "backend_initialized": backend_manager is not None,
        },
    }


@app.get("/health")
async def health_check_root():
    """Bare-path alias for the fleet launcher probe (fleet-start HealthPath)."""
    return await health_check_v1()


@app.post("/api/shutdown")
async def shutdown_backend(background: BackgroundTasks):
    """Orderly exit for launchers/service managers: 200 now, exit ~500 ms later."""
    import asyncio as _asyncio

    async def _delayed_exit():
        await _asyncio.sleep(0.5)
        os._exit(0)

    background.add_task(_delayed_exit)
    return {"status": "shutting_down", "server": "ocr-mcp"}


@app.get("/api/v1/system/info")
async def system_info_v1():
    """System info (CUA feature smoke path)."""
    import platform

    return {
        "success": True,
        "server": "ocr-mcp",
        "version": "0.1.0",
        "platform": platform.platform(),
        "python": platform.python_version(),
        "backend_initialized": backend_manager is not None,
        "scanner_initialized": scanner_manager is not None,
        "uptime_seconds": int(time.time() - _SERVER_START_TS),
    }


async def _count_mcp_tools() -> int:
    try:
        from ocr_mcp.server import app as _mcp

        return len(await _mcp.list_tools())
    except Exception:
        return 0


@app.get("/api/v1/diagnostics")
async def diagnostics_v1():
    """Tool list + system info (CUA-NSIS smoke standard)."""
    import platform

    try:
        from ocr_mcp.server import app as _mcp

        tools = await _mcp.list_tools()
        tool_names = [getattr(t, "name", str(t)) for t in tools]
        tool_count = len(tool_names)
    except Exception as e:
        tool_names = []
        tool_count = 0
        logger.warning("Diagnostics tool list failed: %s", e)

    return {
        "status": "ok",
        "server": "ocr-mcp",
        "version": "0.1.0",
        "uptime_seconds": int(time.time() - _SERVER_START_TS),
        "tool_count": tool_count,
        "tools": [{"name": n} for n in sorted(tool_names)],
        "system": {
            "windows": platform.system().lower() == "windows",
            "platform": platform.platform(),
            "python": platform.python_version(),
        },
        "errors": [],
    }


@app.get("/api/server_logs")
async def get_server_logs(limit: int = 200):
    """Recent backend log lines for the webapp Logger page (in-memory ring buffer)."""
    lim = max(1, min(limit, MAX_SERVER_LOG_LINES))
    lines = list(_server_log_lines)[-lim:]
    logger.debug(
        "server_logs request limit_param=%s effective=%s returned=%s buffer_total=%s",
        limit,
        lim,
        len(lines),
        len(_server_log_lines),
    )
    return {"lines": lines, "count": len(lines), "max": MAX_SERVER_LOG_LINES}


def _crop_scanned_region_sync(
    file_path: Path, x: int, y: int, width: int, height: int, job_id: str, scans_dir: Path
) -> tuple[str, str]:
    """Crop a region from a scan on disk; return (crop_filename, absolute_crop_path_str)."""
    with Image.open(file_path) as img:
        left = max(0, x)
        top = max(0, y)
        right = min(img.width, x + width)
        bottom = min(img.height, y + height)

        if right <= left or bottom <= top:
            raise ValueError("Invalid crop dimensions")

        cropped_img = img.crop((left, top, right, bottom))
        crop_filename = f"crop_{job_id}.png"
        crop_path = scans_dir / crop_filename
        cropped_img.save(crop_path, format="PNG")
    return crop_filename, str(crop_path)


@app.post("/api/upload")
async def upload_file(
    background_tasks: BackgroundTasks,
    file: UploadFile = FILE_DEPENDENCY,
    ocr_mode: str = Form("text"),
    backend: str = Form("auto"),
    math: bool = Form(False),
):
    """Upload and process a file"""
    try:
        # Create temporary file
        with tempfile.NamedTemporaryFile(delete=False, suffix=Path(file.filename).suffix) as temp_file:
            content = await file.read()
            temp_file.write(content)
            temp_file_path = temp_file.name

        _prune_old_jobs()
        job_id = f"job_{uuid.uuid4().hex[:12]}"

        # Store job info
        processing_jobs[job_id] = {
            "status": "processing",
            "filename": file.filename,
            "file_path": temp_file_path,
            "ocr_mode": ocr_mode,
            "backend": backend,
            "result": None,
            "error": None,
        }

        # Use real OCR when backend_manager is available; only use demo if explicitly enabled
        if backend_manager and backend_manager.get_available_backends():
            background_tasks.add_task(process_file_background, job_id, temp_file_path, ocr_mode, backend, math=math)
        elif demo_mode:
            background_tasks.add_task(process_file_demo, job_id, temp_file_path, file.filename, ocr_mode, backend)
        else:
            processing_jobs.pop(job_id, None)
            try:
                os.unlink(temp_file_path)
            except OSError:
                logger.debug("suppressed OSError cleaning temp upload", exc_info=True)
            raise HTTPException(
                status_code=503,
                detail="No OCR backends are currently available. Check Status or Settings to enable a backend.",
            )

        return {"job_id": job_id, "status": "processing"}

    except Exception as e:
        logger.error(f"Failed to upload file: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


@app.get("/api/job/{job_id}")
async def get_job_status(job_id: str):
    """Get processing job status"""
    if job_id not in processing_jobs:
        raise HTTPException(
            status_code=404,
            detail=(
                "Job not found — it may have been pruned after many newer jobs, "
                "or the server was restarted (in-memory jobs are not persisted)."
            ),
        )

    job = processing_jobs[job_id]
    return {
        "job_id": job_id,
        "status": job["status"],
        "filename": job["filename"],
        "result": job["result"],
        "error": job["error"],
    }


@app.post("/api/process_batch")
async def process_batch(
    background_tasks: BackgroundTasks,
    files: list[UploadFile] = FILE_LIST_DEPENDENCY,
    ocr_mode: str = Form("text"),
    backend: str = Form("auto"),
):
    """Process multiple files in batch"""
    try:
        file_paths = []
        filenames = []

        for file in files:
            with tempfile.NamedTemporaryFile(delete=False, suffix=Path(file.filename).suffix) as temp_file:
                content = await file.read()
                temp_file.write(content)
                file_paths.append(temp_file.name)
                filenames.append(file.filename)

        _prune_old_jobs()
        job_id = f"batch_job_{uuid.uuid4().hex[:12]}"

        # Store job info
        processing_jobs[job_id] = {
            "status": "processing",
            "filenames": filenames,
            "file_paths": file_paths,
            "ocr_mode": ocr_mode,
            "backend": backend,
            "result": None,
            "error": None,
        }

        # Use real OCR when backend_manager is available; only use demo if explicitly enabled
        if backend_manager and backend_manager.get_available_backends():
            background_tasks.add_task(process_batch_background, job_id, file_paths, ocr_mode, backend)
        elif demo_mode:
            background_tasks.add_task(process_batch_demo, job_id, file_paths, filenames, ocr_mode, backend)
        else:
            processing_jobs.pop(job_id, None)
            for p in file_paths:
                try:
                    os.unlink(p)
                except OSError:
                    logger.debug("suppressed OSError cleaning batch upload", exc_info=True)
            raise HTTPException(
                status_code=503,
                detail="No OCR backends are currently available. Check Status or Settings to enable a backend.",
            )

        return {"job_id": job_id, "status": "processing", "file_count": len(files)}

    except Exception as e:
        logger.error(f"Failed to process batch: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


@app.get("/api/backends")
async def get_backends():
    """Get available OCR backends"""
    if demo_mode:
        return {
            "backends": [
                {
                    "name": "paddleocr-vl",
                    "available": True,
                    "description": "Baidu PaddleOCR-VL-1.5 — Jan 2026 SOTA, 94.5% OmniDocBench",
                },
                {
                    "name": "deepseek-ocr2",
                    "available": True,
                    "description": "DeepSeek-OCR-2 — Jan 2026, Visual Causal Flow",
                },
                {
                    "name": "olmocr-2",
                    "available": True,
                    "description": "Allen AI olmOCR-2 — academic PDFs, math, multi-column",
                },
                {
                    "name": "mistral-ocr",
                    "available": True,
                    "description": "Mistral OCR API — 94.9% accuracy",
                },
                {
                    "name": "deepseek-api",
                    "available": True,
                    "description": "DeepSeek OCR API. Page text for PDF, Word, PowerPoint, and images.",
                },
                {"name": "got-ocr", "available": True, "description": "GOT-OCR2.0 — fast, lean"},
                {
                    "name": "qwen-layered",
                    "available": True,
                    "description": "Qwen2.5-VL — complex layouts",
                },
                {
                    "name": "tesseract",
                    "available": True,
                    "description": "Tesseract OCR — CPU backstop",
                },
            ],
            "default_backend": "paddleocr-vl",
        }

    if not backend_manager:
        raise HTTPException(
            status_code=503,
            detail="Backend manager not initialized.",
        )
    try:
        backend_info = []
        for name in sorted(backend_manager.backend_registry.keys()):
            meta = backend_manager.backend_registry[name]
            desc = meta.get("description", f"{name} OCR backend")
            backend = backend_manager.get_backend(name)
            available = bool(backend and backend.is_available())
            if backend and hasattr(backend, "get_capabilities"):
                try:
                    caps = backend.get_capabilities()
                    if isinstance(caps, dict) and caps.get("description"):
                        desc = caps["description"]
                except Exception as cap_err:
                    logger.debug("get_capabilities failed for %s: %s", name, cap_err)
            backend_info.append(
                {
                    "name": name,
                    "available": available,
                    "description": desc,
                }
            )
        return {"backends": backend_info}
    except Exception as e:
        logger.error(f"Failed to get backends: {e}")
        raise HTTPException(status_code=500, detail=f"{e!s}") from e


@app.get("/api/tools")
async def get_tools():
    """Dynamic MCP tool list (SOTA Tools Hub)."""
    try:
        from ocr_mcp.server import app as _mcp

        tools = await _mcp.list_tools()
        result = []
        for t in tools:
            result.append(
                {
                    "name": getattr(t, "name", str(t)),
                    "description": getattr(t, "description", ""),
                    "parameters": getattr(t, "parameters", None),
                }
            )
        return {"tools": result, "count": len(result)}
    except Exception as e:
        logger.warning("Tool list failed: %s", e)
        return {"tools": [], "count": 0, "error": str(e)}


@app.get("/api/skills")
async def get_skills():
    """List available skills (SOTA Skills page)."""
    skills = []
    skills_dir = project_root / "src" / "ocr_mcp" / "skills"
    if skills_dir.is_dir():
        for skill_dir in sorted(skills_dir.iterdir()):
            if skill_dir.is_dir() and (skill_dir / "SKILL.md").is_file():
                skills.append({"name": skill_dir.name})
    return {"skills": skills, "count": len(skills)}


@app.get("/api/skills/{skill_name}")
async def get_skill_content(skill_name: str):
    """Return the raw SKILL.md content for a skill."""
    skill_file = project_root / "src" / "ocr_mcp" / "skills" / skill_name / "SKILL.md"
    if not skill_file.is_file():
        return {"success": False, "error": f"Skill '{skill_name}' not found", "content": ""}
    return {"success": True, "name": skill_name, "content": skill_file.read_text(encoding="utf-8")}


@app.get("/api/capabilities")
async def get_capabilities():
    """Standard capability envelope: tools, features, version (fleet contract)."""
    try:
        from importlib.metadata import version

        pkg_version = version("ocr-mcp")
    except Exception:
        pkg_version = "unknown"
    return {
        "server": "ocr-mcp",
        "version": pkg_version,
        "tools": [
            "process_document",
            "manage_image",
            "operate_scanner",
            "manage_workflow",
            "manage_corpus",
            "execute_agentic_workflow",
            "ingest_book",
            "llm_ops",
            "get_help",
            "get_status",
        ],
        "features": ["sampling", "resources", "prompts", "prefab-ui", "skills", "webapp"],
        "health": "/api/health",
        "diagnostics": "/api/v1/diagnostics",
    }


@app.get("/api/llm/discover")
async def get_llm_discover():
    """Local-engine presence probe (Ollama/LM Studio): reachable + models, no keys."""
    import asyncio

    from ocr_mcp.services import llm_providers

    infos = llm_providers.public_provider_info()
    locals_ = [i for i in infos if i["kind"] == "local"]
    probes = await asyncio.gather(*(llm_providers.probe_local(i["id"]) for i in locals_))
    return {
        "locals": [
            {"id": info["id"], "label": info["label"], "reachable": reachable, "models": models}
            for info, (reachable, models) in zip(locals_, probes, strict=True)
        ]
    }


# --- Fleet LLM surfaces (SETTINGS_LLM.md contract, vendored pattern) ---
# Backend truth lives in llm_settings.json + 0600 keystore under the user
# cache dir (see ocr_mcp.services.llm_providers). localStorage is a
# fast-boot mirror only. Engine lifecycle reuses llm_engine — the same path
# the llm_ops MCP tool uses, so UI and agents cannot drift.


class LlmSettingsWriteIn(BaseModel):
    provider: str = Field(default="ollama")
    endpoint: str = Field(default="http://localhost:11434")
    model: str = Field(default="")
    api_key: str | None = Field(default=None, description="Write-only; stored in 0600 keystore")


class LlmUnloadIn(BaseModel):
    provider: str = Field(default="ollama")
    endpoint: str = Field(default="http://localhost:11434")


class LlmChatIn(BaseModel):
    provider: str
    model: str = Field(min_length=1)
    messages: list[dict[str, Any]] = Field(min_length=1)


class LlmInstallIn(BaseModel):
    engine: str


@app.get("/api/settings/llm")
async def get_llm_settings():
    """Read saved LLM selection (backend truth; key bytes never returned)."""
    from ocr_mcp.services import llm_providers

    data = llm_providers.read_llm_settings()
    data["keys_configured"] = llm_providers.keys_configured()
    return data


@app.post("/api/settings/llm")
async def post_llm_settings(body: LlmSettingsWriteIn):
    """Save LLM selection; key goes to the keystore only.

    Saving an ollama model switches VRAM (evict rest, warm choice) via the
    shared llm_engine — a silent config-only save would let a leftover hog
    keep squatting while the new choice can't fit.
    """
    from ocr_mcp.services import llm_engine, llm_providers

    try:
        llm_providers.require_provider(body.provider)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    payload = {"provider": body.provider, "endpoint": body.endpoint, "model": body.model}
    llm_providers.write_llm_settings(payload)
    key_saved = False
    if body.api_key:
        try:
            llm_providers.save_key(body.provider, body.api_key)
            key_saved = True
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    switch: dict[str, Any] = {}
    if body.provider == "ollama" and body.model.strip():
        switch = await llm_engine.switch_ollama_model(body.model.strip(), body.endpoint)
    return {"success": True, **payload, "key_saved": key_saved, "switch": switch}


@app.delete("/api/settings/llm/key")
async def delete_llm_key(provider: str = Query(...)):
    """Delete one stored cloud API key."""
    from ocr_mcp.services import llm_providers

    try:
        removed = llm_providers.delete_key(provider)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"success": True, "provider": provider, "removed": removed}


@app.get("/api/llm/providers")
async def get_llm_providers():
    """Provider registry with live local detection + cloud key flags (no key bytes)."""
    import asyncio

    from ocr_mcp.services import llm_providers

    infos = llm_providers.public_provider_info()
    locals_ = [i for i in infos if i["kind"] == "local"]
    probes = await asyncio.gather(*(llm_providers.probe_local(i["id"]) for i in locals_))
    for info, (reachable, models) in zip(locals_, probes, strict=True):
        info["detected"] = reachable
        info["models"] = models
    for info in infos:
        if info["kind"] == "cloud":
            info["detected"] = info["configured"]
            info["models"] = []
    return {"providers": infos}


@app.get("/api/llm/models")
async def get_llm_models(provider: str = Query(...)):
    """Model list for one provider: live when reachable/keyed, else curated."""
    from ocr_mcp.services import llm_providers

    try:
        return await llm_providers.list_models(provider)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/llm/loaded")
async def get_llm_loaded(provider: str = Query(...), endpoint: str = Query(default="")):
    """Models currently resident on the local engine (name + VRAM + expiry)."""
    from ocr_mcp.services import llm_engine

    if provider != "ollama":
        raise HTTPException(status_code=400, detail="loaded residents need the ollama provider")
    base = endpoint.rstrip("/") or "http://localhost:11434"
    return {"success": True, "provider": provider, **await llm_engine.ollama_loaded(base)}


@app.post("/api/llm/unload")
async def post_llm_unload(body: LlmUnloadIn):
    """Kick every loaded model out of the local engine (full VRAM release).

    Loads nothing; fails loudly when the engine is unreachable instead of
    pretending. Same engine call the llm_ops MCP tool uses.
    """
    from ocr_mcp.services import llm_engine

    if body.provider != "ollama":
        raise HTTPException(status_code=400, detail="unload needs the ollama provider")
    switch = await llm_engine.switch_ollama_model("", body.endpoint)
    if not switch.get("engine"):
        raise HTTPException(status_code=502, detail="Ollama engine unreachable - start it first")
    return {"success": True, "provider": body.provider, **switch}


@app.get("/api/llm/gpus")
async def get_llm_gpus():
    """Live GPU VRAM (used/total) via nvidia-smi. Empty list when unavailable."""
    from ocr_mcp.services import llm_engine

    return {"gpus": llm_engine.gpu_vram()}


@app.get("/api/llm/onboarding")
async def get_llm_onboarding():
    """Fresh-install starter facts: what exists, what can be installed, best path."""
    from ocr_mcp.services import llm_providers

    return llm_providers.onboarding_state()


@app.post("/api/llm/install")
async def post_llm_install(body: LlmInstallIn):
    """Start a fixed-command engine install (allowlist: ollama). No user input reaches the shell."""
    from ocr_mcp.services import llm_providers

    try:
        return llm_providers.start_install(body.engine.strip().lower())
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/llm/install/status")
async def get_llm_install_status(engine: str = Query(...)):
    """Poll a background engine install: idle | running | done | error."""
    from ocr_mcp.services import llm_providers

    try:
        return llm_providers.install_status(engine.strip().lower())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/llm/chat")
async def post_llm_chat(body: LlmChatIn):
    """Non-streaming chat via the backend proxy (keys never leave the server)."""
    from ocr_mcp.services import llm_providers

    try:
        content = await llm_providers.chat_complete(body.provider, body.model, body.messages)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {"provider": body.provider, "model": body.model, "content": content}


@app.post("/api/llm/chat/stream")
async def post_llm_chat_stream(body: LlmChatIn):
    """Streaming chat (SSE, OpenAI-style chunks) via the backend proxy."""
    from ocr_mcp.services import llm_providers

    try:
        llm_providers.require_provider(body.provider)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not body.model.strip():
        raise HTTPException(status_code=400, detail="Empty model name")
    gen = llm_providers.chat_stream(body.provider, body.model, body.messages)
    return StreamingResponse(gen, media_type="text/event-stream")


FLEET_APPS: list[dict[str, Any]] = [
    {
        "id": "fleet-dashboard",
        "label": "Fleet Dashboard",
        "description": "Central management for all MCP servers",
        "port": 10794,
        "tags": ["infra", "admin"],
    },
    {
        "id": "advanced-memory",
        "label": "Advanced Memory",
        "description": "Semantic knowledge graph and long-term memory",
        "port": 10704,
        "tags": ["ai", "memory"],
    },
    {
        "id": "robotics",
        "label": "Robotics Control",
        "description": "Physical and virtual robot orchestration",
        "port": 10706,
        "tags": ["hardware", "simulation"],
    },
    {
        "id": "osc-mcp",
        "label": "OSC Orchestrator",
        "description": "Real-time media and robotics transport",
        "port": 10766,
        "tags": ["media", "transport"],
    },
    {
        "id": "obs-mcp",
        "label": "OBS Dashboard",
        "description": "Live streaming and recording control",
        "port": 10818,
        "tags": ["media", "streaming"],
    },
    {
        "id": "ocr-interface",
        "label": "OCR Interface",
        "description": "Document scanning and text extraction",
        "port": 10858,
        "tags": ["utilities", "ai"],
    },
    {
        "id": "winrar",
        "label": "Archive Manager",
        "description": "File compression and extraction utilities",
        "port": 10763,
        "tags": ["utility", "files"],
    },
    {
        "id": "local-llm",
        "label": "Local LLM Chat",
        "description": "AI chat with local models via Ollama/LM Studio",
        "port": 10833,
        "tags": ["ai", "chat"],
    },
    {
        "id": "calibre-mcp",
        "label": "Calibre Library",
        "description": "E-book library management and conversion",
        "port": 10721,
        "tags": ["books", "utilities"],
    },
    {
        "id": "email-mcp",
        "label": "Email MCP",
        "description": "Email reading, search, and management",
        "port": 10812,
        "tags": ["communication"],
    },
    {
        "id": "plex-mcp",
        "label": "Plex Media",
        "description": "Media library browsing and streaming",
        "port": 10741,
        "tags": ["media", "entertainment"],
    },
]


@app.get("/api/fleet/apps")
async def get_fleet_apps():
    """Dynamically probe known fleet webapp ports and return live apps."""
    results: list[dict[str, Any]] = []

    async def probe(app_info: dict[str, Any]) -> dict[str, Any] | None:
        try:
            async with httpx.AsyncClient(timeout=2.0) as client:
                resp = await client.get(f"http://127.0.0.1:{app_info['port']}/api/health")
                if resp.status_code == 200:
                    return {**app_info, "url": f"http://localhost:{app_info['port']}", "alive": True, "icon": None}
        except Exception:
            logger.debug("suppressed Exception in probe", exc_info=True)
        return {**app_info, "url": f"http://localhost:{app_info['port']}", "alive": False, "icon": None}

    tasks = [probe(app) for app in FLEET_APPS]
    for coro in asyncio.as_completed(tasks):
        result = await coro
        if result:
            results.append(result)
    return {"apps": results, "count": len(results)}


@app.post("/api/backends/test")
async def post_backend_probe(
    body: BackendProbeRequest,
    timeout: float = Query(120, ge=15, le=600, description="Seconds to wait for load + sample OCR"),
):
    """Run a live probe on a single backend (no auto-fallback). Heavy models may use most of the timeout."""
    if demo_mode:
        return {
            "success": True,
            "backend": body.backend.strip() or "unknown",
            "message": "Demo mode — no live probe.",
            "phase": "demo",
        }
    if not backend_manager:
        raise HTTPException(status_code=503, detail="Backend manager not initialized.")
    name = body.backend.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Missing backend name")

    try:
        result = await asyncio.wait_for(
            backend_manager.probe_backend(name),
            timeout=timeout,
        )
    except TimeoutError:
        raise HTTPException(
            status_code=504,
            detail=f"Backend probe timed out after {int(timeout)}s (large model download or slow GPU).",
        ) from None
    return result


@app.get("/api/settings/mistral")
async def get_mistral_settings():
    """Return Mistral OCR API status (never expose full API key)."""
    if demo_mode or not backend_manager:
        return {
            "key_configured": False,
            "base_url": "https://api.mistral.ai/v1",
            "key_hint": None,
        }
    key = config.mistral_api_key
    hint = None
    if key and len(key) >= 4:
        hint = f"...{key[-4:]}"
    return {
        "key_configured": bool(key),
        "base_url": config.mistral_base_url,
        "key_hint": hint,
    }


@app.post("/api/settings/mistral")
async def post_mistral_settings(body: MistralSettingsUpdate):
    """Update Mistral API key and/or base URL; reload mistral-ocr backend."""
    if demo_mode:
        raise HTTPException(status_code=400, detail="Demo mode: settings not persisted")
    if not backend_manager:
        raise HTTPException(status_code=503, detail="Backend manager not initialized")

    updates = body.model_dump(exclude_unset=True)
    if "api_key" in updates:
        raw = updates["api_key"]
        config.mistral_api_key = (raw.strip() or None) if isinstance(raw, str) else None
        if config.mistral_api_key:
            os.environ["MISTRAL_API_KEY"] = config.mistral_api_key
        else:
            os.environ.pop("MISTRAL_API_KEY", None)
    if "base_url" in updates and isinstance(updates["base_url"], str):
        bu = updates["base_url"].strip()
        if bu:
            config.mistral_base_url = bu

    backend_manager.invalidate_backend("mistral-ocr")

    key = config.mistral_api_key
    hint = f"...{key[-4:]}" if key and len(key) >= 4 else None
    return {
        "success": True,
        "key_configured": bool(key),
        "base_url": config.mistral_base_url,
        "key_hint": hint,
    }


@app.post("/api/settings/mistral/test")
async def test_mistral_api_key(body: MistralTestRequest = MistralTestRequest()):
    """Validate Mistral API key via GET ``/models`` (lightweight, same as backend probe)."""
    if demo_mode:
        raise HTTPException(status_code=400, detail="Demo mode: API test unavailable")
    if not backend_manager:
        raise HTTPException(status_code=503, detail="Backend manager not initialized")

    raw_key = body.api_key.strip() if isinstance(body.api_key, str) else ""
    key = raw_key or (config.mistral_api_key or "")
    if not key:
        raise HTTPException(
            status_code=400,
            detail="No API key to test: paste a key or save one first",
        )

    raw_base = body.base_url.strip() if isinstance(body.base_url, str) else ""
    base = (raw_base or config.mistral_base_url or "https://api.mistral.ai/v1").rstrip("/")
    url = f"{base}/models"

    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            response = await client.get(
                url,
                headers={"Authorization": f"Bearer {key}"},
            )
    except httpx.TimeoutException:
        return {
            "valid": False,
            "message": "Request timed out — check base URL and network",
            "http_status": None,
        }
    except httpx.RequestError as e:
        return {
            "valid": False,
            "message": f"Connection failed: {e!s}",
            "http_status": None,
        }

    if response.status_code == 200:
        return {
            "valid": True,
            "message": "API key accepted (models list reachable)",
            "http_status": 200,
        }
    if response.status_code == 401:
        return {
            "valid": False,
            "message": "Invalid or unauthorized API key",
            "http_status": 401,
        }
    if response.status_code == 403:
        return {
            "valid": False,
            "message": "Forbidden — key may lack required scope",
            "http_status": 403,
        }
    if response.status_code == 429:
        return {
            "valid": False,
            "message": "Rate limited — try again shortly",
            "http_status": 429,
        }
    snippet = (response.text or "")[:200].replace("\n", " ")
    return {
        "valid": False,
        "message": f"Unexpected response ({response.status_code}){': ' + snippet if snippet else ''}",
        "http_status": response.status_code,
    }


@app.post("/api/optimize")
async def optimize_processing(
    background_tasks: BackgroundTasks,
    file: UploadFile = FILE_DEPENDENCY,
    target_quality: float = Form(0.8),
    max_attempts: int = Form(3),
):
    """Auto-optimize OCR processing for best quality"""
    try:
        # Create temporary file
        with tempfile.NamedTemporaryFile(delete=False, suffix=Path(file.filename).suffix) as temp_file:
            content = await file.read()
            temp_file.write(content)
            temp_file_path = temp_file.name

        _prune_old_jobs()
        job_id = f"optimize_{uuid.uuid4().hex[:12]}"

        # Store job info
        processing_jobs[job_id] = {
            "status": "processing",
            "filename": file.filename,
            "file_path": temp_file_path,
            "target_quality": target_quality,
            "max_attempts": max_attempts,
            "result": None,
            "error": None,
        }

        # Process in background
        background_tasks.add_task(optimize_background, job_id, temp_file_path, target_quality, max_attempts)

        return {"job_id": job_id, "status": "processing"}

    except Exception as e:
        logger.error(f"Failed to start optimization: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


@app.post("/api/convert")
async def convert_format(
    background_tasks: BackgroundTasks,
    file: UploadFile = FILE_DEPENDENCY,
    target_format: str = Form("json"),
    ocr_mode: str = Form("auto"),
    backend: str = Form("auto"),
):
    """Convert document format with optional OCR"""
    try:
        # Create temporary file
        with tempfile.NamedTemporaryFile(delete=False, suffix=Path(file.filename).suffix) as temp_file:
            content = await file.read()
            temp_file.write(content)
            temp_file_path = temp_file.name

        _prune_old_jobs()
        job_id = f"convert_{uuid.uuid4().hex[:12]}"

        # Store job info
        processing_jobs[job_id] = {
            "status": "processing",
            "filename": file.filename,
            "file_path": temp_file_path,
            "target_format": target_format,
            "ocr_mode": ocr_mode,
            "backend": backend,
            "result": None,
            "error": None,
        }

        # Process in background
        background_tasks.add_task(convert_background, job_id, temp_file_path, target_format, ocr_mode, backend)

        return {"job_id": job_id, "status": "processing"}

    except Exception as e:
        logger.error(f"Failed to start conversion: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


@app.post("/api/export")
async def export_results(data: dict[str, Any]):
    """Export processed results in various formats"""
    try:
        export_type = data.get("export_type", "json")
        content = data.get("content", {})
        filename = data.get("filename", f"export_{len(processing_jobs)}")

        # Generate export based on type
        if export_type == "json":
            export_content = json.dumps(content, indent=2)
            media_type = "application/json"
            file_extension = "json"
        elif export_type == "xml":
            # Simple XML conversion
            export_content = dict_to_xml(content)
            media_type = "application/xml"
            file_extension = "xml"
        elif export_type == "csv":
            # Convert structured data to CSV
            export_content = dict_to_csv(content)
            media_type = "text/csv"
            file_extension = "csv"
        else:
            raise HTTPException(status_code=400, detail=f"Unsupported export type: {export_type}")

        return {
            "filename": f"{filename}.{file_extension}",
            "content": export_content,
            "media_type": media_type,
            "size": len(export_content),
        }

    except Exception as e:
        logger.error(f"Failed to export results: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


@app.post("/api/export/docx")
async def export_docx_endpoint(payload: dict[str, Any]):
    """Generate and stream a formatted .docx document from OCR Markdown/text."""
    text = str(payload.get("text") or "")
    if not text.strip():
        raise HTTPException(status_code=400, detail="No text provided for DOCX export")
    title = str(payload.get("title") or "").strip() or None
    filename = str(payload.get("filename") or f"ocr-export-{uuid.uuid4().hex[:8]}").removesuffix(".docx")

    from fastapi.responses import Response

    from ocr_mcp.tools._conversion import build_docx_bytes

    data = build_docx_bytes(text, title=title)
    return Response(
        content=data,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers={"Content-Disposition": f'attachment; filename="{filename}.docx"'},
    )


@app.post("/api/export/xlsx")
async def export_xlsx_endpoint(payload: dict[str, Any]):
    """Generate and stream an .xlsx workbook (extracted Markdown tables or structured lines)."""
    text = str(payload.get("text") or "")
    if not text.strip():
        raise HTTPException(status_code=400, detail="No text provided for XLSX export")
    title = str(payload.get("title") or "").strip() or None
    filename = str(payload.get("filename") or f"ocr-export-{uuid.uuid4().hex[:8]}").removesuffix(".xlsx")

    from fastapi.responses import Response

    from ocr_mcp.tools._conversion import build_xlsx_bytes

    data = build_xlsx_bytes(text, title=title)
    return Response(
        content=data,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}.xlsx"'},
    )


@app.post("/api/image/split-spread")
async def split_spread_endpoint(
    file: UploadFile = FILE_DEPENDENCY,
    gutter_search_ratio: float = Form(0.2),
):
    """Split a two-page book spread image into left and right pages in scans/splits/."""
    from ocr_mcp.tools._image import split_facing_pages

    splits_dir = project_root / "scans" / "splits"
    splits_dir.mkdir(parents=True, exist_ok=True)
    suffix = Path(file.filename or "spread.png").suffix or ".png"
    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
        tmp.write(await file.read())
        tmp_path = tmp.name
    try:
        res = await split_facing_pages(tmp_path, output_dir=str(splits_dir), gutter_search_ratio=gutter_search_ratio)
        if not res.get("success"):
            raise HTTPException(status_code=400, detail=res.get("message") or "Spread split failed")
        left_name = Path(res["left_path"]).name
        right_name = Path(res["right_path"]).name
        res["left_url"] = f"/static/scans/splits/{left_name}"
        res["right_url"] = f"/static/scans/splits/{right_name}"
        return res
    finally:
        try:
            os.unlink(tmp_path)
        except OSError:
            logger.debug("suppressed OSError cleaning spread temp file", exc_info=True)


@app.post("/api/image/clean-shadow")
async def clean_shadow_endpoint(
    file: UploadFile = FILE_DEPENDENCY,
    kernel_size: int = Form(21),
):
    """Normalize uneven book-spine/gutter illumination on an uploaded page scan."""
    from ocr_mcp.tools._image import remove_gutter_shadow

    cleaned_dir = project_root / "scans" / "cleaned"
    cleaned_dir.mkdir(parents=True, exist_ok=True)
    suffix = Path(file.filename or "page.png").suffix or ".png"
    out_name = f"clean_{uuid.uuid4().hex[:10]}{suffix}"
    out_path = cleaned_dir / out_name
    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
        tmp.write(await file.read())
        tmp_path = tmp.name
    try:
        res = await remove_gutter_shadow(tmp_path, output_path=str(out_path), kernel_size=kernel_size)
        if not res.get("success"):
            raise HTTPException(status_code=400, detail=res.get("message") or "Shadow cleanup failed")
        res["output_url"] = f"/static/scans/cleaned/{out_name}"
        return res
    finally:
        try:
            os.unlink(tmp_path)
        except OSError:
            logger.debug("suppressed OSError cleaning shadow temp file", exc_info=True)


@app.post("/api/diff")
async def compare_documents_endpoint(payload: dict[str, Any]):
    """Compare two document texts (or Corpus Depot entries) and return structured line-level diff hunks."""
    import difflib

    left_text = payload.get("left_text")
    right_text = payload.get("right_text")
    left_label = str(payload.get("left_label") or "Original")
    right_label = str(payload.get("right_label") or "Revised")

    if left_text is None and payload.get("left_corpus_id"):
        from ocr_mcp.corpus import get_corpus_store

        entry = get_corpus_store().get_document(str(payload["left_corpus_id"]))
        if not entry:
            raise HTTPException(status_code=404, detail="Left corpus document not found")
        left_text = entry.get("ocr_text") or ""
        left_label = entry.get("title") or left_label

    if right_text is None and payload.get("right_corpus_id"):
        from ocr_mcp.corpus import get_corpus_store

        entry = get_corpus_store().get_document(str(payload["right_corpus_id"]))
        if not entry:
            raise HTTPException(status_code=404, detail="Right corpus document not found")
        right_text = entry.get("ocr_text") or ""
        right_label = entry.get("title") or right_label

    left_str = str(left_text or "")
    right_str = str(right_text or "")
    left_lines = left_str.splitlines()
    right_lines = right_str.splitlines()

    matcher = difflib.SequenceMatcher(None, left_lines, right_lines)
    hunks: list[dict[str, Any]] = []
    added = removed = changed = equal = 0

    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        l_slice = left_lines[i1:i2]
        r_slice = right_lines[j1:j2]
        if tag == "equal":
            equal += len(l_slice)
        elif tag == "insert":
            added += len(r_slice)
        elif tag == "delete":
            removed += len(l_slice)
        elif tag == "replace":
            changed += max(len(l_slice), len(r_slice))
        hunks.append(
            {
                "tag": tag,
                "left_start": i1 + 1,
                "left_end": i2,
                "right_start": j1 + 1,
                "right_end": j2,
                "left_lines": l_slice,
                "right_lines": r_slice,
            }
        )

    char_ratio = difflib.SequenceMatcher(None, left_str, right_str).ratio() if (left_str or right_str) else 1.0
    unified = "\n".join(
        difflib.unified_diff(left_lines, right_lines, fromfile=left_label, tofile=right_label, lineterm="")
    )

    return {
        "success": True,
        "left_label": left_label,
        "right_label": right_label,
        "similarity_percent": round(char_ratio * 100.0, 2),
        "summary": {
            "equal_lines": equal,
            "added_lines": added,
            "removed_lines": removed,
            "changed_lines": changed,
        },
        "hunks": hunks,
        "unified_diff": unified,
    }


@app.post("/api/export/searchable-pdf")
async def export_searchable_pdf_endpoint(
    file: UploadFile = FILE_DEPENDENCY,
    backend: str = Form("auto"),
    title: str = Form(""),
):
    """Run OCR with bounding boxes and stream a word/block-aligned searchable PDF."""
    if not backend_manager or not backend_manager.get_available_backends():
        raise HTTPException(
            status_code=503,
            detail="No OCR backends are currently available. Check Status or Settings to enable a backend.",
        )

    from fastapi.responses import Response

    from ocr_mcp.tools._conversion import embed_ocr_text

    suffix = Path(file.filename or "document.png").suffix or ".png"
    stem = Path(file.filename or "searchable").stem
    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp_in:
        tmp_in.write(await file.read())
        in_path = tmp_in.name
    out_path = f"{in_path}.searchable.pdf"

    try:
        res = await embed_ocr_text(
            image_path=in_path,
            output_path=out_path,
            ocr_backend=backend,
            title=title.strip() or stem,
            include_original_image=True,
            backend_manager=backend_manager,
        )
        if not res.get("success") or not os.path.exists(out_path):
            raise HTTPException(status_code=500, detail=res.get("message") or "Searchable PDF generation failed")

        pdf_bytes = Path(out_path).read_bytes()
        return Response(
            content=pdf_bytes,
            media_type="application/pdf",
            headers={
                "Content-Disposition": f'attachment; filename="{stem}-searchable.pdf"',
                "X-OCR-Alignment-Mode": str(res.get("alignment_mode", "unknown")),
                "X-OCR-Aligned-Spans": str(res.get("aligned_spans", 0)),
            },
        )
    finally:
        for p in (in_path, out_path):
            try:
                if os.path.exists(p):
                    os.unlink(p)
            except OSError:
                logger.debug("suppressed OSError cleaning searchable pdf temp", exc_info=True)


@app.post("/api/pdf/inspect")
async def pdf_inspect_endpoint(file: UploadFile = FILE_DEPENDENCY):
    """Inspect a PDF: return page thumbnails, dimensions, text previews, and blank-page flags."""
    import base64

    import fitz
    import numpy as np

    raw = await file.read()
    try:
        doc = fitz.open(stream=raw, filetype="pdf")
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Invalid PDF file: {e}") from e

    pages_out: list[dict[str, Any]] = []
    try:
        for idx in range(len(doc)):
            page = doc[idx]
            text = (page.get_text("text") or "").strip()
            pix = page.get_pixmap(matrix=fitz.Matrix(0.25, 0.25), alpha=False)
            thumb_b64 = base64.b64encode(pix.tobytes("png")).decode("ascii")

            # Blank-page heuristic: no text AND very low pixel ink variance on thumbnail
            arr = np.frombuffer(pix.samples, dtype=np.uint8)
            gray_var = float(np.var(arr)) if arr.size else 0.0
            is_blank = (len(text) < 5) and (gray_var < 25.0)

            pages_out.append(
                {
                    "index": idx,
                    "width": round(float(page.rect.width), 1),
                    "height": round(float(page.rect.height), 1),
                    "rotation": int(page.rotation),
                    "char_count": len(text),
                    "text_preview": text[:140],
                    "is_blank": is_blank,
                    "thumbnail": f"data:image/png;base64,{thumb_b64}",
                }
            )
    finally:
        doc.close()

    return {
        "success": True,
        "filename": file.filename or "document.pdf",
        "page_count": len(pages_out),
        "blank_count": sum(1 for p in pages_out if p["is_blank"]),
        "pages": pages_out,
    }


@app.post("/api/pdf/transform")
async def pdf_transform_endpoint(
    file: UploadFile = FILE_DEPENDENCY,
    plan: str = Form(...),
):
    """Reorder, drop, and rotate pages of an uploaded PDF and stream the rebuilt PDF."""
    import fitz
    from fastapi.responses import Response

    try:
        page_ops = json.loads(plan)
        if not isinstance(page_ops, list) or not page_ops:
            raise ValueError("plan must be a non-empty JSON list of {index, rotation}")
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Invalid transform plan: {e}") from e

    raw = await file.read()
    try:
        src_doc = fitz.open(stream=raw, filetype="pdf")
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Invalid PDF file: {e}") from e

    out_doc = fitz.open()
    try:
        total = len(src_doc)
        for op in page_ops:
            idx = int(op.get("index", -1))
            rot = int(op.get("rotation", 0)) % 360
            if 0 <= idx < total:
                out_doc.insert_pdf(src_doc, from_page=idx, to_page=idx)
                if rot:
                    out_doc[-1].set_rotation((out_doc[-1].rotation + rot) % 360)
        if len(out_doc) == 0:
            raise HTTPException(status_code=400, detail="No valid pages selected in transform plan")
        pdf_bytes = out_doc.tobytes(garbage=3, deflate=True)
    finally:
        src_doc.close()
        out_doc.close()

    stem = Path(file.filename or "document").stem
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{stem}-edited.pdf"'},
    )


@app.post("/api/pdf/redact")
async def pdf_redact_endpoint(
    file: UploadFile = FILE_DEPENDENCY,
    terms: str = Form(...),
):
    """Irreversibly redact matching terms from a PDF using PyMuPDF apply_redactions()."""
    import fitz
    from fastapi.responses import Response

    term_list = [t.strip() for t in terms.replace("\n", ",").split(",") if t.strip()]
    if not term_list:
        raise HTTPException(status_code=400, detail="Provide at least one term to redact")

    raw = await file.read()
    try:
        doc = fitz.open(stream=raw, filetype="pdf")
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Invalid PDF file: {e}") from e

    redaction_count = 0
    try:
        for page in doc:
            page_hits = 0
            for term in term_list:
                rects = page.search_for(term)
                for r in rects:
                    page.add_redact_annot(r, fill=(0, 0, 0))
                    page_hits += 1
            if page_hits:
                page.apply_redactions()
                redaction_count += page_hits
        pdf_bytes = doc.tobytes(garbage=3, deflate=True)
    finally:
        doc.close()

    stem = Path(file.filename or "document").stem
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{stem}-redacted.pdf"',
            "X-Redaction-Count": str(redaction_count),
        },
    )


@app.get("/api/pipelines")
async def get_pipelines():
    """Get available processing pipelines"""
    # Return predefined pipelines
    return {
        "pipelines": [
            {
                "id": "basic_ocr",
                "name": "Basic OCR",
                "description": "Simple OCR processing",
                "steps": ["deskew_image", "enhance_image", "process_document"],
            },
            {
                "id": "quality_focused",
                "name": "Quality Focused",
                "description": "Multiple OCR attempts for high accuracy",
                "steps": [
                    "deskew_image",
                    "enhance_image",
                    "process_document",
                    "assess_ocr_quality",
                ],
            },
            {
                "id": "archive_ready",
                "name": "Archive Ready",
                "description": "Convert to searchable PDF with metadata",
                "steps": [
                    "deskew_image",
                    "enhance_image",
                    "process_document",
                    "convert_image_format",
                ],
            },
        ]
    }


@app.post("/api/pipelines/execute")
async def execute_pipeline(
    background_tasks: BackgroundTasks,
    pipeline_id: str = Form(...),
    file: UploadFile = FILE_DEPENDENCY,
    backend: str = Form("auto"),
):
    """Execute a processing pipeline"""
    try:
        # Create temporary file
        with tempfile.NamedTemporaryFile(delete=False, suffix=Path(file.filename).suffix) as temp_file:
            content = await file.read()
            temp_file.write(content)
            temp_file_path = temp_file.name

        _prune_old_jobs()
        job_id = f"pipeline_{uuid.uuid4().hex[:12]}"

        # Store job info
        processing_jobs[job_id] = {
            "status": "processing",
            "filename": file.filename,
            "file_path": temp_file_path,
            "pipeline_id": pipeline_id,
            "result": None,
            "error": None,
        }

        # Process in background
        background_tasks.add_task(execute_pipeline_background, job_id, pipeline_id, temp_file_path, backend)

        return {"job_id": job_id, "status": "processing"}

    except Exception as e:
        logger.error(f"Failed to execute pipeline: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


def _store_ocr_job_result(job_id: str, result: dict[str, Any]) -> None:
    """Mark job completed or failed from an OCR backend result dict."""
    success = result.get("success", True)
    text = (result.get("text") or "").strip()
    err = result.get("error")
    if success is False or err:
        processing_jobs[job_id]["status"] = "failed"
        processing_jobs[job_id]["error"] = str(err or "OCR reported failure")
        processing_jobs[job_id]["result"] = result
    elif not text:
        processing_jobs[job_id]["status"] = "failed"
        processing_jobs[job_id]["error"] = "OCR returned no text (empty or unreadable)"
        processing_jobs[job_id]["result"] = result
    else:
        processing_jobs[job_id]["status"] = "completed"
        processing_jobs[job_id]["error"] = None
        processing_jobs[job_id]["result"] = result


async def process_file_background(
    job_id: str, file_path: str, ocr_mode: str, backend: str, math: bool = False, **kwargs
):
    """Process single file in background"""
    try:
        if not backend_manager:
            raise Exception("Backend manager not initialized")

        result = await backend_manager.process_with_backend(
            backend_name=backend, image_path=file_path, mode=ocr_mode, math=math, **kwargs
        )

        _store_ocr_job_result(job_id, result)

        # Clean up temp file
        try:
            os.unlink(file_path)
        except OSError:
            logger.debug("suppressed OSError in process_file_background", exc_info=True)

    except Exception as e:
        logger.error(f"Failed to process file {job_id}: {e}")
        processing_jobs[job_id]["status"] = "failed"
        processing_jobs[job_id]["error"] = str(e)
        try:
            os.unlink(file_path)
        except OSError:
            logger.debug("suppressed OSError in process_file_background", exc_info=True)


async def process_batch_background(job_id: str, file_paths: list[str], ocr_mode: str, backend: str):
    """Process batch files in background"""
    try:
        if not backend_manager:
            raise Exception("Backend manager not initialized")

        results = []
        for path in file_paths:
            res = await backend_manager.process_with_backend(backend_name=backend, image_path=path, mode=ocr_mode)
            results.append(res)

        processing_jobs[job_id]["status"] = "completed"
        processing_jobs[job_id]["result"] = {
            "total_files": len(file_paths),
            "successful": sum(1 for r in results if r.get("success")),
            "results": results,
        }

        # Clean up temp files
        for file_path in file_paths:
            try:
                os.unlink(file_path)
            except OSError:
                logger.debug("suppressed OSError in process_batch_background", exc_info=True)

    except Exception as e:
        logger.error(f"Failed to process batch {job_id}: {e}")
        processing_jobs[job_id]["status"] = "failed"
        processing_jobs[job_id]["error"] = str(e)
        for fp in file_paths:
            try:
                os.unlink(fp)
            except OSError:
                logger.debug("suppressed OSError in process_batch_background", exc_info=True)


async def process_file_demo(job_id: str, file_path: str, filename: str, ocr_mode: str, backend: str):
    """Demo processing - simulate OCR results"""
    try:
        logger.info(f"Starting demo processing for job {job_id}, file {filename}")
        # Simulate processing time
        await asyncio.sleep(2)
        logger.info(f"Demo processing sleep completed for job {job_id}")

        # Generate mock OCR results based on filename
        if "pdf" in filename.lower():
            mock_text = (
                f"This is extracted text from {filename}.\n\n"
                f"Document processed using {backend} backend in {ocr_mode} mode.\n\n"
                "This is a demo result showing how the OCR-MCP webapp works.\n\n"
                "Features demonstrated:\n"
                "- Multi-backend OCR support\n"
                "- Quality assessment\n"
                "- Format conversion\n"
                "- Batch processing\n\n"
                "Thank you for trying OCR-MCP!"
            )
        else:
            mock_text = (
                f"Image {filename} processed successfully.\n\n"
                f"OCR Results:\n"
                f"Sample text extracted from the image.\n"
                f"Confidence: 95%\n"
                f"Backend: {backend}\n"
                f"Mode: {ocr_mode}"
            )

        mock_result = {
            "text": mock_text,
            "quality_score": 0.87,
            "backend_used": backend,
            "processing_time": 1.5,
            "confidence": 0.92,
            "demo_mode": True,
        }

        logger.info(f"Setting job {job_id} to completed with result")
        processing_jobs[job_id]["status"] = "completed"
        processing_jobs[job_id]["result"] = mock_result
        logger.info(f"Demo processing completed successfully for job {job_id}")

        # Clean up temp file
        try:
            os.unlink(file_path)
        except OSError:
            logger.debug("suppressed OSError in process_file_demo", exc_info=True)

    except Exception as e:
        logger.error(f"Failed to process demo file {job_id}: {e}")
        processing_jobs[job_id]["status"] = "failed"
        processing_jobs[job_id]["error"] = str(e)
        try:
            os.unlink(file_path)
        except OSError:
            logger.debug("suppressed OSError in process_file_demo", exc_info=True)


async def process_batch_demo(
    job_id: str,
    file_paths: list[str],
    filenames: list[str],
    ocr_mode: str,
    backend: str,
):
    """Demo batch processing - simulate results for multiple files"""
    try:
        results = []

        for i, filename in enumerate(filenames):
            # Simulate processing time for each file
            await asyncio.sleep(0.5)

            # Generate mock results
            mock_result = {
                "filename": filename,
                "text": (
                    f"Extracted text from {filename} (file {i + 1} of {len(filenames)}).\n\n"
                    f"Processed with {backend} in {ocr_mode} mode.\n"
                    "Demo batch processing result."
                ),
                "quality_score": 0.85 + (i * 0.02),  # Vary quality slightly
                "processing_time": 1.0 + (i * 0.1),
                "status": "completed",
                "demo_mode": True,
            }
            results.append(mock_result)

        batch_result = {
            "total_files": len(filenames),
            "successful": len(filenames),
            "failed": 0,
            "results": results,
            "average_quality": 0.87,
            "total_time": len(filenames) * 1.2,
            "demo_mode": True,
        }

        processing_jobs[job_id]["status"] = "completed"
        processing_jobs[job_id]["result"] = batch_result

        # Clean up temp files
        for fp in file_paths:
            try:
                os.unlink(fp)
            except OSError:
                logger.debug("suppressed OSError in process_batch_demo", exc_info=True)

    except Exception as e:
        logger.error(f"Failed to process demo batch {job_id}: {e}")
        processing_jobs[job_id]["status"] = "failed"
        processing_jobs[job_id]["error"] = str(e)
        for fp in file_paths:
            try:
                os.unlink(fp)
            except OSError:
                logger.debug("suppressed OSError in process_batch_demo", exc_info=True)


async def optimize_background(job_id: str, file_path: str, target_quality: float, max_attempts: int):
    """Auto-optimize OCR processing in background"""
    try:
        # Try different backends and settings to achieve target quality
        best_result = None
        best_quality = 0.0

        backends = [
            "auto",
            "paddleocr-vl",
            "deepseek-ocr2",
            "olmocr-2",
            "mistral-ocr",
            "got-ocr",
            "qwen-layered",
            "tesseract",
        ]
        modes = ["auto", "text", "format"]

        for attempt in range(max_attempts):
            for backend in backends:
                for mode in modes:
                    try:
                        if not backend_manager:
                            continue

                        result = await backend_manager.process_with_backend(
                            backend_name=backend,
                            image_path=file_path,
                            mode=mode if mode != "auto" else "text",
                        )

                        if not result.get("success"):
                            continue

                        # Estimate real OCR quality score from backend confidence and extracted text
                        raw_conf = result.get("confidence")
                        text_str = str(result.get("text") or result.get("markdown") or "").strip()
                        if isinstance(raw_conf, (int, float)) and raw_conf > 0:
                            quality_score = float(raw_conf) if raw_conf <= 1.0 else float(raw_conf) / 100.0
                        elif text_str:
                            printable = sum(1 for c in text_str if c.isalnum() or c in " \n\t.,;:!?-()/'\"")
                            quality_score = round(
                                min(0.95, (printable / len(text_str)) * min(1.0, len(text_str) / 40.0)), 4
                            )
                        else:
                            quality_score = 0.0
                        result["quality_score"] = quality_score

                        if quality_score >= target_quality:
                            processing_jobs[job_id]["status"] = "completed"
                            processing_jobs[job_id]["result"] = result
                            return

                        if quality_score > best_quality:
                            best_quality = quality_score
                            best_result = result

                    except Exception as e:
                        logger.warning(f"Optimization attempt {attempt + 1} with {backend}/{mode} failed: {e}")
                        continue

        # Return best result found
        processing_jobs[job_id]["status"] = "completed"
        processing_jobs[job_id]["result"] = best_result or {"error": "Could not achieve target quality"}

        # Clean up temp file
        try:
            os.unlink(file_path)
        except OSError:
            logger.debug("suppressed OSError in optimize_background", exc_info=True)

    except Exception as e:
        logger.error(f"Failed to optimize {job_id}: {e}")
        processing_jobs[job_id]["status"] = "failed"
        processing_jobs[job_id]["error"] = str(e)
        try:
            os.unlink(file_path)
        except OSError:
            logger.debug("suppressed OSError in optimize_background", exc_info=True)


async def convert_background(job_id: str, file_path: str, target_format: str, ocr_mode: str, backend: str):
    """Convert document format in background and write a real output file."""
    try:
        fmt = target_format.lower().lstrip(".")
        converted_dir = project_root / "scans" / "converted"
        converted_dir.mkdir(parents=True, exist_ok=True)
        out_name = f"{job_id}.{fmt}"
        out_path = converted_dir / out_name

        if fmt == "pdf":
            if not backend_manager:
                raise RuntimeError("Backend manager not initialized")
            from ocr_mcp.tools._conversion import embed_ocr_text

            embed_res = await embed_ocr_text(
                image_path=file_path,
                output_path=str(out_path),
                ocr_backend=backend,
                backend_manager=backend_manager,
            )
            if not embed_res.get("success"):
                raise RuntimeError(embed_res.get("message") or embed_res.get("error") or "PDF embedding failed")
            result = {
                "status": "completed",
                "target_path": str(out_path),
                "download_url": f"/static/scans/converted/{out_name}",
                "format": "pdf",
                "text_included": embed_res.get("characters_embedded", 0) > 0,
                "characters_embedded": embed_res.get("characters_embedded", 0),
            }
        elif fmt in {"txt", "md"}:
            if not backend_manager:
                raise RuntimeError("Backend manager not initialized")
            ocr_result = await backend_manager.process_with_backend(
                backend_name=backend,
                image_path=file_path,
                mode="markdown" if fmt == "md" else (ocr_mode if ocr_mode != "auto" else "text"),
            )
            text_out = str(ocr_result.get("markdown") or ocr_result.get("text") or "")
            out_path.write_text(text_out, encoding="utf-8")
            result = {
                "status": "completed",
                "target_path": str(out_path),
                "download_url": f"/static/scans/converted/{out_name}",
                "format": fmt,
                "text_included": bool(text_out.strip()),
            }
        elif fmt in {"png", "jpg", "jpeg", "webp", "tiff", "bmp"}:
            from ocr_mcp.tools._conversion import convert_image

            conv_res = await convert_image(source_path=file_path, target_path=str(out_path), format=fmt)
            if not conv_res.get("success"):
                raise RuntimeError(conv_res.get("message") or "Image conversion failed")
            result = {
                "status": "completed",
                "target_path": str(out_path),
                "download_url": f"/static/scans/converted/{out_name}",
                "format": fmt,
                "text_included": False,
            }
        elif fmt in {"docx", "xlsx"}:
            if not backend_manager:
                raise RuntimeError("Backend manager not initialized")
            from ocr_mcp.tools._conversion import export_text_to_docx, export_text_to_xlsx

            ocr_result = await backend_manager.process_with_backend(
                backend_name=backend,
                image_path=file_path,
                mode="markdown",
            )
            text_out = str(ocr_result.get("markdown") or ocr_result.get("text") or "")
            exp_res = (
                await export_text_to_docx(text_out, str(out_path))
                if fmt == "docx"
                else await export_text_to_xlsx(text_out, str(out_path))
            )
            if not exp_res.get("success"):
                raise RuntimeError(exp_res.get("message") or f"{fmt.upper()} export failed")
            result = {
                "status": "completed",
                "target_path": str(out_path),
                "download_url": f"/static/scans/converted/{out_name}",
                "format": fmt,
                "text_included": bool(text_out.strip()),
            }
        else:
            raise ValueError(
                f"Unsupported target format '{target_format}'. Supported: pdf, docx, xlsx, txt, md, png, jpg, webp, tiff."
            )

        processing_jobs[job_id]["status"] = "completed"
        processing_jobs[job_id]["result"] = result

        # Clean up temp file
        try:
            os.unlink(file_path)
        except OSError:
            logger.debug("suppressed OSError in convert_background", exc_info=True)

    except Exception as e:
        logger.error(f"Failed to convert {job_id}: {e}")
        processing_jobs[job_id]["status"] = "failed"
        processing_jobs[job_id]["error"] = str(e)
        try:
            os.unlink(file_path)
        except OSError:
            logger.debug("suppressed OSError in convert_background", exc_info=True)


async def execute_pipeline_background(job_id: str, pipeline_id: str, file_path: str, backend: str = "auto"):
    """Execute processing pipeline in background using real image/OCR/conversion handlers."""
    temp_intermediates: list[str] = []
    try:
        from ocr_mcp.tools._conversion import convert_image
        from ocr_mcp.tools._image import deskew_image, preprocess_image

        pipelines = {
            "basic_ocr": ["deskew_image", "enhance_image", "process_document"],
            "quality_focused": [
                "deskew_image",
                "enhance_image",
                "process_document",
                "assess_ocr_quality",
            ],
            "archive_ready": [
                "deskew_image",
                "enhance_image",
                "process_document",
                "convert_image_format",
            ],
        }

        steps = pipelines.get(pipeline_id, ["process_document"])
        results: dict[str, Any] = {}
        current_path = file_path
        last_ocr_result: dict[str, Any] | None = None

        for step in steps:
            try:
                if step == "process_document":
                    if not backend_manager:
                        raise RuntimeError("Backend manager not initialized")
                    result = await backend_manager.process_with_backend(
                        backend_name=backend,
                        image_path=current_path,
                        mode="text",
                    )
                    last_ocr_result = result
                elif step == "deskew_image":
                    result = await deskew_image(current_path)
                    if result.get("success") and result.get("output_path"):
                        current_path = str(result["output_path"])
                        temp_intermediates.append(current_path)
                elif step == "enhance_image":
                    result = await preprocess_image(
                        source_path=current_path,
                        grayscale=True,
                        denoise=True,
                        threshold=False,
                        autocrop=False,
                    )
                    out_p = result.get("output_path") or result.get("processed_path")
                    if result.get("success") and out_p and os.path.exists(str(out_p)):
                        current_path = str(out_p)
                        temp_intermediates.append(current_path)
                elif step == "assess_ocr_quality":
                    text_str = str(
                        (last_ocr_result or {}).get("text") or (last_ocr_result or {}).get("markdown") or ""
                    ).strip()
                    raw_conf = (last_ocr_result or {}).get("confidence")
                    if isinstance(raw_conf, (int, float)) and raw_conf > 0:
                        score = float(raw_conf) if raw_conf <= 1.0 else float(raw_conf) / 100.0
                    elif text_str:
                        printable = sum(1 for c in text_str if c.isalnum() or c in " \n\t.,;:!?-()/'\"")
                        score = round(min(0.95, (printable / len(text_str)) * min(1.0, len(text_str) / 40.0)), 4)
                    else:
                        score = 0.0
                    result = {
                        "quality_score": round(score, 4),
                        "character_count": len(text_str),
                        "word_count": len(text_str.split()) if text_str else 0,
                    }
                elif step == "convert_image_format":
                    converted_dir = project_root / "scans" / "converted"
                    converted_dir.mkdir(parents=True, exist_ok=True)
                    out_p = converted_dir / f"{job_id}_archive.png"
                    result = await convert_image(source_path=current_path, target_path=str(out_p), format="png")
                else:
                    result = {"status": "skipped", "reason": f"Unknown step: {step}"}

                results[step] = result

            except Exception as e:
                logger.warning(f"Pipeline step {step} failed: {e}")
                results[step] = {"error": str(e)}

        processing_jobs[job_id]["status"] = "completed"
        processing_jobs[job_id]["result"] = {
            "pipeline_id": pipeline_id,
            "steps_executed": steps,
            "results": results,
        }

        for p in [file_path, *temp_intermediates]:
            try:
                if os.path.exists(p):
                    os.unlink(p)
            except OSError:
                logger.debug("suppressed OSError in execute_pipeline_background", exc_info=True)

    except Exception as e:
        logger.error(f"Pipeline execution failed for {job_id}: {e}")
        processing_jobs[job_id]["status"] = "failed"
        processing_jobs[job_id]["error"] = str(e)
        for p in [file_path, *temp_intermediates]:
            try:
                if os.path.exists(p):
                    os.unlink(p)
            except OSError:
                logger.debug("suppressed OSError in execute_pipeline_background", exc_info=True)


# End of processing jobs


# Utility functions for export
def dict_to_xml(data: dict[str, Any], root_name: str = "data") -> str:
    """Convert dictionary to XML string"""

    def _dict_to_xml(data: Any, key: str | None = None) -> str:
        if isinstance(data, dict):
            xml_parts = []
            for k, v in data.items():
                xml_parts.append(f"<{k}>{_dict_to_xml(v)}</{k}>")
            return "".join(xml_parts)
        elif isinstance(data, list):
            xml_parts = []
            item_name = key[:-1] if key and key.endswith("s") else "item"
            for item in data:
                xml_parts.append(f"<{item_name}>{_dict_to_xml(item)}</{item_name}>")
            return "".join(xml_parts)
        else:
            return str(data)

    return f"<?xml version='1.0' encoding='UTF-8'?>\n<{root_name}>{_dict_to_xml(data)}</{root_name}>"


def dict_to_csv(data: dict[str, Any]) -> str:
    """Convert dictionary to CSV string"""
    import csv
    import io

    output = io.StringIO()
    writer = csv.writer(output)

    # Simple flattening for CSV
    if isinstance(data, dict):
        writer.writerow(["Key", "Value"])
        for key, value in data.items():
            writer.writerow([key, str(value)])
    elif isinstance(data, list) and data and isinstance(data[0], dict):
        if data:
            headers = list(data[0].keys())
            writer.writerow(headers)
            for row in data:
                writer.writerow([row.get(h, "") for h in headers])

    return output.getvalue()


# --- Scanner API Endpoints ---


@app.get("/api/scanners")
async def get_scanners():
    """Get list of available scanners. WIA discovery runs in a thread (STA) so flatbed is found."""
    if not scanner_manager:
        return {"scanners": [], "error": "Scanner manager not initialized"}

    try:
        # WIA is thread-affine: use single dedicated STA thread so every request sees devices.
        loop = asyncio.get_event_loop()
        scanners = await loop.run_in_executor(
            _wia_executor,
            lambda: scanner_manager.discover_scanners(True),
        )
        if not scanners:
            return {
                "scanners": [],
                "error": "No scanners found. Check USB connection and WIA drivers.",
            }

        scanner_list = [
            {
                "device_id": s.device_id,
                "name": s.name,
                "manufacturer": s.manufacturer,
                "type": s.device_type,
                "max_dpi": s.max_dpi,
                "supports_adf": s.supports_adf,
                "supports_duplex": s.supports_duplex,
                "status": "ready",
            }
            for s in scanners
        ]
        return {"scanners": scanner_list}
    except Exception as e:
        logger.error("Error fetching scanners: %s", e)
        return {"scanners": [], "error": str(e)}


@app.post("/api/scan")
async def scan_document(
    device_id: str = Form(...),
    dpi: int = Form(300),
    color_mode: str = Form("Color"),
    paper_size: str = Form("A4"),
):
    """Perform a document scan"""
    if not scanner_manager:
        raise HTTPException(status_code=503, detail="Scanner manager not initialized")

    try:
        # Create settings object
        settings = ScanSettings(dpi=dpi, color_mode=color_mode, paper_size=paper_size)

        logger.info("Starting scan on %s with settings: %s", device_id, settings)

        # Same WIA STA thread as discovery so scan sees the device.
        loop = asyncio.get_event_loop()
        image = await loop.run_in_executor(
            _wia_executor,
            lambda: scanner_manager.scan_document(device_id, settings),
        )

        if not image:
            return {
                "success": False,
                "message": "Scan failed or returned no image",
                "device_id": device_id,
            }

        # Save image to scans folder in project root
        scans_dir = project_root / "scans"
        scans_dir.mkdir(exist_ok=True)

        import uuid

        filename = f"scan_{uuid.uuid4().hex}.png"
        file_path = scans_dir / filename

        image.save(file_path, format="PNG")

        image_url = f"/static/scans/{filename}"

        return {
            "success": True,
            "device_id": device_id,
            "image_path": image_url,
            "image_info": {
                "width": image.width,
                "height": image.height,
                "mode": image.mode,
                "filename": filename,
            },
            "settings": {
                "dpi": dpi,
                "color_mode": color_mode,
                "paper_size": paper_size,
            },
            "message": "Scan completed successfully",
        }

    except Exception as e:
        logger.error(f"Scan error: {e}")
        return {"success": False, "message": str(e), "device_id": device_id}


# ── Scanner watcher (auto-detect documents on flatbed) ──────────────────────

_watcher_scan_fn: "callable | None" = None
_watcher_ocr_fn: "callable | None" = None


def _watcher_scan(device_id: str, settings: dict) -> Any:
    """Synchronous scan callback for the watcher service."""
    if not scanner_manager:
        return None
    from ocr_mcp.backends.scanner.wia_scanner import ScanSettings as WiaSettings

    s = WiaSettings(
        dpi=settings.get("dpi", 300),
        color_mode=settings.get("color_mode", "Color"),
        paper_size=settings.get("paper_size", "A4"),
    )
    return scanner_manager.scan_document(device_id, s)


async def _watcher_ocr(image_path: str, backend: str) -> str | None:
    """OCR callback for the watcher service — queues a processing job."""
    import uuid

    _prune_old_jobs()
    job_id = f"auto_scan_{uuid.uuid4().hex[:12]}"
    processing_jobs[job_id] = {
        "status": "processing",
        "filename": Path(image_path).name,
        "file_path": image_path,
        "ocr_mode": "text",
        "backend": backend,
        "result": None,
        "error": None,
    }
    try:
        await process_scanned_background(job_id, image_path, "text", backend)
    except Exception as e:
        logger.error("Watcher OCR failed for %s: %s", job_id, e)
    return job_id


@app.get("/api/scanner/watch/status")
async def watcher_status():
    """Get scanner watcher status."""
    from ocr_mcp.services.scanner_watcher import get_watcher

    return get_watcher().get_status()


class WatcherConfigBody(BaseModel):
    mode: str = "preview"
    interval_s: float = 3.0
    change_threshold: float = 0.05
    stabilize_frames: int = 2
    auto_ocr: bool = True
    backend: str = "unlimited-ocr"
    device_id: str = ""


@app.post("/api/scanner/watch")
async def watcher_start(body: WatcherConfigBody):
    """Start the scanner watcher with the given configuration."""
    from ocr_mcp.services.scanner_watcher import WatcherConfig, get_watcher

    config = WatcherConfig(
        enabled=True,
        mode=body.mode,
        interval_s=body.interval_s,
        change_threshold=body.change_threshold,
        stabilize_frames=body.stabilize_frames,
        auto_ocr=body.auto_ocr,
        backend=body.backend,
        device_id=body.device_id,
    )
    watcher = get_watcher()
    watcher.scan_fn = _watcher_scan
    watcher.ocr_fn = _watcher_ocr
    await watcher.start(config)
    return {"success": True, "status": watcher.get_status()}


@app.post("/api/scanner/watch/stop")
async def watcher_stop():
    """Stop the scanner watcher."""
    from ocr_mcp.services.scanner_watcher import get_watcher

    await get_watcher().stop()
    return {"success": True}


@app.post("/api/scanner/watch/reset")
async def watcher_reset():
    """Reset the preview baseline (e.g. after cleaning the glass)."""
    from ocr_mcp.services.scanner_watcher import get_watcher

    get_watcher().reset_baseline()
    return {"success": True}


@app.post("/api/ocr_scanned")
async def ocr_scanned_document(
    background_tasks: BackgroundTasks,
    filename: str = Form(...),
    ocr_mode: str = Form("text"),
    backend: str = Form("auto"),
    math: bool = Form(False),
):
    """Process an already scanned document with OCR"""
    try:
        scans_dir = project_root / "scans"
        file_path = scans_dir / filename

        if not file_path.exists():
            raise HTTPException(status_code=404, detail=f"Scanned file {filename} not found")

        _prune_old_jobs()
        job_id = f"scan_ocr_{uuid.uuid4().hex[:12]}"

        # Store job info
        processing_jobs[job_id] = {
            "status": "processing",
            "filename": filename,
            "file_path": str(file_path),
            "ocr_mode": ocr_mode,
            "backend": backend,
            "result": None,
            "error": None,
        }

        # Process in background (never delete the user's scan file)
        if backend_manager and backend_manager.get_available_backends():
            background_tasks.add_task(process_scanned_background, job_id, str(file_path), ocr_mode, backend, math=math)
        elif demo_mode:
            background_tasks.add_task(process_file_demo, job_id, str(file_path), filename, ocr_mode, backend)
        else:
            processing_jobs.pop(job_id, None)
            raise HTTPException(
                status_code=503,
                detail="No OCR backends are currently available. Check Status or Settings to enable a backend.",
            )

        return {"job_id": job_id, "status": "processing"}

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to start OCR for scanned file: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


@app.post("/api/ocr_selection")
async def ocr_selection(
    background_tasks: BackgroundTasks,
    filename: str = Form(...),
    x: int = Form(...),
    y: int = Form(...),
    width: int = Form(...),
    height: int = Form(...),
    ocr_mode: str = Form("text"),
    backend: str = Form("auto"),
):
    """Process a specific selected region of a scanned document with OCR"""
    try:
        scans_dir = project_root / "scans"
        file_path = scans_dir / filename

        if not file_path.exists():
            raise HTTPException(status_code=404, detail=f"Scanned file {filename} not found")

        # Create a new job ID
        _prune_old_jobs()
        job_id = f"scan_selection_{uuid.uuid4().hex[:12]}"

        # PIL is synchronous and can block the event loop on large scans — run off-loop.
        loop = asyncio.get_event_loop()
        logger.info(
            "OCR selection crop start job=%s file=%s region=%s,%s %sx%s",
            job_id,
            filename,
            x,
            y,
            width,
            height,
        )
        try:
            crop_filename, crop_path_str = await loop.run_in_executor(
                None,
                lambda: _crop_scanned_region_sync(file_path, x, y, width, height, job_id, scans_dir),
            )
        except Exception as crop_error:
            logger.error("Failed to crop image for OCR: %s", crop_error)
            raise HTTPException(status_code=400, detail=f"Failed to crop image: {crop_error}") from crop_error
        logger.info("OCR selection crop done job=%s crop=%s", job_id, crop_filename)

        # Store job info
        processing_jobs[job_id] = {
            "status": "processing",
            "filename": crop_filename,
            "file_path": crop_path_str,
            "ocr_mode": ocr_mode,
            "backend": backend,
            "result": None,
            "error": None,
        }

        # Process in background (process_scanned_background uses the new crop file)
        if backend_manager and backend_manager.get_available_backends():
            background_tasks.add_task(process_scanned_background, job_id, crop_path_str, ocr_mode, backend)
        elif demo_mode:
            background_tasks.add_task(process_file_demo, job_id, crop_path_str, crop_filename, ocr_mode, backend)
        else:
            processing_jobs.pop(job_id, None)
            raise HTTPException(
                status_code=503,
                detail="No OCR backends are currently available. Check Status or Settings to enable a backend.",
            )

        return {"job_id": job_id, "status": "processing"}

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to start OCR for selection: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


@app.post("/api/photocopy/print")
async def photocopy_print(payload: dict[str, Any]):
    """Send a scanned document from scans/ to the OS default printer (Windows)."""
    filename = str(payload.get("filename") or "").strip()
    if not filename or "/" in filename or "\\" in filename or ".." in filename:
        raise HTTPException(status_code=400, detail="Invalid scan filename")

    scans_dir = (project_root / "scans").resolve()
    file_path = (scans_dir / filename).resolve()
    if not str(file_path).startswith(str(scans_dir)) or not file_path.exists():
        raise HTTPException(status_code=404, detail=f"Scanned file {filename} not found")

    if os.name != "nt":
        return {"success": False, "message": "Direct OS printing is only supported on Windows; use browser print."}

    try:
        os.startfile(str(file_path), "print")  # type: ignore[attr-defined]
        return {"success": True, "filename": filename, "message": "Sent to default Windows printer"}
    except Exception as e:
        logger.warning("Photocopy print failed for %s: %s", filename, e)
        return {"success": False, "message": f"OS print failed: {e}"}


async def process_scanned_background(
    job_id: str, file_path: str, ocr_mode: str, backend: str, math: bool = False, **kwargs
):
    """Process scanned file in background without deleting original"""
    try:
        if not backend_manager:
            raise Exception("Backend manager not initialized")

        result = await backend_manager.process_with_backend(
            backend_name=backend, image_path=file_path, mode=ocr_mode, math=math, **kwargs
        )

        _store_ocr_job_result(job_id, result)

    except Exception as e:
        logger.error(f"Failed to process scanned file {job_id}: {e}")
        processing_jobs[job_id]["status"] = "failed"
        processing_jobs[job_id]["error"] = str(e)


# --- Model / Backend Status & Download Endpoints ---

model_downloads: dict[str, dict[str, Any]] = {}


def _backend_meta(name: str) -> dict[str, str]:
    """Look up description + model_size from the registry (no import)."""
    if not backend_manager:
        return {"description": f"{name} OCR backend", "model_size": "unknown"}
    meta = backend_manager.backend_registry.get(name, {})
    return {
        "description": meta.get("description", f"{name} OCR backend"),
        "model_size": meta.get("model_size", "unknown"),
    }


def _collect_model_status() -> dict[str, Any]:
    """Gather status for every registered backend without triggering lazy loads."""
    backends_status: dict[str, dict[str, Any]] = {}
    available_count = 0
    total_count = 0
    if not backend_manager:
        return {"backends": {}, "available_count": 0, "total_count": 0}

    for name, _meta in backend_manager.backend_registry.items():
        total_count += 1
        meta_info = _backend_meta(name)

        # Check if already loaded or mock
        existing = backend_manager.backends.get(name)
        if existing is not None and existing is not None:
            caps: dict[str, Any] = {}
            if hasattr(existing, "get_capabilities") and existing.is_available():
                try:
                    caps = existing.get_capabilities()
                except Exception:
                    logger.debug("suppressed Exception in _collect_model_status", exc_info=True)
            backends_status[name] = {
                "name": name,
                "description": meta_info["description"],
                "model_size": meta_info["model_size"],
                "available": existing.is_available(),
                "capabilities": caps,
            }
            if existing.is_available():
                available_count += 1
            continue

        # Peek availability without downloading: try lazy-load
        try:
            be = backend_manager.get_backend(name)
            caps = {}
            if be and hasattr(be, "get_capabilities") and be.is_available():
                try:
                    caps = be.get_capabilities()
                except Exception:
                    logger.debug("suppressed Exception in _collect_model_status", exc_info=True)
            backends_status[name] = {
                "name": name,
                "description": meta_info["description"],
                "model_size": meta_info["model_size"],
                "available": be is not None and be.is_available(),
                "capabilities": caps,
            }
            if be and be.is_available():
                available_count += 1
        except Exception as e:
            backends_status[name] = {
                "name": name,
                "description": meta_info["description"],
                "model_size": meta_info["model_size"],
                "available": False,
                "error": str(e),
                "capabilities": {},
            }

    return {
        "backends": backends_status,
        "available_count": available_count,
        "total_count": total_count,
    }


@app.get("/api/models/status")
async def get_model_status():
    """Get detailed status of all OCR backends including availability and download state."""
    if demo_mode:
        return _collect_model_status()
    status = _collect_model_status()
    for name in status["backends"]:
        if name in model_downloads:
            status["backends"][name]["download"] = model_downloads[name]
    return status


@app.post("/api/models/download/{backend_name}")
async def download_model(backend_name: str, background_tasks: BackgroundTasks):
    """Trigger download/load of a model for the specified backend."""
    if demo_mode:
        raise HTTPException(status_code=400, detail="Cannot download in demo mode")
    if not backend_manager:
        raise HTTPException(status_code=503, detail="Backend manager not initialized")

    key = backend_name.strip().lower()
    # Resolve alias
    from ocr_mcp.core.backend_manager import canonical_backend_name

    key = canonical_backend_name(key)
    if key not in backend_manager.backend_registry:
        raise HTTPException(status_code=404, detail=f"Unknown backend: {backend_name}")

    # Already downloaded?
    be = backend_manager.get_backend(key)
    if be and be.is_available():
        return {
            "status": "already_available",
            "backend": key,
            "message": f"{key} is already loaded and available",
        }

    # Already downloading?
    if key in model_downloads and model_downloads[key].get("status") == "downloading":
        return {
            "status": "downloading",
            "backend": key,
            "job_id": model_downloads[key].get("job_id", key),
        }

    job_id = f"model_load_{uuid.uuid4().hex[:8]}"
    model_downloads[key] = {
        "status": "downloading",
        "started_at": time.time(),
        "progress": 0,
        "job_id": job_id,
    }

    background_tasks.add_task(_download_model_background, key, job_id)
    logger.info("Model download started for %s (job %s)", key, job_id)
    return {"status": "downloading", "backend": key, "job_id": job_id}


@app.get("/api/models/download/{backend_name}/progress")
async def get_download_progress(backend_name: str):
    """Poll download/load progress for a specific backend."""
    key = backend_name.strip().lower()
    from ocr_mcp.core.backend_manager import canonical_backend_name

    key = canonical_backend_name(key)
    dl = model_downloads.get(key)
    if not dl:
        # Check if already available
        if backend_manager:
            be = backend_manager.get_backend(key)
            if be and be.is_available():
                return {"status": "available", "backend": key}
        return {"status": "not_started", "backend": key}
    return {"backend": key, **dl}


async def _download_model_background(backend_key: str, job_id: str):
    """Background task: load a backend (downloads models if needed)."""

    try:
        if not backend_manager:
            model_downloads[backend_key] = {
                "status": "failed",
                "error": "Backend manager not initialized",
                "job_id": job_id,
            }
            return

        model_downloads[backend_key] = {"status": "downloading", "progress": 10, "job_id": job_id}
        await asyncio.sleep(0.2)  # Let the status propagate

        # Force-load the backend
        be = backend_manager.get_backend(backend_key)
        if be is None:
            err_msg = f"Unknown backend: {backend_key}"
            model_downloads[backend_key] = {"status": "failed", "error": err_msg, "job_id": job_id}
            return

        if be.is_available():
            model_downloads[backend_key] = {"status": "available", "progress": 100, "job_id": job_id}
            return

        model_downloads[backend_key] = {"status": "downloading", "progress": 30, "job_id": job_id}

        # Try load_model if available
        if hasattr(be, "load_model"):
            loaded = await be.load_model()
            if loaded is False:
                model_downloads[backend_key] = {
                    "status": "failed",
                    "error": "load_model returned False (check server logs)",
                    "job_id": job_id,
                }
                return
            model_downloads[backend_key] = {"status": "downloading", "progress": 70, "job_id": job_id}

        # Run a quick probe to confirm
        model_downloads[backend_key] = {"status": "verifying", "progress": 90, "job_id": job_id}
        probe = await backend_manager.probe_backend(backend_key)
        if probe.get("success"):
            model_downloads[backend_key] = {"status": "available", "progress": 100, "job_id": job_id, "probe": probe}
        else:
            model_downloads[backend_key] = {
                "status": "failed",
                "error": probe.get("error", "Probe returned no usable text"),
                "progress": 100,
                "job_id": job_id,
                "probe": probe,
            }
    except Exception as e:
        logger.exception("Model download failed for %s", backend_key)
        model_downloads[backend_key] = {"status": "failed", "error": str(e), "progress": 100, "job_id": job_id}


@app.post("/api/restart")
async def restart_backend():
    """Restart the backend server process. Kills current process and spawns a new one."""
    import subprocess
    import sys

    try:
        start_ps1 = project_root / "web_sota" / "start.ps1"
        if start_ps1.exists():
            subprocess.Popen(
                [
                    "powershell",
                    "-NoProfile",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                    str(start_ps1),
                    "-Headless",
                ],
                creationflags=subprocess.CREATE_NEW_CONSOLE,
            )
        else:
            subprocess.Popen(
                [
                    sys.executable or "python",
                    "-m",
                    "uvicorn",
                    "backend.app:app",
                    "--host",
                    "127.0.0.1",
                    "--port",
                    "10859",
                ],
                cwd=str(project_root),
                creationflags=subprocess.CREATE_NEW_CONSOLE,
            )

        logger.info("Backend restart triggered. Shutting down current process...")

        async def _delayed_shutdown():
            await asyncio.sleep(0.5)
            os._exit(0)

        asyncio.create_task(_delayed_shutdown())  # noqa: RUF006

        return {"success": True, "message": "Backend restarting...", "new_port": 10859}

    except Exception as e:
        logger.error("Restart failed: %s", e)
        raise HTTPException(status_code=500, detail=str(e)) from e


# Handle static files for scans
scans_dir = project_root / "scans"
scans_dir.mkdir(exist_ok=True)
app.mount("/static/scans", StaticFiles(directory=str(scans_dir)), name="scans")


@app.post("/api/ocr/detect-chapters")
async def api_detect_chapters(body: dict):
    """Detect chapters from OCR page text."""
    pages = body.get("pages", [])
    from ocr_mcp.services.chapter_detector import detect_chapters

    chapters = detect_chapters(pages)
    return {"success": True, "chapters": chapters, "count": len(chapters)}


@app.post("/api/ocr/detect-metadata")
async def api_detect_metadata(body: dict):
    """Detect title/author from first pages."""
    pages = body.get("pages", [])
    from ocr_mcp.services.chapter_detector import detect_metadata

    meta = detect_metadata(pages)
    return {"success": True, **meta}


@app.post("/api/ocr/assemble-epub")
async def api_assemble_epub(body: dict):
    """Assemble EPUB from chapter text + metadata."""
    from ocr_mcp.services.book_assembler import assemble_epub

    result = assemble_epub(
        title=body.get("title", "Untitled"),
        author=body.get("author", ""),
        chapters=body.get("chapters", []),
        output_path=body.get("output_path", ""),
        language=body.get("language", "en"),
    )
    return result


@app.post("/api/ocr/book-pipeline")
async def api_book_pipeline(body: dict):
    """Full pipeline: OCR pages -> chapters -> EPUB."""
    image_paths = body.get("image_paths", [])
    bkend = body.get("backend", "unlimited-ocr")
    title = body.get("title", "")
    author = body.get("author", "")
    if not image_paths or not backend_manager:
        return {"success": False, "error": "Missing image_paths or backend"}

    pages = []
    for i, p in enumerate(sorted(image_paths)):
        result = await backend_manager.process_with_backend(bkend, str(p), "text")
        pages.append(
            {"page_number": i + 1, "text": result.get("text", ""), "confidence": result.get("confidence", 0.0)}
        )

    if not pages:
        return {"success": False, "error": "OCR produced no pages"}

    from ocr_mcp.services.book_assembler import assemble_epub
    from ocr_mcp.services.chapter_detector import detect_chapters, detect_metadata

    meta = detect_metadata(pages)
    title = title or meta.get("title", "Scanned Book")
    author = author or meta.get("author", "")
    chapters = detect_chapters(pages)
    chapter_texts = []
    for ch in chapters:
        start = ch["start_page"]
        end = ch["end_page"] or len(pages)
        ct = "\n".join(pages[i - 1]["text"] for i in range(start, end + 1) if i <= len(pages))
        chapter_texts.append({"chapter_number": ch["chapter_number"], "title": ch["title"], "text": ct})

    if not chapter_texts:
        chapter_texts = [{"chapter_number": 1, "title": "Chapter 1", "text": "\n".join(p["text"] for p in pages)}]

    safe = "".join(c for c in title if c.isalnum() or c in " -_").strip()[:60] or "book"
    output_path = str(Path("output") / f"{safe}.epub")
    epub_result = assemble_epub(title=title, author=author, chapters=chapter_texts, output_path=output_path)
    return {
        "success": epub_result.get("success", False),
        "pages_ocr": len(pages),
        "chapters_detected": len(chapters),
        "title": title,
        "author": author,
        "epub": epub_result,
    }


from pydantic import BaseModel


class CorpusRegisterRequest(BaseModel):
    source_path: str
    title: str | None = None
    tags: list[str] | None = None
    metadata: dict[str, Any] | None = None
    ocr_text: str | None = None
    backend: str | None = None


@app.post("/api/corpus/register")
async def register_corpus_document(req: CorpusRegisterRequest):
    """Register document or form template in corpus store."""
    try:
        from ocr_mcp.corpus.store import get_corpus_store

        store = get_corpus_store(config.cache_dir / "corpus")
        res = store.register(
            source_path=req.source_path,
            title=req.title,
            tags=req.tags,
            metadata=req.metadata,
        )
        if res.get("success") and (req.ocr_text or req.backend):
            store.attach_ocr_result(
                corpus_id=res["corpus_id"],
                ocr_text=req.ocr_text,
                backend=req.backend,
            )
        return res
    except Exception as e:
        logger.error("Corpus register failed: %s", e)
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/api/corpus")
async def get_corpus_documents(
    query: str | None = None,
    backend: str | None = None,
    sort_by: str = "created_at",
    sort_order: str = "desc",
    limit: int = 50,
    offset: int = 0,
):
    """Query, search, filter, and sort corpus document depot."""
    try:
        from ocr_mcp.corpus.store import get_corpus_store

        store = get_corpus_store(config.cache_dir / "corpus")
        res = store.query_documents(
            query=query,
            backend=backend,
            sort_by=sort_by,
            sort_order=sort_order,
            limit=limit,
            offset=offset,
        )
        return res
    except Exception as e:
        logger.error("Corpus query failed: %s", e)
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/api/corpus/{corpus_id}")
async def get_corpus_document_detail(corpus_id: str):
    """Get single document details from corpus store."""
    try:
        from ocr_mcp.corpus.store import get_corpus_store

        store = get_corpus_store(config.cache_dir / "corpus")
        res = store.get(corpus_id)
        if not res.get("success"):
            raise HTTPException(status_code=404, detail=res.get("error", "Document not found"))
        return res
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.delete("/api/corpus/{corpus_id}")
async def delete_corpus_document(corpus_id: str):
    """Delete document entry from corpus store."""
    try:
        from ocr_mcp.corpus.store import get_corpus_store

        store = get_corpus_store(config.cache_dir / "corpus")
        res = store.delete_document(corpus_id)
        return res
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# Mount React app static files (defined after all API routes for proper precedence)
if dist_dir.exists():
    # Mount static assets (JS, CSS, images, etc.)
    app.mount("/assets", StaticFiles(directory=str(dist_dir / "assets")), name="assets")

    @app.get("/")
    async def serve_react_app():
        """Serve the main React app"""
        index_file = dist_dir / "index.html"
        if index_file.exists():
            return FileResponse(index_file, media_type="text/html")
        return HTMLResponse("React app not built. Run 'npm run build' in frontend directory.", status_code=503)

    @app.get("/{path:path}")
    async def serve_react_assets(path: str):
        """Serve React app assets and handle SPA routing"""
        # This catch-all route is defined LAST so API routes take precedence
        # Check if the requested file exists in the React app
        requested_file = dist_dir / path
        if requested_file.exists() and requested_file.is_file():
            return FileResponse(requested_file)

        # For SPA routing, serve index.html for all other routes
        index_file = dist_dir / "index.html"
        if index_file.exists():
            return FileResponse(index_file, media_type="text/html")

        return HTMLResponse("React app not available.", status_code=503)
else:
    logger.warning(f"Frontend dist directory not found at {dist_dir}. Run 'npm run build' in frontend directory.")


def main():
    """Entry point for running the webapp"""
    host = os.getenv("WEBAPP_HOST", "0.0.0.0")
    port = int(os.getenv("WEBAPP_PORT", "10859"))
    reload = os.getenv("RELOAD", "false").lower() == "true"
    uvicorn.run("backend.app:app", host=host, port=port, reload=reload)


if __name__ == "__main__":
    main()
