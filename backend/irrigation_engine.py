"""
FAO-56 Agronomic Irrigation Decision Engine for 4 Crops:
Tomato, Onion, Cotton, Wheat
"""
from typing import Dict, Any


def estimate_et0(temperature_c: float, humidity_pct: float) -> float:
    """
    Simplified Hargreaves-inspired Reference Evapotranspiration (ET0 in mm/day).
    Higher temperature and lower humidity increase water loss.
    """
    base_et0 = max(1.5, 0.16 * temperature_c + 0.04 * (100.0 - humidity_pct) - 1.2)
    return round(min(base_et0, 9.5), 2)


def calculate_irrigation_recommendation(
    crop: Dict[str, Any],
    soil_moisture_pct: float,
    temperature_c: float,
    humidity_pct: float,
    rain_probability_pct: float = 0.0,
    stage: str = "mid_season",
) -> Dict[str, Any]:
    """
    Computes recommended water volume (liters), pump duration, and status
    using FAO-56 ETc = ET0 * Kc + soil moisture thresholds + rain-skip rules.
    """
    thresholds = crop["moisture_thresholds"]
    kc_map = crop["fao56_kc"]
    kc = kc_map.get(stage, kc_map["mid_season"])
    area_m2 = float(crop.get("default_zone_area_m2", 10.0))
    flow_lpm = float(crop.get("pump_flow_lpm", 4.0))

    et0_mm = estimate_et0(temperature_c, humidity_pct)
    etc_mm = round(et0_mm * kc, 2)  # 1 mm over 1 m^2 = 1 liter
    baseline_flood_liters = round(etc_mm * area_m2 * 1.45, 2)

    # Rule 1: Over-moisture lockout
    if soil_moisture_pct >= thresholds["optimal_max_pct"]:
        return {
            "crop_id": crop["id"],
            "zone_id": crop["zone_id"],
            "action": "SKIP",
            "status": "OPTIMAL_OR_WET",
            "et0_mm_day": et0_mm,
            "kc": kc,
            "etc_mm_day": etc_mm,
            "recommended_liters": 0.0,
            "pump_duration_sec": 0,
            "estimated_water_saved_liters": baseline_flood_liters,
            "reason": f"Soil moisture ({soil_moisture_pct}%) is at or above target max ({thresholds['optimal_max_pct']}%). Pump locked OFF.",
        }

    # Rule 2: Rain forecast skip (unless critically dry)
    if rain_probability_pct >= 65.0 and soil_moisture_pct > thresholds["critical_low_pct"]:
        return {
            "crop_id": crop["id"],
            "zone_id": crop["zone_id"],
            "action": "DELAY_RAIN",
            "status": "RAIN_EXPECTED",
            "et0_mm_day": et0_mm,
            "kc": kc,
            "etc_mm_day": etc_mm,
            "recommended_liters": 0.0,
            "pump_duration_sec": 0,
            "estimated_water_saved_liters": baseline_flood_liters,
            "reason": f"Rain probability is {rain_probability_pct}% and moisture ({soil_moisture_pct}%) is above critical floor ({thresholds['critical_low_pct']}%). Delaying irrigation.",
        }

    # Rule 3: Moisture inside healthy band (monitoring only)
    if soil_moisture_pct >= thresholds["optimal_min_pct"]:
        return {
            "crop_id": crop["id"],
            "zone_id": crop["zone_id"],
            "action": "MONITOR",
            "status": "HEALTHY",
            "et0_mm_day": et0_mm,
            "kc": kc,
            "etc_mm_day": etc_mm,
            "recommended_liters": 0.0,
            "pump_duration_sec": 0,
            "estimated_water_saved_liters": round(baseline_flood_liters * 0.5, 2),
            "reason": f"Soil moisture ({soil_moisture_pct}%) is inside the ideal range ({thresholds['optimal_min_pct']}-{thresholds['optimal_max_pct']}%).",
        }

    # Rule 4: Irrigation required (deficit scaling + drip efficiency 0.9)
    target_mid = (thresholds["optimal_min_pct"] + thresholds["optimal_max_pct"]) / 2.0
    deficit_ratio = min(1.5, max(0.35, (target_mid - soil_moisture_pct) / 25.0))
    recommended_liters = round((etc_mm * area_m2 * deficit_ratio) / 0.90, 2)
    safe_flow = flow_lpm if flow_lpm > 0 else 4.0
    pump_duration_sec = int(round((recommended_liters / safe_flow) * 60))
    water_saved = round(max(0.0, baseline_flood_liters - recommended_liters), 2)

    urgency = "URGENT_IRRIGATE" if soil_moisture_pct <= thresholds["critical_low_pct"] else "IRRIGATE"

    return {
        "crop_id": crop["id"],
        "zone_id": crop["zone_id"],
        "action": urgency,
        "status": "NEEDS_WATER",
        "et0_mm_day": et0_mm,
        "kc": kc,
        "etc_mm_day": etc_mm,
        "recommended_liters": recommended_liters,
        "pump_duration_sec": pump_duration_sec,
        "estimated_water_saved_liters": water_saved,
        "reason": f"Moisture ({soil_moisture_pct}%) below optimal min ({thresholds['optimal_min_pct']}%). Apply {recommended_liters} L (~{pump_duration_sec}s at {flow_lpm} L/min).",
    }
