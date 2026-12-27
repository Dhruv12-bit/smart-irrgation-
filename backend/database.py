"""
SQLite Database helper & 7-day sample history seeder for 4 crops.
"""
import json
import os
import sqlite3
from contextlib import closing
from datetime import datetime, timedelta
from pathlib import Path
from typing import Dict, List, Any

BASE_DIR = Path(__file__).resolve().parent
# Vercel serverless filesystem is read-only outside /tmp
_USE_TMP_DB = bool(os.environ.get("VERCEL")) or not os.access(BASE_DIR, os.W_OK)
DB_PATH = (Path("/tmp") if _USE_TMP_DB else BASE_DIR) / "smart_irrigation.db"
SCHEMA_PATH = BASE_DIR / "schema.sql"
CROPS_JSON_PATH = BASE_DIR / "crops_data.json"


def get_connection() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def load_crops_json() -> List[Dict[str, Any]]:
    data = json.loads(CROPS_JSON_PATH.read_text(encoding="utf-8"))
    return data["crops"]


def init_db() -> None:
    with closing(get_connection()) as conn:
        with conn:
            conn.executescript(SCHEMA_PATH.read_text(encoding="utf-8"))
            crops = load_crops_json()
            for c in crops:
                conn.execute(
                    """
                    INSERT OR REPLACE INTO crops (
                        id, zone_id, name_en, name_mr, name_hi, season, duration_days,
                        optimal_min_pct, optimal_max_pct, critical_low_pct,
                        kc_initial, kc_mid, kc_late, area_m2
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        c["id"],
                        c["zone_id"],
                        c["name"]["en"],
                        c["name"]["mr"],
                        c["name"]["hi"],
                        c["season"],
                        c["duration_days"],
                        c["moisture_thresholds"]["optimal_min_pct"],
                        c["moisture_thresholds"]["optimal_max_pct"],
                        c["moisture_thresholds"]["critical_low_pct"],
                        c["fao56_kc"]["initial"],
                        c["fao56_kc"]["mid_season"],
                        c["fao56_kc"]["late_season"],
                        c["default_zone_area_m2"],
                    ),
                )

            count = conn.execute("SELECT COUNT(*) FROM sensor_readings").fetchone()[0]
            if count == 0:
                _seed_7_day_records(conn, crops)


def _seed_7_day_records(conn: sqlite3.Connection, crops: List[Dict[str, Any]]) -> None:
    """Seeds realistic 7-day rolling records for water flow, weather, humidity, and soil moisture."""
    weather_pattern = [
        ("Sunny", 5, 31.5, 48),
        ("Partly Cloudy", 20, 29.0, 56),
        ("Clear", 10, 30.2, 52),
        ("Light Rain", 75, 25.4, 78),
        ("Cloudy", 40, 27.1, 66),
        ("Sunny", 5, 31.0, 49),
        ("Clear", 15, 28.8, 55),
    ]
    # Moisture curves tailored to each crop's optimal zone
    moisture_curves = {
        "tomato": [58, 66, 62, 74, 70, 56, 54],
        "onion":  [63, 71, 67, 78, 73, 62, 59],
        "cotton": [48, 58, 55, 68, 64, 51, 46],
        "wheat":  [54, 63, 60, 72, 67, 56, 52],
    }
    flow_curves = {
        "tomato": [36.0, 18.5, 24.0, 0.0, 12.0, 38.0, 32.5],
        "onion":  [30.0, 15.0, 22.0, 0.0, 10.0, 32.0, 29.0],
        "cotton": [42.0, 20.0, 26.0, 0.0, 14.0, 40.0, 35.0],
        "wheat":  [34.0, 16.0, 21.0, 0.0, 11.0, 33.0, 28.0],
    }

    now = datetime.now()
    for day_offset in range(6, -1, -1):
        ts = (now - timedelta(days=day_offset)).strftime("%Y-%m-%d %H:%M:%S")
        idx = 6 - day_offset
        weather, rain_prob, temp_c, hum_pct = weather_pattern[idx]

        for c in crops:
            cid = c["id"]
            moist = moisture_curves[cid][idx]
            flow = flow_curves[cid][idx]
            pump = "ON" if flow > 25 else "OFF"

            conn.execute(
                """
                INSERT INTO sensor_readings (
                    crop_id, zone_id, soil_moisture_pct, temperature_c,
                    humidity_pct, water_flow_liters, weather_condition,
                    rain_probability_pct, pump_status, recorded_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (cid, c["zone_id"], moist, temp_c, hum_pct, flow, weather, rain_prob, pump, ts),
            )
            conn.execute(
                """
                INSERT INTO irrigation_logs (
                    crop_id, zone_id, recommended_liters, delivered_liters,
                    water_saved_liters, decision, reason, logged_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    cid,
                    c["zone_id"],
                    flow,
                    flow,
                    round(flow * 0.42 if flow > 0 else 35.0, 2),
                    "DELAY_RAIN" if flow == 0 else "IRRIGATE",
                    "Rain detected - skipped cycle" if flow == 0 else "FAO-56 scheduled drip cycle",
                    ts,
                ),
            )


def insert_reading(payload: Dict[str, Any]) -> int:
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    with closing(get_connection()) as conn:
        with conn:
            cur = conn.execute(
                """
                INSERT INTO sensor_readings (
                    crop_id, zone_id, soil_moisture_pct, temperature_c,
                    humidity_pct, water_flow_liters, weather_condition,
                    rain_probability_pct, pump_status, recorded_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    payload["crop_id"],
                    payload["zone_id"],
                    payload["soil_moisture_pct"],
                    payload["temperature_c"],
                    payload["humidity_pct"],
                    payload.get("water_flow_liters", 0.0),
                    payload.get("weather_condition", "Clear"),
                    payload.get("rain_probability_pct", 0.0),
                    payload.get("pump_status", "OFF"),
                    now_str,
                ),
            )
            # Keep rolling 7-day window tidy
            cutoff = (datetime.now() - timedelta(days=7)).strftime("%Y-%m-%d %H:%M:%S")
            conn.execute("DELETE FROM sensor_readings WHERE recorded_at < ?", (cutoff,))
            row_id = cur.lastrowid
    return row_id


def get_latest_readings() -> Dict[str, Dict[str, Any]]:
    with closing(get_connection()) as conn:
        rows = conn.execute(
            """
            SELECT r.*
            FROM sensor_readings r
            INNER JOIN (
                SELECT crop_id, MAX(id) AS max_id
                FROM sensor_readings
                GROUP BY crop_id
            ) latest ON r.id = latest.max_id
            ORDER BY r.zone_id ASC
            """
        ).fetchall()
    return {row["crop_id"]: dict(row) for row in rows}


def get_7_day_history(crop_id: str) -> List[Dict[str, Any]]:
    with closing(get_connection()) as conn:
        rows = conn.execute(
            """
            SELECT * FROM sensor_readings
            WHERE crop_id = ?
            ORDER BY recorded_at ASC
            LIMIT 50
            """,
            (crop_id,),
        ).fetchall()
    return [dict(r) for r in rows]
