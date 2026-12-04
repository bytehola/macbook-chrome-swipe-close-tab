// Swipe Forward to Close
//
// Observes horizontal wheel input and leaves Chrome's own gestures alone. When
// the Navigation API says there is nowhere to go forward, swiping far enough
// closes the tab:
//
//   * the ring fills with distance as the fingers move,
//   * reaching the trigger distance closes immediately,
//   * letting go, pausing, or pulling back drops the gesture and hides the ring.
//
// There is deliberately no timing component. Any "hold for N ms" rule has to
// guess whether the fingers are still down, which a page cannot know, so it
// either fires at the natural end of every swipe or never fires at all.
// Distance is the one thing a page can measure reliably.
(() => {
  "use strict";

  const DEFAULTS = {
    enabled: true,
    invertDirection: false,
    triggerDistance: 200,
    showIndicator: true,
    indicatorSize: 40,
    showProgress: true,
    indicatorOpacity: 50,
    protectPinned: true,
    keepLastTab: true
  };

  const DISTANCE_MIN = 20;
  const DISTANCE_MAX = 400;
  // Pill diameter in CSS pixels. The ring radius and stroke are derived from it
  // so the geometry always fits whatever size is chosen.
  const SIZE_MIN = 28;
  const SIZE_MAX = 72;
  const OPACITY_MIN = 20;
  const OPACITY_MAX = 100;
  const RING_STROKE = 2.5;

  const HORIZONTAL_RATIO = 1.25;
  const AXIS_LOCK_MS = 250;
  // The ring appears once the swipe is clearly intentional rather than from the
  // first jittery pixel.
  const FIRST_PAINT_PX = 6;
  // Quiet this long means the swipe ended: the gesture is dropped and the ring
  // hidden. This is also what stops one swipe from adding onto the next.
  const GESTURE_IDLE_MS = 260;

  // Momentum tails decay in a dense burst. Recognising them stops a flick from
  // topping up a gesture that the fingers had already abandoned.
  const MOMENTUM_WINDOW = 4;
  const MOMENTUM_FLAT_RATIO = 0.94;
  const MOMENTUM_MIN_EVENTS = 3;
  const MOMENTUM_MIN_PEAK_PX = 8;
  const MOMENTUM_MAX_GAP_MS = 40;
  const MOMENTUM_DENSE_GAP_MS = 24;
  const MOMENTUM_PEAK_RATIO = 0.45;
  const MOMENTUM_SUPPRESS_MS = 250;

  const SCROLL_TOLERANCE = 2;
  const MIN_PINCH_SCALE = 1.01;
  const BACKWARD_EPS = 0.5;
  const CLOSE_COOLDOWN_MS = 700;
  const NAV_COOLDOWN_MS = 350;
  const INITIAL_COOLDOWN_MS = 150;
  const BLOCKED_NOTICE_MS = 1400;

  let settings = sanitizeSettings(DEFAULTS);
  let gesture = null;
  let idleTimer = null;
  let blockedTimer = null;
  let lastVerticalAt = -Infinity;
  let guardAttached = false;
  let suppressUntil = now() + initialCooldownMs();
  let indicator = null;

  void chrome.storage.sync.get(DEFAULTS).then((stored) => {
    settings = sanitizeSettings({ ...DEFAULTS, ...stored });
  }).catch(() => {
    // Keep the defaults if storage is unavailable.
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    const next = { ...settings };
    for (const [key, { newValue }] of Object.entries(changes)) {
      if (key in DEFAULTS) next[key] = newValue;
    }
    settings = sanitizeSettings(next);
    // A gesture in flight was measured against the old numbers; drop it rather
    // than let half of it apply the new ones.
    resetGesture();
    // Size, opacity and label visibility apply immediately, so the preview in
    // the options page matches what the next swipe will show.
    applyAppearance();
  });

  window.addEventListener("wheel", onWheel, { passive: true });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) noteNavigation();
  });
  window.addEventListener("pagehide", resetGesture);

  if (window.navigation && typeof window.navigation.addEventListener === "function") {
    window.navigation.addEventListener("currententrychange", (event) => {
      // replaceState / updateCurrentEntry only changes state; some SPAs do it
      // on every scroll and it must not keep resetting our gesture.
      if (event.navigationType === "replace") return;
      noteNavigation();
    });
  }

  // --- input ----------------------------------------------------------------

  function onWheel(event) {
    if (!settings.enabled || !event.isTrusted || event.ctrlKey) return;
    if (window.top !== window) return;

    const dx = toPixels(event.deltaX, event.deltaMode, "x");
    const dy = toPixels(event.deltaY, event.deltaMode, "y");
    const ax = Math.abs(dx);
    const ay = Math.abs(dy);

    // Vertical scrolling wins and also drops any horizontal gesture in flight.
    if (ay > 0.5 && ay > ax * HORIZONTAL_RATIO) {
      lastVerticalAt = event.timeStamp;
      resetGesture();
      return;
    }

    if (ax < BACKWARD_EPS || ax <= ay * HORIZONTAL_RATIO) return;

    const forward = settings.invertDirection ? dx < 0 : dx > 0;

    if (gesture === null) {
      if (!forward) return;
      startGesture(event, dx);
      return;
    }

    if (!gesture.canClose) {
      // Chrome owns this swipe; keep the object alive only long enough for the
      // idle timer to drop it.
      scheduleIdle();
      return;
    }

    // A momentum tail means the fingers already lifted. It must never add
    // distance, or a flick could close a tab. The native branch keeps no sample
    // history, so it has nothing to classify.
    if (gesture.canClose && isMomentum(event, ax)) {
      resetGesture();
      suppressUntil = now() + MOMENTUM_SUPPRESS_MS;
      return;
    }

    scheduleIdle();

    if (!forward) {
      // Pulling back retracts the swipe.
      gesture.total -= ax;
      if (gesture.total <= 0) {
        resetGesture();
        return;
      }
      render();
      return;
    }

    gesture.total += ax;
    render();

    if (gesture.total >= settings.triggerDistance) closeNow();
  }

  function startGesture(event, dx) {
    if (now() < suppressUntil) return;
    if (event.defaultPrevented) return;
    if (event.timeStamp - lastVerticalAt < AXIS_LOCK_MS) return;
    if (isPinchPanArea(dx)) return;
    if (isInHorizontalScrollArea(event, dx)) return;

    // There is somewhere to go: Chrome's native gesture owns this swipe, and it
    // draws its own arrow. If the Navigation API is unavailable, do not guess.
    if (readCanGoForward() !== false) {
      // A native swipe that never reaches Chrome's own threshold produces no
      // navigation, so nothing else would clear this. The idle timer keeps the
      // extension responsive afterwards.
      gesture = { canClose: false, total: 0 };
      scheduleIdle();
      return;
    }

    gesture = {
      canClose: true,
      total: Math.abs(dx),
      startKey: currentEntryKey(),
      recent: [Math.abs(dx)],
      recentGaps: [],
      lastSampleAt: null,
      peak: Math.abs(dx),
      cache: null
    };
    engageGuard();
    render();

    if (gesture.total >= settings.triggerDistance) closeNow();
  }

  // --- lifecycle ------------------------------------------------------------

  function scheduleIdle() {
    clearTimer("idleTimer");
    idleTimer = setTimeout(() => {
      idleTimer = null;
      // Input stopped: the swipe is over. Dropping it here is what removes the
      // ring instead of leaving it stuck on screen.
      resetGesture();
    }, GESTURE_IDLE_MS);
  }

  function resetGesture() {
    clearTimer("idleTimer");
    clearTimer("blockedTimer");
    gesture = null;
    hideIndicator();
    if (guardAttached) {
      window.removeEventListener("wheel", guardWheel);
      guardAttached = false;
    }
  }

  function noteNavigation() {
    resetGesture();
    suppressUntil = now() + NAV_COOLDOWN_MS;
  }

  function closeNow() {
    if (!gesture || !gesture.canClose) return;
    if (gesture.total < settings.triggerDistance) return;

    const startKey = gesture.startKey;
    resetGesture();

    // Re-check at the moment of action: the page may have navigated while the
    // gesture was in progress.
    const nav = window.navigation;
    if (!nav || nav.canGoForward !== false) return;

    const key = nav.currentEntry && nav.currentEntry.key;
    if (startKey !== null && typeof key === "string" && key !== startKey) return;

    suppressUntil = now() + CLOSE_COOLDOWN_MS;
    try {
      chrome.runtime.sendMessage({ type: "forward-dead-end" }, (response) => {
        // Reading lastError marks the callback's error as handled.
        const failure = chrome.runtime.lastError;
        if (failure) return;
        if (!response || response.closed) return;
        // The worker refused (pinned tab, last tab in the window, disabled).
        // Explain it instead of leaving the swipe looking broken. The cooldown
        // is shortened rather than cleared: clearing it would let the leftover
        // events of this same swipe immediately start a new gesture and wipe
        // the notice before it could be read.
        suppressUntil = now() + GESTURE_IDLE_MS;
        showBlockedReason(response.reason);
      });
    } catch {
      // The extension was reloaded and this content script is orphaned.
    }
  }

  function clearTimer(name) {
    if (name === "idleTimer") {
      clearTimeout(idleTimer);
      idleTimer = null;
    } else if (name === "blockedTimer") {
      clearTimeout(blockedTimer);
      blockedTimer = null;
    }
  }

  // --- momentum -------------------------------------------------------------

  // Decide whether the current input is the inertial tail of a fling rather
  // than fingers still driving the swipe.
  //
  // The authoritative signal is `momentum === true`, which Chromium sets from
  // NSEvent.momentumPhase. Without it, shape and timing are all that remain: a
  // tail is a dense burst of strictly shrinking samples that has dropped well
  // below this gesture's peak. A finger that is merely slowing down keeps most
  // of its speed and contains a bump or a plateau, so it does not qualify.
  function isMomentum(event, ax) {
    if (event.momentum === true) return true;

    const g = gesture;
    if (!g) return false;

    const nowAt = event.timeStamp;
    const previousAt = g.lastSampleAt;
    g.lastSampleAt = nowAt;

    const interval = previousAt === null ? Infinity : nowAt - previousAt;
    if (interval > MOMENTUM_MAX_GAP_MS) {
      g.recent.length = 0;
      g.recentGaps.length = 0;
    } else {
      g.recentGaps.push(interval);
      if (g.recentGaps.length > MOMENTUM_WINDOW) g.recentGaps.shift();
    }

    g.peak = Math.max(g.peak, ax);
    g.recent.push(ax);
    if (g.recent.length > MOMENTUM_WINDOW) g.recent.shift();
    if (g.recent.length < MOMENTUM_MIN_EVENTS) return false;

    // Only a gesture that was moving quickly can be coasting at all.
    if (g.peak < MOMENTUM_MIN_PEAK_PX) return false;

    // A tail is a dense stream; resting input is sparse.
    if (g.recentGaps.length < MOMENTUM_MIN_EVENTS - 1) return false;
    for (const gap of g.recentGaps) {
      if (!(gap <= MOMENTUM_DENSE_GAP_MS)) return false;
    }

    if (ax >= g.peak * MOMENTUM_PEAK_RATIO) return false;

    for (let i = 1; i < g.recent.length; i += 1) {
      if (g.recent[i] >= g.recent[i - 1] * MOMENTUM_FLAT_RATIO) return false;
    }

    return true;
  }

  // --- native-gesture guard -------------------------------------------------

  function engageGuard() {
    if (guardAttached) return;
    guardAttached = true;
    window.addEventListener("wheel", guardWheel, { passive: false });
  }

  // Stop Chrome's overscroll handler from swallowing the rest of a dead-end
  // swipe. Attached only while a close gesture is alive.
  function guardWheel(event) {
    if (!gesture || !gesture.canClose || !event.isTrusted || event.ctrlKey) {
      return;
    }

    const dx = toPixels(event.deltaX, event.deltaMode, "x");
    const dy = toPixels(event.deltaY, event.deltaMode, "y");
    const ax = Math.abs(dx);
    const ay = Math.abs(dy);
    if (ax < BACKWARD_EPS || ax <= ay * HORIZONTAL_RATIO) return;

    const forward = settings.invertDirection ? dx < 0 : dx > 0;
    if (!forward) return;

    if (isInHorizontalScrollArea(event, dx)) {
      resetGesture();
      return;
    }

    if (event.cancelable) event.preventDefault();
  }

  // --- indicator ------------------------------------------------------------

  // Derive every box from the configured size so the ring and glyph always fit
  // whatever diameter the user picked. Kept in one place because the SVG
  // viewBox, the circle radius and the CSS box must agree.
  function geometry() {
    const size = settings.indicatorSize;
    const radius = (size - RING_STROKE) / 2;
    return {
      size,
      radius,
      length: 2 * Math.PI * radius,
      glyphSize: Math.max(11, Math.round(size * 0.35))
    };
  }

  function ensureIndicator() {
    if (indicator) return indicator;

    // Plain DOM (no shadow root) so the stylesheet can come from the manifest.
    // A <style> inside a shadow root is still a page document style and would
    // be blocked by a strict style-src CSP; a manifest sheet is not.
    const host = document.createElement("div");
    host.className = "sfc-indicator-host";
    host.dataset.visible = "false";
    host.dataset.phase = "travel";
    host.dataset.side = "right";
    // The label can be switched off, so the wrap gets a flag rather than the
    // label being removed and re-added later.
    host.dataset.showProgress = String(settings.showProgress);
    host.innerHTML = `
      <div class="sfc-indicator-wrap">
        <div class="sfc-pill">
          <svg class="sfc-ring" aria-hidden="true">
            <circle class="sfc-ring-track"></circle>
            <circle class="sfc-ring-fill"></circle>
          </svg>
          <span class="sfc-glyph">✕</span>
        </div>
        <span class="sfc-label"></span>
      </div>`;

    (document.body || document.documentElement).appendChild(host);

    indicator = {
      host,
      pill: host.querySelector(".sfc-pill"),
      ring: host.querySelector(".sfc-ring"),
      track: host.querySelector(".sfc-ring-track"),
      fill: host.querySelector(".sfc-ring-fill"),
      glyph: host.querySelector(".sfc-glyph"),
      label: host.querySelector(".sfc-label"),
      appliedSize: 0,
      appliedOpacity: 0
    };

    applyAppearance();
    return indicator;
  }

  // Push size, opacity and label visibility onto the live element. Called when
  // the indicator is created and again whenever settings change, so the user
  // sees the result without having to reload the page.
  function applyAppearance() {
    if (!indicator) return;

    const { size, radius, length, glyphSize } = geometry();
    const ui = indicator;
    ui.host.dataset.showProgress = String(settings.showProgress);

    if (ui.appliedSize !== size || ui.appliedOpacity !== settings.indicatorOpacity) {
      ui.appliedSize = size;
      ui.appliedOpacity = settings.indicatorOpacity;

      ui.pill.style.width = `${size}px`;
      ui.pill.style.height = `${size}px`;
      ui.ring.style.width = `${size}px`;
      ui.ring.style.height = `${size}px`;
      ui.ring.setAttribute("viewBox", `0 0 ${size} ${size}`);
      ui.track.setAttribute("cx", String(size / 2));
      ui.track.setAttribute("cy", String(size / 2));
      ui.track.setAttribute("r", String(radius));
      ui.fill.setAttribute("cx", String(size / 2));
      ui.fill.setAttribute("cy", String(size / 2));
      ui.fill.setAttribute("r", String(radius));
      ui.fill.style.strokeDasharray = String(length);
      ui.fill.style.strokeDashoffset = String(length);
      ui.glyph.style.fontSize = `${glyphSize}px`;

      // Opacity is driven from script because the pill colour already uses a
      // translucent background; scaling the host keeps one number meaningful.
      ui.host.style.setProperty(
        "--sfc-opacity",
        String(settings.indicatorOpacity / 100)
      );
      ui.host.style.setProperty("--sfc-size", `${size}px`);
    }
  }

  // The ring fills with travelled distance. Reaching the end is the action.
  function render() {
    if (!settings.showIndicator || !gesture || !gesture.canClose) return;

    if (gesture.total < FIRST_PAINT_PX) {
      hideIndicator();
      return;
    }

    const ui = ensureIndicator();
    applyAppearance();

    const { length } = geometry();
    const side = settings.invertDirection ? "left" : "right";
    const progress = Math.min(1, gesture.total / settings.triggerDistance);

    ui.host.dataset.side = side;
    ui.host.dataset.phase = "travel";
    ui.host.dataset.visible = "true";
    ui.glyph.textContent = "✕";
    if (settings.showProgress) {
      ui.label.textContent =
        `${Math.round(gesture.total)} / ${settings.triggerDistance} px`;
    }

    ui.fill.style.transition = "none";
    ui.fill.style.strokeDashoffset = String(length * (1 - progress));
  }

  function hideIndicator() {
    if (!indicator) return;
    // Only flip the visibility flag. The ring keeps its last geometry so the
    // 0.5s fade-out dissolves the shape the user was just looking at, instead
    // of blanking it first and fading an empty circle. render() rewrites the
    // offset on the next gesture.
    indicator.host.dataset.visible = "false";
    indicator.host.dataset.phase = "travel";
  }

  // The worker declined the close (pinned tab, last tab in the window, or the
  // extension was disabled between the gesture and the action). Say so briefly
  // so the swipe does not look broken.
  function showBlockedReason(reason) {
    if (!settings.showIndicator) return;
    const messages = {
      pinned: "已固定，不关闭",
      "last-tab": "窗口最后一个标签",
      disabled: "已停用",
      error: "无法关闭"
    };
    const text = messages[reason];
    if (!text) return;

    const ui = ensureIndicator();
    applyAppearance();
    ui.host.dataset.side = settings.invertDirection ? "left" : "right";
    ui.host.dataset.phase = "blocked";
    ui.host.dataset.visible = "true";
    ui.glyph.textContent = "–";
    // The reason is the whole point of this notice, so it shows even when the
    // numeric progress label is switched off.
    ui.label.textContent = text;
    ui.fill.style.transition = "none";
    ui.fill.style.strokeDashoffset = String(geometry().length);

    clearTimer("blockedTimer");
    blockedTimer = setTimeout(() => {
      blockedTimer = null;
      if (!gesture) hideIndicator();
    }, BLOCKED_NOTICE_MS);
  }

  // --- helpers --------------------------------------------------------------

  function now() {
    return performance.now();
  }

  function initialCooldownMs() {
    try {
      const navigationEntry = performance.getEntriesByType("navigation")[0];
      return navigationEntry && navigationEntry.type === "back_forward"
        ? NAV_COOLDOWN_MS
        : INITIAL_COOLDOWN_MS;
    } catch {
      return INITIAL_COOLDOWN_MS;
    }
  }

  function readCanGoForward() {
    const nav = window.navigation;
    return nav && typeof nav.canGoForward === "boolean"
      ? nav.canGoForward
      : null;
  }

  function currentEntryKey() {
    const entry = window.navigation && window.navigation.currentEntry;
    return entry && typeof entry.key === "string" ? entry.key : null;
  }

  function isInHorizontalScrollArea(event, dx) {
    const sign = dx < 0 ? -1 : 1;
    const cache = gesture && gesture.cache;

    if (
      cache &&
      cache.target === event.target &&
      cache.sign === sign &&
      event.timeStamp - cache.at < GESTURE_IDLE_MS
    ) {
      cache.at = event.timeStamp;
      return cache.blocked;
    }

    const blocked = computeHorizontalScrollArea(event.composedPath(), dx);
    if (gesture) {
      gesture.cache = {
        target: event.target,
        sign,
        at: event.timeStamp,
        blocked
      };
    }
    return blocked;
  }

  function computeHorizontalScrollArea(path, dx) {
    // Nested horizontal scrollers take priority even at their edge, matching
    // Chrome's own behavior and avoiding accidental tab closes over carousels.
    for (const node of path) {
      if (!(node instanceof Element) || node === document.documentElement) {
        continue;
      }

      const style = getComputedStyle(node);
      if (!/(auto|scroll|overlay)/.test(style.overflowX)) continue;

      if (node.scrollWidth - node.clientWidth > SCROLL_TOLERANCE) return true;
    }

    const root = document.scrollingElement;
    if (!root) return false;

    const rootStyle = getComputedStyle(root);
    if (
      rootStyle.overscrollBehaviorX === "none" ||
      rootStyle.overscrollBehaviorX === "contain"
    ) {
      // The page deliberately opted out of history navigation / scroll
      // chaining at the root.
      return true;
    }

    // overflow-x: hidden/clip means the user cannot scroll the document even
    // if its content is wider than the viewport. Do not let a wide hidden
    // layout swallow the close gesture.
    const htmlStyle = getComputedStyle(document.documentElement);
    const bodyStyle = document.body ? getComputedStyle(document.body) : null;
    const htmlOverflow = htmlStyle.overflowX;
    const bodyOverflow = bodyStyle ? bodyStyle.overflowX : "visible";
    const rootOverflowHidden =
      rootStyle.overflowX === "hidden" ||
      rootStyle.overflowX === "clip" ||
      htmlOverflow === "hidden" ||
      htmlOverflow === "clip" ||
      ((htmlOverflow === "visible" || htmlOverflow === "") &&
        (bodyOverflow === "hidden" || bodyOverflow === "clip"));
    if (rootOverflowHidden) return false;

    return canScrollHorizontally(root, dx);
  }

  function canScrollHorizontally(element, dx) {
    const maxScrollLeft = element.scrollWidth - element.clientWidth;
    if (maxScrollLeft <= SCROLL_TOLERANCE) return false;

    return dx < 0
      ? element.scrollLeft > SCROLL_TOLERANCE
      : element.scrollLeft < maxScrollLeft - SCROLL_TOLERANCE;
  }

  // While pinch-zoomed, a horizontal two-finger drag pans the visual viewport.
  // Yield only while there is still somewhere to pan in that direction.
  function isPinchPanArea(dx) {
    const viewport = window.visualViewport;
    const root = document.documentElement;
    if (!viewport || !root || viewport.scale <= MIN_PINCH_SCALE) return false;

    const maxOffsetLeft = root.clientWidth - viewport.width;
    if (maxOffsetLeft <= SCROLL_TOLERANCE) return false;

    return dx < 0
      ? viewport.offsetLeft > SCROLL_TOLERANCE
      : viewport.offsetLeft < maxOffsetLeft - SCROLL_TOLERANCE;
  }

  function sanitizeSettings(raw) {
    return {
      enabled: raw.enabled !== false,
      invertDirection: raw.invertDirection === true,
      triggerDistance: clampNumber(
        raw.triggerDistance, DISTANCE_MIN, DISTANCE_MAX, DEFAULTS.triggerDistance
      ),
      showIndicator: raw.showIndicator !== false,
      indicatorSize: clampNumber(
        raw.indicatorSize, SIZE_MIN, SIZE_MAX, DEFAULTS.indicatorSize
      ),
      showProgress: raw.showProgress !== false,
      indicatorOpacity: clampNumber(
        raw.indicatorOpacity, OPACITY_MIN, OPACITY_MAX, DEFAULTS.indicatorOpacity
      ),
      protectPinned: raw.protectPinned !== false,
      keepLastTab: raw.keepLastTab !== false
    };
  }

  function clampNumber(value, min, max, fallback) {
    const number = Math.round(Number(value));
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, number));
  }

  function toPixels(delta, deltaMode, axis) {
    if (deltaMode === 1) return delta * 16;
    if (deltaMode === 2) {
      return delta * (axis === "y" ? window.innerHeight : window.innerWidth);
    }
    return delta;
  }
})();