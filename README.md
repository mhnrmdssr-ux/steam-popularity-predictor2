# steam-popularity-predictor2

**Programming for AI (BS AI, UET Lahore) — Project 2**  
An end-to-end `scikit-learn` machine learning pipeline with stratified 5-fold cross-validated hyperparameter search, single-pass held-out test evaluation, and a FastAPI inference service + responsive web UI configured for Vercel deployment (no Docker).

- **GitHub Repository:** https://github.com/mhnrmdssr-ux/steam-popularity-predictor2
- **Live Vercel App:** https://steam-popularity-predictor2.vercel.app

---

## 1. Problem Statement

Given **only pre-launch metadata** available on a Steam store page (launch price, release year/month, supported platforms, Steam store categories, genres, planned achievements, age rating, and English support), predict a game's SteamSpy ownership tier:

| Popularity Tier | SteamSpy Owners Range | Lower-Bound Rule (`owners_min`) | Sampled Count (`N=2,000`) | Full Dataset (`N=27,075`) |
| --- | --- | --- | --- | --- |
| **Low** | `0 – 20,000` | `owners_min < 20,000` | 1,339 (66.95%) | 18,596 (68.68%) |
| **Medium** | `20,000 – 100,000` | `20,000 <= owners_min < 100,000` | 376 (18.80%) | 4,754 (17.56%) |
| **High** | `100,000+` | `owners_min >= 100,000` | 285 (14.25%) | 3,725 (13.76%) |

Because ~67–69% of games fall into the `Low` tier, accuracy alone is misleading (a dummy majority-class classifier scores 67.00% accuracy on the test set). Therefore, all models use `class_weight="balanced"` and hyperparameter search optimizes **Macro-F1** (`scoring="f1_macro"`).

---

## 2. Data Loading & Leakage Control

### SQLite ETL (`src/data.py`)
Mirrors Project 1's relational storage pattern:
1. Reads `data/steam.csv` (27,075 games, 18 columns).
2. Parses `owners` range strings into `owners_min` and assigns `popularity_tier`.
3. Persists all records into `data/steam.db` (`steam_games` table) using **SQLAlchemy**.
4. Reads the dataset back from SQLite using `pandas.read_sql_table`.
5. Applies `SAMPLE_SIZE = 2000` (`random_state=42`) by default to match the submitted project proposal (1,500–2,000 games). Setting `SAMPLE_SIZE = None` (or `--sample-size None`) uses all 27,075 rows.

### Strict Pre-Launch Leakage Control (`src/features.py`)
The following columns are **explicitly excluded** and enforced at runtime by `assert_no_leakage(df)`:

- **Post-launch engagement outcomes (direct target leakage):** `positive_ratings`, `negative_ratings`, `average_playtime`, `median_playtime`
- **Target & target source:** `owners`, `owners_min`, `popularity_tier`
- **Post-launch community metadata:** `steamspy_tags` (partly user-generated after release)
- **Identifiers & high-cardinality strings:** `appid`, `name`, `developer`, `publisher`

Only the 8 raw pre-launch columns (`release_date`, `english`, `platforms`, `required_age`, `categories`, `genres`, `achievements`, `price`) are allowed into the `scikit-learn` Pipeline.

---

## 3. Single `scikit-learn` Pipeline Architecture

All feature extraction, preprocessing, and classification live in **one** picklable `sklearn.pipeline.Pipeline` (`src/pipeline.py`), with custom transformers defined in `src/features.py` (never `__main__`):

```text
Raw Pre-Launch DataFrame (8 columns, verified by assert_no_leakage)
   │
   ▼
[1] PreLaunchFeatureBuilder (learns top-12 Steam categories on training fold only)
   ├── Numeric: price, release_year, release_month, achievements, required_age,
   │            number_of_genres, number_of_categories
   ├── Binary:  is_free (price == 0), english, platform_windows, platform_mac,
   │            platform_linux, + 12 binary category flags (cat_*)
   └── Multi-label text: genres
   │
   ▼
[2] ColumnTransformer (remainder='drop')
   ├── "num"     ──▶ SimpleImputer(median) ──▶ StandardScaler()
   ├── "cat_bin" ──▶ SimpleImputer(most_frequent) ──▶ OneHotEncoder(handle_unknown='ignore')
   └── "genres"  ──▶ GenresMultiLabelBinarizer(min_freq=0.01)  [wraps MultiLabelBinarizer, ignores unseen genres]
   │
   ▼
[3] Classifier (class_weight='balanced', random_state=42)
      ├── LogisticRegression (GridSearchCV)
      ├── RandomForestClassifier (RandomizedSearchCV, n_iter=24)
      └── HistGradientBoostingClassifier (RandomizedSearchCV, n_iter=24)
```

> **Note on Gradient Boosting choice:** `HistGradientBoostingClassifier` was chosen over `GradientBoostingClassifier` + manual `compute_sample_weight` because it natively supports `class_weight="balanced"` cleanly inside `Pipeline` + `StratifiedKFold` CV without requiring global `enable_metadata_routing`, while offering faster histogram binning and L2 regularization.

---

## 4. Results (`SAMPLE_SIZE = 2000`, Primary Model)

Dataset split **first** using an 80/20 stratified split (`1,600` train / `400` held-out test, `random_state=42`). Hyperparameter tuning ran strictly on the 1,600 training rows via 5-fold `StratifiedKFold(shuffle=True, random_state=42)`.

### 5-Fold Cross-Validation Comparison (`scoring='f1_macro'`)

| Model | Search Strategy | CV Macro-F1 (Mean ± Std) | Search Time | Selected? |
| --- | --- | --- | --- | --- |
| **HistGradientBoostingClassifier** | RandomizedSearchCV (24 iters) | **0.6148 ± 0.0103** | 184.65s | **Yes (Best CV)** |
| LogisticRegression | GridSearchCV (21 configs) | 0.6028 ± 0.0362 | 65.09s | No |
| RandomForestClassifier | RandomizedSearchCV (24 iters) | 0.6015 ± 0.0386 | 115.36s | No |

Best hyperparameters (`HistGradientBoostingClassifier`):  
`min_samples_leaf=20`, `max_iter=150`, `max_features=0.8`, `max_depth=None`, `learning_rate=0.1`, `l2_regularization=5.0`.

### Held-Out Test Set Evaluation (400 Games, Evaluated Once)

| Model | Accuracy | Macro-F1 | Macro Precision | Macro Recall |
| --- | --- | --- | --- | --- |
| Dummy Baseline (`most_frequent`) | 0.6700 | 0.2675 | — | — |
| **HistGradientBoostingClassifier** | **0.7225** | **0.5809** | **0.5830** | **0.5874** |

Per-class test breakdown:
- **Low** (`support=268`): Precision `0.8972`, Recall `0.8470`, F1 `0.8714`
- **Medium** (`support=75`): Precision `0.4141`, Recall `0.5467`, F1 `0.4713`
- **High** (`support=57`): Precision `0.4375`, Recall `0.3684`, F1 `0.4000`

### Confusion Matrix & Feature Importance

| Confusion Matrix (Held-Out Test) | Validation Permutation Importance (Top 15) |
| --- | --- |
| ![Confusion Matrix](reports/confusion_matrix.png) | ![Feature Importance](reports/feature_importance.png) |

Top permutation importance drivers (computed on a validation split of `X_train`, never touching `X_test`):
1. `num__release_year` (`+0.1568 ± 0.0158`)
2. `num__achievements` (`+0.0442 ± 0.0171`)
3. `num__price` (`+0.0273 ± 0.0148`)
4. `genres__genre_Free to Play` (`+0.0191 ± 0.0056`)
5. `num__number_of_categories` (`+0.0169 ± 0.0109`)

---

## 5. Full-Dataset Comparison (`SAMPLE_SIZE = None`, All 27,075 Rows)

To measure how performance scales beyond the 2,000-game sample, we ran the same 80/20 stratified split (`21,660` train / `5,415` test) and 5-fold CV (`--sample-size None --no-save --max-candidates 6`):

| Setting | Best CV Model | CV Macro-F1 | Test Accuracy | Test Macro-F1 | High-Tier F1 |
| --- | --- | --- | --- | --- | --- |
| `SAMPLE_SIZE = 2000` (Default) | `HistGradientBoostingClassifier` | `0.6148 ± 0.0103` | `0.7225` | `0.5809` | `0.4000` |
| `SAMPLE_SIZE = None` (27,075 rows) | `RandomForestClassifier` | `0.6368 ± 0.0041` | `0.7365` | `0.6458` | `0.6103` |

Full-dataset 5-fold CV scores: `RandomForestClassifier` `0.6368 ± 0.0041`, `HistGradientBoostingClassifier` `0.6321 ± 0.0021`, `LogisticRegression` `0.5972 ± 0.0051`.  
**Key takeaway:** Training on all 27,075 games tightens CV variance (`±0.0041` vs `±0.0103`) and substantially boosts minority `High`-tier F1 (`0.4000` → `0.6103`) and overall test Macro-F1 (`0.5809` → `0.6458`), because the model sees ~13.5x more `Medium` and `High` examples.

---

## 6. Limitations

1. **Pre-Launch Information Ceiling:** Without post-launch signals (reviews, playtime, marketing spend, wishlist velocity, streamer coverage, publisher reputation), games with identical store metadata can achieve vastly different sales.
2. **Temporal Proxy (`release_year`):** Older Steam releases have had more years to accumulate owners and faced less store catalog competition than post-2017 Indie titles, making `release_year` the strongest feature.
3. **Class Imbalance:** `Medium` (18.8%) and `High` (14.3%) classes remain harder to separate cleanly than `Low` (67.0%), leading to moderate precision/recall in the middle and upper tiers.

---

## 7. Running Locally & Testing

```bash
# 1. Create and activate virtual environment
python -m venv .venv
# Windows PowerShell:
.\.venv\Scripts\Activate.ps1
# Linux/macOS:
# source .venv/bin/activate

# 2. Install full development dependencies
pip install -r requirements-dev.txt

# 3. Run ETL (CSV -> SQLite -> pandas) + 5-fold CV + held-out evaluation
python -m src.train

# Optional: compare on full 27,075-row dataset without overwriting saved artifacts
python -m src.train --sample-size None --no-save

# 4. Run FastAPI server locally (serves web UI at http://127.0.0.1:8000/)
uvicorn api.index:app --reload

# 5. Run pytest API & leakage tests
pytest -v
```

### API Endpoints
- `GET /` — Interactive gaming-analytics dashboard (`public/index.html`, `public/style.css`, `public/script.js`)
- `GET /health` — Service and model status
- `GET /meta` — Allowed genres, top categories, tier cut-offs, and test summary
- `GET /metrics` — Read-only CV results, held-out test metrics, and confusion matrix data
- `POST /predict` — Accepts pre-launch JSON payload and returns `{"predicted_tier": "...", "probabilities": {"Low": ..., "Medium": ..., "High": ...}}`

---

## 8. Frontend Dashboard

Built with **plain HTML, CSS, and vanilla JavaScript** (zero frameworks, zero build step, zero external fonts/CDNs) so it runs offline and deploys cleanly on Vercel:

- `public/index.html` — Semantic layout with sticky header, light/dark theme toggle, `Predict` / `How it works` / `Model performance` tabs, grouped input cards, and sticky live results panel.
- `public/style.css` — CSS custom properties for Light and Dark gaming-analytics themes, accessible focus rings, `prefers-reduced-motion` support, responsive layout down to `360px`, and pure CSS confusion matrix heatmap.
- `public/script.js` — Modular vanilla JS state & API client with `localStorage` theme persistence, 400ms debounced `/predict` + `AbortController` cancellation, synced price/achievements sliders, searchable genre/category chips, 3 presets + Reset, SVG semicircle confidence gauge, animated probability bars, What-If probability deltas, and clickable last-5 session history.

---

## 9. Project-2 Checklist

| Requirement | Implementation |
| --- | --- |
| SQLite storage via SQLAlchemy (`data/steam.db`) + read via pandas | `src/data.py` (`build_sqlite_database`, `load_from_sqlite`) |
| `SAMPLE_SIZE = 2000` (`random_state=42`) & easy `SAMPLE_SIZE = None` toggle | `src/data.py` (`SAMPLE_SIZE`), `src/train.py` (`--sample-size`) |
| 3 ownership tiers (`Low` / `Medium` / `High`) & saved distribution | `src/data.py` (`assign_popularity_tier`, `reports/class_distribution.csv`) |
| Strict pre-launch features + explicit leakage assertion | `src/features.py` (`EXCLUDED_COLUMNS`, `assert_no_leakage`) |
| Single `Pipeline` with `ColumnTransformer` (impute, scale, OHE, custom `MultiLabelBinarizer`) | `src/pipeline.py`, `src/features.py` (`PreLaunchFeatureBuilder`, `GenresMultiLabelBinarizer`) |
| 3 models (LR, RF, HistGB) with `class_weight='balanced'` | `src/pipeline.py` (`get_model_search_specs`) |
| 80/20 stratified split first; 5-fold `StratifiedKFold` CV optimizing `f1_macro` | `src/train.py` (`train_test_split`, `GridSearchCV`/`RandomizedSearchCV`) |
| Select best by CV only; evaluate ONCE on held-out test + Dummy baseline | `src/train.py`, `src/evaluate.py` (`reports/test_metrics.json`, `reports/confusion_matrix.png`) |
| Permutation importance on validation data (not test set) | `src/evaluate.py` (`reports/feature_importance.png`) |
| Saved `.joblib` pipeline (0.575 MB) + `metadata.json` | `models/steam_pipeline.joblib`, `models/metadata.json` |
| FastAPI `/predict` + `/meta` + `/metrics` + `/health` + responsive HTML/CSS/JS UI (Vercel, no Docker) | `api/index.py`, `public/`, `vercel.json`, `requirements.txt` |
| `pytest` tests (valid, invalid 422, unseen genre, `/metrics`, static assets, leakage check) | `tests/test_api.py` (11/11 passing) |
