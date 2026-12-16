# Smart Irrigation 4-Crop Starter Package (Tomato, Onion, Cotton, Wheat)

A complete, runnable full-stack + hardware starter project covering **4 crops** (**Tomato, Onion, Cotton, Wheat**) with FAO-56 water optimization, sequential mutex pump control, 7-day rolling records, next-crop rotation planning, problem solutions, and a trilingual (English / Marathi / Hindi) Progressive Web App (PWA).

## Project Structure & Language Map

| Folder / File | Language | Purpose |
| :--- | :--- | :--- |
| `backend/crops_data.json` | **JSON** | Full agronomic data for Tomato, Onion, Cotton & Wheat (FAO-56 Kc, thresholds, stages, rotation, problem fixes) |
| `backend/schema.sql` | **SQL (SQLite)** | Database tables (`crops`, `sensor_readings`, `irrigation_logs`) & indexes |
| `backend/database.py` | **Complete Python** | SQLite setup, auto-seeding 7-day rolling records, and CRUD queries |
| `backend/irrigation_engine.py` | **Complete Python** | FAO-56 (`ETc = ET0 * Kc`) water volume estimator & rain-skip logic |
| `backend/main.py` | **Complete Python (FastAPI)** | REST API endpoints + mutex pump controller + static PWA host |
| `simulator/sensor_simulator.py` | **Basic Python** | Zero-dependency script to simulate 4-zone sensor data and test the API |
| `firmware/esp32_smart_irrigation.ino` | **C / C++ (Arduino)** | ESP32 4-zone firmware with DHT22, moisture sensors, YF-S201 flow sensor & mutex relays |
| `frontend/index.html` & `styles.css` | **HTML & CSS** | Responsive 4-tab mobile-ready PWA layout |
| `frontend/app.js` | **JavaScript** | Fetch API integration, trilingual UI (EN/MR/HI), 7-day charts, offline fallback |
| `frontend/manifest.json` & `sw.js` | **JSON / JS** | PWA installability manifest & Service Worker offline cache |

## Quick Start (Run in 2 Minutes)

### 1. Start the Backend + PWA Dashboard
```bash
cd backend
pip install -r requirements.txt
uvicorn main:app --reload --host 0.0.0.0 --port 8000
```
Open your browser at: `http://127.0.0.1:8000`
Interactive API docs (Swagger): `http://127.0.0.1:8000/docs`

### 2. Test Live Sensor Updates (Without Hardware)
In a second terminal:
```bash
cd simulator
python sensor_simulator.py
```
Refresh the dashboard to see updated moisture readings, water recommendations, and mutex pump status.

### 3. Hardware Setup (ESP32)
1. Open `firmware/esp32_smart_irrigation.ino` in Arduino IDE.
2. Update `WIFI_SSID`, `WIFI_PASSWORD`, and `API_ENDPOINT` (use your PC's local IP address).
3. Install the **DHT sensor library** by Adafruit, select **ESP32 Dev Module**, and upload.
