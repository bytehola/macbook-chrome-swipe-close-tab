// Tests for options.js.
//
// Runs the real options script against a minimal DOM stub and drives the
// controls the way a user would: type into a field, click a stepper, flip a
// toggle, press reset. This layer was previously untested, which is how a
// missing LIMITS entry could leave the +/- buttons silently dead.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OPTIONS = path.join(ROOT, "src", "options.js");
const HTML = path.join(ROOT, "src", "options.html");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERT: ${message}`);
}

class StubElement {
  constructor(tag = "div", id = "") {
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.value = "";
    this.checked = false;
    this.textContent = "";
    this.style = {
      _values: {},
      setProperty(name, value) {
        this._values[name] = String(value);
      },
      getPropertyValue(name) {
        return this._values[name] ?? "";
      }
    };
    this.dataset = {};
    this.attributes = {};
    this.listeners = new Map();
    this.classList = {
      _set: new Set(),
      add: (name) => this.classList._set.add(name),
      remove: (name) => this.classList._set.delete(name),
      contains: (name) => this.classList._set.has(name)
    };
  }
  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(handler);
  }
  dispatch(type, extra = {}) {
    const event = {
      type,
      preventDefault() {},
      target: this,
      ...extra
    };
    for (const handler of this.listeners.get(type) ?? []) handler(event);
  }
  getAttribute(name) {
    return this.attributes[name] ?? null;
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
}

// Minimal document: only the ids and selectors options.js actually uses.
function createDocumentStub(html) {
  const ids = [
    "status", "dialFill", "dialFace", "sumDistance", "hintDistance",
    "hintSize", "hintOpacity", "reset",
    "enabled", "showIndicator", "showProgress", "invertDirection",
    "protectPinned", "keepLastTab",
    "triggerDistance", "indicatorSize", "indicatorOpacity"
  ];

  const elements = new Map();
  for (const id of ids) {
    const isToggle = /^(enabled|showIndicator|showProgress|invertDirection|protectPinned|keepLastTab)$/.test(id);
    const isButton = id === "reset";
    const el = new StubElement(isButton ? "button" : isToggle ? "input" : "input", id);
    // Seed the input defaults from the markup so the stub matches the page.
    const match = new RegExp(`id="${id}"[^>]*value="(\\d+)"`).exec(html);
    if (match) el.value = match[1];
    elements.set(id, el);
  }

  // Stepper buttons carry data-step and are queried with querySelectorAll.
  const stepButtons = [...html.matchAll(/data-step="([^"]+)"/g)].map((match) => {
    const button = new StubElement("button");
    button.dataset.step = match[1];
    return button;
  });

  const dial = new StubElement("div");
  dial.classList.add("dial");

  return {
    activeElement: null,
    getElementById: (id) => elements.get(id) ?? null,
    querySelectorAll: (selector) => (selector.includes("data-step") ? stepButtons : []),
    querySelector: (selector) => (selector === ".dial" ? dial : null),
    stepButtons,
    elements,
    dial
  };
}

async function createEnvironment({ stored = {} } = {}) {
  const html = await readFile(HTML, "utf8");
  const document = createDocumentStub(html);
  const writes = [];

  const chrome = {
    storage: {
      sync: {
        get: async (defaults) => ({ ...defaults, ...stored }),
        set: async (patch) => {
          writes.push({ ...patch });
        }
      }
    }
  };

  const window = {
    addEventListener() {}
  };

  const context = vm.createContext({
    window,
    document,
    chrome,
    setTimeout,
    clearTimeout,
    console,
    Number,
    String,
    Math,
    Object,
    RegExp,
    Boolean,
    Error
  });

  const code = await readFile(OPTIONS, "utf8");
  vm.runInContext(code, context, { filename: "options.js" });
  await sleep(60); // let the initial storage read resolve

  return { document, writes };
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

async function main() {
  await test("the markup and the script agree on every numeric field", async () => {
    // A control present in HTML but missing from LIMITS gets no listeners at
    // all: its stepper buttons do nothing and typing is ignored.
    const html = await readFile(HTML, "utf8");
    const script = await readFile(OPTIONS, "utf8");

    const ids = [...html.matchAll(/<input type="number" id="([^"]+)"/g)]
      .map((match) => match[1]);
    assert(ids.length > 0, "no number inputs found in the markup");

    for (const id of ids) {
      assert(
        new RegExp(`${id}:\\s*\\{\\s*min:`).test(script),
        `${id} has no entry in LIMITS, so its listeners are never bound`
      );
    }

    // Every stepper must point at a real, known field.
    for (const [, step] of html.matchAll(/data-step="([^"]+)"/g)) {
      const [key, delta] = step.split(":");
      assert(
        new RegExp(`${key}:\\s*\\{\\s*min:`).test(script),
        `stepper targets unknown field ${key}`
      );
      assert(Number.isFinite(Number(delta)), `stepper delta is not numeric: ${step}`);
    }
  });

  await test("every stepper moves its value by the declared amount", async () => {
    const env = await createEnvironment();

    for (const button of env.document.stepButtons) {
      const [key, delta] = button.dataset.step.split(":");
      const input = env.document.getElementById(key);
      const before = Number(input.value);
      button.dispatch("click");
      const after = Number(input.value);
      assert(
        after === before + Number(delta),
        `${key}: ${before} + ${delta} should be ${before + Number(delta)}, got ${after}`
      );
    }
  });

  await test("steppers clamp at the documented bounds", async () => {
    const env = await createEnvironment();
    const size = env.document.getElementById("indicatorSize");
    const dec = env.document.stepButtons.find(
      (button) => button.dataset.step === "indicatorSize:-4"
    );
    const inc = env.document.stepButtons.find(
      (button) => button.dataset.step === "indicatorSize:4"
    );

    for (let i = 0; i < 30; i += 1) dec.dispatch("click");
    assert(Number(size.value) === 28, `lower bound should be 28, got ${size.value}`);

    for (let i = 0; i < 40; i += 1) inc.dispatch("click");
    assert(Number(size.value) === 72, `upper bound should be 72, got ${size.value}`);
  });

  await test("a stepper click persists the new value", async () => {
    const env = await createEnvironment();
    const button = env.document.stepButtons.find(
      (button) => button.dataset.step === "indicatorOpacity:5"
    );
    button.dispatch("click");
    await sleep(300); // past the debounce

    const patch = env.writes.at(-1);
    assert(patch && patch.indicatorOpacity !== undefined,
      `expected indicatorOpacity to be written, got ${JSON.stringify(patch)}`);
    assert(patch.indicatorOpacity === 55, `expected 55, got ${patch.indicatorOpacity}`);
  });

  await test("typing an in-range number commits it", async () => {
    const env = await createEnvironment();
    const input = env.document.getElementById("indicatorSize");
    input.value = "60";
    input.dispatch("input");
    await sleep(300);

    const patch = env.writes.at(-1);
    assert(patch && patch.indicatorSize === 60,
      `expected indicatorSize 60 to be written, got ${JSON.stringify(patch)}`);
  });

  await test("out-of-range typing is ignored instead of saved", async () => {
    const env = await createEnvironment();
    const input = env.document.getElementById("indicatorSize");
    input.value = "999";
    input.dispatch("input");
    await sleep(300);
    assert(env.writes.length === 0, `nothing should be written, got ${JSON.stringify(env.writes)}`);
  });

  await test("blurring an emptied field restores the default", async () => {
    const env = await createEnvironment();
    const input = env.document.getElementById("indicatorSize");
    input.value = "";
    input.dispatch("blur");
    await sleep(300);
    assert(input.value === "40", `field should fall back to 40, got "${input.value}"`);
    const patch = env.writes.at(-1);
    assert(patch && patch.indicatorSize === 40, `default should be persisted, got ${JSON.stringify(patch)}`);
  });

  await test("arrow keys step the field", async () => {
    const env = await createEnvironment();
    const input = env.document.getElementById("indicatorSize");
    input.value = "40";
    input.dispatch("keydown", { key: "ArrowUp" });
    assert(input.value === "44", `ArrowUp should give 44, got ${input.value}`);
    input.dispatch("keydown", { key: "ArrowDown" });
    assert(input.value === "40", `ArrowDown should return to 40, got ${input.value}`);
  });

  await test("toggles persist immediately", async () => {
    const env = await createEnvironment();
    const toggle = env.document.getElementById("showProgress");
    toggle.checked = false;
    toggle.dispatch("change");
    await sleep(60);
    const patch = env.writes.at(-1);
    assert(patch && patch.showProgress === false,
      `expected showProgress false, got ${JSON.stringify(patch)}`);
  });

  await test("reset stores every default", async () => {
    const env = await createEnvironment({ stored: { indicatorSize: 64 } });
    env.document.getElementById("reset").dispatch("click");
    await sleep(80);
    const patch = env.writes.at(-1);
    assert(patch, "reset should write");
    assert(patch.indicatorSize === 40, `reset size should be 40, got ${patch.indicatorSize}`);
    assert(patch.indicatorOpacity === 50, `reset opacity should be 50, got ${patch.indicatorOpacity}`);
    assert(patch.triggerDistance === 200, `reset distance should be 200, got ${patch.triggerDistance}`);
  });

  await test("the opacity default agrees across script, markup and stylesheet", async () => {
    // Four places declare it: DEFAULTS in content.js and options.js, the input's
    // value attribute, and the CSS fallback variable. A drift between them shows
    // up as the popup displaying one thing and the ring rendering another.
    const script = await readFile(OPTIONS, "utf8");
    const html = await readFile(HTML, "utf8");
    const css = await readFile(
      path.join(ROOT, "src", "indicator.css"),
      "utf8"
    );
    const content = await readFile(
      path.join(ROOT, "src", "content.js"),
      "utf8"
    );

    const fromOptions = Number(/indicatorOpacity:\s*(\d+)/.exec(script)?.[1]);
    const fromContent = Number(/indicatorOpacity:\s*(\d+)/.exec(content)?.[1]);
    const fromMarkup = Number(
      /id="indicatorOpacity"[^>]*value="(\d+)"/.exec(html)?.[1]
    );
    const fromCss = Math.round(Number(/--sfc-opacity:\s*([\d.]+)/.exec(css)?.[1]) * 100);

    assert(fromOptions === 50, `options.js default should be 50, got ${fromOptions}`);
    assert(fromContent === 50, `content.js default should be 50, got ${fromContent}`);
    assert(fromMarkup === 50, `markup value should be 50, got ${fromMarkup}`);
    assert(fromCss === 50, `CSS fallback should be 0.5, got ${fromCss / 100}`);
  });

  await test("the manifest key yields a stable extension id", async () => {
    // The whole point of shipping a `key` is that the ID never changes, so the
    // manifest must carry one and Chrome's derivation must reproduce it.
    const manifest = JSON.parse(
      await readFile(path.join(ROOT, "src", "manifest.json"), "utf8")
    );
    assert(typeof manifest.key === "string" && manifest.key.length > 0,
      "manifest has no key field");

    const der = Buffer.from(manifest.key, "base64");
    assert(der.length > 0, "key is not valid base64");

    const digest = createHash("sha256").update(der).digest("hex").slice(0, 32);
    const id = [...digest]
      .map((nibble) => String.fromCharCode(97 + parseInt(nibble, 16)))
      .join("");
    assert(
      id === "mcfgligidjhfjengblpjdaigeaedmcmo",
      `derived id ${id} does not match the documented one`
    );
  });

  const failed = results.filter((item) => !item.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) {
    for (const item of failed) console.log(` - ${item.name}: ${item.error}`);
    process.exit(1);
  }
  process.exit(0);
}

await main();