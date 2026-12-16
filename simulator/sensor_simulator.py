"""
Basic Python 4-Crop Sensor Simulator (No extra libraries needed!)
- Simulates Tomato (Zone 1), Onion (Zone 2), Cotton (Zone 3), and Wheat (Zone 4)
- Sends JSON readings to the FastAPI backend via standard urllib
- Great for testing the dashboard without physical ESP32 hardware
"""
import json
import random
import time
import urllib.request
import urllib.error

API_URL = "http://127.0.0.1:8000/api/readings"

ZONES = [
    {"zone_id": 1, "crop_id": "tomato", "base_moisture": 55},
    {"zone_id": 2, "crop_id": "onion",  "base_moisture": 61},
    {"zone_id": 3, "crop_id": "cotton", "base_moisture": 47},
    {"zone_id": 4, "crop_id": "wheat",  "base_moisture": 51},
]

WEATHERS = [
    ("Sunny", 5),
    ("Clear", 10),
    ("Partly Cloudy", 25),
    ("Light Rain", 70),
]


def send_reading(payload: dict) -> None:
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        API_URL,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            result = json.loads(resp.read().decode("utf-8"))
            rec = result["recommendation"]
            print(
                f"[Zone {payload['zone_id']} - {payload['crop_id'].upper():6}] "
                f"Moisture: {payload['soil_moisture_pct']:5.1f}% | "
                f"Temp: {payload['temperature_c']:4.1f}C | "
                f"Pump: {result['pump_command']:3} | "
                f"Need: {rec['recommended_liters']:5.1f} L | "
                f"Action: {rec['action']}"
            )
    except urllib.error.URLError as err:
        print(f"Could not reach backend at {API_URL}: {err}")
        print("Start the backend first: cd backend && uvicorn main:app --reload")


def run_simulation(cycles: int = 3, delay_sec: int = 2) -> None:
    print("=== 4-Crop Smart Irrigation Simulator (Tomato, Onion, Cotton, Wheat) ===")
    for cycle in range(1, cycles + 1):
        weather, rain_prob = random.choice(WEATHERS)
        temp_c = round(random.uniform(22.0, 34.0), 1)
        humidity = round(random.uniform(45.0, 78.0), 1)
        print(f"\n--- Cycle {cycle} | Weather: {weather} (Rain {rain_prob}%) ---")

        for z in ZONES:
            moisture = round(z["base_moisture"] + random.uniform(-12.0, 14.0), 1)
            moisture = max(15.0, min(95.0, moisture))
            flow = round(random.uniform(12.0, 36.0), 1) if moisture < z["base_moisture"] else 0.0

            payload = {
                "zone_id": z["zone_id"],
                "crop_id": z["crop_id"],
                "soil_moisture_pct": moisture,
                "temperature_c": temp_c,
                "humidity_pct": humidity,
                "water_flow_liters": flow,
                "weather_condition": weather,
                "rain_probability_pct": rain_prob,
            }
            send_reading(payload)
            time.sleep(0.5)

        if cycle < cycles:
            time.sleep(delay_sec)


if __name__ == "__main__":
    run_simulation(cycles=3, delay_sec=2)
