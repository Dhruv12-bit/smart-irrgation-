/* AG-02 Offline cache + sync queue */
const CACHE_KEY = "ag02_telemetry_cache";
const QUEUE_KEY = "ag02_offline_queue";
const CONFIG_KEY = "ag02_field_config";

function saveCache(payload) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({
      data: payload,
      savedAt: new Date().toISOString()
    }));
  } catch (e) { /* quota */ }
}

function loadCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function getQueue() {
  try {
    return JSON.parse(localStorage.getItem(QUEUE_KEY) || "[]");
  } catch {
    return [];
  }
}

function enqueueAction(action) {
  const q = getQueue();
  q.push({ ...action, queuedAt: new Date().toISOString() });
  localStorage.setItem(QUEUE_KEY, JSON.stringify(q));
  updateQueueUI();
  return q.length;
}

function clearQueue() {
  localStorage.setItem(QUEUE_KEY, "[]");
  updateQueueUI();
}

function updateQueueUI() {
  const count = getQueue().length;
  const btn = document.getElementById("syncQueueBtn");
  const cnt = document.getElementById("syncQueueCount");
  if (!btn || !cnt) return;
  cnt.textContent = count;
  btn.classList.toggle("d-none", count === 0);
}

function saveConfig(cfg) {
  localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
}

function loadConfig() {
  try {
    return JSON.parse(localStorage.getItem(CONFIG_KEY) || "null");
  } catch {
    return null;
  }
}

async function flushQueue(apiBase) {
  const q = getQueue();
  if (!q.length) return { synced: 0 };
  let synced = 0;
  const remaining = [];
  for (const item of q) {
    try {
      if (item.type === "config") {
        await fetch(`${apiBase}/api/config`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(item.payload)
        });
      } else if (item.type === "pump") {
        await fetch(`${apiBase}/api/pump`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(item.payload)
        });
      }
      synced++;
    } catch {
      remaining.push(item);
    }
  }
  localStorage.setItem(QUEUE_KEY, JSON.stringify(remaining));
  updateQueueUI();
  return { synced, remaining: remaining.length };
}

window.AG02_Offline = {
  saveCache, loadCache, enqueueAction, getQueue, clearQueue,
  updateQueueUI, saveConfig, loadConfig, flushQueue
};
