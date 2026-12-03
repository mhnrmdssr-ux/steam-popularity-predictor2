"""Held-out test evaluation, confusion matrix plotting, and permutation importance."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from sklearn.base import clone
from sklearn.dummy import DummyClassifier
from sklearn.inspection import permutation_importance
from sklearn.metrics import (
    accuracy_score,
    classification_report,
    confusion_matrix,
    f1_score,
    precision_score,
    recall_score,
)
from sklearn.model_selection import train_test_split
from sklearn.pipeline import Pipeline

from src.data import CLASS_LABELS, RANDOM_STATE, REPORTS_DIR


def evaluate_on_test_set(
    best_pipeline: Pipeline,
    X_train: pd.DataFrame,
    y_train: pd.Series,
    X_test: pd.DataFrame,
    y_test: pd.Series,
    reports_dir: Path = REPORTS_DIR,
    save_outputs: bool = True,
) -> Dict[str, Any]:
    """Evaluate the final selected pipeline ONCE on the held-out test set.

    Also computes a most-frequent-class DummyClassifier baseline for context.
    """
    y_pred = best_pipeline.predict(X_test)

    # Dummy baseline (predicts the majority class 'Low')
    dummy = DummyClassifier(strategy="most_frequent")
    dummy.fit(X_train, y_train)
    dummy_pred = dummy.predict(X_test)
    dummy_metrics = {
        "accuracy": round(float(accuracy_score(y_test, dummy_pred)), 4),
        "macro_f1": round(float(f1_score(y_test, dummy_pred, average="macro", zero_division=0)), 4),
    }

    acc = float(accuracy_score(y_test, y_pred))
    macro_f1 = float(f1_score(y_test, y_pred, average="macro", zero_division=0))
    macro_prec = float(precision_score(y_test, y_pred, average="macro", zero_division=0))
    macro_rec = float(recall_score(y_test, y_pred, average="macro", zero_division=0))

    per_class_prec = precision_score(
        y_test, y_pred, labels=CLASS_LABELS, average=None, zero_division=0
    )
    per_class_rec = recall_score(
        y_test, y_pred, labels=CLASS_LABELS, average=None, zero_division=0
    )
    per_class_f1 = f1_score(
        y_test, y_pred, labels=CLASS_LABELS, average=None, zero_division=0
    )

    report_str = classification_report(
        y_test, y_pred, labels=CLASS_LABELS, digits=4, zero_division=0
    )
    cm = confusion_matrix(y_test, y_pred, labels=CLASS_LABELS)

    metrics_dict: Dict[str, Any] = {
        "accuracy": round(acc, 4),
        "macro_f1": round(macro_f1, 4),
        "macro_precision": round(macro_prec, 4),
        "macro_recall": round(macro_rec, 4),
        "per_class": {
            lbl: {
                "precision": round(float(p), 4),
                "recall": round(float(r), 4),
                "f1": round(float(f), 4),
            }
            for lbl, p, r, f in zip(CLASS_LABELS, per_class_prec, per_class_rec, per_class_f1)
        },
        "dummy_baseline": dummy_metrics,
    }

    print("\n" + "=" * 64)
    print("HELD-OUT TEST SET EVALUATION (RUN ONCE)")
    print("=" * 64)
    print(f"Dummy Baseline (most_frequent): Accuracy = {dummy_metrics['accuracy']:.4f}, Macro-F1 = {dummy_metrics['macro_f1']:.4f}")
    print(f"Best Model Test Accuracy      : {acc:.4f}")
    print(f"Best Model Test Macro-F1      : {macro_f1:.4f}")
    print(f"Best Model Macro Precision    : {macro_prec:.4f}")
    print(f"Best Model Macro Recall       : {macro_rec:.4f}")
    print("\nClassification Report:\n")
    print(report_str)

    if save_outputs:
        reports_dir.mkdir(parents=True, exist_ok=True)
        (reports_dir / "test_metrics.json").write_text(
            json.dumps(metrics_dict, indent=2), encoding="utf-8"
        )
        (reports_dir / "classification_report.txt").write_text(
            report_str, encoding="utf-8"
        )

        cm_df = pd.DataFrame(cm, index=CLASS_LABELS, columns=CLASS_LABELS)
        cm_df.index.name = "true_label"
        cm_df.to_csv(reports_dir / "confusion_matrix.csv")

        _save_confusion_matrix_plot(cm, CLASS_LABELS, reports_dir / "confusion_matrix.png")

    return metrics_dict


def _save_confusion_matrix_plot(
    cm: np.ndarray,
    labels: list[str],
    output_path: Path,
) -> None:
    """Render and save a clean confusion matrix PNG with raw counts and row %."""
    fig, ax = plt.subplots(figsize=(6.5, 5.2), dpi=150)
    im = ax.imshow(cm, interpolation="nearest", cmap="Blues")
    ax.figure.colorbar(im, ax=ax, fraction=0.046, pad=0.04)

    ax.set(
        xticks=np.arange(len(labels)),
        yticks=np.arange(len(labels)),
        xticklabels=labels,
        yticklabels=labels,
        ylabel="True Popularity Tier",
        xlabel="Predicted Popularity Tier",
        title="Held-Out Test Set Confusion Matrix",
    )

    row_sums = cm.sum(axis=1, keepdims=True)
    thresh = cm.max() / 2.0
    for i in range(cm.shape[0]):
        for j in range(cm.shape[1]):
            pct = (cm[i, j] / row_sums[i, 0] * 100.0) if row_sums[i, 0] > 0 else 0.0
            ax.text(
                j,
                i,
                f"{cm[i, j]}\n({pct:.1f}%)",
                ha="center",
                va="center",
                color="white" if cm[i, j] > thresh else "#0f172a",
                fontsize=10,
                fontweight="bold",
            )

    fig.tight_layout()
    fig.savefig(output_path, bbox_inches="tight")
    plt.close(fig)


def compute_and_plot_feature_importance(
    best_pipeline: Pipeline,
    X_train: pd.DataFrame,
    y_train: pd.Series,
    reports_dir: Path = REPORTS_DIR,
    random_state: int = RANDOM_STATE,
    top_k: int = 15,
    save_outputs: bool = True,
) -> pd.DataFrame:
    """Compute permutation importance on a validation split of X_train (never X_test).

    Clones the best pipeline, fits on 80% of X_train, transforms the 20% validation
    split through `feature_builder` + `preprocessor`, and runs permutation
    importance (scoring='f1_macro') on the transformed features so individual genres,
    categories, and numeric attributes are ranked transparently.
    """
    X_sub_tr, X_sub_val, y_sub_tr, y_sub_val = train_test_split(
        X_train,
        y_train,
        test_size=0.2,
        stratify=y_train,
        random_state=random_state,
    )

    val_pipe = clone(best_pipeline)
    val_pipe.fit(X_sub_tr, y_sub_tr)

    fb = val_pipe.named_steps["feature_builder"]
    prep = val_pipe.named_steps["preprocessor"]
    clf = val_pipe.named_steps["classifier"]

    X_val_built = fb.transform(X_sub_val)
    X_val_trans = prep.transform(X_val_built)
    feature_names = list(prep.get_feature_names_out())

    perm = permutation_importance(
        clf,
        X_val_trans,
        y_sub_val,
        scoring="f1_macro",
        n_repeats=15,
        random_state=random_state,
        n_jobs=1,
    )

    imp_df = (
        pd.DataFrame(
            {
                "feature": feature_names,
                "importance_mean": perm.importances_mean,
                "importance_std": perm.importances_std,
            }
        )
        .sort_values("importance_mean", ascending=False)
        .reset_index(drop=True)
    )

    print("\n[Explainability] Top 10 Permutation Importances (on validation split, macro-F1):")
    for _, row in imp_df.head(10).iterrows():
        print(f"  - {row['feature']:<35}: {row['importance_mean']:+.4f} +/- {row['importance_std']:.4f}")

    if save_outputs:
        reports_dir.mkdir(parents=True, exist_ok=True)
        imp_df.to_csv(reports_dir / "feature_importance.csv", index=False)

        top_df = imp_df.head(top_k).iloc[::-1]
        fig, ax = plt.subplots(figsize=(8, 5.5), dpi=150)
        ax.barh(
            top_df["feature"],
            top_df["importance_mean"],
            xerr=top_df["importance_std"],
            color="#2563eb",
            alpha=0.88,
            capsize=3,
        )
        ax.axvline(0.0, color="#64748b", linewidth=0.9, linestyle="--")
        ax.set_xlabel("Mean Decrease in Validation Macro-F1")
        ax.set_title(f"Top {top_k} Pre-Launch Features (Permutation Importance)")
        fig.tight_layout()
        fig.savefig(reports_dir / "feature_importance.png", bbox_inches="tight")
        plt.close(fig)

    return imp_df
