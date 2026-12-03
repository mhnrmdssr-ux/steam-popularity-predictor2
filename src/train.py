"""End-to-end training script for Steam Game Popularity Predictor.

Steps:
  1. Load steam.csv -> SQLite (data/steam.db) -> read back via pandas -> sample
  2. Compute and save target tier distribution
  3. Select strictly pre-launch features (with explicit leakage assertion)
  4. Stratified 80/20 train/test split (test set locked away until final eval)
  5. 5-fold StratifiedKFold CV search optimizing macro-F1 for LR, RF, HistGB
  6. Select best model strictly by CV macro-F1
  7. Evaluate ONCE on held-out test set + save plots, joblib pipeline, metadata.json
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

import joblib
import pandas as pd
import sklearn
from sklearn.model_selection import (
    GridSearchCV,
    RandomizedSearchCV,
    StratifiedKFold,
    train_test_split,
)

from src.data import (
    CLASS_LABELS,
    MODELS_DIR,
    RANDOM_STATE,
    REPORTS_DIR,
    SAMPLE_SIZE,
    TIER_CUTOFFS,
    compute_and_save_class_distribution,
    load_from_sqlite,
)
from src.evaluate import compute_and_plot_feature_importance, evaluate_on_test_set
from src.features import select_prelaunch_columns
from src.pipeline import build_pipeline, get_model_search_specs


def run_training(
    sample_size: Optional[int] = SAMPLE_SIZE,
    save_artifacts: bool = True,
    n_jobs: int = 1,
    comparison_out: Optional[Path] = None,
    max_candidates: Optional[int] = None,
) -> Dict[str, Any]:
    """Execute the full training, CV model selection, and single held-out evaluation."""
    # 1. SQLite ETL load + sampling
    df = load_from_sqlite(sample_size=sample_size, random_state=RANDOM_STATE, rebuild_db=True)

    # 2. Target distribution
    y = df["popularity_tier"].copy()
    compute_and_save_class_distribution(y, output_dir=REPORTS_DIR, save=save_artifacts)

    # 3. Leakage-safe feature selection
    X = select_prelaunch_columns(df)

    # 4. Stratified 80/20 split FIRST — test set is NEVER touched during tuning
    X_train, X_test, y_train, y_test = train_test_split(
        X,
        y,
        test_size=0.20,
        stratify=y,
        random_state=RANDOM_STATE,
    )
    print(f"\n[Split] Train: {len(X_train):,} rows | Held-out Test: {len(X_test):,} rows (80/20 stratified)")

    # 5. Stratified 5-fold CV hyperparameter search optimizing macro-F1
    cv = StratifiedKFold(n_splits=5, shuffle=True, random_state=RANDOM_STATE)
    model_specs = get_model_search_specs(random_state=RANDOM_STATE)

    cv_summary_rows: List[Dict[str, Any]] = []
    cv_detail_frames: List[pd.DataFrame] = []
    search_objects: Dict[str, Any] = {}

    print("\n[CV] Running 5-fold StratifiedKFold search optimizing scoring='f1_macro'...", flush=True)
    for model_name, spec in model_specs.items():
        pipe = build_pipeline(spec["estimator"])
        t0 = time.perf_counter()

        if spec["search_type"] == "grid":
            param_grid = spec["param_space"]
            if max_candidates is not None and "classifier__C" in param_grid:
                param_grid = {
                    "classifier__C": [0.1, 0.5, 1.0, 5.0],
                    "classifier__l1_ratio": [0.0],
                }
            search = GridSearchCV(
                estimator=pipe,
                param_grid=param_grid,
                scoring="f1_macro",
                cv=cv,
                n_jobs=n_jobs,
                refit=True,
                return_train_score=False,
            )
        else:
            n_iter = min(spec["n_iter"], max_candidates) if max_candidates else spec["n_iter"]
            search = RandomizedSearchCV(
                estimator=pipe,
                param_distributions=spec["param_space"],
                n_iter=n_iter,
                scoring="f1_macro",
                cv=cv,
                n_jobs=n_jobs,
                random_state=RANDOM_STATE,
                refit=True,
                return_train_score=False,
            )

        search.fit(X_train, y_train)
        elapsed = time.perf_counter() - t0
        best_idx = search.best_index_
        mean_score = float(search.cv_results_["mean_test_score"][best_idx])
        std_score = float(search.cv_results_["std_test_score"][best_idx])

        print(
            f"  - {model_name:<30} | CV Macro-F1: {mean_score:.4f} +/- {std_score:.4f} "
            f"({elapsed:.1f}s)",
            flush=True,
        )

        detail_df = pd.DataFrame(search.cv_results_)[
            ["rank_test_score", "mean_test_score", "std_test_score", "mean_fit_time", "params"]
        ].copy()
        detail_df.insert(0, "model", model_name)
        detail_df["params"] = detail_df["params"].apply(json.dumps)
        cv_detail_frames.append(detail_df)

        cv_summary_rows.append(
            {
                "model": model_name,
                "cv_macro_f1_mean": round(mean_score, 4),
                "cv_macro_f1_std": round(std_score, 4),
                "cv_macro_f1_formatted": f"{mean_score:.4f} +/- {std_score:.4f}",
                "search_time_sec": round(elapsed, 2),
                "best_params": json.dumps(search.best_params_),
            }
        )
        search_objects[model_name] = search

    cv_df = pd.DataFrame(cv_summary_rows).sort_values(
        "cv_macro_f1_mean", ascending=False
    ).reset_index(drop=True)

    # 6. Select best model strictly by CV macro-F1 (never by test score)
    best_model_name = str(cv_df.iloc[0]["model"])
    best_search = search_objects[best_model_name]
    best_pipeline = best_search.best_estimator_

    print(
        f"\n[Selection] Best model by 5-fold CV Macro-F1: {best_model_name} "
        f"({cv_df.iloc[0]['cv_macro_f1_formatted']})",
        flush=True,
    )
    print(f"[Selection] Best hyperparameters: {best_search.best_params_}", flush=True)

    if save_artifacts:
        REPORTS_DIR.mkdir(parents=True, exist_ok=True)
        cv_df.to_csv(REPORTS_DIR / "cv_results.csv", index=False)
        pd.concat(cv_detail_frames, ignore_index=True).to_csv(
            REPORTS_DIR / "cv_tuning_details.csv", index=False
        )

    # 7. Final held-out test evaluation (ONCE) + permutation importance on train-val split
    test_metrics = evaluate_on_test_set(
        best_pipeline=best_pipeline,
        X_train=X_train,
        y_train=y_train,
        X_test=X_test,
        y_test=y_test,
        reports_dir=REPORTS_DIR,
        save_outputs=save_artifacts,
    )

    imp_df = compute_and_plot_feature_importance(
        best_pipeline=best_pipeline,
        X_train=X_train,
        y_train=y_train,
        reports_dir=REPORTS_DIR,
        random_state=RANDOM_STATE,
        save_outputs=save_artifacts,
    )

    # 8. Save final pipeline + metadata.json
    if save_artifacts:
        MODELS_DIR.mkdir(parents=True, exist_ok=True)
        model_path = MODELS_DIR / "steam_pipeline.joblib"
        joblib.dump(best_pipeline, model_path, compress=3)
        model_size_mb = model_path.stat().st_size / (1024 * 1024)

        fb = best_pipeline.named_steps["feature_builder"]
        prep = best_pipeline.named_steps["preprocessor"]
        genres_transformer = prep.named_transformers_["genres"]
        transformed_feature_names = [str(f) for f in prep.get_feature_names_out()]

        metadata = {
            "project": "steam-popularity-predictor2",
            "best_model": best_model_name,
            "best_params": best_search.best_params_,
            "sample_size": len(df),
            "random_state": RANDOM_STATE,
            "class_labels": CLASS_LABELS,
            "tier_cutoffs": TIER_CUTOFFS,
            "categories": list(fb.top_categories_),
            "genres": list(genres_transformer.classes_),
            "feature_names": transformed_feature_names,
            "sklearn_version": sklearn.__version__,
            "model_size_mb": round(model_size_mb, 3),
            "cv_results": cv_df.drop(columns=["best_params"]).to_dict(orient="records"),
            "test_metrics": test_metrics,
        }
        (MODELS_DIR / "metadata.json").write_text(
            json.dumps(metadata, indent=2), encoding="utf-8"
        )
        print(f"\n[Artifacts] Saved pipeline ({model_size_mb:.3f} MB) -> {model_path}")
        print(f"[Artifacts] Saved metadata -> {MODELS_DIR / 'metadata.json'}")

    if comparison_out is not None:
        comparison_out.parent.mkdir(parents=True, exist_ok=True)
        comparison_payload = {
            "sample_size": len(df),
            "best_model": best_model_name,
            "best_params": best_search.best_params_,
            "cv_results": cv_df.drop(columns=["best_params"]).to_dict(orient="records"),
            "test_metrics": test_metrics,
        }
        comparison_out.write_text(json.dumps(comparison_payload, indent=2), encoding="utf-8")
        print(f"\n[Comparison] Saved comparison summary -> {comparison_out}", flush=True)

    return {
        "sample_size": len(df),
        "best_model": best_model_name,
        "cv_results": cv_df,
        "test_metrics": test_metrics,
        "top_features": imp_df.head(10).to_dict(orient="records"),
    }


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Train Steam Popularity Predictor Pipeline.")
    parser.add_argument(
        "--sample-size",
        type=str,
        default=str(SAMPLE_SIZE) if SAMPLE_SIZE is not None else "None",
        help="Number of rows to sample from SQLite, or 'None' for full dataset (27,075 rows).",
    )
    parser.add_argument(
        "--no-save",
        action="store_true",
        help="Run training/evaluation without overwriting models/ and primary reports/.",
    )
    parser.add_argument(
        "--n-jobs",
        type=int,
        default=1,
        help="Number of parallel workers for CV search.",
    )
    parser.add_argument(
        "--comparison-out",
        type=str,
        default=None,
        help="Optional JSON path to save comparison metrics.",
    )
    parser.add_argument(
        "--max-candidates",
        type=int,
        default=None,
        help="Optional cap on CV search candidates per model (useful for fast full-dataset benchmarking).",
    )
    return parser.parse_args()


if __name__ == "__main__":
    args = _parse_args()
    parsed_sample = None if args.sample_size.lower() == "none" else int(args.sample_size)
    comp_path = Path(args.comparison_out) if args.comparison_out else None
    run_training(
        sample_size=parsed_sample,
        save_artifacts=not args.no_save,
        n_jobs=args.n_jobs,
        comparison_out=comp_path,
        max_candidates=args.max_candidates,
    )
