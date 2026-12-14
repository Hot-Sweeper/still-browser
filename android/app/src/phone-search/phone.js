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

  // The app's theme changed while this page was open.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") ask({ type: "search-config" }).then((answer) => { config = answer || config; theme(answer?.theme); }).catch(() => {});
  });
})();
