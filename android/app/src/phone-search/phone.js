// Still Search on the phone. The page itself is the computer's own
// (firefox/extension/newtab.js); this file runs first and connects it to the
// phone: searches go to SearXNG running inside the app (LocalSearch.kt, same
// address as on the computer), and to phone-engines.js while it is still
// starting, too slow, or when all its engines failed. History and site icons
// come from the app, and the page wears the app's theme.
//
// Nothing here may leave the page waiting: every question to the app has a
// short limit, and the settings from last time answer at once.
"use strict";
(() => {
  const SEARCH = "http://127.0.0.1:48230/";
  const LOCAL_LIMIT_MS = 8000;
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

  window.fetch = async (input, init = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    if (/(^|\/)local-config\.json$/.test(url)) {
      const known = config || await within(freshConfig, 1500).catch(() => ({}));
      return json({ aiEndpoint: known.aiEndpoint || "", searchUrl: "" });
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

  // The app's theme changed while this page was open.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") ask({ type: "search-config" }).then((answer) => { config = answer || config; theme(answer?.theme); }).catch(() => {});
  });
})();
