const DEFAULTS = {
  enabled: true,
  invertDirection: false,
  triggerDistance: 200,
  indicatorSize: 40,
  showProgress: true,
  indicatorOpacity: 50,
  showIndicator: true,
  protectPinned: true,
  keepLastTab: true
};

const LIMITS = {
  triggerDistance: { min: 20, max: 400, step: 10, unit: "px" },
  indicatorSize: { min: 28, max: 72, step: 4, unit: "px" },
  indicatorOpacity: { min: 20, max: 100, step: 5, unit: "%" }
};

const TOGGLES = [
  "enabled",
  "showIndicator",
  "showProgress",
  "invertDirection",
  "protectPinned",
  "keepLastTab"
];

const DIAL_RADIUS = 23;
const DIAL_LENGTH = 2 * Math.PI * DIAL_RADIUS;

const status = document.getElementById("status");
const dialFill = document.getElementById("dialFill");
const dialFace = document.getElementById("dialFace");
const sumDistance = document.getElementById("sumDistance");
const hintDistance = document.getElementById("hintDistance");

let values = { ...DEFAULTS };
let statusTimer = null;
let saveTimer = null;
// Patches that are queued behind the debounce. Kept as a map so an immediate
// save (a toggle) cannot silently discard a pending number edit: the immediate
// path flushes these first instead of cancelling them.
let pendingPatch = {};

dialFill.style.strokeDasharray = String(DIAL_LENGTH);

function flashSaved(text) {
  status.textContent = text;
  status.classList.add("show");
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => status.classList.remove("show"), 1400);
}

function clamp(key, raw) {
  const limit = LIMITS[key];
  const number = Math.round(Number(raw));
  if (!Number.isFinite(number)) return DEFAULTS[key];
  return Math.min(limit.max, Math.max(limit.min, number));
}

function hintForSize() {
  const size = values.indicatorSize;
  if (size <= 32) return "很小，几乎不碍眼";
  if (size <= 44) return "紧凑，推荐";
  if (size <= 56) return "偏大，容易看到";
  return "很大，会明显挡住边缘内容";
}

function hintForOpacity() {
  const opacity = values.indicatorOpacity;
  if (opacity <= 40) return "很淡，几乎透明";
  if (opacity <= 70) return "半透明，不抢视线";
  if (opacity < 100) return "推荐区间，看得清又不碍事";
  return "完全不透明";
}

// Describe the setting in plain words so the number means something.
function hintForDistance() {
  const distance = values.triggerDistance;
  if (distance <= 60) return "很短，轻微滑动就会触发";
  if (distance <= 100) return "偏短";
  if (distance <= 150) return "推荐区间，需要明确地滑";
  if (distance <= 240) return "偏长，要滑得比较远";
  return "很长，几乎不可能误触";
}

function paintNumbers() {
  for (const key of Object.keys(LIMITS)) {
    const input = document.getElementById(key);
    if (input && document.activeElement !== input) {
      input.value = String(values[key]);
    }
  }

  sumDistance.textContent = String(values.triggerDistance);
  dialFace.textContent = String(values.triggerDistance);
  hintDistance.textContent = hintForDistance();

  const hintSize = document.getElementById("hintSize");
  if (hintSize) hintSize.textContent = hintForSize();
  const hintOpacity = document.getElementById("hintOpacity");
  if (hintOpacity) hintOpacity.textContent = hintForOpacity();

  // The preview ring mirrors the chosen opacity so the number can be judged
  // without closing the popup. Size is left fixed: scaling the sample dial at
  // the same ratio as a 28-72px indicator would swing it too wildly to read.
  const dial = document.querySelector(".dial");
  if (dial) dial.style.opacity = String(values.indicatorOpacity / 100);

  // Fill the dial in proportion to the trigger distance against its range, so
  // the current setting is legible at a glance.
  const share = Math.min(1, Math.max(0.08, values.triggerDistance / 260));
  dialFill.style.strokeDashoffset = String(DIAL_LENGTH * (1 - share));
}

function paintToggles() {
  for (const key of TOGGLES) {
    const field = document.getElementById(key);
    if (field) field.checked = Boolean(values[key]);
  }
}

function paintAll() {
  paintToggles();
  paintNumbers();
}

async function flush() {
  clearTimeout(saveTimer);
  saveTimer = null;
  const patch = pendingPatch;
  pendingPatch = {};
  if (Object.keys(patch).length === 0) return true;
  try {
    await chrome.storage.sync.set(patch);
    flashSaved("已保存");
    return true;
  } catch {
    flashSaved("保存失败");
    // Keep the failed values so a later edit can retry them.
    pendingPatch = { ...patch, ...pendingPatch };
    return false;
  }
}

function persist(patch, options = {}) {
  const { immediate = false } = options;
  pendingPatch = { ...pendingPatch, ...patch };

  if (immediate) {
    void flush();
    return;
  }

  // Debounce only the write, never the bookkeeping above.
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    void flush();
  }, 220);
}

function setNumber(key, raw, { commit = true } = {}) {
  const next = clamp(key, raw);
  const changed = next !== values[key];
  values[key] = next;
  paintNumbers();
  if (changed && commit) persist({ [key]: next });
  return next;
}

async function load() {
  try {
    const stored = await chrome.storage.sync.get(DEFAULTS);
    values = {
      ...DEFAULTS,
      ...stored,
      triggerDistance: clamp(
        "triggerDistance",
        stored.triggerDistance ?? DEFAULTS.triggerDistance
      )
    };
  } catch {
    values = { ...DEFAULTS };
  }
  paintAll();
}

void load();

for (const key of TOGGLES) {
  const field = document.getElementById(key);
  if (!field) continue;
  field.addEventListener("change", () => {
    values[key] = field.checked;
    persist({ [key]: field.checked }, { immediate: true });
  });
}

for (const key of Object.keys(LIMITS)) {
  const input = document.getElementById(key);

  input.addEventListener("input", () => {
    // While typing, only repaint the derived text; committing waits for a
    // valid, in-range number so intermediate states do not get written.
    const raw = input.value.trim();
    if (raw === "") return;
    const number = Number(raw);
    if (!Number.isFinite(number)) return;
    if (number < LIMITS[key].min || number > LIMITS[key].max) return;
    setNumber(key, number);
  });

  input.addEventListener("change", () => {
    const raw = input.value.trim();
    const next = setNumber(key, raw === "" ? DEFAULTS[key] : raw, { commit: false });
    input.value = String(next);
    persist({ [key]: next }, { immediate: true });
  });

  input.addEventListener("blur", () => {
    const raw = input.value.trim();
    const next = setNumber(key, raw === "" ? DEFAULTS[key] : raw, { commit: false });
    input.value = String(next);
    persist({ [key]: next }, { immediate: true });
  });

  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      const step = LIMITS[key].step * (event.key === "ArrowUp" ? 1 : -1);
      const next = setNumber(key, values[key] + step, { commit: false });
      input.value = String(next);
      persist({ [key]: next }, { immediate: true });
    }
  });
}

document.querySelectorAll("button[data-step]").forEach((button) => {
  button.addEventListener("click", () => {
    const [key, delta] = button.dataset.step.split(":");
    const next = setNumber(key, values[key] + Number(delta));
    const input = document.getElementById(key);
    if (input) input.value = String(next);
  });
});

document.getElementById("reset").addEventListener("click", async () => {
  // Drop anything queued so a stale debounced write cannot overwrite the
  // defaults right after they are stored.
  clearTimeout(saveTimer);
  saveTimer = null;
  pendingPatch = {};

  values = { ...DEFAULTS };
  paintAll();
  for (const key of Object.keys(LIMITS)) {
    const input = document.getElementById(key);
    if (input) input.value = String(values[key]);
  }
  try {
    await chrome.storage.sync.set(DEFAULTS);
    flashSaved("已恢复默认");
  } catch {
    flashSaved("恢复失败");
  }
});

// Losing the page while a debounced write is still queued would drop the edit.
window.addEventListener("pagehide", () => {
  if (Object.keys(pendingPatch).length > 0) void flush();
});