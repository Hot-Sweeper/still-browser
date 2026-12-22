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
    root.dataset.theme = root.dataset.stillTheme = name;
    store.set("still-theme-name", name);
  };
  theme(store.get("still-theme-name") || "oled");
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

  const isZoomed = () => (window.visualViewport?.scale || 1) > 1.02;

  // Results can arrive while a finger is down and take the place of what it
  // touched. Its events then go to that removed node alone, never up to the
  // document: the swipe would stop halfway and leave the page there.
  const keepHold = (target, move, end) => {
    const moved = (event) => { if (!target.isConnected) move(event); };
    const ended = (event) => {
      target.removeEventListener("touchmove", moved);
      target.removeEventListener("touchend", ended);
      target.removeEventListener("touchcancel", ended);
      if (!target.isConnected) end(event);
    };
    target.addEventListener("touchmove", moved, { passive: false });
    target.addEventListener("touchend", ended, { passive: true });
    target.addEventListener("touchcancel", ended, { passive: true });
  };

  // Swiping the results sideways goes to the next kind of results (All,
  // Images), as tapping its name does. The results follow the finger 1:1 on
  // transform only (no full-page opacity layer during drag), the underline
  // glides along, and the ends stretch on Still's rubber band.
  const swipeBetweenKinds = () => {
    const layout = document.querySelector("#layout");
    const tabs = document.querySelector("#tabs");
    const indicator = tabs?.querySelector(".tab-indicator");
    if (!layout || !tabs || !indicator) return;
    const motion = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    const EASE = "cubic-bezier(.16, 1, .3, 1)";
    const SLOP = 14;
    let touch = null;
    let frame = 0;
    // The animation that slid the last kind in; a new swipe takes over from it.
    let landing = null;

    const kinds = () => [...tabs.querySelectorAll('[role="tab"]:not([hidden])')];
    const sideways = (node) => {
      for (let n = node; n && n !== document.body; n = n.parentElement) {
        if (n.matches?.("input, textarea, select, .lightbox, [contenteditable]")) return true;
        const style = getComputedStyle(n);
        if (/(auto|scroll)/.test(style.overflowX) && n.scrollWidth > n.clientWidth + 2) return true;
      }
      return false;
    };
    const place = (left, width) => { indicator.style.transform = `translateX(${left}px) scaleX(${width / 100})`; };
    // Transform-only promotion avoids allocating a huge offscreen opacity surface.
    const lift = (on) => { layout.style.willChange = on ? "transform" : ""; };
    // The kinds next door are found as soon as a sideways swipe begins, so
    // the one you land on is usually there already.
    const prepare = (all, from) => {
      if (typeof cachedResults !== "function" || !current?.query) return;
      for (const index of [from - 1, from + 1]) {
        const kind = all[index]?.dataset.category;
        if (kind && !knownResults(current.query, kind)) cachedResults(current.query, kind).catch(() => {});
      }
    };

    // One change per screen frame, however many touch events arrive.
    const paint = () => {
      frame = 0;
      if (!touch || touch.mode !== "side") return;
      const { dx, geometry, from, to, edge } = touch;
      layout.style.transform = `translate3d(${dx}px, 0, 0)`;
      if (!edge) {
        const [aLeft, aWidth] = geometry[from];
        const [bLeft, bWidth] = geometry[to];
        const p = Math.min(Math.abs(touch.raw) / (innerWidth * 0.55), 1);
        place(aLeft + (bLeft - aLeft) * p, aWidth + (bWidth - aWidth) * p);
      }
    };

    const cancelSwipe = () => {
      const active = touch;
      touch = null;
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      if (!active || active.mode !== "side") return;
      layout.style.transform = "";
      indicator.style.transition = "";
      if (active.geometry) {
        const [left, width] = active.geometry[active.from];
        place(left, width);
      }
      lift(false);
    };

    document.addEventListener("touchstart", (event) => {
      cancelSwipe();
      if (root.dataset.view !== "results" || event.touches.length !== 1 || tabs.hidden || isZoomed()) return;
      if (!document.querySelector("#lightbox")?.hidden || sideways(event.target)) return;
      const all = kinds();
      const from = all.findIndex((tab) => tab.getAttribute("aria-selected") === "true");
      if (from < 0 || all.length < 2) return;
      const t = event.touches[0];
      touch = { x: t.clientX, y: t.clientY, dx: 0, raw: 0, mode: null, all, from, to: from, edge: false, geometry: null, last: [t.clientX, event.timeStamp], v: 0 };
      keepHold(event.target, follow, release);
    }, { passive: true });

    const follow = (event) => {
      if (!touch) return;
      if (event.touches.length !== 1 || isZoomed()) { cancelSwipe(); return; }
      const t = event.touches[0];
      const dx = t.clientX - touch.x;
      const dy = t.clientY - touch.y;
      if (!touch.mode) {
        if (Math.hypot(dx, dy) < SLOP) return;
        touch.mode = Math.abs(dx) > Math.abs(dy) * 1.25 ? "side" : "scroll";
        if (touch.mode === "side") {
          touch.geometry = touch.all.map((tab) => [tab.offsetLeft, tab.offsetWidth]);
          if (landing) { landing.cancel(); landing = null; }
          layout.getAnimations().forEach((a) => a.cancel());
          indicator.style.transition = "none";
          lift(true);
          prepare(touch.all, touch.from);
        }
      }
      if (touch.mode !== "side") return;
      if (event.cancelable) event.preventDefault();
      const now = event.timeStamp;
      const [lastX, lastAt] = touch.last;
      if (now > lastAt) touch.v = 0.7 * ((t.clientX - lastX) / (now - lastAt)) + 0.3 * touch.v;
      touch.last = [t.clientX, now];
      touch.to = touch.from + (dx < 0 ? 1 : -1);
      // Past the first or last kind the results stretch softly on Still's curve.
      touch.edge = touch.to < 0 || touch.to >= touch.all.length;
      touch.raw = dx;
      if (touch.edge) {
        const d = Math.abs(dx) / innerWidth;
        touch.dx = Math.sign(dx) * innerWidth * 0.14 * d / (d + 0.35);
      } else {
        touch.dx = dx;
      }
      if (!frame) frame = requestAnimationFrame(paint);
    };
    document.addEventListener("touchmove", follow, { passive: false });

    const release = () => {
      const done = touch;
      touch = null;
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      if (!done || done.mode !== "side") return;
      const to = done.from + (done.raw < 0 ? 1 : -1);
      const far = Math.abs(done.dx) > innerWidth * 0.20;
      const quick = Math.abs(done.v) > 0.30 && Math.sign(done.v) === Math.sign(done.raw);
      const go = to >= 0 && to < done.all.length && (far || quick);
      const start = { transform: `translate3d(${done.dx}px, 0, 0)` };
      layout.style.transform = "";
      indicator.style.transition = "";
      if (!go) {
        const [left, width] = done.geometry[done.from];
        place(left, width);
        if (!motion) { lift(false); return; }
        landing = layout.animate([start, { transform: "translate3d(0, 0, 0)" }], { duration: 260, easing: EASE });
        landing.finished.then(() => { if (landing) lift(false); }, () => {});
        return;
      }
      ask({ type: "haptic", kind: "segment" }).catch(() => {});
      const sign = done.raw < 0 ? -1 : 1;
      const arrive = () => {
        for (const node of document.querySelectorAll("#results .arrive")) node.classList.remove("arrive");
      };
      if (!motion) { done.all[to].click(); arrive(); lift(false); return; }
      // Out of the way quickly with the finger's speed, then swap the kept DOM
      // pane in under a millisecond and glide it in on transform only.
      const speed = Math.max(Math.abs(done.v), 0.85);
      const rest = Math.max(0, innerWidth * 0.42 - Math.abs(done.dx));
      const leaving = layout.animate([start, { transform: `translate3d(${sign * innerWidth * 0.42}px, 0, 0)`, opacity: 0 }],
        { duration: Math.round(Math.min(105, Math.max(55, rest / speed))), easing: "cubic-bezier(.3, 0, 1, 1)", fill: "forwards" });
      leaving.finished.then(() => {
        done.all[to].click();
        arrive();
        leaving.cancel();
        const coming = landing = layout.animate(
          [{ transform: `translate3d(${-sign * innerWidth * 0.22}px, 0, 0)`, opacity: 0 }, { transform: "translate3d(0, 0, 0)", opacity: 1 }],
          { duration: 260, easing: EASE }
        );
        coming.finished.then(() => { if (landing === coming) { landing = null; lift(false); } }, () => {});
      }, () => {});
    };
    document.addEventListener("touchend", release, { passive: true });
    document.addEventListener("touchcancel", release, { passive: true });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", swipeBetweenKinds, { once: true });
  else swipeBetweenKinds();

  // A search can bring a hundred videos or a few hundred images; building
  // them all at once held the page for about 100 ms, a stop in every swipe
  // to that kind. What fills the first screens is built at once, the rest a
  // dozen at a time when the phone is idle, after the results have slid in.
  const resultsInSteps = () => {
    const FIRST = { images: 16, general: 14, videos: 8, news: 12 };
    const STEP = 10;
    const render = window.renderPage;
    if (typeof render !== "function" || typeof masonryAdd !== "function") return;
    let queue = null;
    const idle = (fn) => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 600 }) : setTimeout(fn, 50));
    window.renderPage = function (data, query, category, page) {
      const first = FIRST[category];
      if (page !== 1 || !first || !Array.isArray(data?.results) || data.results.length <= first) return render.call(this, data, query, category, page);
      const rest = data.results.slice(first);
      const out = render.call(this, { ...data, results: data.results.slice(0, first) }, query, category, page);
      const mine = queue = { rest };
      const step = () => {
        if (queue !== mine || current.query !== query || current.category !== category || root.dataset.view !== "results") return;
        const chunk = mine.rest.splice(0, STEP);
        if (category === "images") {
          if (!masonry.grid?.isConnected) return;
          masonryAdd(chunk.map((item, index) => imageResult(item, first + index)).filter(Boolean), { animate: false });
        } else {
          // Built as a later page would be, placed before "More results".
          const { nodes } = render.call(this, { ...data, results: chunk, answers: [], corrections: [] }, query, category, 2);
          for (const node of nodes) node.classList?.remove("arrive");
          const before = results.querySelector(":scope > .more, :scope > .related");
          for (const node of nodes) results.insertBefore(node, before);
          requestIcons(results);
        }
        if (mine.rest.length) idle(step);
      };
      setTimeout(() => idle(step), 450);
      return { ...out, count: out.count + rest.length };
    };
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", resultsInSteps, { once: true });
  else resultsInSteps();

  // Pull down at the top of the results to focus the search bar (matching
  // Still Music's pull-to-search): the page follows the finger on a rubber
  // band, brightens the pill and ticks at 44 px, and focuses + selects the
  // query on release (or on a quick downward flick).
  const pullToSearch = () => {
    const page = document.querySelector("#page");
    const input = document.querySelector("#search-input");
    const pill = document.querySelector("#search-form .st-search");
    if (!page || !input || !pill) return;
    const motion = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    const EASE = "cubic-bezier(.16, 1, .3, 1)";
    const THRESHOLD = 44;
    const REACH = 200;
    const GIVE = 0.75;
    const FLICK_PX = 12;
    const FLICK_SPEED = 0.9;
    const SLOP = 10;
    const band = (x) => REACH * (1 - 1 / (x * GIVE / REACH + 1));

    let pull = null;
    let frame = 0;
    let landing = null;

    const paint = () => {
      frame = 0;
      if (!pull || pull.mode !== "pull") return;
      if (motion) page.style.transform = `translate3d(0, ${pull.shown}px, 0)`;
      pill.style.setProperty("--pull-lit", String(Math.min(1, pull.shown / THRESHOLD)));
    };

    const cancelPull = () => {
      const active = pull;
      pull = null;
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      if (!active || active.mode !== "pull") return;
      root.removeAttribute("data-pulling");
      root.removeAttribute("data-pull-armed");
      pill.style.removeProperty("--pull-lit");
      page.style.transform = "";
      page.style.willChange = "";
    };

    document.addEventListener("touchstart", (event) => {
      cancelPull();
      if (root.dataset.view !== "results" || event.touches.length !== 1 || scrollY > 1 || isZoomed()) return;
      if (!document.querySelector("#lightbox")?.hidden || document.activeElement === input) return;
      if (event.target.closest?.("#suggestions, input, textarea, select, [contenteditable]")) return;
      const t = event.touches[0];
      pull = { x: t.clientX, y: t.clientY, mode: null, shown: 0, armed: false, lastY: t.clientY, lastT: event.timeStamp, v: 0 };
      keepHold(event.target, follow, release);
    }, { passive: true });

    const follow = (event) => {
      if (!pull) return;
      if (event.touches.length !== 1 || isZoomed()) { cancelPull(); return; }
      const t = event.touches[0];
      const dx = t.clientX - pull.x;
      const dy = t.clientY - pull.y;
      if (!pull.mode) {
        if (scrollY > 1) { pull.mode = "other"; return; }
        if (Math.hypot(dx, dy) < SLOP) return;
        if (dy > 0 && dy > Math.abs(dx) * 1.3) {
          pull.mode = "pull";
          if (landing) { landing.cancel(); landing = null; }
          page.getAnimations().forEach((a) => a.cancel());
          if (motion) page.style.willChange = "transform";
          root.setAttribute("data-pulling", "");
        } else {
          pull.mode = "other";
          return;
        }
      }
      if (pull.mode !== "pull") return;
      if (event.cancelable) event.preventDefault();
      const raw = Math.max(0, dy - SLOP);
      pull.shown = motion ? band(raw) : Math.min(raw, THRESHOLD + 12);
      const dt = event.timeStamp - pull.lastT;
      if (dt > 0) pull.v = 0.7 * ((t.clientY - pull.lastY) / dt) + 0.3 * pull.v;
      pull.lastY = t.clientY;
      pull.lastT = event.timeStamp;
      const armed = pull.shown >= THRESHOLD;
      if (armed !== pull.armed) {
        pull.armed = armed;
        root.toggleAttribute("data-pull-armed", armed);
        ask({ type: "haptic", kind: armed ? "arm" : "disarm" }).catch(() => {});
      }
      if (!frame) frame = requestAnimationFrame(paint);
    };
    document.addEventListener("touchmove", follow, { passive: false });

    const release = (event) => {
      const done = pull;
      pull = null;
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      if (!done || done.mode !== "pull") return;
      const cancel = event.type === "touchcancel";
      root.removeAttribute("data-pulling");
      root.removeAttribute("data-pull-armed");
      pill.style.removeProperty("--pull-lit");
      const fire = !cancel && (done.armed || (done.shown >= FLICK_PX && done.v >= FLICK_SPEED));
      if (fire) {
        if (!done.armed) ask({ type: "haptic", kind: "arm" }).catch(() => {});
        root.removeAttribute("data-bar-away");
        input.focus({ preventScroll: true });
        if (input.value) input.select();
      }
      page.style.transform = "";
      if (motion && done.shown > 0.5) {
        const back = landing = page.animate(
          [{ transform: `translate3d(0, ${done.shown}px, 0)` }, { transform: "translate3d(0, 0, 0)" }],
          { duration: 320, easing: EASE }
        );
        back.finished.then(() => { if (landing === back) { landing = null; page.style.willChange = ""; } }, () => {});
      } else {
        page.style.willChange = "";
      }
    };
    document.addEventListener("touchend", release, { passive: true });
    document.addEventListener("touchcancel", release, { passive: true });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", pullToSearch, { once: true });
  else pullToSearch();

  // The bar over the results gives the page the room. The Still mark sits
  // beside the field only at the very top; reading down, the field steps
  // away, and scrolling back up brings it back as just the field. Typing
  // keeps it where it is.
  let lastY = scrollY;
  let travel = 0;
  const followScroll = () => {
    if (isZoomed()) return;
    const y = Math.max(0, scrollY);
    const dy = y - lastY;
    lastY = y;
    root.toggleAttribute("data-at-top", y < 12);
    // The field holds focus from the start (autofocus), so typing means its suggestions are open.
    const typing = !!document.querySelector("#suggestions:not([hidden])");
    if (y < 12 || typing || root.dataset.view !== "results") { root.removeAttribute("data-bar-away"); travel = 0; return; }
    travel = Math.sign(dy) === Math.sign(travel) ? travel + dy : dy;
    if (travel > 28 && !root.hasAttribute("data-bar-away")) {
      root.setAttribute("data-bar-away", "");
      if (document.activeElement?.id === "search-input") document.activeElement.blur();
    }
    else if (travel < -28) root.removeAttribute("data-bar-away");
  };
  addEventListener("scroll", followScroll, { passive: true });
  followScroll();

  // The app's theme changed while this page was open.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") ask({ type: "search-config" }).then((answer) => { config = answer || config; theme(answer?.theme); }).catch(() => {});
  });
})();
