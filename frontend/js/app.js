/* AG-02 Smart Irrigation Dashboard — main application logic */
(function () {
  "use strict";

  // ---------- Config ----------
  const DEFAULT_API = location.hostname.endsWith("vercel.app")
    ? "https://smart-irrgation.vercel.app"
    : "";
  const API_BASE = localStorage.getItem("ag02_api") || DEFAULT_API;
  const POLL_MS = 8000;

  // FAO-56-ish Kc by crop + stage
  const CROP_KC = {
    tomato:    { initial: 0.60, development: 0.88, mid_season: 1.15, late_season: 0.80 },
    onion:     { initial: 0.70, development: 0.85, mid_season: 1.05, late_season: 0.75 },
    wheat:     { initial: 0.40, development: 0.80, mid_season: 1.15, late_season: 0.35 },
    cotton:    { initial: 0.35, development: 0.75, mid_season: 1.20, late_season: 0.60 },
    sugarcane: { initial: 0.40, development: 0.90, mid_season: 1.25, late_season: 0.75 }
  };

  // Moisture trigger thresholds (% VWC) by soil type
  const SOIL_TRIGGER = { sandy: 28, loamy: 35, clayey: 42 };
  const FIELD_CAPACITY = { sandy: 18, loamy: 28, clayey: 38 }; // approx available water

  // ---------- State ----------
  let state = {
    online: false,
    mode: "AUTO",
    pumpOn: false,
    fault: false,
    manualDose: 100,
    config: {
      crop: "tomato",
      stage: "mid_season",
      soil: "loamy",
      waterAvail: "NORMAL",
      fieldName: "Demo Plot A"
    },
    telemetry: null,
    history: [],
    alerts: []
  };

  let moistureChart = null;
  let climateChart = null;
  let toastInst = null;
  let pollTimer = null;
  let autoStopTimer = null;

  // ---------- Helpers ----------
  function $(id) { return document.getElementById(id); }

  function showToast(msg, isError) {
    const el = $("appToast");
    $("toastMessage").textContent = msg;
    el.classList.toggle("text-bg-danger", !!isError);
    el.classList.toggle("text-bg-success", !isError);
    if (!toastInst) toastInst = new bootstrap.Toast(el, { delay: 3200 });
    toastInst.show();
  }

  function fmtTime(iso) {
    try {
      const d = new Date(iso);
      return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    } catch { return iso; }
  }

  function calcVPD(tempC, rh) {
    // simplified VPD (kPa)
    const es = 0.6108 * Math.exp((17.27 * tempC) / (tempC + 237.3));
    return Math.max(0, es * (1 - rh / 100));
  }

  function decideIrrigation(opts) {
    const {
      soil1, soil2, temp, humidity, rainMm, rainProb,
      crop, stage, soil, waterAvail
    } = opts;

    const moisture = Math.min(soil1, soil2);
    const trigger = SOIL_TRIGGER[soil] || 35;
    const kc = (CROP_KC[crop] && CROP_KC[crop][stage]) || 1.0;
    const vpd = calcVPD(temp, humidity);
    const deficit = Math.max(0, trigger - moisture);

    // Rain skip logic
    if (rainMm >= 8 || (rainProb >= 65 && rainMm >= 3)) {
      return {
        action: "SKIP",
        volumeMl: 0,
        reason: `Rain expected/received (${rainMm} mm, ${rainProb}% chance). Irrigation deferred to conserve water.`,
        trigger, kc, vpd: vpd.toFixed(2), deficit: deficit.toFixed(1)
      };
    }

    if (moisture >= trigger + 8) {
      return {
        action: "HOLD",
        volumeMl: 0,
        reason: `Soil moisture (${moisture.toFixed(1)}%) is above optimal band. No irrigation needed.`,
        trigger, kc, vpd: vpd.toFixed(2), deficit: deficit.toFixed(1)
      };
    }

    // Base dose from deficit * Kc * soil factor
    let base = deficit * kc * 4.2;
    if (vpd > 1.8) base *= 1.15;
    if (waterAvail === "CONSTRAINED") base *= 0.7;
    if (waterAvail === "SCARCE") base *= 0.45;

    base = Math.round(Math.min(250, Math.max(30, base)));

    let action = "IRRIGATE";
    if (moisture < trigger - 12) action = "URGENT";

    const reason = action === "URGENT"
      ? `Critical moisture deficit (${moisture.toFixed(1)}% vs ${trigger}% trigger). Immediate irrigation recommended (${base} mL).`
      : `Moisture ${moisture.toFixed(1)}% below trigger ${trigger}%. FAO-56 Kc=${kc}, VPD=${vpd.toFixed(2)} kPa → dose ${base} mL.`;

    return { action, volumeMl: base, reason, trigger, kc, vpd: vpd.toFixed(2), deficit: deficit.toFixed(1) };
  }

  // ---------- Mock telemetry generator (offline demo) ----------
  function makeMockTelemetry() {
    const now = new Date();
    const baseMoist = 30 + Math.sin(now.getMinutes() / 10) * 8;
    const soil1 = Math.round((baseMoist + (Math.random() * 4 - 2)) * 10) / 10;
    const soil2 = Math.round((baseMoist + 3 + (Math.random() * 3 - 1.5)) * 10) / 10;
    const temp = Math.round((26 + Math.random() * 6) * 10) / 10;
    const humidity = Math.round(45 + Math.random() * 30);
    const rainMm = Math.random() < 0.15 ? Math.round(Math.random() * 12 * 10) / 10 : 0;
    const rainProb = Math.round(10 + Math.random() * 50);
    const totalVol = Math.round(180 + Math.random() * 400);

    return {
      timestamp: now.toISOString(),
      field_count: 1,
      field_name: state.config.fieldName,
      soil_moisture_zone1: soil1,
      soil_moisture_zone2: soil2,
      temperature_c: temp,
      humidity_pct: humidity,
      forecast_rain_mm: rainMm,
      rain_probability_pct: rainProb,
      weather_summary: rainMm > 5 ? "Light showers expected" : rainProb > 50 ? "Cloudy, possible rain" : "Clear / fair",
      recent_rain_mm: Math.round(Math.random() * 5 * 10) / 10,
      rain_sensor: Math.random() < 0.1 ? "WET" : "DRY",
      pump_status: state.pumpOn ? "ON" : "OFF",
      mode: state.mode,
      total_water_ml: totalVol,
      baseline_ml: 520,
      fault: state.fault
    };
  }

  function buildHistory(seed) {
    const rows = [];
    let vol = seed.total_water_ml - 80;
    for (let i = 11; i >= 0; i--) {
      const t = new Date(Date.now() - i * 3600 * 1000);
      const m1 = Math.round((seed.soil_moisture_zone1 + (Math.random() * 10 - 5)) * 10) / 10;
      const m2 = Math.round((seed.soil_moisture_zone2 + (Math.random() * 8 - 4)) * 10) / 10;
      vol += Math.random() < 0.25 ? Math.round(30 + Math.random() * 60) : 0;
      rows.push({
        time: t.toISOString(),
        soil1: Math.max(15, Math.min(70, m1)),
        soil2: Math.max(15, Math.min(70, m2)),
        temp: Math.round((seed.temperature_c + (Math.random() * 4 - 2)) * 10) / 10,
        humidity: Math.round(Math.max(30, Math.min(90, seed.humidity_pct + (Math.random() * 15 - 7)))),
        pump: Math.random() < 0.2 ? "ON" : "OFF",
        volume: vol,
        status: "OK"
      });
    }
    return rows;
  }

  // ---------- Render ----------
  function setConnBadge(online, offlineLabel) {
    const badge = $("connBadge");
    if (online) {
      badge.textContent = "Live API Connected";
      badge.className = "badge rounded-pill bg-success px-3 py-2";
      $("offlineBanner").classList.add("d-none");
    } else {
      badge.textContent = offlineLabel || "Offline Demo Mode";
      badge.className = "badge rounded-pill bg-warning text-dark px-3 py-2";
      $("offlineBanner").classList.remove("d-none");
      const cache = AG02_Offline.loadCache();
      $("cacheTimestamp").textContent = cache ? `(cached ${fmtTime(cache.savedAt)})` : "";
    }
  }

  function renderKPIs(tel) {
    $("kpiTotalFields").textContent = tel.field_count ?? 1;
    $("kpiFieldName").textContent = tel.field_name || state.config.fieldName;
    $("kpiSoil1").textContent = `${tel.soil_moisture_zone1}%`;
    $("kpiSoil2").textContent = `${tel.soil_moisture_zone2}%`;
    $("kpiTemp").textContent = `${tel.temperature_c}°C`;
    $("kpiHum").textContent = `${tel.humidity_pct}%`;
    $("kpiForecastRain").textContent = `${tel.forecast_rain_mm} mm`;
    $("kpiWeatherSummary").textContent = tel.weather_summary || "--";
    $("kpiPumpStatus").textContent = tel.pump_status || "OFF";
    $("kpiPumpStatus").className = "kpi-value " + (tel.pump_status === "ON" ? "text-success" : "");
    $("kpiMode").textContent = tel.mode || state.mode;
    $("kpiWaterTotal").textContent = `${tel.total_water_ml} mL`;
    $("kpiBaseline").textContent = `${tel.baseline_ml} mL`;

    $("weatherRecentRain").textContent = `${tel.recent_rain_mm ?? "--"} mm`;
    $("weatherRainProb").textContent = `${tel.rain_probability_pct ?? "--"}%`;
    $("localRainSensor").textContent = tel.rain_sensor || "--";
  }

  function renderRecommendation(tel) {
    const rec = decideIrrigation({
      soil1: tel.soil_moisture_zone1,
      soil2: tel.soil_moisture_zone2,
      temp: tel.temperature_c,
      humidity: tel.humidity_pct,
      rainMm: tel.forecast_rain_mm,
      rainProb: tel.rain_probability_pct,
      crop: state.config.crop,
      stage: state.config.stage,
      soil: state.config.soil,
      waterAvail: state.config.waterAvail
    });

    const badge = $("recActionBadge");
    badge.textContent = rec.action;
    badge.className = "badge fs-6 px-3 py-2 " + ({
      IRRIGATE: "bg-success",
      URGENT: "bg-danger",
      HOLD: "bg-secondary",
      SKIP: "bg-info"
    }[rec.action] || "bg-secondary");

    $("recVolumeText").textContent = rec.volumeMl > 0 ? `${rec.volumeMl} mL` : "";
    $("recReasonText").textContent = rec.reason;
    $("lastUpdatedText").textContent = `Updated ${fmtTime(tel.timestamp)}`;
    $("estTriggerVal").textContent = `${rec.trigger}%`;
    $("estKcVal").textContent = rec.kc;
    $("estVpdVal").textContent = `${rec.vpd} kPa`;
    $("estDeficitVal").textContent = `${rec.deficit}%`;

    return rec;
  }

  function renderModeButtons() {
    $("modeAutoBtn").classList.toggle("active", state.mode === "AUTO");
    $("modeManualBtn").classList.toggle("active", state.mode === "MANUAL");
  }

  function renderFault(fault) {
    const badge = $("faultBadge");
    const resetBtn = $("resetFaultBtn");
    if (fault) {
      badge.textContent = "FAULT";
      badge.className = "badge bg-danger";
      resetBtn.classList.remove("d-none");
    } else {
      badge.textContent = "OK";
      badge.className = "badge bg-success";
      resetBtn.classList.add("d-none");
    }
  }

  function renderAlerts(alerts) {
    const list = $("alertsList");
    $("unreadAlertCount").textContent = alerts.length;
    if (!alerts.length) {
      list.innerHTML = `<div class="list-group-item text-muted small py-3 text-center">${AG02_I18N.t("noAlerts")}</div>`;
      return;
    }
    list.innerHTML = alerts.map((a) => `
      <div class="list-group-item">
        <div class="d-flex justify-content-between">
          <strong class="small">${a.title}</strong>
          <span class="badge ${a.level === "danger" ? "bg-danger" : a.level === "warn" ? "bg-warning" : "bg-info"}">${a.level}</span>
        </div>
        <div class="small text-muted">${a.message}</div>
        <div class="small text-muted opacity-75">${fmtTime(a.time)}</div>
      </div>
    `).join("");
  }

  function renderHistory(rows) {
    const body = $("historyTableBody");
    $("historyCountLabel").textContent = `${rows.length} records`;
    if (!rows.length) {
      body.innerHTML = `<tr><td colspan="8" class="text-center text-muted py-3">No telemetry logged yet.</td></tr>`;
      return;
    }
    body.innerHTML = rows.slice().reverse().map((r) => `
      <tr>
        <td>${fmtTime(r.time)}</td>
        <td><strong>${r.soil1}%</strong></td>
        <td>${r.soil2}%</td>
        <td>${r.temp}°C</td>
        <td>${r.humidity}%</td>
        <td><span class="badge ${r.pump === "ON" ? "bg-success" : "bg-secondary"}">${r.pump}</span></td>
        <td>${r.volume} mL</td>
        <td>${r.status}</td>
      </tr>
    `).join("");
  }

  function initCharts() {
    const mCtx = $("moistureChart").getContext("2d");
    const cCtx = $("climateWaterChart").getContext("2d");

    Chart.defaults.color = "#8ba89a";
    Chart.defaults.borderColor = "rgba(255,255,255,0.08)";

    moistureChart = new Chart(mCtx, {
      type: "line",
      data: {
        labels: [],
        datasets: [
          {
            label: "Zone 1 Moisture %",
            data: [],
            borderColor: "#2ecc71",
            backgroundColor: "rgba(46,204,113,0.15)",
            tension: 0.35,
            fill: true,
            pointRadius: 3
          },
          {
            label: "Zone 2 Moisture %",
            data: [],
            borderColor: "#29b6f6",
            backgroundColor: "rgba(41,182,246,0.1)",
            tension: 0.35,
            fill: false,
            pointRadius: 3
          },
          {
            label: "Trigger",
            data: [],
            borderColor: "#ff9800",
            borderDash: [6, 4],
            pointRadius: 0,
            fill: false
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { labels: { boxWidth: 12 } } },
        scales: {
          y: { min: 0, max: 80, title: { display: true, text: "%" } }
        }
      }
    });

    climateChart = new Chart(cCtx, {
      type: "line",
      data: {
        labels: [],
        datasets: [
          {
            label: "Temp °C",
            data: [],
            borderColor: "#ef5350",
            tension: 0.3,
            yAxisID: "y",
            pointRadius: 2
          },
          {
            label: "Humidity %",
            data: [],
            borderColor: "#29b6f6",
            tension: 0.3,
            yAxisID: "y",
            pointRadius: 2
          },
          {
            label: "Cumulative Water mL",
            data: [],
            borderColor: "#2ecc71",
            backgroundColor: "rgba(46,204,113,0.12)",
            tension: 0.3,
            fill: true,
            yAxisID: "y1",
            pointRadius: 2
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { labels: { boxWidth: 12 } } },
        scales: {
          y: { position: "left", title: { display: true, text: "°C / %" } },
          y1: { position: "right", grid: { drawOnChartArea: false }, title: { display: true, text: "mL" } }
        }
      }
    });
  }

  function updateCharts(history) {
    if (!moistureChart || !climateChart) return;
    const labels = history.map((r) => {
      const d = new Date(r.time);
      return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
    });
    const trigger = SOIL_TRIGGER[state.config.soil] || 35;

    moistureChart.data.labels = labels;
    moistureChart.data.datasets[0].data = history.map((r) => r.soil1);
    moistureChart.data.datasets[1].data = history.map((r) => r.soil2);
    moistureChart.data.datasets[2].data = history.map(() => trigger);
    moistureChart.update("none");

    climateChart.data.labels = labels;
    climateChart.data.datasets[0].data = history.map((r) => r.temp);
    climateChart.data.datasets[1].data = history.map((r) => r.humidity);
    climateChart.data.datasets[2].data = history.map((r) => r.volume);
    climateChart.update("none");
  }

  // ---------- Data load ----------
  async function fetchLive() {
    try {
      const res = await fetch(`${API_BASE}/api/telemetry`, { cache: "no-store" });
      if (!res.ok) throw new Error("API error");
      const data = await res.json();
      state.online = true;
      state.telemetry = data;
      AG02_Offline.saveCache(data);
      return data;
    } catch {
      state.online = false;
      const cache = AG02_Offline.loadCache();
      if (cache && cache.data) {
        state.telemetry = cache.data;
        return cache.data;
      }
      // pure offline demo
      const mock = makeMockTelemetry();
      state.telemetry = mock;
      AG02_Offline.saveCache(mock);
      return mock;
    }
  }

  function buildAlerts(tel, rec) {
    const alerts = [];
    if (rec.action === "URGENT") {
      alerts.push({
        title: "Critical Soil Moisture",
        message: rec.reason,
        level: "danger",
        time: tel.timestamp
      });
    }
    if (tel.fault) {
      alerts.push({
        title: "Hardware Fault Latched",
        message: "Pump safety interlock triggered. Clear fault after inspection.",
        level: "danger",
        time: tel.timestamp
      });
    }
    if (tel.rain_sensor === "WET" && state.pumpOn) {
      alerts.push({
        title: "Rain Sensor Wet",
        message: "Local rain detected while pump was requested ON — auto-hold advised.",
        level: "warn",
        time: tel.timestamp
      });
    }
    if (tel.forecast_rain_mm >= 8) {
      alerts.push({
        title: "Rain Forecast",
        message: `${tel.forecast_rain_mm} mm expected — irrigation may be deferred.`,
        level: "info",
        time: tel.timestamp
      });
    }
    return alerts;
  }

  async function refreshAll() {
    const tel = await fetchLive();
    setConnBadge(state.online);
    renderKPIs(tel);
    const rec = renderRecommendation(tel);
    renderFault(!!tel.fault);
    renderModeButtons();

    if (!state.history.length) {
      state.history = buildHistory(tel);
    } else {
      // append latest snapshot occasionally
      state.history.push({
        time: tel.timestamp,
        soil1: tel.soil_moisture_zone1,
        soil2: tel.soil_moisture_zone2,
        temp: tel.temperature_c,
        humidity: tel.humidity_pct,
        pump: tel.pump_status,
        volume: tel.total_water_ml,
        status: tel.fault ? "FAULT" : "OK"
      });
      if (state.history.length > 24) state.history.shift();
    }

    state.alerts = buildAlerts(tel, rec);
    renderAlerts(state.alerts);
    renderHistory(state.history);
    updateCharts(state.history);
    $("apiEndpointDisplay").textContent = API_BASE || "(demo / offline)";
  }

  // ---------- Actions ----------
  async function setMode(mode) {
    state.mode = mode;
    renderModeButtons();
    if (state.online) {
      try {
        await fetch(`${API_BASE}/api/mode`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode })
        });
      } catch {
        AG02_Offline.enqueueAction({ type: "config", payload: { mode } });
      }
    } else {
      AG02_Offline.enqueueAction({ type: "config", payload: { mode } });
    }
    showToast(`Mode set to ${mode}`);
    refreshAll();
  }

  async function pumpCommand(cmd) {
    if (state.fault && cmd === "ON") {
      showToast("Cannot start — fault latched. Clear fault first.", true);
      return;
    }
    state.pumpOn = cmd === "ON";
    const payload = { command: cmd, dose_ml: state.manualDose, mode: state.mode };

    if (state.online) {
      try {
        await fetch(`${API_BASE}/api/pump`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
      } catch {
        AG02_Offline.enqueueAction({ type: "pump", payload });
        showToast("Pump command queued (offline)", true);
      }
    } else {
      AG02_Offline.enqueueAction({ type: "pump", payload });
      showToast(cmd === "ON" ? "Demo: Pump ON (queued)" : "Demo: Pump OFF");
    }

    // safety auto-stop simulation
    if (autoStopTimer) {
      clearTimeout(autoStopTimer);
      autoStopTimer = null;
    }
    if (cmd === "ON") {
      autoStopTimer = setTimeout(() => {
        autoStopTimer = null;
        if (state.pumpOn) {
          state.pumpOn = false;
          showToast("Safety timer: pump auto-stopped");
          refreshAll();
        }
      }, 8000);
    }
    refreshAll();
  }

  function resetFault() {
    state.fault = false;
    renderFault(false);
    showToast("Fault latch cleared");
    refreshAll();
  }

  function saveFieldConfig(e) {
    e.preventDefault();
    state.config = {
      crop: $("cropSelect").value,
      stage: $("stageSelect").value,
      soil: $("soilSelect").value,
      waterAvail: $("waterAvailSelect").value,
      fieldName: state.config.fieldName
    };
    AG02_Offline.saveConfig(state.config);

    if (state.online) {
      fetch(`${API_BASE}/api/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(state.config)
      }).catch(() => {
        AG02_Offline.enqueueAction({ type: "config", payload: state.config });
      });
    } else {
      AG02_Offline.enqueueAction({ type: "config", payload: state.config });
    }
    showToast("Field profile saved");
    refreshAll();
  }

  function runWhatIf() {
    const soilRaw = parseFloat($("simMoisture").value);
    const soil = Number.isFinite(soilRaw) ? soilRaw : 32;
    const rainMmRaw = parseFloat($("simRainMm").value);
    const rainMm = Number.isFinite(rainMmRaw) ? rainMmRaw : 0;
    const rainProbRaw = parseFloat($("simRainProb").value);
    const rainProb = Number.isFinite(rainProbRaw) ? rainProbRaw : 15;
    const waterAvail = $("simWaterAvail").value;

    const rec = decideIrrigation({
      soil1: soil,
      soil2: soil,
      temp: state.telemetry?.temperature_c || 28,
      humidity: state.telemetry?.humidity_pct || 55,
      rainMm,
      rainProb,
      crop: state.config.crop,
      stage: state.config.stage,
      soil: state.config.soil,
      waterAvail
    });

    $("whatIfResult").classList.remove("d-none");
    const badge = $("simActionBadge");
    badge.textContent = rec.action;
    badge.className = "badge " + ({
      IRRIGATE: "bg-success",
      URGENT: "bg-danger",
      HOLD: "bg-secondary",
      SKIP: "bg-info"
    }[rec.action] || "bg-secondary");
    $("simVolumeOut").textContent = rec.volumeMl > 0 ? `${rec.volumeMl} mL` : "0 mL";
    $("simReasonOut").textContent = rec.reason;
  }

  async function syncQueue() {
    if (!state.online) {
      showToast("Still offline — cannot sync", true);
      return;
    }
    const result = await AG02_Offline.flushQueue(API_BASE);
    showToast(`Synced ${result.synced} action(s)`);
  }

  // ---------- Boot ----------
  function loadSavedConfig() {
    const cfg = AG02_Offline.loadConfig();
    if (cfg) {
      state.config = { ...state.config, ...cfg };
      $("cropSelect").value = state.config.crop;
      $("stageSelect").value = state.config.stage;
      $("soilSelect").value = state.config.soil;
      $("waterAvailSelect").value = state.config.waterAvail;
    }
  }

  function bindEvents() {
    $("refreshBtn").addEventListener("click", () => refreshAll());
    $("langSelect").addEventListener("change", (e) => {
      AG02_I18N.setLanguage(e.target.value);
    });
    $("modeAutoBtn").addEventListener("click", () => setMode("AUTO"));
    $("modeManualBtn").addEventListener("click", () => setMode("MANUAL"));
    $("pumpStartBtn").addEventListener("click", () => pumpCommand("ON"));
    $("pumpStopBtn").addEventListener("click", () => pumpCommand("OFF"));
    $("resetFaultBtn").addEventListener("click", resetFault);
    $("fieldConfigForm").addEventListener("submit", saveFieldConfig);
    $("runWhatIfBtn").addEventListener("click", runWhatIf);
    $("syncQueueBtn").addEventListener("click", syncQueue);
    $("manualDoseRange").addEventListener("input", (e) => {
      state.manualDose = parseInt(e.target.value, 10);
      $("manualDoseVal").textContent = state.manualDose;
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    $("langSelect").value = AG02_I18N.getLang();
    AG02_I18N.applyI18n();
    loadSavedConfig();
    bindEvents();
    initCharts();
    AG02_Offline.updateQueueUI();
    $("apiEndpointDisplay").textContent = API_BASE || "(demo / offline)";
    refreshAll();
    pollTimer = setInterval(refreshAll, POLL_MS);
  });
})();
