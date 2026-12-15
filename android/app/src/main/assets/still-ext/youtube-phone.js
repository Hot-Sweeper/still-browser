// Still's YouTube on the phone (m.youtube.com): the desktop's look
// (firefox/DESIGN.md "YouTube") made for one hand. OLED black throughout,
// and on the home page Still's own header: the red glow, the wordmark, one
// round search field and the five feeds (Normal, Selective, Music,
// Subscriptions, History), switched with the pills or by swiping sideways.
// Normal keeps YouTube's own feed under the header; the other four are
// Still's lists. Selective and Music come from the same channel lists as
// the desktop (src/main.js, built into channel-catalog.json); the extension's
// background page reads their feeds. Watching stays focused: nothing is
// recommended under, after or over the video; under it are its description
// and the comments, as on the computer.
(() => {
  if (window.top !== window) return;
  const root = document.documentElement;
  if (!root || root.dataset.stillYoutube) return;
  root.dataset.stillYoutube = "phone";

  const DE = /^de\b/i.test(navigator.language || "");
  const T = DE ? {
    normal: "Normal", selective: "Ausgewählt", music: "Musik", subscriptions: "Abos", history: "Verlauf",
    search: "Auf YouTube suchen", go: "Suchen", feeds: "YouTube-Feeds", ai: "KI-Tipp",
    fromSubs: "Aus deinen Abos", empty: "Hier ist noch nichts.", failed: "Dieser Feed lädt gerade nicht.",
    retry: "Nochmal", signIn: "Melde dich bei YouTube an, damit deine Abos und dein Verlauf hier erscheinen.",
    home: "YouTube-Startseite", openChannel: (name) => `Kanal ${name} öffnen`, watched: (p) => `${p} % gesehen`
  } : {
    normal: "Normal", selective: "Selective", music: "Music", subscriptions: "Subscriptions", history: "History",
    search: "Search YouTube", go: "Search", feeds: "YouTube feeds", ai: "AI pick",
    fromSubs: "From subscriptions", empty: "Nothing here yet.", failed: "This feed isn't loading right now.",
    retry: "Try again", signIn: "Sign in to YouTube to see your subscriptions and history here.",
    home: "YouTube home", openChannel: (name) => `Open ${name} channel`, watched: (p) => `Watched ${p}%`
  };
  // The watch page speaks YouTube's language (its "mehr" and "Kommentare"), which can differ from the phone's.
  const W = () => /^de\b/i.test(root.lang || navigator.language || "")
    ? { about: "Beschreibung", more: "mehr", less: "Weniger anzeigen", noAbout: "Keine Beschreibung." }
    : { about: "Description", more: "more", less: "Show less", noAbout: "No description." };
  const MODES = ["normal", "selective", "music", "subscriptions", "history"];
  const AI_TERMS = /(?:\bai\b|\bki\b|artificial intelligence|künstliche intelligenz|machine learning|deep learning|\bllm(?:s)?\b|large language model|openai|anthropic|claude|chatgpt|\bgpt[-\s]?\d|gemini|gemma|google deepmind|qwen|mistral|llama|deepseek|hugging face|transformers?|diffusion|stable diffusion|flux|comfyui|ollama|local ai|local llm|lm studio|vllm|agentic|ai agent|computer use|multimodal|vision model|text.to.video|image generation|robotics|neural network)/i;
  const MUSIC_RELEASE = /\b(?:official\s+(?:music\s+)?(?:video|audio|visualizer)|music\s+video|lyric(?:s)?\s+video|visualizer|full\s+album|new\s+single)\b/i;
  const MUSIC_CHANNEL = /(?:\s-\sTopic|\bVEVO\b|\bRecords\b|\bMusic\b|\bSounds\b)$/i;
  const NOT_A_SONG = /\b(?:tutorial|review|reaction|breakdown|how\s+to|podcast|interview|behind\s+the\s+scenes)\b/i;
  const LOGO = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 493 110"><path fill="#FF0000" d="M154.8,17.5c-1.8-6.7-7.1-12-13.8-13.8c-12.1-3.3-60.8-3.3-60.8-3.3s-48.7,0-60.8,3.3 c-6.7,1.8-12,7.1-13.8,13.8C2.4,29.7,2.4,55,2.4,55s0,25.3,3.3,37.5c1.8,6.7,7.1,12,13.8,13.8c12.1,3.3,60.8,3.3,60.8,3.3 s48.7,0,60.8-3.3c6.7-1.8,12-7.1,13.8-13.8c3.3-12.1,3.3-37.5,3.3-37.5S158.1,29.7,154.8,17.5z"/><polygon fill="#FFFFFF" points="64.7,78.4 105.1,55 64.7,31.6 "/><path fill="#FFFFFF" d="M228.4,99.7c-3.1-2.1-5.3-5.3-6.6-9.7c-1.3-4.4-1.9-10.2-1.9-17.5v-9.9c0-7.3,0.7-13.3,2.2-17.7 c1.5-4.5,3.8-7.7,7-9.7c3.2-2,7.3-3.1,12.4-3.1c5,0,9.1,1,12.1,3.1c3,2.1,5.3,5.3,6.7,9.7c1.4,4.4,2.1,10.3,2.1,17.6v9.9 c0,7.3-0.7,13.1-2.1,17.5c-1.4,4.4-3.6,7.6-6.7,9.7c-3.1,2-7.3,3.1-12.5,3.1C235.7,102.8,231.5,101.7,228.4,99.7z M245.7,89 c0.9-2.2,1.3-5.9,1.3-10.9V56.8c0-4.9-0.4-8.5-1.3-10.7c-0.9-2.3-2.4-3.4-4.5-3.4c-2.1,0-3.5,1.1-4.4,3.4 c-0.9,2.3-1.3,5.8-1.3,10.7v21.3c0,5,0.4,8.7,1.2,10.9c0.8,2.2,2.3,3.3,4.5,3.3C243.3,92.3,244.8,91.2,245.7,89z"/><path fill="#FFFFFF" d="M464.9,72.7v3.5c0,4.4,0.1,7.7,0.4,9.9c0.3,2.2,0.8,3.8,1.6,4.8c0.8,1,2.1,1.5,3.8,1.5 c2.3,0,3.9-0.9,4.7-2.7c0.9-1.8,1.3-4.8,1.4-8.9l13.3,0.8c0.1,0.6,0.1,1.4,0.1,2.4c0,6.3-1.7,11-5.2,14.1 c-3.5,3.1-8.3,4.7-14.6,4.7c-7.6,0-12.9-2.4-15.9-7.1c-3-4.7-4.6-12.1-4.6-22V61.6c0-10.2,1.6-17.7,4.7-22.4 c3.2-4.7,8.6-7.1,16.2-7.1c5.3,0,9.3,1,12.1,2.9c2.8,1.9,4.8,4.9,6,9c1.2,4.1,1.7,9.7,1.7,16.9v11.7H464.9z M466.9,43.9 c-0.8,1-1.3,2.5-1.6,4.7c-0.3,2.2-0.4,5.5-0.4,10v4.9h11.2v-4.9c0-4.4-0.1-7.7-0.4-10c-0.3-2.3-0.8-3.9-1.6-4.8 c-0.8-0.9-2-1.4-3.6-1.4C468.8,42.5,467.6,43,466.9,43.9z"/><path fill="#FFFFFF" d="M191,71.4L173.5,8.2h15.3l6.1,28.6c1.6,7.1,2.7,13.1,3.5,18h0.4c0.5-3.6,1.7-9.5,3.5-17.9l6.3-28.7h15.3 l-17.7,63.1v30.3H191V71.4z"/><path fill="#FFFFFF" d="M312,33.4v68.3h-12l-1.3-8.4h-0.3c-3.3,6.3-8.2,9.5-14.7,9.5c-4.5,0-7.9-1.5-10-4.5 c-2.2-3-3.2-7.6-3.2-13.9v-51h15.4v50.1c0,3,0.3,5.2,1,6.5c0.7,1.3,1.8,1.9,3.3,1.9c1.3,0,2.6-0.4,3.8-1.2 c1.2-0.8,2.1-1.9,2.7-3.1V33.4H312z"/><path fill="#FFFFFF" d="M390.9,33.4v68.3h-12l-1.3-8.4h-0.3c-3.3,6.3-8.2,9.5-14.7,9.5c-4.5,0-7.9-1.5-10-4.5 c-2.2-3-3.2-7.6-3.2-13.9v-51h15.4v50.1c0,3,0.3,5.2,1,6.5c0.7,1.3,1.8,1.9,3.3,1.9c1.3,0,2.6-0.4,3.8-1.2 c1.2-0.8,2.1-1.9,2.7-3.1V33.4H390.9z"/><path fill="#FFFFFF" d="M353.8,20.6h-15.3v81.1h-15V20.6h-15.3V8.2h45.5V20.6z"/><path fill="#FFFFFF" d="M441.7,44.3c-0.9-4.3-2.4-7.4-4.5-9.4c-2.1-1.9-4.9-2.9-8.6-2.9c-2.8,0-5.5,0.8-7.9,2.4 c-2.5,1.6-4.3,3.7-5.7,6.3h-0.1l0-36h-14.8v96.9h12.7l1.6-6.5h0.3c1.2,2.3,3,4.1,5.3,5.5c2.4,1.3,5,2,7.9,2c5.2,0,9-2.4,11.5-7.2 c2.4-4.8,3.7-12.3,3.7-22.4V62.2C443.1,54.6,442.6,48.6,441.7,44.3z M427.6,72.2c0,5-0.2,8.9-0.6,11.7c-0.4,2.8-1.1,4.8-2.1,6 c-1,1.2-2.3,1.8-3.9,1.8c-1.3,0-2.4-0.3-3.5-0.9c-1.1-0.6-1.9-1.5-2.6-2.7V49.3c0.5-1.9,1.4-3.4,2.7-4.6c1.3-1.2,2.6-1.8,4.1-1.8 c1.6,0,2.8,0.6,3.6,1.8c0.9,1.2,1.4,3.3,1.8,6.2c0.3,2.9,0.5,7,0.5,12.4V72.2z"/></svg>');
  const ICON = {
    search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>',
    go: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>'
  };
  const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Always YouTube's dark palette, from the first paint (as on the desktop).
  const keepDark = () => {
    if (!root.hasAttribute("dark")) root.setAttribute("dark", "true");
    if (!root.hasAttribute("darker-dark-theme")) root.setAttribute("darker-dark-theme", "");
  };
  keepDark();
  new MutationObserver(keepDark).observe(root, { attributes: true, attributeFilter: ["dark", "darker-dark-theme"] });

  // The system bar above the page takes the page's colour: black, not YouTube's grey.
  const keepBlackBar = () => {
    const head = document.head;
    if (!head) return;
    for (const meta of head.querySelectorAll('meta[name="theme-color"]')) if (meta.content !== "#000000") meta.content = "#000000";
    if (!head.querySelector('meta[name="theme-color"]')) head.append(Object.assign(document.createElement("meta"), { name: "theme-color", content: "#000000" }));
  };
  document.addEventListener("DOMContentLoaded", () => {
    keepBlackBar();
    new MutationObserver(keepBlackBar).observe(document.head, { childList: true, subtree: true, attributes: true, attributeFilter: ["content"] });
  });

  let mode = "selective";
  try { const saved = localStorage.getItem("still-youtube-feed-mode"); if (MODES.includes(saved)) mode = saved; } catch {}

  // ---- Page data -------------------------------------------------------

  const clean = (value, limit = 300) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, limit);
  const norm = (value) => clean(value).toLowerCase();
  const text = (value) => clean(value?.simpleText || value?.content || value?.runs?.map((run) => run?.text).join(""), 500);
  const unescape = (raw) => raw.replace(/\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|([\s\S]))/g, (_, x, u, c) =>
    x ? String.fromCharCode(parseInt(x, 16)) : u ? String.fromCharCode(parseInt(u, 16))
      : ({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" })[c] ?? c);
  function pageData(html) {
    const quoted = html.match(/var ytInitialData = '([\s\S]*?)';<\/script>/);
    if (quoted) return JSON.parse(unescape(quoted[1]));
    const plain = html.match(/ytInitialData\s*=\s*(\{[\s\S]*?\});<\/script>/);
    return plain ? JSON.parse(plain[1]) : null;
  }
  const fetchPage = async (path) => {
    const page = typeof content !== "undefined" && content.fetch ? content.fetch.bind(content) : fetch;
    const response = await page(new URL(path, location.origin).href, { credentials: "include" });
    if (!response.ok) throw new Error(`${path}: ${response.status}`);
    return pageData(await response.text());
  };

  const avatars = new Map();
  try { for (const [key, url] of JSON.parse(localStorage.getItem("still-youtube-avatars") || "[]")) avatars.set(key, url); } catch {}
  let avatarsDirty = 0;
  function rememberAvatar(video) {
    if (!video.avatar || !video.channelId || avatars.get(video.channelId) === video.avatar) return;
    avatars.set(video.channelId, video.avatar);
    clearTimeout(avatarsDirty);
    avatarsDirty = setTimeout(() => {
      try { localStorage.setItem("still-youtube-avatars", JSON.stringify([...avatars].slice(-400))); } catch {}
    }, 1500);
  }
  // m.youtube.com writes picture addresses without the scheme ("//yt3.ggpht.com/...").
  const best = (list) => (Array.isArray(list) ? list : [])
    .map((item) => ({ ...item, url: String(item?.url || "").replace(/^\/\//, "https://") }))
    .filter((item) => /^https:\/\/(?:yt3\.(?:googleusercontent\.com|ggpht\.com)|i\.ytimg\.com)\//i.test(item?.url || ""))
    .sort((a, b) => (b.width * b.height || 0) - (a.width * a.height || 0))[0]?.url || "";

  function video(fields, source) {
    const id = clean(fields.id, 20);
    if (!/^[\w-]{11}$/.test(id) || !fields.title) return null;
    const result = {
      id, title: clean(fields.title, 300), channel: clean(fields.channel, 160), channelId: clean(fields.channelId, 40),
      channelUrl: fields.channelUrl || (fields.channelId ? `/channel/${fields.channelId}` : ""),
      avatar: fields.avatar || avatars.get(fields.channelId) || "", meta: clean(fields.meta, 200),
      duration: clean(fields.duration, 12), progress: Number(fields.progress) || 0,
      published: fields.published || "", source,
      thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`
    };
    rememberAvatar(result);
    return result;
  }

  // m.youtube.com's renderers (videoWithContext, compactVideo) and the newer lockups.
  function rendererVideo(r, source) {
    const run = r.shortBylineText?.runs?.[0] || r.longBylineText?.runs?.[0] || r.ownerText?.runs?.[0];
    const browse = run?.navigationEndpoint?.browseEndpoint;
    const views = text(r.shortViewCountText) || text(r.viewCountText);
    const overlays = r.thumbnailOverlays || [];
    return video({
      id: r.videoId,
      title: text(r.headline) || text(r.title),
      channel: run?.text,
      channelId: browse?.browseId,
      channelUrl: run?.navigationEndpoint?.commandMetadata?.webCommandMetadata?.url || browse?.canonicalBaseUrl,
      avatar: best(r.channelThumbnail?.channelThumbnailWithLinkRenderer?.thumbnail?.thumbnails
        || r.channelThumbnailSupportedRenderers?.channelThumbnailWithLinkRenderer?.thumbnail?.thumbnails
        || r.channelThumbnail?.thumbnails),
      meta: [views, text(r.publishedTimeText)].filter(Boolean).join(" · "),
      duration: text(r.lengthText) || text(overlays.find((o) => o.thumbnailOverlayTimeStatusRenderer)?.thumbnailOverlayTimeStatusRenderer?.text),
      progress: overlays.find((o) => o.thumbnailOverlayResumePlaybackRenderer)?.thumbnailOverlayResumePlaybackRenderer?.percentDurationWatched
    }, source);
  }
  function lockupVideo(m, source) {
    if (!m || (m.contentType && !/VIDEO/i.test(m.contentType))) return null;
    const meta = m.metadata?.lockupMetadataViewModel || {};
    const parts = (meta.metadata?.contentMetadataViewModel?.metadataRows || []).flatMap((row) => row?.metadataParts || []);
    const command = parts.flatMap((part) => part?.text?.commandRuns || []).map((run) => run?.onTap?.innertubeCommand).find((c) => c?.browseEndpoint);
    const overlays = (m.contentImage?.thumbnailViewModel || m.thumbnailViewModel)?.overlays || [];
    const words = parts.map((part) => clean(part?.text?.content, 160)).filter(Boolean);
    return video({
      id: m.contentId || m.videoId,
      title: meta.title?.content,
      channel: words[0],
      channelId: command?.browseEndpoint?.browseId,
      channelUrl: command?.commandMetadata?.webCommandMetadata?.url,
      avatar: best(meta.image?.decoratedAvatarViewModel?.avatar?.avatarViewModel?.image?.sources),
      meta: words.slice(1).join(" · "),
      duration: overlays.flatMap((o) => [...(o?.thumbnailOverlayBadgeViewModel?.thumbnailBadges || []), ...(o?.thumbnailBottomOverlayViewModel?.badges || [])])
        .map((badge) => badge?.thumbnailBadgeViewModel?.text).find((t) => /^\d+(?::\d{2}){1,2}$/.test(t || "")),
      progress: overlays.map((o) => o?.thumbnailBottomOverlayViewModel?.progressBar?.thumbnailOverlayProgressBarViewModel?.startPercent).find(Number.isFinite)
    }, source);
  }
  function videosIn(data, source) {
    const found = new Map();
    const seen = new WeakSet();
    const walk = (value, depth) => {
      if (!value || typeof value !== "object" || depth > 40 || seen.has(value)) return;
      seen.add(value);
      const r = value.videoWithContextRenderer || value.compactVideoRenderer || value.videoRenderer || value.gridVideoRenderer;
      const v = r ? rendererVideo(r, source) : value.lockupViewModel ? lockupVideo(value.lockupViewModel, source) : null;
      if (v && !found.has(v.id)) found.set(v.id, v);
      for (const child of Object.values(value)) walk(child, depth + 1);
    };
    walk(data, 0);
    return [...found.values()];
  }
  function subscribedChannels(data) {
    const channels = new Map();
    const seen = new WeakSet();
    const walk = (value, depth) => {
      if (!value || typeof value !== "object" || depth > 40 || seen.has(value)) return;
      seen.add(value);
      const r = value.channelListSubMenuAvatarRenderer;
      const id = r?.navigationEndpoint?.browseEndpoint?.browseId;
      if (id && /^UC[\w-]{22}$/.test(id)) {
        const avatar = best(r.thumbnail?.thumbnails);
        channels.set(id, { id, name: text(r.title) || r.accessibility?.accessibilityData?.label || "", avatar });
        if (avatar) rememberAvatar({ channelId: id, avatar });
      }
      for (const child of Object.values(value)) walk(child, depth + 1);
    };
    walk(data, 0);
    return [...channels.values()];
  }
  const isMusic = (v, known) => (known.has(v.channelId) || MUSIC_CHANNEL.test(v.channel) || MUSIC_RELEASE.test(v.title)) && !NOT_A_SONG.test(v.title);

  // ---- Feeds -----------------------------------------------------------

  const ask = (message) => browser.runtime.sendMessage({ youtube: message.kind, ...message }).catch(() => null);
  let catalog = null;
  const getCatalog = async () => catalog ||= (await ask({ kind: "catalog" })) || { learningChannels: [], musicChannels: [] };

  const feeds = new Map(); // mode -> { videos, state: "loading"|"ready"|"failed"|"signin", at }
  try {
    const saved = JSON.parse(sessionStorage.getItem("still-youtube-feeds") || "{}");
    for (const [key, feed] of Object.entries(saved)) feeds.set(key, { ...feed, at: 0 });
  } catch {}
  const keepFeeds = () => {
    try { sessionStorage.setItem("still-youtube-feeds", JSON.stringify(Object.fromEntries([...feeds].map(([k, f]) => [k, { videos: f.videos.slice(0, 120), state: f.state }])))); } catch {}
  };
  const loading = new Map();
  let subscribed = null; // [{id,name,avatar}] once known

  // A few of YouTube's own recommendations that are about AI, for Selective.
  function nativePicks() {
    const picks = [];
    for (const link of document.querySelectorAll('ytm-browse a[href*="/watch?v="]')) {
      const id = new URL(link.href, location.origin).searchParams.get("v");
      const card = link.closest("ytm-rich-item-renderer, ytm-video-with-context-renderer, ytm-media-item");
      const title = clean(card?.querySelector("h3, .media-item-headline")?.textContent || link.getAttribute("aria-label"));
      const channel = clean(card?.querySelector(".media-item-byline, ytm-badge-and-byline-renderer span")?.textContent);
      if (id && title && AI_TERMS.test(`${title} ${channel}`) && !picks.some((p) => p.id === id)) {
        const v = video({ id, title, channel, meta: "" }, "ai");
        if (v) picks.push(v);
      }
    }
    return picks;
  }

  // Channel pictures: the list of channels you follow carries them, so it is
  // read once per visit and Still's cards pick them up.
  let facesAsked = false;
  function askFaces() {
    if (facesAsked) return;
    facesAsked = true;
    try { if (sessionStorage.getItem("still-youtube-faces-2")) return; } catch {}
    fetchPage("/feed/subscriptions").then((data) => {
      subscribed = subscribedChannels(data);
      try { if (subscribed.length) sessionStorage.setItem("still-youtube-faces-2", "1"); } catch {}
      for (const feed of feeds.values()) for (const v of feed.videos) if (!v.avatar && avatars.has(v.channelId)) v.avatar = avatars.get(v.channelId);
      rendered = "";
      render();
    }).catch(() => {});
  }

  async function load(which, fresh = false) {
    const known = feeds.get(which);
    if (!fresh && known && known.state !== "failed" && Date.now() - known.at < 5 * 60_000) return;
    if (loading.has(which)) return loading.get(which);
    const job = (async () => {
      try {
        let videos = [];
        if (which === "selective" || which === "music") {
          const list = (await getCatalog())[which === "music" ? "musicChannels" : "learningChannels"] || [];
          const cached = await ask({ kind: "feed", channels: list, cached: true });
          if (cached?.videos?.length && !(feeds.get(which)?.videos?.length)) {
            feeds.set(which, { videos: shape(which, cached.videos), state: "ready", at: 0 });
            if (mode === which) render();
          }
          const result = await ask({ kind: "feed", channels: list });
          videos = shape(which, result?.videos || []);
          if (!videos.length && result?.failed?.length) throw new Error("feeds failed");
        } else if (which === "subscriptions") {
          const data = await fetchPage("/feed/subscriptions");
          subscribed = subscribedChannels(data);
          const first = videosIn(data, "subscription");
          if (!subscribed.length && !first.length) { feeds.set(which, { videos: [], state: "signin", at: Date.now() }); return; }
          const result = await ask({ kind: "feed", channels: subscribed.slice(0, 80) });
          const later = (result?.videos || []).slice().sort((a, b) => Date.parse(b.published) - Date.parse(a.published))
            .map((v) => video({ ...v, avatar: v.avatar || avatars.get(v.channelId) }, "subscription")).filter(Boolean);
          const ids = new Set(first.map((v) => v.id));
          videos = [...first, ...later.filter((v) => !ids.has(v.id))];
        } else if (which === "history") {
          const data = await fetchPage("/feed/history");
          videos = videosIn(data, "history");
          if (!videos.length) { feeds.set(which, { videos: [], state: "signin", at: Date.now() }); return; }
        }
        feeds.set(which, { videos: videos.slice(0, 200), state: "ready", at: Date.now() });
      } catch {
        const old = feeds.get(which);
        feeds.set(which, { videos: old?.videos || [], state: old?.videos?.length ? "ready" : "failed", at: Date.now() });
      } finally {
        loading.delete(which);
        keepFeeds();
        if (mode === which) render();
      }
    })();
    loading.set(which, job);
    if (mode === which) render();
    return job;
  }

  function shape(which, list) {
    const music = new Set((catalog?.musicChannels || []).map((c) => c.id));
    const videos = list.map((v) => video(v, which === "music" ? "music" : "selected")).filter(Boolean)
      .filter((v) => which !== "music" || isMusic(v, music) || music.has(v.channelId));
    if (which !== "selective") return videos;
    // As on the desktop: one of YouTube's own AI picks after every six.
    const picks = nativePicks().filter((p) => !videos.some((v) => v.id === p.id));
    const mixed = [];
    videos.forEach((v, i) => { mixed.push(v); if ((i + 1) % 6 === 0 && picks.length) mixed.push(picks.shift()); });
    return mixed.length ? mixed : picks;
  }

  // ---- Interface -------------------------------------------------------

  const el = (tag, attrs = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value == null || value === false) continue;
      if (key === "class") node.className = value;
      else if (key === "html") node.innerHTML = value; // only Still's own constant icons
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? "" : value);
    }
    node.append(...children.filter((child) => child != null));
    return node;
  };

  let home = null;
  let list = null;
  let pills = null;
  let pill = null;
  const modeButtons = () => [...pills.querySelectorAll("button[data-mode]")];
  // The pill is a white layer holding dark copies of the words, cut to the
  // pill's shape: halfway between two words, each letter is dark exactly
  // where the pill covers it. syncInk lines the copies up with the words.
  let inkWidth = 0;
  function syncInk() {
    if (!pill) return;
    inkWidth = pills.scrollWidth;
    pill.style.width = `${inkWidth}px`;
    modeButtons().forEach((button, k) => {
      const copy = pill.children[k];
      if (!copy) return;
      copy.classList.toggle("on", button.classList.contains("on"));
      Object.assign(copy.style, { left: `${button.offsetLeft}px`, top: `${button.offsetTop}px`, width: `${button.offsetWidth}px`, height: `${button.offsetHeight}px` });
    });
  }
  // Puts the pill at a place between the words: 1.4 is most of the way from
  // the second to the third. glide: on Still's segment slide, else at once.
  function placePill(at, glide) {
    if (!pill) return;
    const buttons = modeButtons();
    if (!buttons.length) return;
    const i = Math.max(0, Math.min(buttons.length - 1, Math.floor(at)));
    const j = Math.min(buttons.length - 1, i + 1);
    const f = Math.max(0, Math.min(1, at - i));
    const a = buttons[i], b = buttons[j];
    const x = a.offsetLeft + (b.offsetLeft - a.offsetLeft) * f;
    const w = a.offsetWidth + (b.offsetWidth - a.offsetWidth) * f;
    if (!w) return;
    if (!inkWidth) syncInk();
    const top = a.offsetTop, bottom = pills.clientHeight - top - a.offsetHeight;
    pill.classList.toggle("glide", !!glide && !reduced());
    pill.style.clipPath = `inset(${top}px ${inkWidth - x - w}px ${bottom}px ${x}px round 18px)`;
  }

  function build() {
    const input = el("input", { type: "search", name: "search_query", placeholder: T.search, "aria-label": T.search, enterkeyhint: "search", autocomplete: "off" });
    const submit = el("button", { type: "submit", "aria-label": T.go, hidden: true, html: ICON.go });
    input.addEventListener("input", () => { submit.hidden = !input.value.trim(); });
    const form = el("form", { class: "still-yt-search", role: "search", action: "/results", method: "get" },
      el("span", { class: "still-yt-lens", html: ICON.search }), input, submit);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const query = input.value.trim();
      if (!query) return input.focus();
      input.blur();
      location.assign(`/results?search_query=${encodeURIComponent(query)}`);
    });
    form.addEventListener("click", (event) => { if (event.target === form) input.focus(); });
    // The chosen feed's pill is one shape that slides between the words (like
    // Still's segmented control) and rides along while you swipe the feed.
    pill = el("span", { class: "still-yt-modes-pill", "aria-hidden": "true" }, ...MODES.map((key) => el("span", {}, T[key])));
    pills = el("nav", { class: "still-yt-modes", "aria-label": T.feeds }, pill,
      ...MODES.map((key) => el("button", { type: "button", "data-mode": key, "aria-pressed": "false", onclick: () => switchTo(key, 0) }, T[key])));
    list = el("section", { class: "still-yt-feed", "aria-live": "polite" });
    home = el("div", { id: "still-yt-home" },
      el("div", { class: "still-yt-hero" },
        el("a", { class: "still-yt-logo", href: "/", "aria-label": T.home }, el("img", { src: LOGO, alt: "YouTube", width: "493", height: "110" })),
        form, pills),
      list);
  }

  function card(v) {
    const picture = el("span", { class: "still-yt-picture" },
      el("img", { src: v.thumbnail, alt: "", loading: "lazy", decoding: "async", referrerpolicy: "no-referrer" }),
      v.duration ? el("span", { class: "still-yt-duration" }, v.duration) : null,
      v.progress > 0 ? el("span", { class: "still-yt-progress", role: "img", "aria-label": T.watched(Math.round(v.progress)), style: `--p:${Math.max(3, Math.min(100, v.progress))}%` }) : null);
    const initial = (v.channel || "?").trim().charAt(0).toUpperCase();
    const face = el(v.channelUrl ? "a" : "span", { class: "still-yt-avatar", href: v.channelUrl || null, "aria-label": v.channelUrl ? T.openChannel(v.channel) : null }, initial);
    if (v.avatar) {
      // Not lazy: the picture joins the card only once it has loaded, and a
      // lazy image outside the page never loads.
      const image = el("img", { src: v.avatar, alt: "", decoding: "async", referrerpolicy: "no-referrer" });
      image.addEventListener("load", () => { if (image.naturalWidth > 1) { face.textContent = ""; face.append(image); } });
    }
    const source = v.source === "ai" ? T.ai : v.source === "subscription" && mode !== "subscriptions" ? T.fromSubs : "";
    const when = /\b(?:ago|vor)\b/i.test(v.meta) ? "" : age(v.published);
    const meta = [v.channel, v.meta, when, source].filter(Boolean).join(" · ");
    return el("article", { class: "still-yt-card" },
      el("a", { class: "still-yt-watch", href: `/watch?v=${v.id}`, "aria-label": v.title }, picture),
      el("div", { class: "still-yt-details" }, face,
        el("a", { class: "still-yt-text", href: `/watch?v=${v.id}` }, el("h3", {}, v.title), el("p", {}, meta))));
  }

  const RELATIVE = new Intl.RelativeTimeFormat(DE ? "de" : "en", { numeric: "auto" });
  function age(published) {
    const time = Date.parse(published || "");
    if (!Number.isFinite(time)) return "";
    const minutes = (Date.now() - time) / 60_000;
    for (const [unit, size] of [["year", 525_600], ["month", 43_200], ["week", 10_080], ["day", 1_440], ["hour", 60], ["minute", 1]]) {
      if (minutes >= size) return RELATIVE.format(-Math.floor(minutes / size), unit);
    }
    return RELATIVE.format(0, "minute");
  }

  function skeleton() {
    return Array.from({ length: 4 }, () => el("article", { class: "still-yt-card still-yt-ghost", "aria-hidden": "true" },
      el("span", { class: "still-yt-picture" }), el("div", { class: "still-yt-details" }, el("span", { class: "still-yt-avatar" }), el("div", { class: "still-yt-text" }, el("i"), el("i")))));
  }

  let rendered = "";
  function render() {
    if (!home) return;
    root.classList.toggle("still-yt-own", mode !== "normal");
    for (const button of modeButtons()) {
      const on = button.dataset.mode === mode;
      button.classList.toggle("on", on);
      button.setAttribute("aria-pressed", String(on));
    }
    syncInk();
    if (mode === "normal") { list.replaceChildren(); rendered = "normal"; return; }
    const feed = feeds.get(mode);
    const busy = loading.has(mode);
    for (const v of feed?.videos || []) if (!v.avatar && avatars.has(v.channelId)) v.avatar = avatars.get(v.channelId);
    const signature = `${mode}|${feed?.state}|${busy}|${feed?.videos?.map((v) => v.id).join(",")}`;
    if (signature === rendered) return;
    rendered = signature;
    if (feed?.videos?.length) list.replaceChildren(...feed.videos.map(card));
    else if (busy || !feed) list.replaceChildren(...skeleton());
    else list.replaceChildren(el("div", { class: "still-yt-note" },
      el("p", {}, feed.state === "signin" ? T.signIn : feed.state === "failed" ? T.failed : T.empty),
      feed.state === "failed" ? el("button", { type: "button", onclick: () => load(mode, true) }, T.retry) : null));
  }

  function switchTo(next, direction) {
    if (!MODES.includes(next)) return;
    if (next !== mode) {
      mode = next;
      try { localStorage.setItem("still-youtube-feed-mode", mode); } catch {}
    }
    render();
    placePill(MODES.indexOf(mode), true);
    pills.querySelector(".on")?.scrollIntoView({ block: "nearest", inline: "center", behavior: reduced() ? "auto" : "smooth" });
    if (mode !== "normal") load(mode);
    if (direction) slideIn(direction);
  }

  // ---- Swiping between feeds (like Still Search's kinds) ---------------

  const target = () => (mode === "normal" ? document.querySelector("ytm-browse ytm-rich-grid-renderer, ytm-browse ytm-section-list-renderer") : list);
  function slideIn(direction) {
    const node = target();
    if (!node || reduced()) return;
    node.animate([{ transform: `translate3d(${direction * 28}%, 0, 0)`, opacity: 0 }, { transform: "translate3d(0, 0, 0)", opacity: 1 }],
      { duration: 320, easing: "cubic-bezier(.32,.72,0,1)" });
  }
  function scrollsSideways(node) {
    for (; node && node !== document.body; node = node.parentElement) {
      if (node.scrollWidth > node.clientWidth + 4 && /auto|scroll/.test(getComputedStyle(node).overflowX)) return true;
    }
    return false;
  }
  let touch = null;
  addEventListener("touchstart", (event) => {
    touch = null;
    if (!home?.isConnected || event.touches.length !== 1) return;
    const start = event.touches[0];
    const node = event.target;
    if (node.closest?.("input, textarea, .still-yt-hero, ytm-pivot-bar-renderer, [role=dialog], ytm-bottom-sheet-renderer") || scrollsSideways(node)) return;
    touch = { x: start.clientX, y: start.clientY, t: event.timeStamp, axis: "", node: null };
  }, { passive: true, capture: true });
  addEventListener("touchmove", (event) => {
    if (!touch) return;
    const point = event.touches[0];
    const dx = point.clientX - touch.x;
    const dy = point.clientY - touch.y;
    if (!touch.axis) {
      if (Math.hypot(dx, dy) < 10) return;
      touch.axis = Math.abs(dx) > Math.abs(dy) * 1.3 ? "x" : "y";
      if (touch.axis === "x") {
        touch.node = target();
        // Its own layer for the swipe: moving it is the compositor's job, no repaint.
        if (touch.node) touch.node.style.willChange = "transform, opacity";
        touch.from = dx;
      }
    }
    if (touch.axis !== "x" || !touch.node) return;
    event.preventDefault();
    touch.dx = dx - touch.from;
    touch.last = { x: point.clientX, t: event.timeStamp, prev: touch.last };
    // One write per frame, however often the finger reports.
    if (!touch.frame) touch.frame = requestAnimationFrame(() => paintSwipe(touch));
  }, { passive: false, capture: true });
  function paintSwipe(state) {
    if (!state) return;
    state.frame = 0;
    if (!state.node) return;
    const dx = state.dx || 0;
    const index = MODES.indexOf(mode);
    const edge = (dx > 0 && index === 0) || (dx < 0 && index === MODES.length - 1);
    state.node.style.transform = `translate3d(${edge ? dx * 0.22 : dx}px, 0, 0)`;
    state.node.style.opacity = String(1 - Math.min(0.5, Math.abs(dx) / innerWidth));
    // The pill rides along: a whole screen of swipe is one word over.
    const along = edge ? 0 : Math.max(-1, Math.min(1, -dx / innerWidth));
    placePill(index + along, false);
  }
  const release = (event) => {
    if (!touch || touch.axis !== "x" || !touch.node) { touch = null; return; }
    const state = touch;
    const { node, dx = 0 } = state;
    touch = null;
    if (state.frame) cancelAnimationFrame(state.frame);
    paintSwipe(state);
    const index = MODES.indexOf(mode);
    const step = dx < 0 ? 1 : -1;
    // The finger's speed over its last moments, in px/ms (a flick commits).
    let back = state.last;
    while (back?.prev && state.last.t - back.prev.t < 90) back = back.prev;
    const speed = back && state.last.t > back.t ? Math.abs(state.last.x - back.x) / (state.last.t - back.t) : 0;
    const next = MODES[index + step];
    const commit = next && (Math.abs(dx) > innerWidth * 0.28 || speed > 0.45);
    const settle = () => { node.style.transform = ""; node.style.opacity = ""; node.style.willChange = ""; };
    if (!commit || reduced()) {
      if (!commit && !reduced()) {
        node.animate([{ transform: node.style.transform, opacity: node.style.opacity }, { transform: "translate3d(0, 0, 0)", opacity: 1 }], { duration: 300, easing: "cubic-bezier(.32,.72,0,1)" });
      }
      settle();
      if (commit) switchTo(next, 0);
      else placePill(index, true);
      return;
    }
    // On its way: the pill glides to the new word at once, the page carries
    // on with the finger's speed and the next feed slides in behind it.
    placePill(index + step, true);
    const rest = innerWidth * 0.5 - Math.abs(dx);
    const ms = Math.round(Math.max(90, Math.min(200, rest / Math.max(speed, 1.2))));
    node.animate([{ transform: node.style.transform, opacity: node.style.opacity }, { transform: `translate3d(${-step * 50}%, 0, 0)`, opacity: 0 }],
      { duration: ms, easing: "cubic-bezier(.2,.6,.4,1)", fill: "forwards" }).finished.then((animation) => {
      requestAnimationFrame(() => {
        switchTo(next, step);
        settle();
        animation?.cancel?.();
      });
    });
  };
  addEventListener("touchend", release, { capture: true });
  addEventListener("touchcancel", release, { capture: true });

  // ---- Placing the header on the home page -----------------------------

  const isHome = () => location.pathname === "/";
  function place() {
    const onHome = isHome();
    root.classList.toggle("still-yt-home", onHome);
    if (!onHome) { root.classList.remove("still-yt-own"); home?.remove(); return; }
    // At once, before there is a body: YouTube's own feed never shows before Still's.
    root.classList.toggle("still-yt-own", mode !== "normal");
    if (!document.body) return;
    if (!home) {
      build();
      // Words change width when the font arrives or the screen turns: the pill follows.
      const follow = new ResizeObserver(() => { syncInk(); if (!touch) placePill(MODES.indexOf(mode), false); });
      for (const node of [pills, ...modeButtons()]) follow.observe(node);
    }
    const browse = document.querySelector("ytm-browse");
    const host = browse?.parentElement || document.querySelector("#app, ytm-app") || document.body;
    if (home.parentElement !== host || (browse && home.nextElementSibling !== browse)) host.insertBefore(home, browse || host.firstChild);
    render();
    requestAnimationFrame(() => placePill(MODES.indexOf(mode), false));
    if (mode !== "normal") load(mode);
    setTimeout(askFaces, 1500);
  }
  // ---- Watching: the description and the comments under the video -----
  // As on the computer: under the title and the buttons a box with the views,
  // the date and the description (three lines, a tap opens it all), then the
  // comments themselves. They are YouTube's own comment panel (replies, likes
  // and writing work as YouTube made them), opened once per video and laid
  // into the page instead of over it.

  const videoId = () => location.pathname === "/watch" ? new URL(location.href).searchParams.get("v") || "" : "";
  const abouts = new Map(); // video id -> { head, body: {content, commandRuns} } | "loading" | null
  function aboutIn(data) {
    let header = null; let body = null;
    const seen = new WeakSet();
    const walk = (value, depth) => {
      if (!value || typeof value !== "object" || depth > 30 || seen.has(value) || (header && body)) return;
      seen.add(value);
      if (value.videoDescriptionHeaderRenderer) header ||= value.videoDescriptionHeaderRenderer;
      if (value.attributedDescriptionBodyText) body ||= value.attributedDescriptionBodyText;
      for (const child of Object.values(value)) walk(child, depth + 1);
    };
    walk(data?.engagementPanels, 0);
    if (!body) walk(data, 0);
    // Only the date: the views and the age already stand under the title.
    const head = header ? text(header.publishDate) : "";
    return { head, body: body && typeof body.content === "string" ? body : { content: "" } };
  }
  async function loadAbout(id) {
    if (abouts.has(id)) return;
    abouts.set(id, "loading");
    try { abouts.set(id, aboutIn(await fetchPage(`/watch?v=${id}`))); }
    catch { abouts.delete(id); return; }
    if (videoId() === id) showAbout(id, true);
  }
  // A link inside the description: a time in this video seeks, the rest open.
  function linkFor(run, id) {
    const command = run?.onTap?.innertubeCommand || {};
    const watchAt = command.watchEndpoint;
    if (watchAt?.videoId === id && Number.isFinite(watchAt.startTimeSeconds)) {
      return el("a", { href: `/watch?v=${id}&t=${watchAt.startTimeSeconds}s`, onclick: (event) => {
        event.preventDefault(); event.stopPropagation();
        const media = document.querySelector("#player video, video");
        if (media) { media.currentTime = watchAt.startTimeSeconds; media.play?.().catch(() => {}); }
        scrollTo({ top: 0, behavior: reduced() ? "auto" : "smooth" });
      } });
    }
    let href = command.urlEndpoint?.url || command.commandMetadata?.webCommandMetadata?.url || "";
    try {
      const url = new URL(href, location.origin);
      if (url.pathname === "/redirect" && url.searchParams.get("q")) href = url.searchParams.get("q");
    } catch { return null; }
    return href ? el("a", { href, onclick: (event) => event.stopPropagation() }) : null;
  }
  function describeText(body, id) {
    const out = document.createDocumentFragment();
    const content = body?.content || "";
    const runs = (body?.commandRuns || []).filter((r) => Number.isFinite(r.startIndex) && r.length > 0).sort((a, b) => a.startIndex - b.startIndex);
    let at = 0;
    for (const run of runs) {
      if (run.startIndex < at) continue;
      out.append(content.slice(at, run.startIndex));
      const link = linkFor(run, id);
      const words = content.slice(run.startIndex, run.startIndex + run.length);
      if (link) { link.textContent = words; out.append(link); } else out.append(words);
      at = run.startIndex + run.length;
    }
    out.append(content.slice(at));
    return out;
  }
  let aboutBox = null;
  function showAbout(id, fresh = false) {
    const meta = document.querySelector("ytm-single-column-watch-next-results-renderer ytm-slim-video-metadata-section-renderer");
    if (!meta) return;
    const about = abouts.get(id);
    if (!about) { loadAbout(id); }
    if (!aboutBox || aboutBox.dataset.id !== id || fresh) {
      const ready = about && about !== "loading";
      const body = el("div", { class: "still-yt-about-text" });
      if (ready) body.append(about.body.content ? describeText(about.body, id) : W().noAbout);
      const toggle = el("button", { class: "still-yt-about-toggle", type: "button" }, W().more);
      const box = el("section", { id: "still-yt-about", class: ready ? "" : "still-yt-about-loading", "data-id": id, "aria-label": W().about },
        el("p", { class: "still-yt-about-head" }, ready ? about.head : ""), body, toggle);
      const open = (on) => {
        box.classList.toggle("still-yt-about-open", on);
        toggle.textContent = on ? W().less : W().more;
        toggle.setAttribute("aria-expanded", String(on));
      };
      box.addEventListener("click", (event) => {
        if (event.target.closest("a")) return;
        const on = !box.classList.contains("still-yt-about-open");
        if (!on && event.target !== toggle) return; // an open box closes from its button only, so text can be selected
        open(on);
      });
      open(false);
      aboutBox?.remove();
      aboutBox = box;
      requestAnimationFrame(() => box.classList.toggle("still-yt-about-short", ready && body.scrollHeight <= body.clientHeight + 2));
    }
    if (aboutBox.previousElementSibling !== meta) meta.after(aboutBox);
  }
  // YouTube's own "more" under the title opens its description sheet; here it opens the box.
  document.addEventListener("click", (event) => {
    if (!videoId() || !aboutBox?.isConnected) return;
    if (!event.target.closest?.("ytm-slim-video-metadata-section-renderer yt-video-metadata-view-model")) return;
    event.preventDefault(); event.stopImmediatePropagation();
    aboutBox.classList.add("still-yt-about-open");
    const toggle = aboutBox.querySelector(".still-yt-about-toggle");
    if (toggle) { toggle.textContent = W().less; toggle.setAttribute("aria-expanded", "true"); }
    aboutBox.scrollIntoView({ block: "nearest", behavior: reduced() ? "auto" : "smooth" });
  }, true);

  // The next comments load as the end of the list comes near (see the CSS).
  const nearEnd = () => {
    const end = document.querySelector(".engagement-panel-comments-section .engagement-panel-content-wrapper");
    root.classList.toggle("still-yt-more", !!end && end.getBoundingClientRect().bottom < innerHeight * 2.5);
  };
  addEventListener("scroll", nearEnd, { passive: true });

  // A comment's replies open from its reply count, in the row with the
  // likes, so there is no extra line for "Mehr Antworten ansehen". The count
  // has a chevron while there are replies (the colour of the icons beside it); a tap opens them under
  // the comment (YouTube's own button, hidden), the next folds them away.
  const replyCount = (thread) => thread.querySelectorAll(":scope > ytm-comment-renderer .YtmCommentRendererDetails > .YtmCommentRendererIcons")[2] || null;
  const moreReplies = (thread) => thread.querySelector(":scope > ytm-comment-replies-renderer > ytm-continuation-item-renderer:only-child button");
  function markReplies() {
    if (!root.classList.contains("still-yt-comments")) return;
    for (const thread of document.querySelectorAll(".engagement-panel-comments-section ytm-comment-thread-renderer")) {
      const shown = !!thread.querySelector(":scope > ytm-comment-replies-renderer > ytm-comment-renderer");
      const has = shown || !!moreReplies(thread);
      if (thread.classList.contains("still-yt-replies") !== has) thread.classList.toggle("still-yt-replies", has);
      const open = shown && !thread.classList.contains("still-yt-replies-shut");
      if (thread.classList.contains("still-yt-replies-open") !== open) thread.classList.toggle("still-yt-replies-open", open);
    }
  }
  document.addEventListener("click", (event) => {
    const count = event.target.closest?.(".YtmCommentRendererIcons");
    const thread = count?.closest("ytm-comment-thread-renderer.still-yt-replies");
    if (!thread || count !== replyCount(thread)) return;
    event.preventDefault(); event.stopImmediatePropagation();
    const more = moreReplies(thread);
    if (more) { thread.classList.remove("still-yt-replies-shut"); more.click(); }
    else thread.classList.toggle("still-yt-replies-shut");
    markReplies();
  }, true);
  new MutationObserver(() => markReplies()).observe(document.documentElement, { childList: true, subtree: true });

  let commentsFor = "";
  let arrived = { id: "", at: 0 };
  const commentPanel = () => document.querySelector("ytm-engagement-panel > .engagement-panel-comments-section")?.parentElement || null;
  function watching() {
    const id = videoId();
    if (!id) { root.classList.remove("still-yt-watch", "still-yt-comments"); aboutBox?.remove(); aboutBox = null; return; }
    root.classList.add("still-yt-watch");
    if (arrived.id !== id) arrived = { id, at: Date.now() };
    showAbout(id);
    const panel = commentPanel();
    root.classList.toggle("still-yt-comments", !!panel && commentsFor === id);
    nearEnd();
    if (commentsFor === id || Date.now() - arrived.at < 900 || document.fullscreenElement) return;
    // YouTube's entry to the comments (its teaser card); opening it loads them.
    const teaser = document.querySelector("ytm-single-column-watch-next-results-renderer yt-video-metadata-carousel-view-model");
    if (!teaser) return;
    commentsFor = id;
    const y = scrollY;
    teaser.click();
    setTimeout(() => { root.classList.toggle("still-yt-comments", !!commentPanel()); if (Math.abs(scrollY - y) > 2) scrollTo(0, y); }, 60);
  }

  let address = "";
  const watch = () => {
    watching();
    if (location.href !== address) { address = location.href; place(); }
    else if (isHome() && (!home || !home.isConnected || (document.querySelector("ytm-browse") && home.nextElementSibling !== document.querySelector("ytm-browse")))) place();
  };
  document.addEventListener("DOMContentLoaded", watch);
  addEventListener("popstate", watch);
  addEventListener("pageshow", watch);
  setInterval(watch, 400);
  watch();

})();
