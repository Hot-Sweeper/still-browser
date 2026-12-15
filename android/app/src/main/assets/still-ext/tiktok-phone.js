// Still's TikTok on the phone: a video someone sends you plays right here,
// with sound, and nothing comes after it. TikTok's phone site shows a still
// frame and a "Watch on TikTok" button instead of the video; the video itself
// is in the page's own data, so Still plays it in a plain player of its own.
// TikTok's scripts don't run on these pages (background.js), so no app
// prompts, no feed and no next video. OLED black, like YouTube on the phone.
// "?still=page" shows TikTok's own page instead.
(() => {
  if (window.top !== window) return;
  const id = location.pathname.match(/^\/(?:@[^/]*\/(?:video|photo)|v)\/(\d{6,})/)?.[1];
  if (!id || /[?&]still=page\b/.test(location.search)) return;
  const root = document.documentElement;
  if (!root || root.dataset.stillTiktok) return;
  root.dataset.stillTiktok = "phone";

  const DE = /^de\b/i.test(navigator.language || "");
  const T = DE ? {
    play: "Abspielen", pause: "Pause", again: "Nochmal ansehen", seek: "Stelle im Video",
    more: "Mehr", less: "Weniger", failed: "Dieses TikTok lädt gerade nicht.", retry: "Nochmal laden",
    own: "TikToks Seite zeigen", photo: (i, n) => `Bild ${i} von ${n}`, sound: "Ton"
  } : {
    play: "Play", pause: "Pause", again: "Watch again", seek: "Position in the video",
    more: "More", less: "Less", failed: "This TikTok isn't loading right now.", retry: "Load again",
    own: "Show TikTok's page", photo: (i, n) => `Picture ${i} of ${n}`, sound: "Sound"
  };
  const ICON = {
    play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z"/></svg>',
    pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 5.5h3v13h-3zM13.5 5.5h3v13h-3z"/></svg>',
    again: '<svg viewBox="0 0 24 24" aria-hidden="true" class="line"><path d="M5 12a7 7 0 1 0 2.05-4.95"/><path d="M5 4.5V8h3.5"/></svg>',
    note: '<svg viewBox="0 0 24 24" aria-hidden="true" class="line"><path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/></svg>'
  };

  // The system bar above the page stays black, like the page.
  const keepBlackBar = () => {
    const head = document.head;
    if (!head) return;
    for (const meta of head.querySelectorAll('meta[name="theme-color"]')) meta.remove();
    head.append(Object.assign(document.createElement("meta"), { name: "theme-color", content: "#000000" }));
  };

  function item() {
    const raw = document.getElementById("__UNIVERSAL_DATA_FOR_REHYDRATION__")?.textContent;
    if (!raw) return null;
    const scope = JSON.parse(raw)?.__DEFAULT_SCOPE__ || {};
    for (const key of ["webapp.reflow.video.detail", "webapp.video-detail"]) {
      const found = scope[key]?.itemInfo?.itemStruct;
      if (found) return found;
    }
    return null;
  }

  const clock = (s) => {
    s = Math.max(0, Math.floor(s || 0));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };
  const el = (tag, cls, attrs = {}) => Object.assign(document.createElement(tag), cls ? { className: cls } : {}, attrs);

  function build() {
    keepBlackBar();
    let post = null;
    try { post = item(); } catch {}
    const host = el("still-tiktok");
    const shadow = host.attachShadow({ mode: "closed" });
    shadow.append(el("style", "", { textContent: CSS }));
    root.append(host);

    const video = post?.video?.playAddr || post?.video?.downloadAddr;
    const pictures = (post?.imagePost?.images || []).map((p) => p?.imageURL?.urlList?.[0]).filter(Boolean);
    if (!post || (!video && !pictures.length)) return failed(shadow);

    const page = el("main", "page");
    const stage = el("div", "stage");
    const center = el("button", "center", { type: "button", innerHTML: ICON.play, ariaLabel: T.play });
    let media;
    if (video) {
      media = el("video", "", { src: video, poster: post.video.cover || post.video.originCover || "", preload: "auto", playsInline: true });
      media.setAttribute("playsinline", "");
      stage.append(media);
    } else {
      // A picture post: the pictures side by side, swiped like pages, with the post's sound.
      const strip = el("div", "strip");
      pictures.forEach((src, i) => strip.append(el("img", "", { src, alt: T.photo(i + 1, pictures.length), decoding: "async" })));
      const count = el("span", "count", { textContent: pictures.length > 1 ? `1 / ${pictures.length}` : "" });
      strip.addEventListener("scroll", () => {
        const i = Math.round(strip.scrollLeft / Math.max(1, strip.clientWidth));
        count.textContent = `${i + 1} / ${pictures.length}`;
      }, { passive: true });
      stage.append(strip, count);
      media = el("audio", "", { src: post.music?.playUrl || "", preload: "auto", loop: true });
      if (!post.music?.playUrl) center.hidden = true;
    }
    stage.append(center);

    const info = el("section", "info");
    const who = el("p", "who");
    const avatar = post.author?.avatarThumb || post.author?.avatarMedium;
    if (avatar) who.append(el("img", "avatar", { src: avatar, alt: "" }));
    who.append(el("b", "", { textContent: post.author?.nickname || post.author?.uniqueId || "" }));
    if (post.author?.uniqueId) who.append(el("span", "", { textContent: "@" + post.author.uniqueId }));
    info.append(who);
    const desc = String(post.desc || "").trim();
    if (desc) {
      const caption = el("p", "caption", { textContent: desc });
      info.append(caption);
      requestAnimationFrame(() => {
        if (caption.scrollHeight <= caption.clientHeight + 2) return;
        const toggle = el("button", "more", { type: "button", textContent: T.more });
        toggle.addEventListener("click", () => {
          const open = caption.classList.toggle("open");
          toggle.textContent = open ? T.less : T.more;
        });
        caption.after(toggle);
      });
    }
    if (post.music?.title) {
      const sound = el("p", "sound", { innerHTML: ICON.note });
      sound.append(el("span", "", { textContent: [post.music.title, post.music.authorName].filter(Boolean).join(" · ") }));
      info.append(sound);
    }

    const row = el("div", "row");
    const now = el("span", "time", { textContent: "0:00" });
    const track = el("input", "track", { type: "range", min: 0, max: 1000, value: 0, step: 1, ariaLabel: video ? T.seek : T.sound });
    const total = el("span", "time", { textContent: clock(post.video?.duration || post.music?.duration) });
    row.append(now, track, total);
    if (media.src) info.append(row);

    page.append(stage, info);
    shadow.append(page);

    // One tap plays it with sound (a tap is what lets sound play at all).
    // The first play starts from the beginning, so nothing is missed.
    let started = false;
    const show = () => {
      const playing = !media.paused && !media.ended;
      page.classList.toggle("playing", playing);
      center.innerHTML = media.ended ? ICON.again : playing ? ICON.pause : ICON.play;
      center.ariaLabel = media.ended ? T.again : playing ? T.pause : T.play;
    };
    const toggle = () => {
      if (!media.src) return;
      if (media.paused || media.ended) {
        if (!started || media.ended) { media.currentTime = 0; started = true; }
        media.muted = false;
        media.play().catch(() => {});
      } else media.pause();
    };
    center.addEventListener("click", (event) => { event.stopPropagation(); toggle(); });
    if (video) stage.addEventListener("click", toggle);
    for (const type of ["play", "pause", "ended", "playing"]) media.addEventListener(type, show);

    let seeking = false;
    media.addEventListener("timeupdate", () => {
      if (seeking || !media.duration) return;
      track.value = Math.round((media.currentTime / media.duration) * 1000);
      track.style.setProperty("--p", track.value / 10 + "%");
      now.textContent = clock(media.currentTime);
    });
    media.addEventListener("loadedmetadata", () => { if (media.duration) total.textContent = clock(media.duration); });
    track.addEventListener("input", () => {
      seeking = true;
      track.style.setProperty("--p", track.value / 10 + "%");
      if (media.duration) now.textContent = clock((track.value / 1000) * media.duration);
    });
    track.addEventListener("change", () => {
      seeking = false;
      if (media.duration) media.currentTime = (track.value / 1000) * media.duration;
      started = true;
    });
    media.addEventListener("error", () => {
      if (video) { page.remove(); failed(shadow); }
    });

    if ("mediaSession" in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: desc.slice(0, 120) || "TikTok",
        artist: post.author?.nickname || post.author?.uniqueId || "TikTok",
        artwork: post.video?.cover ? [{ src: post.video.cover }] : []
      });
    }
    show();
  }

  function failed(shadow) {
    const box = el("main", "failed");
    box.append(el("p", "", { textContent: T.failed }));
    const again = el("button", "button", { type: "button", textContent: T.retry });
    again.addEventListener("click", () => location.reload());
    const own = el("button", "quiet", { type: "button", textContent: T.own });
    own.addEventListener("click", () => {
      const url = new URL(location.href);
      url.searchParams.set("still", "page");
      location.replace(url.href);
    });
    box.append(again, own);
    shadow.append(box);
  }

  const CSS = `
    :host { all: initial; position: fixed; inset: 0; z-index: 2147483647; display: block;
      background: #000; color: #f4f4f4; font: 15px/1.4 system-ui, sans-serif;
      -webkit-tap-highlight-color: transparent; --ease: cubic-bezier(.32, .72, 0, 1); }
    * { box-sizing: border-box; }
    button { font: inherit; color: inherit; border: 0; background: none; margin: 0; padding: 0; cursor: pointer; }
    .page { position: absolute; inset: 0; display: flex; flex-direction: column; }
    .stage { position: relative; flex: 1; min-height: 0; display: grid; place-items: center; overflow: hidden; }
    video { width: 100%; height: 100%; object-fit: contain; background: #000; }
    .strip { width: 100%; height: 100%; display: flex; overflow-x: auto; scroll-snap-type: x mandatory; scrollbar-width: none; }
    .strip img { flex: 0 0 100%; width: 100%; height: 100%; object-fit: contain; scroll-snap-align: center; }
    .count { position: absolute; top: calc(env(safe-area-inset-top, 0px) + 14px); right: 16px; padding: 4px 10px;
      border-radius: 999px; background: rgba(0,0,0,.55); font-size: 13px; font-variant-numeric: tabular-nums; }
    .count:empty { display: none; }
    .center { position: absolute; left: 50%; top: 50%; width: 76px; height: 76px; margin: -38px 0 0 -38px;
      border-radius: 50%; display: grid; place-items: center; background: rgba(0,0,0,.5);
      box-shadow: 0 0 0 1px rgba(255,255,255,.16) inset; backdrop-filter: blur(14px);
      transition: opacity .32s var(--ease), transform .32s var(--ease); }
    .center svg { width: 34px; height: 34px; fill: #fff; }
    .center svg.line, .sound svg { fill: none; stroke: currentColor; stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round; }
    .center:active { transform: scale(.94); }
    .playing .center { opacity: 0; transform: scale(.9); pointer-events: none; }
    .info { padding: 14px 18px calc(env(safe-area-inset-bottom, 0px) + 88px);
      background: linear-gradient(transparent, #000 28px); margin-top: -28px; position: relative; }
    .info p { margin: 0; }
    .who { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .who b { font-weight: 650; font-size: 16px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .who span { color: rgba(244,244,244,.6); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .avatar { width: 32px; height: 32px; border-radius: 50%; flex: none; object-fit: cover; background: #1a1a1a; }
    .caption { margin-top: 8px !important; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
      overflow: hidden; overflow-wrap: anywhere; color: rgba(244,244,244,.86); }
    .caption.open { display: block; max-height: 30vh; overflow-y: auto; }
    .more { color: rgba(244,244,244,.6); font-weight: 600; min-height: 32px; padding: 4px 0; }
    .sound { margin-top: 8px !important; display: flex; align-items: center; gap: 8px; color: rgba(244,244,244,.6); font-size: 14px; min-width: 0; }
    .sound svg { width: 16px; height: 16px; flex: none; }
    .sound span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .row { display: flex; align-items: center; gap: 12px; margin-top: 12px; }
    .time { font-size: 13px; color: rgba(244,244,244,.6); font-variant-numeric: tabular-nums; min-width: 34px; }
    .time:last-child { text-align: right; }
    .track { --p: 0%; flex: 1; appearance: none; -moz-appearance: none; height: 40px; margin: 0; background: none; }
    .track::-moz-range-track { height: 3px; border-radius: 3px; background: rgba(255,255,255,.18); }
    .track::-moz-range-progress { height: 3px; border-radius: 3px; background: #fff; }
    .track::-moz-range-thumb { width: 14px; height: 14px; border: 0; border-radius: 50%; background: #fff; }
    .failed { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center;
      gap: 14px; padding: 24px 24px calc(env(safe-area-inset-bottom, 0px) + 96px); text-align: center; }
    .failed p { margin: 0 0 6px; font-size: 17px; }
    .button { min-height: 52px; width: min(100%, 360px); border-radius: 999px; background: #f4f4f4; color: #000; font-weight: 600; }
    .quiet { min-height: 48px; color: rgba(244,244,244,.7); }
    @media (prefers-reduced-motion: reduce) { .center { transition: opacity .2s linear; transform: none !important; } }
  `;

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", build, { once: true });
  else build();
})();
