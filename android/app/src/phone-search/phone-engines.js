// Still Search's engines on the phone. On the computer a bundled SearXNG
// asks the search engines; SearXNG is a Python server and does not run on a
// phone, so this file does its job here, in the page: it asks DuckDuckGo and
// Bing (web), DuckDuckGo (images, videos, news) and Wikipedia (the topic
// panel) straight from the phone, without your cookies, and answers in
// SearXNG's own JSON, so the page (firefox/extension/newtab.js) is the same.
"use strict";
globalThis.stillEngines = (() => {
  const pageFetch = window.fetch.bind(window);
  const TIMEOUT_MS = 8000;
  const language = (navigator.language || "en").split("-")[0].toLowerCase();

  async function get(url, signal, { json = false, method = "GET", body } = {}) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const both = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const response = await pageFetch(url, {
      method, body, signal: both, cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer",
      headers: body ? { "Content-Type": "application/x-www-form-urlencoded" } : undefined
    });
    // 202 is DuckDuckGo's "too many searches" page: as good as a refusal.
    if (!response.ok || response.status === 202) throw Object.assign(new Error(`answered ${response.status}`), { status: response.status });
    return json ? response.json() : response.text();
  }

  const parse = (html) => new DOMParser().parseFromString(html, "text/html");
  const text = (node) => (node?.textContent || "").replace(/\s+/g, " ").trim();
  const plain = (html) => text(parse(`<p>${html || ""}</p>`).querySelector("p"));
  const key = (url) => { try { const u = new URL(url); return `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/$/, "")}${u.search}`; } catch { return url; } };

  // ------------------------------------------------------------- web

  // DuckDuckGo's page without scripts. Its links go through a redirect that
  // carries the real address in `uddg`.
  async function duckduckgo(q, page, signal) {
    const url = new URL("https://html.duckduckgo.com/html/");
    url.searchParams.set("q", q);
    if (page > 1) {
      const offset = 10 + (page - 2) * 15;
      url.searchParams.set("s", String(offset));
      url.searchParams.set("dc", String(offset + 1));
    }
    const doc = parse(await get(url, signal));
    if (doc.querySelector("form#challenge-form, .anomaly-modal")) throw Object.assign(new Error("challenge"), { status: 429 });
    return [...doc.querySelectorAll(".result:not(.result--ad)")].map((node) => {
      const link = node.querySelector("a.result__a");
      let href = link?.getAttribute("href") || "";
      if (href.startsWith("//")) href = `https:${href}`;
      try { const target = new URL(href).searchParams.get("uddg"); if (target) href = target; } catch {}
      return { url: href, title: text(link), content: text(node.querySelector(".result__snippet")), engine: "duckduckgo" };
    }).filter((item) => /^https?:/.test(item.url) && !/duckduckgo\.com\/y\.js/.test(item.url));
  }

  // Bing's links are sometimes a redirect with the address in `u`, base64 after "a1".
  function bingTarget(href) {
    try {
      const url = new URL(href, "https://www.bing.com/");
      if (url.hostname.endsWith("bing.com") && url.pathname.startsWith("/ck/")) {
        const u = url.searchParams.get("u") || "";
        const raw = atob(u.slice(2).replace(/-/g, "+").replace(/_/g, "/"));
        return /^https?:/.test(raw) ? raw : "";
      }
      return url.href;
    } catch { return ""; }
  }

  async function bing(q, page, signal) {
    const url = new URL("https://www.bing.com/search");
    url.searchParams.set("q", q);
    if (page > 1) url.searchParams.set("first", String((page - 1) * 10 + 1));
    const doc = parse(await get(url, signal));
    return [...doc.querySelectorAll("li.b_algo")].map((node) => {
      const heading = node.querySelector("h2");
      const link = heading?.closest("a") || heading?.querySelector("a") || node.querySelector(".b_algoheader a, a.tilk");
      return {
        url: bingTarget(link?.getAttribute("href") || ""),
        title: text(heading) || text(link),
        content: text(node.querySelector(".b_caption p, .b_lineclamp2, .b_lineclamp3, .b_lineclamp4, .b_algoSlug")),
        engine: "bing"
      };
    }).filter((item) => /^https?:/.test(item.url) && item.title);
  }

  // The topic panel: the Wikipedia article the query names, if it names one.
  async function wikipedia(q, signal) {
    const base = `https://${language}.wikipedia.org`;
    const found = await get(`${base}/w/api.php?action=opensearch&format=json&limit=1&namespace=0&origin=*&search=${encodeURIComponent(q)}`, signal, { json: true });
    const title = found?.[1]?.[0];
    if (!title) return null;
    const words = (value) => value.toLowerCase().replace(/\([^)]*\)/g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const wanted = new Set(words(q));
    const named = words(title);
    // Only when the article is what was asked about, not a loose match.
    if (!named.length || !named.every((word) => wanted.has(word))) return null;
    const summary = await get(`${base}/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, "_"))}`, signal, { json: true });
    if (!summary?.extract || summary.type === "disambiguation") return null;
    return {
      infobox: summary.title,
      content: summary.extract,
      img_src: summary.thumbnail?.source || "",
      urls: [{ title: "Wikipedia", url: summary.content_urls?.mobile?.page || summary.content_urls?.desktop?.page || `${base}/wiki/${encodeURIComponent(title)}` }],
      attributes: summary.description ? [{ label: "", value: summary.description }] : []
    };
  }

  async function related(q, signal) {
    const answer = await get(`https://duckduckgo.com/ac/?type=list&q=${encodeURIComponent(q)}`, signal, { json: true });
    return (answer?.[1] || []).filter((item) => item.toLowerCase() !== q.toLowerCase()).slice(0, 6);
  }

  // Both engines' lists, taking turns, the same page only once.
  function merge(lists) {
    const out = [];
    const seen = new Set();
    for (let i = 0; i < Math.max(0, ...lists.map((list) => list.length)); i++) {
      for (const list of lists) {
        const item = list[i];
        if (!item || seen.has(key(item.url))) continue;
        seen.add(key(item.url));
        out.push(item);
      }
    }
    return out;
  }

  // ------------------------------------------- images, videos, news

  // DuckDuckGo hands out a token per query before its image, video and news
  // lists answer (the app's extension adds the referrer those lists want).
  const tokens = new Map();
  async function token(q, signal) {
    if (tokens.has(q)) return tokens.get(q);
    const page = await get(`https://duckduckgo.com/?q=${encodeURIComponent(q)}&ia=web`, signal);
    const vqd = page.match(/vqd=["']?([\d-]+)/)?.[1];
    if (!vqd) throw Object.assign(new Error("no token"), { status: 429 });
    tokens.set(q, vqd);
    return vqd;
  }

  async function duckList(kind, q, page, signal) {
    const vqd = await token(q, signal);
    const url = new URL(`https://duckduckgo.com/${kind}.js`);
    for (const [name, value] of Object.entries({ l: "wt-wt", o: "json", q, vqd, p: "1", f: ",,,,,", noamp: "1" })) url.searchParams.set(name, value);
    if (page > 1) url.searchParams.set("s", String((page - 1) * (kind === "i" ? 50 : 30)));
    return (await get(url, signal, { json: true }))?.results || [];
  }

  const iso = (value) => { const date = typeof value === "number" ? new Date(value * 1000) : new Date(value || ""); return Number.isFinite(date.getTime()) ? date.toISOString() : ""; };

  const kinds = {
    async images(q, page, signal) {
      return (await duckList("i", q, page, signal)).map((r) => ({
        url: r.url, title: r.title, img_src: r.image, thumbnail_src: r.thumbnail,
        resolution: r.width && r.height ? `${r.width}x${r.height}` : "", source: (() => { try { return new URL(r.url).hostname.replace(/^www\./, ""); } catch { return ""; } })()
      }));
    },
    async videos(q, page, signal) {
      return (await duckList("v", q, page, signal)).map((r) => ({
        url: r.content, title: r.title, content: r.description, thumbnail: r.images?.medium || r.images?.large || "",
        length: r.duration || "", author: r.uploader || r.publisher || "", publishedDate: iso(r.published), source: r.publisher || ""
      }));
    },
    async news(q, page, signal) {
      return (await duckList("news", q, page, signal)).map((r) => ({
        url: r.url, title: r.title, content: plain(r.excerpt), thumbnail: r.image || "", publishedDate: iso(r.date), source: r.source || ""
      }));
    }
  };

  // ---------------------------------------------------------- answer

  /** One search, answered like SearXNG's /search?format=json. */
  async function search(params, signal) {
    const q = (params.get("q") || "").trim();
    const category = params.get("categories") || "general";
    const page = Math.max(1, Number(params.get("pageno")) || 1);
    const unresponsive = [];
    const settle = async (name, task) => {
      try { return await task; } catch (error) {
        if (signal?.aborted) throw error;
        unresponsive.push([name, error.status === 429 || error.status === 202 || error.status === 403 ? "too many requests" : String(error.message || error)]);
        return null;
      }
    };
    if (category !== "general") {
      const results = await settle("duckduckgo", (kinds[category] || kinds.images)(q, page, signal));
      return { query: q, results: (results || []).filter((item) => /^https?:/.test(item.url || "")), unresponsive_engines: unresponsive };
    }
    const [ddg, bingList, infobox, suggestions] = await Promise.all([
      settle("duckduckgo", duckduckgo(q, page, signal)),
      settle("bing", bing(q, page, signal)),
      page === 1 ? wikipedia(q, signal).catch(() => null) : null,
      page === 1 ? related(q, signal).catch(() => []) : []
    ]);
    return {
      query: q,
      results: merge([ddg || [], bingList || []]),
      infoboxes: infobox ? [infobox] : [],
      suggestions: suggestions || [],
      answers: [],
      corrections: [],
      unresponsive_engines: unresponsive
    };
  }

  return { search };
})();
