"""Data loading, SQLite ETL persistence, and target creation.

Mirrors Project 1's SQLAlchemy storage pattern:
  1. Read raw CSV (data/steam.csv)
  2. Persist records into SQLite (data/steam.db) via SQLAlchemy
  3. Read training records back from SQLite with pandas
  4. Parse SteamSpy `owners` range into 3 popularity tiers (Low / Medium / High)
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Optional

import pandas as pd
from sqlalchemy import Column, Float, Integer, String, Text, create_engine
from sqlalchemy.orm import DeclarativeBase

# ── Project-wide constants ────────────────────────────────────────────────────
ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
CSV_PATH = DATA_DIR / "steam.csv"
DB_PATH = DATA_DIR / "steam.db"
REPORTS_DIR = ROOT_DIR / "reports"
MODELS_DIR = ROOT_DIR / "models"

TABLE_NAME = "steam_games"
RANDOM_STATE = 42

# Use 2,000 sampled games to match the submitted project proposal (1,500-2,000).
# Set SAMPLE_SIZE = None to train on all 27,075 rows.
SAMPLE_SIZE: Optional[int] = 2000

CLASS_LABELS = ["Low", "Medium", "High"]

TIER_CUTOFFS = {
    "Low": "0 to 20,000 owners (owners_min < 20,000)",
    "Medium": "20,000 to 100,000 owners (20,000 <= owners_min < 100,000)",
    "High": "100,000+ owners (owners_min >= 100,000)",
}


class Base(DeclarativeBase):
    """SQLAlchemy declarative base for Steam dataset tables."""


class SteamGameRecord(Base):
    """SQLAlchemy ORM schema for the ``steam_games`` SQLite table."""

    __tablename__ = TABLE_NAME

    appid = Column(Integer, primary_key=True)
    name = Column(Text, nullable=False)
    release_date = Column(String(32), nullable=False)
    english = Column(Integer, nullable=False)
    developer = Column(Text, nullable=True)
    publisher = Column(Text, nullable=True)
    platforms = Column(Text, nullable=False)
    required_age = Column(Integer, nullable=False)
    categories = Column(Text, nullable=True)
    genres = Column(Text, nullable=True)
    steamspy_tags = Column(Text, nullable=True)
    achievements = Column(Integer, nullable=False)
    positive_ratings = Column(Integer, nullable=False)
    negative_ratings = Column(Integer, nullable=False)
    average_playtime = Column(Integer, nullable=False)
    median_playtime = Column(Integer, nullable=False)
    owners = Column(String(64), nullable=False)
    price = Column(Float, nullable=False)
    owners_min = Column(Integer, nullable=False)
    popularity_tier = Column(String(16), nullable=False)


def parse_owners_lower_bound(owners_str: str) -> int:
    """Parse a SteamSpy owners range string (e.g. '20000-50000') to its lower bound."""
    if pd.isna(owners_str):
        raise ValueError("Missing owners value cannot be parsed.")
    lower = str(owners_str).split("-")[0].strip().replace(",", "")
    return int(lower)


def assign_popularity_tier(owners_min: int) -> str:
    """Map lower-bound owner count to Low / Medium / High popularity tiers."""
    if owners_min < 20_000:
        return "Low"
    if owners_min < 100_000:
        return "Medium"
    return "High"


def build_sqlite_database(
    csv_path: Path = CSV_PATH,
    db_path: Path = DB_PATH,
) -> int:
    """Load steam.csv and write all rows into SQLite via SQLAlchemy.

    Returns the number of rows written.
    """
    if not csv_path.exists():
        raise FileNotFoundError(f"Dataset CSV not found at {csv_path}")

    df = pd.read_csv(csv_path)
    df["owners_min"] = df["owners"].apply(parse_owners_lower_bound)
    df["popularity_tier"] = df["owners_min"].apply(assign_popularity_tier)

    db_path.parent.mkdir(parents=True, exist_ok=True)
    engine = create_engine(f"sqlite:///{db_path}", echo=False)

    # Recreate table cleanly so repeated runs are idempotent
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    df.to_sql(TABLE_NAME, con=engine, if_exists="append", index=False)
    engine.dispose()
    return len(df)


def load_from_sqlite(
    db_path: Path = DB_PATH,
    sample_size: Optional[int] = SAMPLE_SIZE,
    random_state: int = RANDOM_STATE,
    rebuild_db: bool = True,
    csv_path: Path = CSV_PATH,
) -> pd.DataFrame:
    """Ensure SQLite DB exists, read training data back with pandas, and optionally sample."""
    if rebuild_db or not db_path.exists():
        n_written = build_sqlite_database(csv_path=csv_path, db_path=db_path)
        print(f"[Data] Wrote {n_written:,} rows from {csv_path.name} -> {db_path}")

    engine = create_engine(f"sqlite:///{db_path}", echo=False)
    df = pd.read_sql_table(TABLE_NAME, con=engine)
    engine.dispose()
    print(f"[Data] Read {len(df):,} rows back from SQLite ({db_path.name}:{TABLE_NAME})")

    if sample_size is not None and sample_size < len(df):
        df = df.sample(n=sample_size, random_state=random_state).reset_index(drop=True)
        print(f"[Data] Sampled {len(df):,} rows (SAMPLE_SIZE={sample_size}, random_state={random_state})")
    else:
        print(f"[Data] Using full dataset ({len(df):,} rows, SAMPLE_SIZE={sample_size})")

    return df


def compute_and_save_class_distribution(
    y: pd.Series,
    output_dir: Path = REPORTS_DIR,
    save: bool = True,
) -> pd.DataFrame:
    """Compute, print, and optionally save class counts and percentages."""
    counts = y.value_counts().reindex(CLASS_LABELS, fill_value=0)
    pcts = (counts / len(y) * 100.0).round(2)
    dist_df = pd.DataFrame(
        {
            "tier": CLASS_LABELS,
            "count": counts.values,
            "percentage": pcts.values,
            "cutoff": [TIER_CUTOFFS[t] for t in CLASS_LABELS],
        }
    )

    print("\n[Target] Popularity Tier Distribution:")
    for _, row in dist_df.iterrows():
        print(f"  - {row['tier']:<6}: {int(row['count']):>5} ({row['percentage']:>5.2f}%)  [{row['cutoff']}]")

    if save:
        output_dir.mkdir(parents=True, exist_ok=True)
        dist_df.to_csv(output_dir / "class_distribution.csv", index=False)
        (output_dir / "class_distribution.json").write_text(
            json.dumps(dist_df.to_dict(orient="records"), indent=2),
            encoding="utf-8",
        )
    return dist_df
