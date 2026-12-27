"""
FastAPI Backend for 4-Crop Smart Irrigation System (Tomato, Onion, Cotton, Wheat)
Run: uvicorn main:app --reload --host 0.0.0.0 --port 8000
"""
from datetime import datetime
from pathlib import Path
from typing import Literal, Optional
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from database import (
    init_db,
    load_crops_json,
    insert_reading,
    get_latest_readings,
    get_7_day_history,
)
from irrigation_engine import calculate_irrigation_recommendation

app = FastAPI(
    title="Smart Irrigation 4-Crop API",
    description="FAO-56 Water Optimization API for Tomato, Onion, Cotton & Wheat",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# Initialize SQLite database & 7-day sample records on startup
init_db()
CROPS_LIST = load_crops_json()
CROPS_BY_ID = {c["id"]: c for c in CROPS_LIST}
CROPS_BY_ZONE = {c["zone_id"]: c for c in CROPS_LIST}

# Sequential mutex state: only ONE zone pump/valve can run at a time
ACTIVE_ZONE = {"zone_id": None, "crop_id": None}
APP_MODE = {"mode": "AUTO"}
FIELD_CONFIG = {
    "crop": "tomato",
    "stage": "mid_season",
    "soil": "loamy",
    "waterAvail": "NORMAL",
    "fieldName": "Demo Plot A",
}


class SensorReadingIn(BaseModel):
    crop_id: Optional[str] = None
    zone_id: int = Field(..., ge=1, le=4)
    soil_moisture_pct: float = Field(..., ge=0, le=100)
    temperature_c: float = Field(..., ge=-10, le=60)
    humidity_pct: float = Field(..., ge=0, le=100)
    water_flow_liters: float = Field(0.0, ge=0)
    weather_condition: str = "Clear"
    rain_probability_pct: float = Field(0.0, ge=0, le=100)
    stage: Literal["initial", "mid_season", "late_season"] = "mid_season"


class PumpCommandIn(BaseModel):
    zone_id: int = Field(..., ge=1, le=4)
    command: str = Field(..., pattern="^(ON|OFF)$")


class Ag02PumpIn(BaseModel):
    command: Literal["ON", "OFF"]
    dose_ml: Optional[float] = Field(None, ge=0)
    mode: Optional[Literal["AUTO", "MANUAL"]] = None


class Ag02ModeIn(BaseModel):
    mode: Literal["AUTO", "MANUAL"]


class Ag02ConfigIn(BaseModel):
    crop: Optional[str] = None
    stage: Optional[str] = None
    soil: Optional[str] = None
    waterAvail: Optional[str] = None
    fieldName: Optional[str] = None


@app.get("/api/health")
def health_check():
    return {"status": "ok", "crops_supported": list(CROPS_BY_ID.keys()), "active_zone": ACTIVE_ZONE}


@app.get("/api/crops")
def get_all_crops():
    """Returns full agronomic details + latest telemetry + live FAO-56 recommendation for all 4 crops."""
    latest = get_latest_readings()
    result = []
    for crop in CROPS_LIST:
        cid = crop["id"]
        reading = latest.get(cid)
        rec = None
        if reading:
            rec = calculate_irrigation_recommendation(
                crop=crop,
                soil_moisture_pct=reading["soil_moisture_pct"],
                temperature_c=reading["temperature_c"],
                humidity_pct=reading["humidity_pct"],
                rain_probability_pct=reading["rain_probability_pct"],
            )
        result.append({
            **crop,
            "latest_reading": reading,
            "recommendation": rec,
            "is_pump_active": ACTIVE_ZONE["zone_id"] == crop["zone_id"],
        })
    return {"count": len(result), "active_zone": ACTIVE_ZONE, "crops": result}


@app.get("/api/crops/{crop_id}")
def get_crop_detail(crop_id: str):
    crop = CROPS_BY_ID.get(crop_id.lower())
    if not crop:
        raise HTTPException(status_code=404, detail=f"Crop '{crop_id}' not found. Choose from: tomato, onion, cotton, wheat")
    latest = get_latest_readings().get(crop["id"])
    history = get_7_day_history(crop["id"])
    rec = None
    if latest:
        rec = calculate_irrigation_recommendation(
            crop=crop,
            soil_moisture_pct=latest["soil_moisture_pct"],
            temperature_c=latest["temperature_c"],
            humidity_pct=latest["humidity_pct"],
            rain_probability_pct=latest["rain_probability_pct"],
        )
    return {
        "crop": crop,
        "latest_reading": latest,
        "recommendation": rec,
        "history_7_days": history,
    }


@app.post("/api/readings")
def post_sensor_reading(data: SensorReadingIn):
    """Receives telemetry JSON from ESP32 or Python simulator and returns mutex-safe pump command."""
    crop = CROPS_BY_ZONE.get(data.zone_id)
    if not crop:
        raise HTTPException(status_code=400, detail="Invalid zone_id (must be 1..4)")

    rec = calculate_irrigation_recommendation(
        crop=crop,
        soil_moisture_pct=data.soil_moisture_pct,
        temperature_c=data.temperature_c,
        humidity_pct=data.humidity_pct,
        rain_probability_pct=data.rain_probability_pct,
        stage=data.stage,
    )

    # Sequential Mutex Logic: only 1 zone can irrigate at a time
    pump_status = "OFF"
    if rec["action"] in ("IRRIGATE", "URGENT_IRRIGATE"):
        if ACTIVE_ZONE["zone_id"] in (None, crop["zone_id"]):
            ACTIVE_ZONE["zone_id"] = crop["zone_id"]
            ACTIVE_ZONE["crop_id"] = crop["id"]
            pump_status = "ON"
        else:
            rec["reason"] += f" (Queued: Zone {ACTIVE_ZONE['zone_id']} is currently irrigating.)"
    else:
        if ACTIVE_ZONE["zone_id"] == crop["zone_id"]:
            ACTIVE_ZONE["zone_id"] = None
            ACTIVE_ZONE["crop_id"] = None

    row_id = insert_reading({
        "crop_id": crop["id"],
        "zone_id": crop["zone_id"],
        "soil_moisture_pct": data.soil_moisture_pct,
        "temperature_c": data.temperature_c,
        "humidity_pct": data.humidity_pct,
        "water_flow_liters": data.water_flow_liters,
        "weather_condition": data.weather_condition,
        "rain_probability_pct": data.rain_probability_pct,
        "pump_status": pump_status,
    })

    return {
        "saved_id": row_id,
        "crop_id": crop["id"],
        "pump_command": pump_status,
        "active_zone": ACTIVE_ZONE,
        "recommendation": rec,
    }


@app.get("/api/history/{crop_id}")
def get_crop_history(crop_id: str):
    if crop_id.lower() not in CROPS_BY_ID:
        raise HTTPException(status_code=404, detail="Crop not found")
    return {"crop_id": crop_id.lower(), "records": get_7_day_history(crop_id.lower())}


@app.post("/api/pump/control")
def manual_pump_control(cmd: PumpCommandIn):
    """Manual mutex-safe pump override from dashboard."""
    crop = CROPS_BY_ZONE.get(cmd.zone_id)
    if cmd.command == "ON":
        ACTIVE_ZONE["zone_id"] = crop["zone_id"]
        ACTIVE_ZONE["crop_id"] = crop["id"]
        return {"status": "ON", "message": f"Zone {crop['zone_id']} ({crop['name']['en']}) pump turned ON (other zones locked OFF).", "active_zone": ACTIVE_ZONE}
    else:
        if ACTIVE_ZONE["zone_id"] == crop["zone_id"]:
            ACTIVE_ZONE["zone_id"] = None
            ACTIVE_ZONE["crop_id"] = None
        return {"status": "OFF", "message": f"Zone {crop['zone_id']} ({crop['name']['en']}) pump turned OFF.", "active_zone": ACTIVE_ZONE}


# --- AG-02 frontend compatibility endpoints ---
@app.get("/api/telemetry")
def get_ag02_telemetry():
    latest = get_latest_readings()
    primary_id = FIELD_CONFIG["crop"] if FIELD_CONFIG["crop"] in latest else "tomato"
    primary = latest.get(primary_id) or {}
    secondary = latest.get("onion") or primary
    return {
        "timestamp": datetime.now().isoformat(),
        "field_count": len(CROPS_LIST),
        "field_name": FIELD_CONFIG["fieldName"],
        "soil_moisture_zone1": primary.get("soil_moisture_pct", 0),
        "soil_moisture_zone2": secondary.get("soil_moisture_pct", 0),
        "temperature_c": primary.get("temperature_c", 0),
        "humidity_pct": primary.get("humidity_pct", 0),
        "forecast_rain_mm": round(primary.get("rain_probability_pct", 0) * 0.1, 1),
        "rain_probability_pct": primary.get("rain_probability_pct", 0),
        "weather_summary": primary.get("weather_condition", "Clear"),
        "recent_rain_mm": 0.0,
        "rain_sensor": "WET" if primary.get("rain_probability_pct", 0) >= 65 else "DRY",
        "pump_status": "ON" if ACTIVE_ZONE["zone_id"] is not None else "OFF",
        "mode": APP_MODE["mode"],
        "total_water_ml": int(round(sum(r.get("water_flow_liters", 0) for r in latest.values()) * 10)),
        "baseline_ml": 520,
        "fault": False,
    }


@app.post("/api/mode")
def set_ag02_mode(body: Ag02ModeIn):
    APP_MODE["mode"] = body.mode
    return {"mode": APP_MODE["mode"]}


@app.post("/api/config")
def save_ag02_config(cfg: Ag02ConfigIn):
    for key, val in cfg.model_dump(exclude_none=True).items():
        FIELD_CONFIG[key] = val
    return {"config": FIELD_CONFIG}


@app.post("/api/pump")
def ag02_pump_command(body: Ag02PumpIn):
    if body.mode:
        APP_MODE["mode"] = body.mode
    crop = CROPS_BY_ID.get(FIELD_CONFIG["crop"], CROPS_BY_ZONE[1])
    if body.command == "ON":
        ACTIVE_ZONE["zone_id"] = crop["zone_id"]
        ACTIVE_ZONE["crop_id"] = crop["id"]
    elif ACTIVE_ZONE["zone_id"] == crop["zone_id"]:
        ACTIVE_ZONE["zone_id"] = None
        ACTIVE_ZONE["crop_id"] = None
    return {"status": body.command, "active_zone": ACTIVE_ZONE, "mode": APP_MODE["mode"]}


# Serve frontend PWA at root "/"
FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"
if FRONTEND_DIR.exists():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")
else:
    @app.get("/")
    def root_status():
        return {
            "service": "Smart Irrigation 4-Crop API",
            "status": "ok",
            "docs": "/docs",
            "endpoints": [
                "/api/health",
                "/api/telemetry",
                "/api/crops",
                "/api/history/{crop_id}",
                "/api/readings",
                "/api/pump",
                "/api/pump/control",
                "/api/mode",
                "/api/config",
            ],
        }
