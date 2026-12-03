"""Single scikit-learn Pipeline construction and model hyperparameter search spaces.

All preprocessing (feature extraction, numeric imputation + scaling,
binary/categorical imputation + one-hot encoding, and custom multi-label
genre binarization) lives inside ONE sklearn Pipeline alongside the classifier
so cross-validation and FastAPI inference share identical transformations.
"""

from __future__ import annotations

from typing import Any, Dict

from sklearn.compose import ColumnTransformer, make_column_selector
from sklearn.ensemble import HistGradientBoostingClassifier, RandomForestClassifier
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler

from src.data import RANDOM_STATE
from src.features import (
    NUMERIC_FEATURES,
    GenresMultiLabelBinarizer,
    PreLaunchFeatureBuilder,
)


def build_preprocessor(genre_min_freq: float = 0.01) -> ColumnTransformer:
    """Build the ColumnTransformer for numeric, binary/categorical, and genre features."""
    numeric_transformer = Pipeline(
        steps=[
            ("imputer", SimpleImputer(strategy="median")),
            ("scaler", StandardScaler()),
        ]
    )

    binary_cat_transformer = Pipeline(
        steps=[
            ("imputer", SimpleImputer(strategy="most_frequent")),
            # handle_unknown='ignore' prevents crashes if a category/flag level wasn't seen in a fold
            ("encoder", OneHotEncoder(handle_unknown="ignore", sparse_output=False)),
        ]
    )

    genres_transformer = GenresMultiLabelBinarizer(min_freq=genre_min_freq)

    return ColumnTransformer(
        transformers=[
            ("num", numeric_transformer, NUMERIC_FEATURES),
            (
                "cat_bin",
                binary_cat_transformer,
                make_column_selector(pattern=r"^(?:is_free|english|platform_|cat_)"),
            ),
            ("genres", genres_transformer, ["genres"]),
        ],
        remainder="drop",
        sparse_threshold=0.0,
    )


def build_pipeline(
    classifier: Any,
    top_n_categories: int = 12,
    genre_min_freq: float = 0.01,
) -> Pipeline:
    """Assemble the end-to-end preprocessing + classifier Pipeline."""
    return Pipeline(
        steps=[
            ("feature_builder", PreLaunchFeatureBuilder(top_n_categories=top_n_categories)),
            ("preprocessor", build_preprocessor(genre_min_freq=genre_min_freq)),
            ("classifier", classifier),
        ]
    )


def get_model_search_specs(random_state: int = RANDOM_STATE) -> Dict[str, Dict[str, Any]]:
    """Define the three candidate classifiers and their CV hyperparameter spaces.

    Notes on class imbalance handling:
      - LogisticRegression & RandomForestClassifier use `class_weight='balanced'`
        so minority tiers (Medium ~18%, High ~14%) receive proportionally higher loss weights.
      - HistGradientBoostingClassifier is used instead of GradientBoostingClassifier +
        manual sample_weight routing because it natively supports `class_weight='balanced'`
        cleanly inside Pipeline + StratifiedKFold CV without global metadata routing,
        while providing fast histogram-based boosting and built-in L2 regularization.
    """
    return {
        "LogisticRegression": {
            "estimator": LogisticRegression(
                class_weight="balanced",
                solver="saga",
                max_iter=1500,
                tol=1e-3,
                random_state=random_state,
            ),
            "search_type": "grid",
            "param_space": {
                "classifier__C": [0.01, 0.05, 0.1, 0.5, 1.0, 5.0, 10.0],
                "classifier__l1_ratio": [0.0, 0.5, 1.0],
            },
            "n_iter": None,
        },
        "RandomForestClassifier": {
            "estimator": RandomForestClassifier(
                class_weight="balanced",
                random_state=random_state,
                n_jobs=1,
            ),
            "search_type": "random",
            "param_space": {
                # Keep n_estimators bounded so the serialized joblib stays compact for Vercel
                "classifier__n_estimators": [100, 150, 200, 250],
                "classifier__max_depth": [None, 8, 12, 16, 24],
                "classifier__min_samples_leaf": [1, 2, 4, 8],
                "classifier__max_features": ["sqrt", "log2", 0.3, 0.5],
            },
            "n_iter": 24,
        },
        "HistGradientBoostingClassifier": {
            "estimator": HistGradientBoostingClassifier(
                class_weight="balanced",
                random_state=random_state,
            ),
            "search_type": "random",
            "param_space": {
                "classifier__max_iter": [100, 150, 200, 300],
                "classifier__learning_rate": [0.02, 0.05, 0.1, 0.15],
                "classifier__max_depth": [3, 5, 7, None],
                "classifier__min_samples_leaf": [10, 20, 35, 50],
                "classifier__l2_regularization": [0.0, 0.1, 1.0, 5.0],
                "classifier__max_features": [0.6, 0.8, 1.0],
            },
            "n_iter": 24,
        },
    }
