-- Smart Irrigation 4-Crop Database Schema (SQLite)

CREATE TABLE IF NOT EXISTS crops (
    id TEXT PRIMARY KEY,
    zone_id INTEGER UNIQUE NOT NULL,
    name_en TEXT NOT NULL,
    name_mr TEXT NOT NULL,
    name_hi TEXT NOT NULL,
    season TEXT NOT NULL,
    duration_days INTEGER NOT NULL,
    optimal_min_pct REAL NOT NULL,
    optimal_max_pct REAL NOT NULL,
    critical_low_pct REAL NOT NULL,
    kc_initial REAL NOT NULL,
    kc_mid REAL NOT NULL,
    kc_late REAL NOT NULL,
    current_stage TEXT DEFAULT 'mid_season',
    area_m2 REAL DEFAULT 10.0
);

CREATE TABLE IF NOT EXISTS sensor_readings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    crop_id TEXT NOT NULL,
    zone_id INTEGER NOT NULL,
    soil_moisture_pct REAL NOT NULL,
    temperature_c REAL NOT NULL,
    humidity_pct REAL NOT NULL,
    water_flow_liters REAL NOT NULL DEFAULT 0.0,
    weather_condition TEXT NOT NULL DEFAULT 'Clear',
    rain_probability_pct REAL NOT NULL DEFAULT 0.0,
    pump_status TEXT NOT NULL DEFAULT 'OFF',
    recorded_at TEXT NOT NULL,
    FOREIGN KEY (crop_id) REFERENCES crops(id)
);

CREATE TABLE IF NOT EXISTS irrigation_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    crop_id TEXT NOT NULL,
    zone_id INTEGER NOT NULL,
    recommended_liters REAL NOT NULL,
    delivered_liters REAL NOT NULL,
    water_saved_liters REAL NOT NULL DEFAULT 0.0,
    decision TEXT NOT NULL,
    reason TEXT NOT NULL,
    logged_at TEXT NOT NULL,
    FOREIGN KEY (crop_id) REFERENCES crops(id)
);

CREATE INDEX IF NOT EXISTS idx_readings_crop_time
    ON sensor_readings (crop_id, recorded_at);

CREATE INDEX IF NOT EXISTS idx_logs_crop_time
    ON irrigation_logs (crop_id, logged_at);
