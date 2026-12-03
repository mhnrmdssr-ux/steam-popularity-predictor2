"""Tests for the FastAPI /predict, /meta, and /health endpoints plus leakage checks."""

from __future__ import annotations

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from api.index import app
from src.features import EXCLUDED_COLUMNS, assert_no_leakage

client = TestClient(app)


def test_health_endpoint() -> None:
    response = client.get("/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ok"
    assert data["model_loaded"] is True


def test_meta_endpoint() -> None:
    response = client.get("/meta")
    assert response.status_code == 200
    data = response.json()
    assert data["class_labels"] == ["Low", "Medium", "High"]
    assert len(data["genres"]) > 0
    assert len(data["categories"]) > 0
    assert "Low" in data["tier_cutoffs"]


def test_metrics_endpoint() -> None:
    response = client.get("/metrics")
    assert response.status_code == 200
    data = response.json()
    assert data["best_model"] == "HistGradientBoostingClassifier"
    assert len(data["cv_results"]) == 3
    assert "accuracy" in data["test_metrics"]
    assert "macro_f1" in data["test_metrics"]
    assert "dummy_baseline" in data["test_metrics"]
    assert data["confusion_matrix"] is not None
    assert data["confusion_matrix"]["labels"] == ["Low", "Medium", "High"]
    assert len(data["confusion_matrix"]["matrix"]) == 3


def test_static_frontend_assets_served() -> None:
    for path, content_type in [
        ("/", "text/html"),
        ("/style.css", "text/css"),
        ("/script.js", "javascript"),
    ]:
        res = client.get(path)
        assert res.status_code == 200
        assert content_type in res.headers.get("content-type", "")


def test_predict_valid_request() -> None:
    payload = {
        "price": 14.99,
        "genres": ["Indie", "Action"],
        "platforms": {"windows": True, "mac": True, "linux": False},
        "release_year": 2018,
        "release_month": 10,
        "achievements": 25,
        "required_age": 0,
        "categories": ["Single-player", "Steam Achievements"],
        "english": True,
    }
    response = client.post("/predict", json=payload)
    assert response.status_code == 200
    data = response.json()
    assert data["predicted_tier"] in {"Low", "Medium", "High"}
    probs = data["probabilities"]
    assert set(probs.keys()) == {"Low", "Medium", "High"}
    assert abs(sum(probs.values()) - 1.0) < 1e-2
    assert all(0.0 <= v <= 1.0 for v in probs.values())


def test_predict_unseen_genre_handled_gracefully() -> None:
    payload = {
        "price": 0.0,
        "genres": ["CompletelyUnseenGenreXYZ", "Indie"],
        "platforms": {"windows": True, "mac": False, "linux": False},
        "release_year": 2019,
        "release_month": 5,
        "achievements": 10,
        "required_age": 0,
        "categories": ["Single-player", "UnseenCategoryABC"],
        "english": True,
    }
    response = client.post("/predict", json=payload)
    assert response.status_code == 200
    data = response.json()
    assert data["predicted_tier"] in {"Low", "Medium", "High"}
    assert abs(sum(data["probabilities"].values()) - 1.0) < 1e-2


@pytest.mark.parametrize(
    "bad_payload",
    [
        # Negative price
        {
            "price": -5.0,
            "genres": ["Indie"],
            "platforms": {"windows": True, "mac": False, "linux": False},
            "release_year": 2020,
            "release_month": 6,
            "achievements": 0,
            "required_age": 0,
            "categories": [],
        },
        # Invalid release_month (13)
        {
            "price": 9.99,
            "genres": ["Indie"],
            "platforms": {"windows": True, "mac": False, "linux": False},
            "release_year": 2020,
            "release_month": 13,
            "achievements": 0,
            "required_age": 0,
            "categories": [],
        },
        # Negative achievements
        {
            "price": 9.99,
            "genres": ["Indie"],
            "platforms": {"windows": True, "mac": False, "linux": False},
            "release_year": 2020,
            "release_month": 6,
            "achievements": -1,
            "required_age": 0,
            "categories": [],
        },
        # All platforms false
        {
            "price": 9.99,
            "genres": ["Indie"],
            "platforms": {"windows": False, "mac": False, "linux": False},
            "release_year": 2020,
            "release_month": 6,
            "achievements": 0,
            "required_age": 0,
            "categories": [],
        },
    ],
)
def test_predict_invalid_requests_return_422(bad_payload: dict) -> None:
    response = client.post("/predict", json=bad_payload)
    assert response.status_code == 422


def test_leakage_assertion_blocks_excluded_columns() -> None:
    for col in EXCLUDED_COLUMNS:
        df = pd.DataFrame([{"price": 9.99, col: 123}])
        with pytest.raises(AssertionError, match="leakage"):
            assert_no_leakage(df)
