// Still Search on the phone. The page itself is the computer's own
// (firefox/extension/newtab.js); this file runs first and connects it to the
// phone: searches go to SearXNG running inside the app (LocalSearch.kt, same
// address as on the computer), and to phone-engines.js while it is still
// starting or when all its engines failed. History and site icons come from
// the app, and the page wears the app's theme. Summaries stream from the same model as on
// the computer (GridAPI over the tailnet); the computer itself is not needed.
"use strict";
(() => {
  const SEARCH = "http://127.0.0.1:48230/";
  const ask = (message) => browser.runtime.sendNativeMessage("still", message);
  const root = document.documentElement;

  // The theme from last time at once, then the app's current one.
  const theme = (name) => {
    if (!name) return;
    root.dataset.theme = name;
    try { localStorage.setItem("still-theme", name); } catch {}
  };
  try { theme(localStorage.getItem("still-theme")); } catch {}
  root.dataset.phone = "true";

  const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
  const aborted = () => new DOMException("The search was replaced.", "AbortError");
  const pageFetch = window.fetch.bind(window);

  window.fetch = async (input, init = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    if (/(^|\/)local-config\.json$/.test(url)) {
      const config = await ask({ type: "search-config" }).catch(() => ({}));
      theme(config.theme);
      return json({ aiEndpoint: config.aiEndpoint || "", searchUrl: "" });
    }
    if (url.startsWith(SEARCH)) {
      if (init.signal?.aborted) throw aborted();
      try {
        const local = await pageFetch(url, { signal: init.signal, credentials: "omit", cache: "no-store" });
        if (local.ok) {
          const answer = await local.json();
          if (answer.results?.length || !answer.unresponsive_engines?.length) return json(answer);
        }
      } catch (error) {
        if (init.signal?.aborted) throw error;
      }
      const answer = await globalThis.stillEngines.search(new URL(url).searchParams, init.signal);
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
    if (document.visibilityState === "visible") ask({ type: "search-config" }).then((config) => theme(config.theme)).catch(() => {});
  });
})();
