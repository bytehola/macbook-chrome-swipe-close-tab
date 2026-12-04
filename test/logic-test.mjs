// Logic tests for content.js.
//
// These run the real extension script inside a Node `vm` with a minimal DOM
// stub, so no browser is launched. The contract under test is simple: distance
// alone triggers the close, and stopping clears the gesture and hides the ring.
import { readFile } from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = process.env.CONTENT_SRC ||
  path.join(ROOT, "src", "content.js");
const CSS_PATH = path.join(ROOT, "src", "indicator.css");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class FakeElement {
  constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    this.dataset = {};
    this.style = {
      _values: {},
      setProperty(name, value) {
        this._values[name] = String(value);
      },
      getPropertyValue(name) {
        return this._values[name] ?? "";
      }
    };
    this.attributes = {};
    this.className = "";
    this.innerHTML = "";
  }
  appendChild(child) {
    return child;
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  getAttribute(name) {
    return this.attributes[name] ?? null;
  }
  getBoundingClientRect() {
    return { top: 0, left: 0, width: 0, height: 0 };
  }
  addEventListener() {}
  removeEventListener() {}
}

// content.js builds the indicator as plain DOM then looks its parts up by
// class, so the stub only needs to model that contract.
function createIndicatorHost() {
  const parts = {
    ".sfc-pill": new FakeElement("div"),
    ".sfc-ring": new FakeElement("svg"),
    ".sfc-ring-track": new FakeElement("circle"),
    ".sfc-ring-fill": new FakeElement("circle"),
    ".sfc-glyph": new FakeElement("span"),
    ".sfc-label": new FakeElement("span")
  };
  const host = new FakeElement("div");
  host.querySelector = (selector) => parts[selector] ?? null;
  host.parts = parts;
  return host;
}

function createEnvironment({ settings, respondToClose } = {}) {
  const sent = [];
  const wheelListeners = [];
  const navListeners = [];
  const storageListeners = [];
  let indicatorHost = null;

  const documentElement = new FakeElement("html");
  const body = new FakeElement("body");
  const scrollingElement = new FakeElement("html");
  scrollingElement.scrollWidth = 1000;
  scrollingElement.clientWidth = 1000;
  scrollingElement.scrollLeft = 0;

  const document = {
    documentElement,
    body,
    scrollingElement,
    createElement(tag) {
      const host = createIndicatorHost();
      host.tagName = tag.toUpperCase();
      indicatorHost = host;
      return host;
    },
    addEventListener() {}
  };

  const add = (list) => (type, handler) => {
    list.push({ type, handler });
  };

  const window = {
    innerWidth: 1200,
    innerHeight: 800,
    visualViewport: { scale: 1, offsetLeft: 0, width: 1200 },
    navigation: {
      canGoForward: false,
      currentEntry: { key: "entry-1" },
      addEventListener: add(navListeners)
    },
    addEventListener: add(wheelListeners),
    removeEventListener(type, handler) {
      const index = wheelListeners.findIndex(
        (item) => item.type === type && item.handler === handler
      );
      if (index >= 0) wheelListeners.splice(index, 1);
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval
  };
  window.top = window;

  const chrome = {
    storage: {
      sync: { get: async () => ({ ...settings }), set: async () => {} },
      onChanged: { addListener: add(storageListeners) }
    },
    runtime: {
      lastError: undefined,
      sendMessage(message, callback) {
        sent.push(message);
        if (typeof callback === "function") {
          const outcome = respondToClose ? respondToClose(message) : { closed: true };
          setTimeout(() => callback(outcome), 0);
        }
      }
    }
  };

  const context = vm.createContext({
    window,
    document,
    chrome,
    Element: FakeElement,
    getComputedStyle: () => ({ overflowX: "visible", overscrollBehaviorX: "auto" }),
    performance: { now: () => performance.now(), getEntriesByType: () => [] },
    WheelEvent: class {},
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval
  });

  return {
    context,
    window,
    sent,
    storageListeners,
    getShadow: () => indicatorHost && {
      host: indicatorHost,
      ".pill": indicatorHost.parts[".sfc-pill"],
      ".ring": indicatorHost.parts[".sfc-ring"],
      ".track": indicatorHost.parts[".sfc-ring-track"],
      ".fill": indicatorHost.parts[".sfc-ring-fill"],
      ".glyph": indicatorHost.parts[".sfc-glyph"],
      ".label": indicatorHost.parts[".sfc-label"]
    },
    fireWheel(deltaX, extra = {}) {
      const event = {
        isTrusted: true,
        ctrlKey: false,
        defaultPrevented: false,
        cancelable: true,
        deltaX,
        deltaY: 0,
        deltaMode: 0,
        timeStamp: performance.now(),
        target: body,
        composedPath: () => [body, documentElement],
        preventDefault() {
          this.defaultPrevented = true;
        },
        ...extra
      };
      for (const listener of [...wheelListeners]) {
        if (listener.type !== "wheel") continue;
        listener.handler(event);
      }
      return event;
    }
  };
}

// The ring's full circumference, derived from the shipped defaults so a resize
// cannot leave the tests asserting against a stale number.
async function readRingLength() {
  const code = await readFile(SOURCE, "utf8");
  const size = Number(/indicatorSize:\s*(\d+(?:\.\d+)?)/.exec(code)?.[1]);
  const stroke = Number(/RING_STROKE\s*=\s*(\d+(?:\.\d+)?)/.exec(code)?.[1]);
  assert(Number.isFinite(size), "indicatorSize default not found in content.js");
  assert(Number.isFinite(stroke), "RING_STROKE not found in content.js");
  return 2 * Math.PI * ((size - stroke) / 2);
}

async function loadScript(env) {
  const code = await readFile(SOURCE, "utf8");
  vm.runInContext(code, env.context, { filename: "content.js" });
  // Let the storage read resolve and the post-load cooldown expire; events
  // during that window are intentionally ignored.
  await sleep(220);
}

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERT: ${message}`);
}

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error: error.message });
    console.log(`FAIL ${name}: ${error.message}`);
  }
}

async function swipe(env, { steps, delta, gap = 18 }) {
  for (let i = 0; i < steps; i += 1) {
    env.fireWheel(delta);
    await sleep(gap);
  }
}

const BASE = { enabled: true, invertDirection: false, showIndicator: true };

async function main() {
  // ---------------------------------------------------------------------------
  // Distance closes.
  // ---------------------------------------------------------------------------

  await test("reaching the distance closes immediately", async () => {
    const env = createEnvironment({ settings: { ...BASE, triggerDistance: 120 } });
    await loadScript(env);
    await swipe(env, { steps: 13, delta: 10 });
    assert(env.sent.length === 1, `expected one close, got ${env.sent.length}`);
    assert(env.sent[0].type === "forward-dead-end", "wrong message type");
  });

  await test("no waiting: the close fires on the event that crosses the distance", async () => {
    const env = createEnvironment({ settings: { ...BASE, triggerDistance: 100 } });
    await loadScript(env);
    // 90px: still open.
    await swipe(env, { steps: 9, delta: 10 });
    assert(env.sent.length === 0, "should not close below the distance");
    // The very next event crosses 100px and must close right there.
    env.fireWheel(10);
    assert(env.sent.length === 1, `the crossing event must close, got ${env.sent.length}`);
  });

  await test("a single large event can cross the distance", async () => {
    const env = createEnvironment({ settings: { ...BASE, triggerDistance: 80 } });
    await loadScript(env);
    env.fireWheel(90);
    assert(env.sent.length === 1, `one big event should close, got ${env.sent.length}`);
  });

  await test("a short swipe below the distance never closes", async () => {
    const env = createEnvironment({ settings: { ...BASE, triggerDistance: 120 } });
    await loadScript(env);
    await swipe(env, { steps: 6, delta: 10 });
    await sleep(800);
    assert(env.sent.length === 0, `expected no close, got ${env.sent.length}`);
  });

  // ---------------------------------------------------------------------------
  // Stopping is safe and clears the ring.
  // ---------------------------------------------------------------------------

  await test("pausing below the distance drops the gesture and hides the ring", async () => {
    const env = createEnvironment({ settings: { ...BASE, triggerDistance: 200 } });
    await loadScript(env);
    await swipe(env, { steps: 10, delta: 10 });
    // Ring must be visible mid-swipe.
    assert(env.getShadow().host.dataset.visible === "true", "ring should be visible during the swipe");
    await sleep(500);
    // After the idle gap the ring must be gone, not stranded on screen.
    const shadow = env.getShadow();
    assert(shadow.host.dataset.visible === "false", "ring must hide once the swipe stops");
    assert(env.sent.length === 0, "a stopped swipe must not close");
  });

  await test("a pause separates two swipes so they do not accumulate", async () => {
    const env = createEnvironment({ settings: { ...BASE, triggerDistance: 120 } });
    await loadScript(env);
    await swipe(env, { steps: 7, delta: 10 });
    await sleep(500); // longer than the idle gap
    await swipe(env, { steps: 7, delta: 10 });
    await sleep(500);
    assert(env.sent.length === 0, `separated swipes must not add up, got ${env.sent.length}`);
  });

  await test("a continuous swipe still accumulates across events", async () => {
    const env = createEnvironment({ settings: { ...BASE, triggerDistance: 120 } });
    await loadScript(env);
    // 12 events at 10px with short gaps: one continuous gesture.
    await swipe(env, { steps: 12, delta: 10, gap: 15 });
    await swipe(env, { steps: 2, delta: 10, gap: 15 });
    assert(env.sent.length === 1, `continuous swipe should close, got ${env.sent.length}`);
  });

  await test("pulling back retracts the distance", async () => {
    const env = createEnvironment({ settings: { ...BASE, triggerDistance: 120 } });
    await loadScript(env);
    await swipe(env, { steps: 10, delta: 10 });
    // Back up 60px, then forward only 30px: still short of the trigger.
    await swipe(env, { steps: 6, delta: -10 });
    await swipe(env, { steps: 3, delta: 10 });
    await sleep(500);
    assert(env.sent.length === 0, `retracting must not close, got ${env.sent.length}`);
  });

  await test("pulling back past zero drops the gesture", async () => {
    const env = createEnvironment({ settings: { ...BASE, triggerDistance: 120 } });
    await loadScript(env);
    await swipe(env, { steps: 4, delta: 10 });
    await swipe(env, { steps: 8, delta: -10 });
    const shadow = env.getShadow();
    assert(
      !shadow || shadow.host.dataset.visible === "false",
      "ring must hide after retracting fully"
    );
    assert(env.sent.length === 0, "nothing should close");
  });

  // ---------------------------------------------------------------------------
  // Input filtering.
  // ---------------------------------------------------------------------------

  await test("a fling tail never adds distance", async () => {
    const env = createEnvironment({ settings: { ...BASE, triggerDistance: 120 } });
    await loadScript(env);
    await swipe(env, { steps: 6, delta: 10 });
    let value = 10;
    for (let i = 0; i < 20; i += 1) {
      value *= 0.7;
      env.fireWheel(value);
      await sleep(16);
    }
    await sleep(600);
    assert(env.sent.length === 0, `a fling must not close, got ${env.sent.length}`);
  });

  await test("native momentum drops the gesture", async () => {
    const env = createEnvironment({ settings: { ...BASE, triggerDistance: 200 } });
    await loadScript(env);
    await swipe(env, { steps: 6, delta: 10 });
    env.fireWheel(4, { momentum: true });
    await sleep(400);
    assert(env.sent.length === 0, "a flagged release must not close");
  });

  await test("vertical scrolling takes priority", async () => {
    const env = createEnvironment({ settings: { ...BASE, triggerDistance: 60 } });
    await loadScript(env);
    for (let i = 0; i < 20; i += 1) {
      env.fireWheel(10, { deltaY: 40 });
      await sleep(15);
    }
    await sleep(400);
    assert(env.sent.length === 0, "vertical input must not close");
  });

  await test("horizontal scrollers keep the gesture", async () => {
    const env = createEnvironment({ settings: { ...BASE, triggerDistance: 60 } });
    await loadScript(env);
    const scroller = new FakeElement("div");
    scroller.scrollWidth = 2000;
    scroller.clientWidth = 400;
    env.context.getComputedStyle = () => ({ overflowX: "auto", overscrollBehaviorX: "auto" });
    for (let i = 0; i < 20; i += 1) {
      env.fireWheel(10, {
        target: scroller,
        composedPath: () => [scroller, env.context.document.documentElement]
      });
      await sleep(15);
    }
    await sleep(400);
    assert(env.sent.length === 0, "horizontal scroller must not close");
  });

  await test("no close when the Navigation API reports forward history", async () => {
    const env = createEnvironment({ settings: { ...BASE, triggerDistance: 60 } });
    env.window.navigation.canGoForward = true;
    await loadScript(env);
    await swipe(env, { steps: 20, delta: 10 });
    await sleep(400);
    assert(env.sent.length === 0, "must not close while forward history exists");
  });

  await test("the extension survives a native swipe", async () => {
    // A sub-threshold swipe on a page WITH forward history used to leave a
    // {canClose:false} gesture behind and block every later swipe.
    const env = createEnvironment({ settings: { ...BASE, triggerDistance: 60 } });
    env.window.navigation.canGoForward = true;
    await loadScript(env);
    env.fireWheel(8);
    await sleep(500);
    env.window.navigation.canGoForward = false;
    await swipe(env, { steps: 8, delta: 10 });
    assert(env.sent.length === 1, `extension must recover, got ${env.sent.length}`);
  });

  // ---------------------------------------------------------------------------
  // Settings.
  // ---------------------------------------------------------------------------

  await test("inverted direction uses negative deltaX", async () => {
    const env = createEnvironment({
      settings: { ...BASE, triggerDistance: 60, invertDirection: true }
    });
    await loadScript(env);
    await swipe(env, { steps: 8, delta: -10 });
    assert(env.sent.length === 1, `expected one close, got ${env.sent.length}`);
  });

  await test("positive deltaX does nothing when inverted", async () => {
    const env = createEnvironment({
      settings: { ...BASE, triggerDistance: 60, invertDirection: true }
    });
    await loadScript(env);
    await swipe(env, { steps: 20, delta: 10 });
    await sleep(400);
    assert(env.sent.length === 0, "wrong direction must not close");
  });

  await test("the disabled switch prevents every close", async () => {
    const env = createEnvironment({
      settings: { ...BASE, enabled: false, triggerDistance: 60 }
    });
    await loadScript(env);
    await swipe(env, { steps: 20, delta: 10 });
    await sleep(400);
    assert(env.sent.length === 0, "disabled extension must not close");
  });

  await test("the trigger distance is honoured", async () => {
    const small = createEnvironment({ settings: { ...BASE, triggerDistance: 40 } });
    await loadScript(small);
    await swipe(small, { steps: 5, delta: 10 });
    assert(small.sent.length === 1, "40px should close on a 50px swipe");

    const large = createEnvironment({ settings: { ...BASE, triggerDistance: 300 } });
    await loadScript(large);
    await swipe(large, { steps: 16, delta: 10 });
    await sleep(400);
    assert(large.sent.length === 0, "300px should ignore a 160px swipe");
  });

  // ---------------------------------------------------------------------------
  // Indicator.
  // ---------------------------------------------------------------------------

  await test("the ring appears during the swipe with live numbers", async () => {
    const env = createEnvironment({ settings: { ...BASE, triggerDistance: 120 } });
    await loadScript(env);
    await swipe(env, { steps: 4, delta: 10 });
    const shadow = env.getShadow();
    assert(shadow, "indicator should be created during the swipe");
    assert(shadow.host.dataset.visible === "true", "indicator should be visible");
    assert(
      /^\d+ \/ 120 px$/.test(shadow[".label"].textContent),
      `label should show distance, got "${shadow[".label"].textContent}"`
    );
    const offset = Number(shadow[".fill"].style.strokeDashoffset);
    const ringLength = await readRingLength();
    assert(offset > 0 && offset < ringLength, "ring should be partly filled");
  });

  await test("the ring fills progressively with distance", async () => {
    const env = createEnvironment({ settings: { ...BASE, triggerDistance: 120 } });
    await loadScript(env);
    await swipe(env, { steps: 3, delta: 10 });
    const early = Number(env.getShadow()[".fill"].style.strokeDashoffset);
    await swipe(env, { steps: 6, delta: 10 });
    const later = Number(env.getShadow()[".fill"].style.strokeDashoffset);
    assert(later < early, `ring should fill (${later} < ${early})`);
  });

  await test("no indicator is built when it is disabled", async () => {
    const env = createEnvironment({
      settings: { ...BASE, showIndicator: false, triggerDistance: 60 }
    });
    await loadScript(env);
    await swipe(env, { steps: 8, delta: 10 });
    assert(env.sent.length === 1, "should still close without an indicator");
    assert(env.getShadow() === null, "no indicator should be created");
  });

  // ---------------------------------------------------------------------------
  // Worker refusals.
  // ---------------------------------------------------------------------------

  await test("a refused close explains itself and allows an immediate retry", async () => {
    let refuse = true;
    const env = createEnvironment({
      settings: { ...BASE, triggerDistance: 60 },
      respondToClose: () => (refuse ? { closed: false, reason: "pinned" } : { closed: true })
    });
    await loadScript(env);

    await swipe(env, { steps: 8, delta: 10 });
    assert(env.sent.length === 1, "first attempt should reach the worker");

    const shadow = env.getShadow();
    assert(shadow.host.dataset.phase === "blocked", "a refusal should show the blocked state");
    assert(
      shadow[".label"].textContent === "已固定，不关闭",
      `unexpected label: ${shadow[".label"].textContent}`
    );

    // The cooldown is shortened, not cleared, so a retry works as soon as the
    // leftover events of the refused swipe have passed.
    refuse = false;
    await sleep(320);
    await swipe(env, { steps: 8, delta: 10 });
    assert(env.sent.length === 2, `retry must not be swallowed, got ${env.sent.length}`);
  });

  await test("a successful close shows no blocked notice", async () => {
    const env = createEnvironment({ settings: { ...BASE, triggerDistance: 60 } });
    await loadScript(env);
    await swipe(env, { steps: 8, delta: 10 });
    assert(env.sent.length === 1, "should close");
    const shadow = env.getShadow();
    assert(
      !shadow || shadow.host.dataset.phase !== "blocked",
      "a successful close must not paint the blocked state"
    );
  });

  await test("the default trigger distance is 200px", async () => {
    // Defaults live in content.js; the harness must not pass triggerDistance so
    // the shipped default is what gets exercised.
    const env = createEnvironment({ settings: { enabled: true, showIndicator: true } });
    await loadScript(env);
    // 190px must not close.
    await swipe(env, { steps: 19, delta: 10, gap: 15 });
    assert(env.sent.length === 0, `190px must stay open, got ${env.sent.length}`);
    // Crossing 200px must close.
    env.fireWheel(10);
    assert(env.sent.length === 1, `crossing 200px must close, got ${env.sent.length}`);
  });

  await test("hiding keeps the ring geometry so the fade dissolves the shape", async () => {
    // If the offset were reset while fading, the user would watch an empty
    // circle fade instead of the ring they were just following.
    const env = createEnvironment({ settings: { ...BASE, triggerDistance: 200 } });
    await loadScript(env);
    await swipe(env, { steps: 8, delta: 10 });
    const before = Number(env.getShadow()[".fill"].style.strokeDashoffset);
    const ringLength = await readRingLength();
    assert(before < ringLength, "ring should be partially filled mid-swipe");

    await sleep(500); // past the idle gap: the gesture is dropped
    const shadow = env.getShadow();
    assert(shadow.host.dataset.visible === "false", "ring must be hidden");
    const after = Number(shadow[".fill"].style.strokeDashoffset);
    assert(
      Math.abs(after - before) < 0.001,
      `geometry must survive the fade (${after} vs ${before})`
    );
  });

  await test("the stylesheet hides the host by default with !important", async () => {
    // Regression: `all: initial !important` resets opacity to 1 and, at
    // !important weight, beats a plain `opacity: 0`. The ring stayed visible
    // forever because of exactly that. Every opacity/visibility declaration in
    // the sheet must therefore be !important, and the default state hidden.
    const css = await readFile(
      path.join(ROOT, "src", "indicator.css"),
      "utf8"
    );

    const base = css.slice(
      css.indexOf(".sfc-indicator-host {"),
      css.indexOf(".sfc-indicator-host[data-visible")
    );
    assert(/opacity:\s*0\s*!important/.test(base), "base rule must set opacity:0 !important");
    assert(/visibility:\s*hidden\s*!important/.test(base), "base rule must set visibility:hidden !important");

    // No bare opacity/visibility declarations anywhere: they would be dead.
    const offenders = css
      .split("\n")
      .filter((line) => /^\s*(opacity|visibility)\s*:/.test(line))
      .filter((line) => !line.includes("!important"));
    assert(
      offenders.length === 0,
      `these declarations are dead without !important: ${JSON.stringify(offenders)}`
    );
  });

  await test("the glyph is a close mark, not a direction arrow", async () => {
    const env = createEnvironment({ settings: { ...BASE, triggerDistance: 200 } });
    await loadScript(env);
    await swipe(env, { steps: 4, delta: 10 });
    const shadow = env.getShadow();
    assert(shadow[".glyph"].textContent === "✕", `expected ✕, got "${shadow[".glyph"].textContent}"`);
  });

  await test("the ring geometry always fits inside the chosen size", async () => {
    // The SVG viewBox, the circle radius and the CSS box are three places that
    // must agree; a mismatch quietly clips or shrinks the ring. The CSS box is
    // now variable-driven, so the invariant lives in the geometry function.
    const env = createEnvironment({ settings: { ...BASE, triggerDistance: 200, indicatorSize: 72 } });
    await loadScript(env);
    await swipe(env, { steps: 4, delta: 10 });

    const shadow = env.getShadow();
    const size = Number(shadow[".ring"].attributes.viewBox.split(" ")[2]);
    const radius = Number(shadow[".fill"].attributes.r);
    const stroke = Number(/stroke-width:\s*(\d+(?:\.\d+)?)/.exec(await readFile(CSS_PATH, "utf8"))?.[1]);
    assert(size === 72, `viewBox should follow the setting, got ${size}`);
    assert(
      radius + stroke / 2 <= size / 2 + 0.01,
      `ring overflows: radius ${radius} + stroke/2 ${stroke / 2} > ${size / 2}`
    );
    assert(
      Number(shadow[".pill"].style.width.replace("px", "")) === size,
      `pill width should be ${size}px, got ${shadow[".pill"].style.width}`
    );
  });

  await test("the size setting scales the pill, ring and viewBox together", async () => {
    const env = createEnvironment({
      settings: { ...BASE, triggerDistance: 200, indicatorSize: 64 }
    });
    await loadScript(env);
    await swipe(env, { steps: 4, delta: 10 });
    const shadow = env.getShadow();
    assert(
      shadow[".pill"].style.width === "64px",
      `pill width should be 64px, got ${shadow[".pill"].style.width}`
    );
    assert(
      shadow[".ring"].attributes.viewBox === "0 0 64 64",
      `viewBox should be 0 0 64 64, got ${shadow[".ring"].attributes.viewBox}`
    );
    // The circumference must match the new radius, or the ring fills wrong.
    const size = 64;
    const stroke = Number(
      /stroke-width:\s*(\d+(?:\.\d+)?)/.exec(await readFile(CSS_PATH, "utf8"))[1]
    );
    const expected = String(2 * Math.PI * ((size - stroke) / 2));
    assert(
      shadow[".fill"].style.strokeDasharray === expected,
      `dasharray should be ${expected}, got ${shadow[".fill"].style.strokeDasharray}`
    );
  });

  await test("the opacity setting is published to the stylesheet", async () => {
    const env = createEnvironment({
      settings: { ...BASE, triggerDistance: 200, indicatorOpacity: 55 }
    });
    await loadScript(env);
    await swipe(env, { steps: 4, delta: 10 });
    const shadow = env.getShadow();
    assert(
      shadow.host.style.getPropertyValue("--sfc-opacity") === "0.55",
      `opacity variable should be 0.55, got "${shadow.host.style.getPropertyValue("--sfc-opacity")}"`
    );
  });

  await test("the progress label can be switched off without losing the ring", async () => {
    const env = createEnvironment({
      settings: { ...BASE, triggerDistance: 200, showProgress: false }
    });
    await loadScript(env);
    await swipe(env, { steps: 4, delta: 10 });
    const shadow = env.getShadow();
    assert(
      shadow.host.dataset.showProgress === "false",
      "host must advertise the hidden label"
    );
    const offset = Number(shadow[".fill"].style.strokeDashoffset);
    assert(offset > 0, "ring must still be drawn without the label");
  });

  await test("a refused close still shows its reason when the label is off", async () => {
    // The reason is the whole point of that notice, so hiding the numeric
    // progress must not hide it.
    const env = createEnvironment({
      settings: { ...BASE, triggerDistance: 60, showProgress: false },
      respondToClose: () => ({ closed: false, reason: "pinned" })
    });
    await loadScript(env);
    await swipe(env, { steps: 8, delta: 10 });
    await sleep(60);
    const shadow = env.getShadow();
    assert(shadow.host.dataset.phase === "blocked", "should show the blocked phase");
    assert(
      shadow[".label"].textContent === "已固定，不关闭",
      `reason must still be set, got "${shadow[".label"].textContent}"`
    );
  });

  await test("changing appearance settings repaints the live indicator", async () => {
    // Settings are applied to an indicator that already exists, so the preview
    // matches without reloading the page.
    const env = createEnvironment({ settings: { ...BASE, triggerDistance: 200, indicatorSize: 40 } });
    await loadScript(env);
    await swipe(env, { steps: 4, delta: 10 });
    assert(env.getShadow()[".pill"].style.width === "40px", "initial size should be 40px");

    // Simulate the storage change the options page triggers. The harness's
    // add() stores the callback as `type` because addListener takes no event
    // name.
    for (const entry of env.storageListeners) {
      const handler = typeof entry.handler === "function" ? entry.handler : entry.type;
      if (typeof handler !== "function") continue;
      handler(
        { indicatorSize: { newValue: 56 }, indicatorOpacity: { newValue: 70 } },
        "sync"
      );
    }
    assert(
      env.getShadow()[".pill"].style.width === "56px",
      `live pill should resize, got ${env.getShadow()[".pill"].style.width}`
    );
    assert(
      env.getShadow().host.style.getPropertyValue("--sfc-opacity") === "0.7",
      "live opacity should update"
    );
  });

  const failed = results.filter((item) => !item.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) {
    for (const item of failed) console.log(` - ${item.name}: ${item.error}`);
  }
  // The extension keeps timers alive by design; end the run explicitly.
  process.exit(failed.length ? 1 : 0);
}

await main();