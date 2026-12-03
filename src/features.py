"""Pre-launch feature engineering, leakage assertions, and picklable sklearn transformers.

IMPORTANT:
  - Keep imports limited to stdlib + numpy/pandas/scikit-learn so the saved
    joblib pipeline can be unpickled inside the lightweight Vercel API
    without pulling in dev-only dependencies (sqlalchemy, matplotlib, etc.).
  - Every custom transformer is defined here (never in __main__) so joblib
    serialization/deserialization works across training and FastAPI serving.
"""

from __future__ import annotations

import re
from collections import Counter
from typing import Iterable, List, Optional

import numpy as np
import pandas as pd
from sklearn.base import BaseEstimator, TransformerMixin
from sklearn.preprocessing import MultiLabelBinarizer

# ── Leakage & column control ──────────────────────────────────────────────────
# Post-launch variables reflect outcomes observed AFTER release and therefore
# would leak the popularity target if included as model inputs.
POST_LAUNCH_LEAKAGE_COLUMNS = [
    "positive_ratings",
    "negative_ratings",
    "average_playtime",
    "median_playtime",
    "owners",
    "owners_min",
    "popularity_tier",
    # SteamSpy tags are largely community-generated post-launch.
    "steamspy_tags",
]

# High-cardinality identifiers / free-text names excluded to prevent ID
# memorisation and keep the pre-launch prediction API generalisable.
HIGH_CARDINALITY_COLUMNS = [
    "appid",
    "name",
    "developer",
    "publisher",
]

EXCLUDED_COLUMNS = POST_LAUNCH_LEAKAGE_COLUMNS + HIGH_CARDINALITY_COLUMNS

# Exact raw pre-launch columns allowed to enter the sklearn Pipeline.
RAW_PRELAUNCH_COLUMNS = [
    "release_date",
    "english",
    "platforms",
    "required_age",
    "categories",
    "genres",
    "achievements",
    "price",
]

NUMERIC_FEATURES = [
    "price",
    "release_year",
    "release_month",
    "achievements",
    "required_age",
    "number_of_genres",
    "number_of_categories",
]


def assert_no_leakage(df: pd.DataFrame) -> None:
    """Assert that none of the excluded post-launch or ID columns exist in df."""
    overlap = sorted(set(df.columns).intersection(EXCLUDED_COLUMNS))
    if overlap:
        raise AssertionError(
            f"Data leakage check failed! Excluded columns reached the pipeline: {overlap}"
        )


def select_prelaunch_columns(df: pd.DataFrame) -> pd.DataFrame:
    """Slice dataframe to strictly pre-launch input columns and verify no leakage."""
    missing = [col for col in RAW_PRELAUNCH_COLUMNS if col not in df.columns]
    if missing:
        raise ValueError(f"Missing required pre-launch columns: {missing}")
    X = df[RAW_PRELAUNCH_COLUMNS].copy()
    assert_no_leakage(X)
    return X


def split_semicolon_field(value: object) -> List[str]:
    """Parse a semicolon-delimited string into a clean list of non-empty tokens."""
    if value is None or (isinstance(value, float) and np.isnan(value)):
        return []
    if isinstance(value, (list, tuple, set)):
        return [str(v).strip() for v in value if str(v).strip()]
    text = str(value).strip()
    if not text or text.lower() == "nan":
        return []
    return [item.strip() for item in text.split(";") if item.strip()]


def _sanitize_feature_name(name: str) -> str:
    """Normalize category/genre names into safe column identifiers."""
    return re.sub(r"[^a-zA-Z0-9]+", "_", name.strip()).strip("_").lower()


class PreLaunchFeatureBuilder(BaseEstimator, TransformerMixin):
    """Build deterministic pre-launch tabular features inside the sklearn Pipeline.

    Learns the top-N most frequent Steam categories strictly on the training
    fold during `fit()` so category selection never leaks validation/test data.
    """

    def __init__(self, top_n_categories: int = 12) -> None:
        self.top_n_categories = top_n_categories

    def fit(self, X: pd.DataFrame, y: Optional[Iterable] = None) -> "PreLaunchFeatureBuilder":
        assert_no_leakage(X)
        counts: Counter[str] = Counter()
        for val in X["categories"]:
            # Count unique categories per game so duplicate tokens aren't double-counted.
            counts.update(set(split_semicolon_field(val)))

        # Sort by frequency desc, then name asc for deterministic tie-breaking.
        sorted_cats = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
        self.top_categories_: List[str] = [cat for cat, _ in sorted_cats[: self.top_n_categories]]
        self.category_col_map_: dict[str, str] = {
            cat: f"cat_{_sanitize_feature_name(cat)}" for cat in self.top_categories_
        }
        return self

    def transform(self, X: pd.DataFrame) -> pd.DataFrame:
        assert_no_leakage(X)
        df = X.copy()

        # Numeric pre-launch fields
        price = pd.to_numeric(df["price"], errors="coerce")
        achievements = pd.to_numeric(df["achievements"], errors="coerce")
        required_age = pd.to_numeric(df["required_age"], errors="coerce")
        english = pd.to_numeric(df["english"], errors="coerce")

        parsed_dates = pd.to_datetime(df["release_date"], errors="coerce")
        release_year = parsed_dates.dt.year.astype(float)
        release_month = parsed_dates.dt.month.astype(float)

        # Platform flags
        platforms_lower = df["platforms"].fillna("").astype(str).str.lower()
        platform_windows = platforms_lower.str.contains("windows", regex=False).astype(int)
        platform_mac = platforms_lower.str.contains("mac", regex=False).astype(int)
        platform_linux = platforms_lower.str.contains("linux", regex=False).astype(int)

        # Multi-label parsing for derived counts
        cat_lists = [split_semicolon_field(v) for v in df["categories"]]
        genre_lists = [split_semicolon_field(v) for v in df["genres"]]

        out = pd.DataFrame(
            {
                "price": price,
                "release_year": release_year,
                "release_month": release_month,
                "achievements": achievements,
                "required_age": required_age,
                "number_of_genres": [len(set(g)) for g in genre_lists],
                "number_of_categories": [len(set(c)) for c in cat_lists],
                "is_free": (price.fillna(-1) == 0).astype(int),
                "english": english,
                "platform_windows": platform_windows,
                "platform_mac": platform_mac,
                "platform_linux": platform_linux,
            },
            index=df.index,
        )

        # Top-N binary category flags learned during fit()
        cat_sets = [set(c) for c in cat_lists]
        for cat in self.top_categories_:
            col_name = self.category_col_map_[cat]
            out[col_name] = [1 if cat in s else 0 for s in cat_sets]

        # Keep raw genres column for GenresMultiLabelBinarizer inside ColumnTransformer
        out["genres"] = df["genres"].fillna("").astype(str)
        return out

    def get_feature_names_out(self, input_features=None) -> np.ndarray:
        cols = (
            NUMERIC_FEATURES
            + ["is_free", "english", "platform_windows", "platform_mac", "platform_linux"]
            + [self.category_col_map_[c] for c in self.top_categories_]
            + ["genres"]
        )
        return np.array(cols, dtype=object)


class GenresMultiLabelBinarizer(BaseEstimator, TransformerMixin):
    """Picklable sklearn transformer wrapping MultiLabelBinarizer for semicolon genres.

    Keeps genres appearing in at least `min_freq` fraction of training rows and
    gracefully ignores unseen genres at transform/inference time.
    """

    def __init__(self, min_freq: float = 0.01) -> None:
        self.min_freq = min_freq

    @staticmethod
    def _extract_genre_lists(X) -> List[List[str]]:
        if isinstance(X, pd.DataFrame):
            series = X.iloc[:, 0]
        elif isinstance(X, pd.Series):
            series = X
        else:
            arr = np.asarray(X)
            if arr.ndim == 2:
                series = pd.Series(arr[:, 0])
            else:
                series = pd.Series(arr)
        return [sorted(set(split_semicolon_field(v))) for v in series]

    def fit(self, X, y: Optional[Iterable] = None) -> "GenresMultiLabelBinarizer":
        genre_lists = self._extract_genre_lists(X)
        n_samples = len(genre_lists)
        min_count = max(1, int(np.ceil(self.min_freq * n_samples)))

        counts: Counter[str] = Counter()
        for genres in genre_lists:
            counts.update(genres)

        frequent_genres = sorted([g for g, c in counts.items() if c >= min_count])
        if not frequent_genres:
            # Fallback for tiny synthetic inputs: keep most common genre(s)
            frequent_genres = sorted(counts.keys())

        self.classes_: List[str] = frequent_genres
        self.known_genres_set_: set[str] = set(frequent_genres)
        self.mlb_ = MultiLabelBinarizer(classes=self.classes_)
        self.mlb_.fit([self.classes_])
        return self

    def transform(self, X) -> np.ndarray:
        genre_lists = self._extract_genre_lists(X)
        # Filter out unseen or rare genres so MultiLabelBinarizer ignores them cleanly
        filtered = [[g for g in gs if g in self.known_genres_set_] for gs in genre_lists]
        return self.mlb_.transform(filtered).astype(float)

    def get_feature_names_out(self, input_features=None) -> np.ndarray:
        return np.array([f"genre_{g}" for g in self.classes_], dtype=object)
