/*
 * Smart Irrigation 4-Crop ESP32 Firmware (Arduino C++)
 * Crops: Zone 1 = Tomato | Zone 2 = Onion | Zone 3 = Cotton | Zone 4 = Wheat
 * Supports: 4 Soil Moisture Sensors, DHT22, YF-S201 Flow Sensor,
 *           4 Zone Relays (or 1 Master Pump + 4 Solenoid Valves) with Sequential Mutex Lock.
 */

#include <WiFi.h>
#include <HTTPClient.h>
#include <DHT.h>

// -------- Wi-Fi & Backend Config --------
const char* WIFI_SSID     = "YOUR_WIFI_SSID";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";
const char* API_ENDPOINT  = "http://192.168.1.100:8000/api/readings";

// -------- Pin Definitions --------
#define DHTPIN 4
#define DHTTYPE DHT22
#define FLOW_SENSOR_PIN 27
#define MASTER_PUMP_PIN 26  // Optional: used if running 1 master pump + 4 solenoid valves

const int MOISTURE_PINS[4] = {32, 33, 34, 35}; // ADC1 pins (WiFi safe)
const int RELAY_PINS[4]    = {16, 17, 18, 19}; // Active-LOW relays for Zones 1..4

// -------- Crop Threshold Struct (C/C++) --------
struct CropZone {
  int zoneId;
  const char* cropId;
  float minMoisturePct;
  float maxMoisturePct;
  int dryRawAdc;
  int wetRawAdc;
};

CropZone zones[4] = {
  {1, "tomato", 60.0, 80.0, 3200, 1400},
  {2, "onion",  65.0, 80.0, 3200, 1400},
  {3, "cotton", 50.0, 70.0, 3200, 1400},
  {4, "wheat",  55.0, 75.0, 3200, 1400}
};

DHT dht(DHTPIN, DHTTYPE);
volatile unsigned long flowPulseCount = 0;
int activeZoneIndex = -1; // Sequential Mutex: -1 means no zone running

void IRAM_ATTR flowPulseISR() {
  flowPulseCount++;
}

float readSoilMoisturePct(int idx) {
  int raw = analogRead(MOISTURE_PINS[idx]);
  float pct = map(raw, zones[idx].dryRawAdc, zones[idx].wetRawAdc, 0, 100);
  if (pct < 0) pct = 0;
  if (pct > 100) pct = 100;
  return pct;
}

void setZoneRelay(int idx, bool turnOn) {
  // Active-LOW relay module (LOW = ON, HIGH = OFF)
  digitalWrite(RELAY_PINS[idx], turnOn ? LOW : HIGH);
}

void stopAllZones() {
  for (int i = 0; i < 4; i++) {
    setZoneRelay(i, false);
  }
  digitalWrite(MASTER_PUMP_PIN, HIGH); // OFF
  activeZoneIndex = -1;
}

void sendTelemetryJSON(int idx, float moisture, float tempC, float humPct, float flowLiters) {
  if (WiFi.status() != WL_CONNECTED) return;

  HTTPClient http;
  http.begin(API_ENDPOINT);
  http.addHeader("Content-Type", "application/json");

  String jsonPayload = "{";
  jsonPayload += "\"zone_id\":" + String(zones[idx].zoneId) + ",";
  jsonPayload += "\"crop_id\":\"" + String(zones[idx].cropId) + "\",";
  jsonPayload += "\"soil_moisture_pct\":" + String(moisture, 1) + ",";
  jsonPayload += "\"temperature_c\":" + String(tempC, 1) + ",";
  jsonPayload += "\"humidity_pct\":" + String(humPct, 1) + ",";
  jsonPayload += "\"water_flow_liters\":" + String(flowLiters, 2) + ",";
  jsonPayload += "\"weather_condition\":\"Clear\",";
  jsonPayload += "\"rain_probability_pct\":10";
  jsonPayload += "}";

  int httpCode = http.POST(jsonPayload);
  Serial.printf("Zone %d (%s) POST -> HTTP %d\n", zones[idx].zoneId, zones[idx].cropId, httpCode);
  http.end();
}

void setup() {
  Serial.begin(115200);
  dht.begin();

  pinMode(MASTER_PUMP_PIN, OUTPUT);
  for (int i = 0; i < 4; i++) {
    pinMode(RELAY_PINS[i], OUTPUT);
  }
  stopAllZones();

  pinMode(FLOW_SENSOR_PIN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(FLOW_SENSOR_PIN), flowPulseISR, RISING);

  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.print("Connecting to WiFi");
  int retries = 0;
  while (WiFi.status() != WL_CONNECTED && retries < 20) {
    delay(500);
    Serial.print(".");
    retries++;
  }
  Serial.println(WiFi.status() == WL_CONNECTED ? "\nWiFi Connected!" : "\nOffline Fail-Safe Mode");
}

void loop() {
  float tempC  = dht.readTemperature();
  float humPct = dht.readHumidity();
  if (isnan(tempC))  tempC  = 28.0;
  if (isnan(humPct)) humPct = 55.0;

  // Calculate flow volume since last cycle (YF-S201 ~450 pulses per liter)
  noInterrupts();
  unsigned long pulses = flowPulseCount;
  flowPulseCount = 0;
  interrupts();
  float flowLiters = pulses / 450.0;

  for (int i = 0; i < 4; i++) {
    float moisture = readSoilMoisturePct(i);

    // Local Fail-Safe Sequential Mutex Control
    if (activeZoneIndex == i && moisture >= zones[i].maxMoisturePct) {
      stopAllZones();
      Serial.printf("Zone %d (%s) reached max moisture -> PUMP OFF\n", zones[i].zoneId, zones[i].cropId);
    } else if (activeZoneIndex == -1 && moisture < zones[i].minMoisturePct) {
      activeZoneIndex = i;
      setZoneRelay(i, true);
      digitalWrite(MASTER_PUMP_PIN, LOW); // Master Pump ON
      Serial.printf("Zone %d (%s) dry (%.1f%%) -> PUMP ON (Mutex Locked)\n",
                    zones[i].zoneId, zones[i].cropId, moisture);
    }

    float zoneFlow = (activeZoneIndex == i) ? flowLiters : 0.0;
    sendTelemetryJSON(i, moisture, tempC, humPct, zoneFlow);
    delay(300);
  }

  delay(10000); // Read every 10 seconds
}
