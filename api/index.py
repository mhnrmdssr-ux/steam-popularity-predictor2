"""FastAPI prediction service for Steam Game Popularity Predictor (Vercel-ready).

Exposes `app = FastAPI()` with:
  - GET  /         -> Serves the single-page frontend from public/index.html
  - GET  /health   -> Service & model health check
  - GET  /meta     -> Allowed genres, categories, tier definitions, and model metadata
  - POST /predict  -> Predicts popularity tier (Low / Medium / High) + probabilities
"""

from __future__ import annotations

import csv
import json
import sys
from pathlib import Path
from typing import Dict, List

import joblib
import pandas as pd
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator

# Ensure repo root is on sys.path so `src.features` resolves when unpickling on Vercel.
ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from src.features import RAW_PRELAUNCH_COLUMNS, assert_no_leakage  # noqa: E402

MODELS_DIR = ROOT_DIR / "models"
REPORTS_DIR = ROOT_DIR / "reports"
PUBLIC_DIR = ROOT_DIR / "public"
ASSETS_DIR = PUBLIC_DIR / "Assets"
MODEL_PATH = MODELS_DIR / "steam_pipeline.joblib"
METADATA_PATH = MODELS_DIR / "metadata.json"
CONFUSION_MATRIX_PATH = REPORTS_DIR / "confusion_matrix.csv"
PUBLIC_HTML_PATH = PUBLIC_DIR / "index.html"

# Load pipeline and metadata once at startup (read-only; no runtime disk writes).
if not MODEL_PATH.exists():
    raise RuntimeError(f"Saved model pipeline not found at {MODEL_PATH}")
if not METADATA_PATH.exists():
    raise RuntimeError(f"Model metadata not found at {METADATA_PATH}")

pipeline = joblib.load(MODEL_PATH)
metadata = json.loads(METADATA_PATH.read_text(encoding="utf-8"))

app = FastAPI(
    title="Steam Game Popularity Predictor API",
    description=(
        "Predicts a Steam game's popularity tier (Low / Medium / High) "
        "from strictly pre-launch metadata."
    ),
    version="2.0.0",
)

if ASSETS_DIR.exists():
    app.mount("/Assets", StaticFiles(directory=str(ASSETS_DIR)), name="assets")


class PlatformsInput(BaseModel):
    """Boolean platform availability flags."""

    windows: bool = True
    mac: bool = False
    linux: bool = False


class PredictRequest(BaseModel):
    """Validated pre-launch game attributes for /predict."""

    price: float = Field(..., ge=0.0, le=5000.0, description="Launch price in USD (>= 0).")
    genres: List[str] = Field(default_factory=list, description="Steam genres.")
    platforms: PlatformsInput = Field(default_factory=PlatformsInput)
    release_year: int = Field(..., ge=1990, le=2035, description="Planned release year.")
    release_month: int = Field(..., ge=1, le=12, description="Planned release month (1-12).")
    achievements: int = Field(0, ge=0, le=10000, description="Planned number of achievements (>= 0).")
    required_age: int = Field(0, ge=0, le=21, description="Minimum age rating (0-21).")
    categories: List[str] = Field(default_factory=list, description="Steam store feature categories.")
    english: bool = Field(True, description="Whether English language is supported.")

    @field_validator("platforms")
    @classmethod
    def at_least_one_platform(cls, v: PlatformsInput) -> PlatformsInput:
        if not (v.windows or v.mac or v.linux):
            raise ValueError("At least one platform (windows, mac, or linux) must be enabled.")
        return v


class PredictResponse(BaseModel):
    """Prediction response with tier label and class probabilities."""

    predicted_tier: str
    probabilities: Dict[str, float]


def _request_to_dataframe(req: PredictRequest) -> pd.DataFrame:
    """Convert validated API request into the exact raw pre-launch DataFrame schema."""
    platform_tokens = [
        name
        for name, enabled in [
            ("windows", req.platforms.windows),
            ("mac", req.platforms.mac),
            ("linux", req.platforms.linux),
        ]
        if enabled
    ]
    row = {
        "release_date": f"{req.release_year:04d}-{req.release_month:02d}-01",
        "english": int(req.english),
        "platforms": ";".join(platform_tokens),
        "required_age": int(req.required_age),
        "categories": ";".join(c.strip() for c in req.categories if c.strip()),
        "genres": ";".join(g.strip() for g in req.genres if g.strip()),
        "achievements": int(req.achievements),
        "price": float(req.price),
    }
    df = pd.DataFrame([row], columns=RAW_PRELAUNCH_COLUMNS)
    assert_no_leakage(df)
    return df


@app.get("/", response_class=HTMLResponse, include_in_schema=False)
def serve_frontend() -> HTMLResponse:
    """Serve the single-page prediction UI."""
    if not PUBLIC_HTML_PATH.exists():
        raise HTTPException(status_code=404, detail="Frontend index.html not found.")
    return HTMLResponse(content=PUBLIC_HTML_PATH.read_text(encoding="utf-8"))


@app.get("/style.css", include_in_schema=False)
def serve_css() -> FileResponse:
    """Serve frontend stylesheet (works both under uvicorn and Vercel rewrites)."""
    css_path = PUBLIC_DIR / "style.css"
    if not css_path.exists():
        raise HTTPException(status_code=404, detail="Stylesheet not found.")
    return FileResponse(css_path, media_type="text/css")


@app.get("/script.js", include_in_schema=False)
def serve_js() -> FileResponse:
    """Serve frontend vanilla JS (works both under uvicorn and Vercel rewrites)."""
    js_path = PUBLIC_DIR / "script.js"
    if not js_path.exists():
        raise HTTPException(status_code=404, detail="Script not found.")
    return FileResponse(js_path, media_type="application/javascript")


@app.get("/favicon.ico", include_in_schema=False)
def serve_favicon_ico() -> FileResponse:
    """Serve Champagne & Graphite ICO favicon."""
    ico_path = ASSETS_DIR / "favicon.ico"
    if not ico_path.exists():
        raise HTTPException(status_code=404, detail="Favicon not found.")
    return FileResponse(ico_path, media_type="image/x-icon")


@app.get("/favicon.png", include_in_schema=False)
def serve_favicon_png() -> FileResponse:
    """Serve Champagne & Graphite PNG favicon."""
    png_path = ASSETS_DIR / "favicon.png"
    if not png_path.exists():
        raise HTTPException(status_code=404, detail="Favicon not found.")
    return FileResponse(png_path, media_type="image/png")


@app.get("/health")
@app.get("/api/health")
def health_check() -> dict:
    """Health check endpoint."""
    return {
        "status": "ok",
        "model_loaded": pipeline is not None,
        "best_model": metadata.get("best_model"),
        "sklearn_version": metadata.get("sklearn_version"),
    }


def _load_confusion_matrix() -> dict | None:
    """Read saved confusion matrix CSV into a structured dict if available."""
    if not CONFUSION_MATRIX_PATH.exists():
        return None
    with CONFUSION_MATRIX_PATH.open("r", encoding="utf-8", newline="") as f:
        reader = list(csv.reader(f))
    if len(reader) < 2:
        return None
    col_labels = reader[0][1:]
    row_labels = [row[0] for row in reader[1:]]
    matrix = [[int(val) for val in row[1:]] for row in reader[1:]]
    return {"labels": col_labels, "row_labels": row_labels, "matrix": matrix}


@app.get("/metrics")
@app.get("/api/metrics")
def get_metrics() -> dict:
    """Return read-only saved CV results, held-out test metrics, and confusion matrix."""
    return {
        "best_model": metadata.get("best_model"),
        "best_params": metadata.get("best_params", {}),
        "sample_size": metadata.get("sample_size"),
        "random_state": metadata.get("random_state"),
        "sklearn_version": metadata.get("sklearn_version"),
        "model_size_mb": metadata.get("model_size_mb"),
        "class_labels": metadata.get("class_labels", ["Low", "Medium", "High"]),
        "tier_cutoffs": metadata.get("tier_cutoffs", {}),
        "cv_results": metadata.get("cv_results", []),
        "test_metrics": metadata.get("test_metrics", {}),
        "confusion_matrix": _load_confusion_matrix(),
    }


@app.get("/meta")
@app.get("/api/meta")
def get_metadata() -> dict:
    """Return allowed genres, categories, tier cut-offs, and test summary for UI rendering."""
    return {
        "class_labels": metadata.get("class_labels", ["Low", "Medium", "High"]),
        "tier_cutoffs": metadata.get("tier_cutoffs", {}),
        "genres": metadata.get("genres", []),
        "categories": metadata.get("categories", []),
        "best_model": metadata.get("best_model"),
        "sample_size": metadata.get("sample_size"),
        "test_metrics": metadata.get("test_metrics", {}),
    }


@app.post("/predict", response_model=PredictResponse)
@app.post("/api/predict", response_model=PredictResponse)
def predict(request: PredictRequest) -> PredictResponse:
    """Predict popularity tier and calibrated/model probabilities for a game."""
    try:
        input_df = _request_to_dataframe(request)
        pred_label = str(pipeline.predict(input_df)[0])
        proba_values = pipeline.predict_proba(input_df)[0]
        classes = [str(c) for c in pipeline.classes_]
        prob_map = {cls: round(float(p), 4) for cls, p in zip(classes, proba_values)}

        ordered_labels = metadata.get("class_labels", ["Low", "Medium", "High"])
        ordered_probs = {lbl: prob_map.get(lbl, 0.0) for lbl in ordered_labels}
        return PredictResponse(predicted_tier=pred_label, probabilities=ordered_probs)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
