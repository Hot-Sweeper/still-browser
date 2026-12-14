// Still Search on the phone. The page itself is the computer's own
// (firefox/extension/newtab.js); this file runs first and connects it to the
// phone: searches go to SearXNG running inside the app (LocalSearch.kt, same
// address as on the computer), and to phone-engines.js while it is still
// starting, too slow, or when all its engines failed. History and site icons
// come from the app, and the page wears the app's theme. Summaries come from
// the computer's model, and from Gemma on the phone (OnDeviceModel.kt) when
// the computer does not answer or there is none.
//
// Nothing here may leave the page waiting: every question to the app has a
// short limit, and the settings from last time answer at once.
"use strict";
(() => {
  const SEARCH = "http://127.0.0.1:48230/";
  const LOCAL_LIMIT_MS = 8000;
  // The summary model's address when only the phone's Gemma writes them.
  const GEMMA = "http://still-gemma.invalid/";
  // How long the computer's model may take to start answering before the
  // phone's takes over; after a miss the phone answers for a while.
  const COMPUTER_LIMIT_MS = 4000;
  const COMPUTER_REST_MS = 90000;
  const root = document.documentElement;

  const store = {
    get: (key) => { try { return JSON.parse(localStorage.getItem(key) || "null"); } catch { return null; } },
    set: (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} }
  };
  const within = (promise, ms) => Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms))
  ]);

  // Two ways to the app: this page's own native messages, and the
  // extension's background script, whose port to the app is always open.
  // Whichever answered last time is asked first.
  let route = store.get("still-route") || "native";
  const viaNative = (message) => within(browser.runtime.sendNativeMessage("still", message), 900);
  const viaPort = (message) => within(browser.runtime.sendMessage({ still: message }), 4000)
    .then((answer) => { if (answer == null) throw new Error("no answer from the app"); return answer; });
  const ask = async (message) => {
    const order = route === "port" ? [["port", viaPort], ["native", viaNative]] : [["native", viaNative], ["port", viaPort]];
    let failure;
    for (const [name, send] of order) {
      try {
        const answer = await send(message);
        if (route !== name) { route = name; store.set("still-route", name); }
        return answer;
      } catch (error) { failure = error; }
    }
    throw failure;
  };

  // What went wrong reaches the computer with the app's other reports.
  const note = (text) => { ask({ type: "log", text: String(text).slice(0, 2000) }).catch(() => {}); };
  window.addEventListener("error", (event) => note(`page error: ${event.message} (${event.filename}:${event.lineno})`));
  window.addEventListener("unhandledrejection", (event) => note(`page rejection: ${event.reason?.stack || event.reason}`));

  // The theme from last time at once, then the app's current one.
  const theme = (name) => {
    if (!name) return;
    root.dataset.theme = name;
    store.set("still-theme-name", name);
  };
  theme(store.get("still-theme-name"));
  root.dataset.phone = "true";

  // The app's settings: last time's answer at once, a fresh one for next time.
  let config = store.get("still-config") || null;
  const freshConfig = ask({ type: "search-config" }).then((answer) => {
    config = answer || {};
    store.set("still-config", config);
    theme(config.theme);
    return config;
  }).catch((error) => { note(`search-config: ${error}`); return config || {}; });

  const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
  const aborted = () => new DOMException("The search was replaced.", "AbortError");
  const pageFetch = window.fetch.bind(window);
  let localQuietUntil = 0;

  // SearXNG on the phone, within a limit; null when it cannot answer well.
  async function local(url, signal) {
    if (Date.now() < localQuietUntil) return null;
    const known = config || await within(freshConfig, 1200).catch(() => ({}));
    if (known.local && known.local !== "Running" && known.local !== "Starting") return null;
    const started = performance.now();
    try {
      const limit = AbortSignal.timeout(LOCAL_LIMIT_MS);
      const response = await pageFetch(url, { signal: signal ? AbortSignal.any([signal, limit]) : limit, credentials: "omit", cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const answer = await response.json();
      if (answer.results?.length || !answer.unresponsive_engines?.length) return answer;
      note(`SearXNG had no results: ${JSON.stringify(answer.unresponsive_engines).slice(0, 300)}`);
      return null;
    } catch (error) {
      if (signal?.aborted) throw error;
      // Refused while it starts is normal; anything else is worth knowing.
      const waited = Math.round(performance.now() - started);
      if (waited > 300) note(`SearXNG did not answer (${waited} ms): ${error}`);
      localQuietUntil = Date.now() + (waited > 300 ? 60000 : 5000);
      return null;
    }
  }

  // Gemma on the phone, answering like the computer's model: the app is
  // asked for the answer as it grows, and it streams out as server events.
  async function gemma(init) {
    if (init.signal?.aborted) throw aborted();
    let body = {};
    try { body = JSON.parse(init.body || "{}"); } catch {}
    const started = await ask({ type: "gemma-start", messages: body.messages || [], max_tokens: body.max_tokens || 400 }).catch(() => null);
    if (!started?.id) return json({ error: started?.error || "unreachable" }, 503);
    const id = started.id;
    const stop = () => { ask({ type: "gemma-stop", id }).catch(() => {}); };
    init.signal?.addEventListener("abort", stop, { once: true });
    const encoder = new TextEncoder();
    const event = (data) => encoder.encode(`data: ${data}\n\n`);
    let from = 0;
    const stream = new ReadableStream({
      async pull(controller) {
        for (;;) {
          if (init.signal?.aborted) { controller.error(aborted()); return; }
          let part;
          try { part = await ask({ type: "gemma-read", id, from }); } catch (error) { stop(); controller.error(error); return; }
          if (part?.text) {
            from += part.text.length;
            controller.enqueue(event(JSON.stringify({ choices: [{ delta: { content: part.text } }] })));
          }
          if (part?.error && !part.text) { note(`gemma: ${part.error}`); controller.error(new Error(part.error)); return; }
          if (part?.done) { controller.enqueue(event("[DONE]")); controller.close(); return; }
          if (part?.text) return;
        }
      },
      cancel: stop
    });
    return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  }

  // The computer's model first, while it starts answering in time; the
  // phone's Gemma when it does not, or answers with an error.
  let computerRestUntil = 0;
  async function summary(input, init, known) {
    // Phone first: Gemma answers, the computer only when Gemma cannot start.
    if (known.gemma && known.gemmaFirst) {
      const own = await gemma(init);
      if (own.ok) return own;
      note("Gemma could not start, the computer answers");
      return pageFetch(input, init);
    }
    if (!known.gemma || Date.now() >= computerRestUntil) {
      const limit = new AbortController();
      const follow = () => limit.abort(init.signal.reason);
      init.signal?.addEventListener("abort", follow, { once: true });
      const timer = known.gemma ? setTimeout(() => limit.abort(new Error("too slow")), COMPUTER_LIMIT_MS) : 0;
      try {
        const response = await pageFetch(input, { ...init, signal: limit.signal });
        clearTimeout(timer);
        if (response.ok || !known.gemma) return response;
        note(`computer summary: HTTP ${response.status}, Gemma answers`);
      } catch (error) {
        clearTimeout(timer);
        if (init.signal?.aborted || !known.gemma) throw error;
        note(`computer summary: ${error?.message || error}, Gemma answers`);
      }
      computerRestUntil = Date.now() + COMPUTER_REST_MS;
    }
    return gemma(init);
  }

  window.fetch = async (input, init = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    if (/(^|\/)local-config\.json$/.test(url)) {
      const known = config || await within(freshConfig, 1500).catch(() => ({}));
      return json({ aiEndpoint: known.aiEndpoint || (known.gemma ? GEMMA : ""), searchUrl: "" });
    }
    if (/\/v1\/chat\/completions$/.test(url) && String(init.method || "").toUpperCase() === "POST") {
      if (url.startsWith(GEMMA)) return gemma(init);
      const known = config || await within(freshConfig, 1500).catch(() => ({}));
      return summary(input, init, known);
    }
    if (url.startsWith(SEARCH)) {
      if (init.signal?.aborted) throw aborted();
      const answer = await local(url, init.signal)
        ?? await globalThis.stillEngines.search(new URL(url).searchParams, init.signal);
      if (init.signal?.aborted) throw aborted();
      return json(answer);
    }
    return pageFetch(input, init);
  };

  globalThis.stillPhone = {
    history: (text) => ask({ type: "history-search", text }).then((answer) => answer?.items || [])
  };

  // Site icons the app knows (its own and the computer's) replace the letters.
  window.addEventListener("still-favicons-request", async (event) => {
    let urls = [];
    try { urls = JSON.parse(event.detail || "[]"); } catch {}
    if (!urls.length) return;
    const answer = await ask({ type: "icons", urls }).catch(() => null);
    if (answer?.icons) window.dispatchEvent(new CustomEvent("still-favicons", { detail: JSON.stringify(answer.icons) }));
  });

  // Swiping the results sideways goes to the next kind of results (All,
  // Images, Videos, News), as tapping its name does. The results follow
  // the finger, the underline glides along, and the last kind at either
  // end gives like a rubber band. A swipe that starts in a field, in
  // something that scrolls sideways or in the image preview stays its own.
  const swipeBetweenKinds = () => {
    const layout = document.querySelector("#layout");
    const tabs = document.querySelector("#tabs");
    const indicator = tabs?.querySelector(".tab-indicator");
    if (!layout || !tabs || !indicator) return;
    const motion = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    const EASE = "cubic-bezier(.16, 1, .3, 1)";
    const SLOP = 12;
    let touch = null;

    const kinds = () => [...tabs.querySelectorAll('[role="tab"]')];
    const sideways = (node) => {
      for (let n = node; n && n !== document.body; n = n.parentElement) {
        if (n.matches?.("input, textarea, select, .lightbox, [contenteditable]")) return true;
        const style = getComputedStyle(n);
        if (/(auto|scroll)/.test(style.overflowX) && n.scrollWidth > n.clientWidth + 2) return true;
      }
      return false;
    };
    const place = (left, width) => { indicator.style.transform = `translateX(${left}px) scaleX(${width / 100})`; };

    document.addEventListener("touchstart", (event) => {
      touch = null;
      if (root.dataset.view !== "results" || event.touches.length !== 1 || tabs.hidden) return;
      if (!document.querySelector("#lightbox")?.hidden || sideways(event.target)) return;
      const all = kinds();
      const from = all.findIndex((tab) => tab.getAttribute("aria-selected") === "true");
      if (from < 0) return;
      const t = event.touches[0];
      touch = { x: t.clientX, y: t.clientY, at: performance.now(), dx: 0, mode: null, all, from, last: [t.clientX, performance.now()], v: 0 };
    }, { passive: true });

    document.addEventListener("touchmove", (event) => {
      if (!touch || event.touches.length !== 1) return;
      const t = event.touches[0];
      const dx = t.clientX - touch.x;
      const dy = t.clientY - touch.y;
      if (!touch.mode) {
        if (Math.hypot(dx, dy) < SLOP) return;
        touch.mode = Math.abs(dx) > Math.abs(dy) * 1.3 ? "side" : "scroll";
        if (touch.mode === "side") { indicator.style.transition = "none"; layout.getAnimations().forEach((a) => a.cancel()); }
      }
      if (touch.mode !== "side") return;
      const now = performance.now();
      const [lastX, lastAt] = touch.last;
      if (now > lastAt) touch.v = 0.7 * ((t.clientX - lastX) / (now - lastAt)) + 0.3 * touch.v;
      touch.last = [t.clientX, now];
      const to = touch.from + (dx < 0 ? 1 : -1);
      // Past the first or last kind the results give a little, then hold.
      const edge = to < 0 || to >= touch.all.length;
      touch.dx = edge ? dx * 0.22 : dx;
      layout.style.transform = `translateX(${touch.dx}px)`;
      layout.style.opacity = String(1 - Math.min(Math.abs(touch.dx) / innerWidth, 1) * 0.5);
      if (!edge) {
        const a = touch.all[touch.from];
        const b = touch.all[to];
        const p = Math.min(Math.abs(dx) / (innerWidth * 0.6), 1);
        place(a.offsetLeft + (b.offsetLeft - a.offsetLeft) * p, a.offsetWidth + (b.offsetWidth - a.offsetWidth) * p);
      }
    }, { passive: true });

    const release = () => {
      const done = touch;
      touch = null;
      if (!done || done.mode !== "side") return;
      const to = done.from + (done.dx < 0 ? 1 : -1);
      const far = Math.abs(done.dx) > innerWidth * 0.22;
      const quick = Math.abs(done.v) > 0.35 && Math.sign(done.v) === Math.sign(done.dx);
      const go = to >= 0 && to < done.all.length && (far || quick);
      const start = { transform: `translateX(${done.dx}px)`, opacity: layout.style.opacity || "1" };
      layout.style.transform = "";
      layout.style.opacity = "";
      indicator.style.transition = "";
      if (!go) {
        // Back where it was: the underline returns to its kind.
        const a = done.all[done.from];
        place(a.offsetLeft, a.offsetWidth);
        if (motion) layout.animate([start, { transform: "none", opacity: 1 }], { duration: 320, easing: EASE });
        return;
      }
      const sign = done.dx < 0 ? -1 : 1;
      const out = () => {
        done.all[to].click();
        if (motion) layout.animate([{ transform: `translateX(${-sign * innerWidth * 0.18}px)`, opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 300, easing: EASE });
      };
      if (!motion) { out(); return; }
      const leaving = layout.animate([start, { transform: `translateX(${sign * innerWidth * 0.35}px)`, opacity: 0 }], { duration: 110, easing: "cubic-bezier(.4, 0, 1, 1)", fill: "forwards" });
      leaving.finished.catch(() => {}).then(() => { leaving.cancel(); out(); });
    };
    document.addEventListener("touchend", release, { passive: true });
    document.addEventListener("touchcancel", release, { passive: true });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", swipeBetweenKinds, { once: true });
  else swipeBetweenKinds();

  // The app's theme changed while this page was open.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") ask({ type: "search-config" }).then((answer) => { config = answer || config; theme(answer?.theme); }).catch(() => {});
  });
})();
