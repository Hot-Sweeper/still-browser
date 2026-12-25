(() => {
  const VERSION = 36;
  const existing = window.__stillYouTubeHome;
  if (existing?.version === VERSION) {
    existing.update(window.__stillLearningFilterConfig || {});
    return;
  }
  existing?.destroy?.();

  // Its words (youtube-words.js); the old Windows build has none and stays English.
  const words = window.__stillYouTubeWords;
  const speak = words?.speak || ((text, values = {}) => text.replace(/\{(\w+)\}/g, (hole, name) => values[name] ?? hole));

  const CARD_SELECTOR = [
    'ytd-rich-item-renderer',
    'ytd-grid-video-renderer',
    'ytd-video-renderer',
    'yt-lockup-view-model'
  ].join(',');
  const AI_TERMS = /(?:\bai\b|artificial intelligence|machine learning|deep learning|\bllm(?:s)?\b|large language model|openai|anthropic|claude|chatgpt|\bgpt[-\s]?\d|gemini|gemma|google deepmind|qwen|mistral|llama|deepseek|hugging face|transformers?|diffusion|stable diffusion|flux|comfyui|ollama|local ai|local llm|lm studio|vllm|agentic|ai agent|computer use|multimodal|vision model|text.to.video|image generation|robotics|neural network)/i;
  const nativePicks = new Map();
  const pageDataCache = new Map();
  const pageDataJobs = new Map();
  const channelAvatarCache = new Map();
  const channelAvatarJobs = new Map();
  const badAvatarUrls = new Set();
  const MUSIC_RELEASE = /\b(?:official\s+(?:music\s+)?(?:video|audio|visualizer)|music\s+video|lyric(?:s)?\s+video|visualizer|full\s+album|new\s+single)\b/i;
  const MUSIC_CHANNEL = /(?:\s-\sTopic|\bVEVO\b|\bRecords\b|\bMusic\b|\bSounds\b)$/i;
  const NOT_A_SONG = /\b(?:tutorial|review|reaction|breakdown|how\s+to|podcast|interview|behind\s+the\s+scenes)\b/i;
  let config = {
    enabled: [],
    musicChannels: [],
    homeFeed: { videos: [], failed: [], loading: true },
    musicHomeFeed: { videos: [], failed: [], loading: true }
  };
  let observer;
  let waitingForBody = !document.body;
  let destroyed = false;
  let renderTimer;
  let renderedSignature = '';
  let lastChannelLoadRequest = 0;
  let lastHomeLoadRequest = 0;
  let nativeDataUrl = location.href;
  let subscriptionVideos = [];
  let historyVideos = [];
  let historyState = 'idle';
  let historyUpdatedAt = 0;
  // Cards are reused between renders so thumbnails never reload or flash.
  const cardCache = new Map();
  let subscriptionState = 'idle';
  let subscriptionUpdatedAt = 0;
  let musicHistoryChannels = new Map();
  let personalMusicVideos = [];
  let musicDiscoveryState = 'idle';
  let mutedColors = false;
  let feedMode = 'selective';
  try { mutedColors = localStorage.getItem('still-youtube-muted-colors') === 'true'; } catch {}
  try {
    const storedMode = localStorage.getItem('still-youtube-feed-mode');
    if (['normal', 'selective', 'music', 'subscriptions', 'history'].includes(storedMode)) feedMode = storedMode;
  } catch {}
  if (window.ytInitialData) pageDataCache.set(location.href, window.ytInitialData);

  function isHome() {
    return location.pathname === '/';
  }

  function isChannel() {
    return /^\/(?:@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)(?:\/|$)/i.test(location.pathname);
  }

  // A channel's own search (/@name/search?query=…) is a Still search too.
  const CHANNEL_SEARCH = /^\/(?:@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)\/search\/?$/i;

  function isChannelSearch(url = location) {
    return CHANNEL_SEARCH.test(url.pathname) && Boolean(new URLSearchParams(url.search).get('query'));
  }

  function isSearch() {
    return (location.pathname === '/results' && Boolean(new URLSearchParams(location.search).get('search_query')))
      || isChannelSearch();
  }

  function isCustomRoute(value) {
    try {
      const url = new URL(value, location.origin);
      if (url.origin !== location.origin) return false;
      return url.pathname === '/'
        || (url.pathname === '/results' && Boolean(url.searchParams.get('search_query')))
        || isChannelSearch(url)
        || /^\/(?:@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)(?:\/(?:videos|shorts|streams))?\/?$/i.test(url.pathname);
    } catch {
      return false;
    }
  }

  function routeData() {
    return pageDataCache.get(location.href)
      || (nativeDataUrl === location.href ? window.ytInitialData : null)
      || null;
  }

  function assignedJson(html) {
    const markers = ['var ytInitialData =', 'window["ytInitialData"] =', "window['ytInitialData'] =", 'ytInitialData ='];
    for (const marker of markers) {
      const markerIndex = html.indexOf(marker);
      if (markerIndex < 0) continue;
      const start = html.indexOf('{', markerIndex + marker.length);
      if (start < 0) continue;
      let depth = 0;
      let quoted = false;
      let escaped = false;
      for (let index = start; index < html.length; index += 1) {
        const character = html[index];
        if (quoted) {
          if (escaped) escaped = false;
          else if (character === '\\') escaped = true;
          else if (character === '"') quoted = false;
          continue;
        }
        if (character === '"') quoted = true;
        else if (character === '{') depth += 1;
        else if (character === '}' && --depth === 0) {
          try { return JSON.parse(html.slice(start, index + 1)); } catch { break; }
        }
      }
    }
    return null;
  }

  function fetchRouteData(value) {
    const url = new URL(value, location.origin).href;
    if (pageDataCache.has(url)) return Promise.resolve(pageDataCache.get(url));
    if (pageDataJobs.has(url)) return pageDataJobs.get(url);
    const job = fetch(url, {
      credentials: 'include',
      headers: { Accept: 'text/html,application/xhtml+xml' }
    }).then((response) => {
      if (!response.ok) throw new Error(`YouTube returned ${response.status}`);
      return response.text();
    }).then((html) => {
      const data = assignedJson(html);
      if (!data) throw new Error('YouTube page data was missing');
      pageDataCache.set(url, data);
      if (pageDataCache.size > 14) pageDataCache.delete(pageDataCache.keys().next().value);
      return data;
    }).finally(() => pageDataJobs.delete(url));
    pageDataJobs.set(url, job);
    return job;
  }

  function ensureRouteData() {
    if (isHome() || routeData() || (!isChannel() && !isSearch()) || pageDataJobs.has(location.href)) return;
    const requestedUrl = location.href;
    fetchRouteData(requestedUrl).then(() => {
      if (location.href !== requestedUrl) return;
      renderedSignature = '';
      renderHome();
    }).catch(() => {
      if (destroyed || location.href !== requestedUrl || routeData()) return;
      const feed = document.querySelector('.still-search-feed,.still-channel-feed');
      if (!feed || feed.querySelector('.still-video-link')) return;
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'still-home-retry';
      retry.textContent = speak('Could not load videos. Try again');
      retry.onclick = () => { renderedSignature = ''; renderHome(); };
      feed.replaceChildren(retry);
    });
  }

  function customNavigate(value, { replace = false } = {}) {
    const url = new URL(value, location.origin);
    if (!isCustomRoute(url.href)) {
      location.href = url.href;
      return;
    }
    clearAccountRequest();
    if (url.href !== location.href) {
      history[replace ? 'replaceState' : 'pushState']({ stillYouTubeRoute: true }, '', url.href);
    }
    window.dispatchEvent(new Event('still-youtube-route-change'));
    renderedSignature = '';
    renderHome();
  }

  function handleCustomLinkClick(event) {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const anchor = event.target?.closest?.('#still-youtube-home a[href],#still-youtube-search a[href],#still-youtube-channel a[href]');
    if (!anchor || anchor.target === '_blank' || !isCustomRoute(anchor.href)) return;
    // Channel actions belong to the native page underneath Still. Let YouTube
    // load that page so Subscribe never acts on the last channel visited.
    if (anchor.pathname !== '/' && anchor.pathname !== '/results' && !isChannelSearch(anchor)) return;
    if (anchor.pathname === '/' && isChannel()) return;
    anchor.closest('.still-shelf:popover-open')?.hidePopover();
    event.preventDefault();
    event.stopPropagation();
    customNavigate(anchor.href);
  }

  function handleNativeNavigateFinish(event) {
    clearAccountRequest();
    document.querySelector('.still-post-status')?.remove();
    if (location.pathname === '/' && nativeDataUrl !== location.href) nativePicks.clear();
    nativeDataUrl = location.href;
    // On a tab change ytInitialData can still be the page we left.
    const data = event.detail?.response?.response || window.ytInitialData;
    if (data) pageDataCache.set(location.href, data);
    scheduleRender(0);
  }

  function handleHistoryChange() {
    clearAccountRequest();
    renderedSignature = '';
    renderHome();
  }

  function cleanText(value, limit = 300) {
    return String(value || '').replace(/\s+/g, ' ').trim().slice(0, limit);
  }

  function normalize(value) {
    return cleanText(value).normalize('NFKD').toLocaleLowerCase().replace(/^@/, '').replace(/[^\p{L}\p{N}]+/gu, '');
  }

  function compactViews(count) {
    // 1.2M and 12K, but 123K: a fraction only while the number is short.
    const maximumFractionDigits = String(count).length % 3 ? 1 : 0;
    return new Intl.NumberFormat(words?.locale, { notation: 'compact', maximumFractionDigits }).format(count);
  }

  function compactViewPart(part) {
    const match = cleanText(part).match(/^(\d[\d.,\s]*?)\s*(thousand|million|billion|mio\.?|mrd\.?|[kmb])?\s+(views?|aufrufe)$/i);
    if (!match) return part;
    const multiplier = {
      thousand: 1e3, k: 1e3, million: 1e6, mio: 1e6,
      billion: 1e9, mrd: 1e9, m: 1e6, b: 1e9
    }[match[2]?.toLowerCase().replace(/\.$/, '')] || 1;
    const number = multiplier === 1
      ? Number(match[1].replace(/[^\d]/g, ''))
      : Number(match[1].replace(/\s/g, '').replace(',', '.')) * multiplier;
    return Number.isFinite(number) ? speak(number === 1 ? '{count} view' : '{count} views', { count: compactViews(number) }) : part;
  }

  function cleanVideoMeta(value, channel) {
    const seen = new Set();
    return cleanText(value, 220).split(/\s*[·•]\s*/).map((part) => cleanText(part)).filter((part) => {
      const key = normalize(part);
      if (!key || key === normalize(channel) || seen.has(key)) return false;
      seen.add(key);
      return true;
    }).map(compactViewPart).join(' · ');
  }

  function safeAvatar(value) {
    const decoded = cleanText(value, 1800).replace(/\\u0026/g, '&').replace(/\\\//g, '/')
      .replace(/&amp;/g, '&').replace(/^\/\//, 'https://');
    return /^https:\/\/yt3\.(?:googleusercontent\.com|ggpht\.com)\//i.test(decoded)
      && !badAvatarUrls.has(decoded) ? decoded : '';
  }

  function channelPath(value) {
    if (!value) return '';
    try {
      const url = new URL(value, location.origin);
      if (!/^(?:www\.|m\.|music\.)?youtube\.com$/i.test(url.hostname)) return '';
      return url.pathname.match(/^\/(?:@[^/]+|channel\/UC[\w-]{22}|(?:c|user)\/[^/]+)(?=\/|$)/)?.[0] || '';
    } catch { return ''; }
  }

  function avatarCacheKey(video) {
    if (/^UC[\w-]{22}$/.test(video.channelId)) return `/channel/${video.channelId}`;
    return channelPath(video.channelUrl) || (/^[\w-]{11}$/.test(video.id) ? video.id : '');
  }

  function knownAvatar(video) {
    const key = avatarCacheKey(video);
    const supplied = safeAvatar(video.avatar);
    if (supplied && key) {
      channelAvatarCache.set(key, supplied);
      if (video.channelId && video.channelUrl) {
        const path = channelPath(video.channelUrl);
        if (path) channelAvatarCache.set(path, supplied);
      }
      while (channelAvatarCache.size > 800) channelAvatarCache.delete(channelAvatarCache.keys().next().value);
    }
    return supplied || safeAvatar(channelAvatarCache.get(key));
  }

  // Read only as far as the public channel image, usually in the HTML head.
  async function channelImage(response) {
    if (!response.ok) return '';
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let html = '';
    try {
      while (html.length < 512 * 1024) {
        const chunk = await reader?.read();
        if (chunk?.done) break;
        html += reader ? decoder.decode(chunk.value, { stream: true }) : await response.text();
        const meta = html.match(/<meta\b[^>]*(?:property="og:image"|name="twitter:image")[^>]*>/i)?.[0];
        const avatar = safeAvatar(meta?.match(/content="([^"]+)"/i)?.[1]);
        if (avatar) return avatar;
        if (!reader) break;
      }
    } finally { reader?.cancel().catch(() => {}); }
    const data = assignedJson(html);
    return safeAvatar(largestImage(data?.metadata?.channelMetadataRenderer?.avatar?.thumbnails))
      || safeAvatar(largestImage(data?.header?.c4TabbedHeaderRenderer?.avatar?.thumbnails))
      || safeAvatar(largestImage(data?.header?.pageHeaderRenderer?.content?.pageHeaderViewModel
        ?.image?.decoratedAvatarViewModel?.avatar?.avatarViewModel?.image?.sources));
  }

  const avatarQueue = new Map();
  const avatarTargets = new WeakMap();
  const avatarAbort = new AbortController();
  const avatarRetryAfter = new Map();
  // A channel whose picture could not be found is asked again later, sooner
  // at first (a blip), then less often, never given up on while visible.
  const avatarAttempts = new Map();
  const imageFailures = new Map();
  let avatarRetryTimer = 0;
  function retryDelay(key) {
    const attempt = (avatarAttempts.get(key) || 0) + 1;
    avatarAttempts.set(key, attempt);
    if (avatarAttempts.size > 400) avatarAttempts.delete(avatarAttempts.keys().next().value);
    return Math.min(4000 * 2 ** (attempt - 1), 120000);
  }
  function scheduleAvatarRetry(at) {
    if (destroyed) return;
    clearTimeout(avatarRetryTimer);
    avatarRetryTimer = setTimeout(drainAvatarQueue, Math.max(250, at - Date.now()));
  }

  async function fetchChannelAvatar(key) {
    const options = {
      credentials: 'same-origin', mode: 'same-origin', referrerPolicy: 'no-referrer',
      signal: AbortSignal.any([avatarAbort.signal, AbortSignal.timeout(10000)])
    };
    let path = key;
    if (!key.startsWith('/')) {
      const videoUrl = `https://www.youtube.com/watch?v=${key}`;
      const response = await fetch(`/oembed?url=${encodeURIComponent(videoUrl)}&format=json`, options);
      path = response.ok && channelPath((await response.json()).author_url);
      if (!path) return '';
    }
    return safeAvatar(channelAvatarCache.get(path)) || channelImage(await fetch(path, options));
  }

  function drainAvatarQueue() {
    if (destroyed) return;
    let nextRetry = Infinity;
    for (const [element, video] of avatarQueue) {
      if (!element.isConnected) {
        avatarQueue.delete(element);
        continue;
      }
      const key = avatarCacheKey(video);
      const avatar = knownAvatar(video);
      if (avatar || !key) {
        avatarQueue.delete(element);
        avatarObserver?.unobserve(element);
        if (avatar) showAvatar(element, video, avatar);
        continue;
      }
      // Waiting to ask again: stay queued while visible, so it still fills in.
      const retryAt = avatarRetryAfter.get(key) || 0;
      if (retryAt > Date.now()) {
        nextRetry = Math.min(nextRetry, retryAt);
        continue;
      }
      if (channelAvatarJobs.has(key)) continue;
      if (channelAvatarJobs.size >= 2) continue;
      const job = fetchChannelAvatar(key).catch(() => '').then((url) => {
        if (destroyed) return;
        if (url) {
          knownAvatar({ ...video, avatar: url });
          avatarAttempts.delete(key);
          avatarRetryAfter.delete(key);
        } else {
          avatarRetryAfter.set(key, Date.now() + retryDelay(key));
          if (avatarRetryAfter.size > 400) avatarRetryAfter.delete(avatarRetryAfter.keys().next().value);
        }
        channelAvatarJobs.delete(key);
        drainAvatarQueue();
      });
      channelAvatarJobs.set(key, job);
    }
    if (nextRetry < Infinity) scheduleAvatarRetry(nextRetry);
  }

  const avatarObserver = typeof IntersectionObserver === 'function' ? new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      const video = avatarTargets.get(target);
      if (isIntersecting && video) avatarQueue.set(target, video);
      else avatarQueue.delete(target);
    }
    drainAvatarQueue();
  }, { rootMargin: '100px 0px' }) : null;

  function destroyAvatars() {
    avatarObserver?.disconnect();
    avatarAbort.abort();
    clearTimeout(avatarRetryTimer);
    avatarQueue.clear();
    channelAvatarJobs.clear();
  }

  function showAvatar(element, video, avatar) {
    const image = document.createElement('img');
    image.alt = '';
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    image.addEventListener('load', () => {
      if (destroyed || avatarTargets.get(element) !== video) return;
      element.replaceChildren(image);
      element.classList.remove('still-channel-avatar-fallback');
    }, { once: true });
    image.addEventListener('error', () => {
      if (destroyed || avatarTargets.get(element) !== video) return;
      // One failed load is usually the network or a busy image server: try the
      // same picture again a little later before looking for another one.
      const failures = (imageFailures.get(avatar) || 0) + 1;
      imageFailures.set(avatar, failures);
      if (imageFailures.size > 400) imageFailures.delete(imageFailures.keys().next().value);
      if (failures < 3) {
        setTimeout(() => {
          if (!destroyed && element.isConnected && avatarTargets.get(element) === video) showAvatar(element, video, avatar);
        }, 1500 * failures);
        return;
      }
      badAvatarUrls.add(avatar);
      for (const [key, url] of channelAvatarCache) if (url === avatar) channelAvatarCache.delete(key);
      hydrateAvatar(element, video);
    }, { once: true });
    image.src = avatar;
  }

  function hydrateAvatar(element, video) {
    if (!element || destroyed) return;
    element.textContent = Array.from(cleanText(video.channel).replace(/^@/, ''))[0]?.toLocaleUpperCase() || '';
    element.classList.add('still-channel-avatar-fallback');
    avatarTargets.set(element, video);
    if (video.avatar) knownAvatar(video);
    if (avatarObserver) {
      avatarObserver.unobserve(element);
      avatarObserver.observe(element);
    } else {
      avatarQueue.set(element, video);
      queueMicrotask(drainAvatarQueue);
    }
  }

  function safeVideo(value, source = 'selected') {
    const id = cleanText(value?.id, 20);
    const channelId = cleanText(value?.channelId, 32);
    const title = cleanText(value?.title, 500);
    const channel = cleanText(value?.channel, 160);
    if (!/^[\w-]{11}$/.test(id) || !title || !channel) return null;
    const published = Number.isFinite(Date.parse(value?.published)) ? new Date(value.published).toISOString() : '';
    const avatar = safeAvatar(value?.avatar);
    const suppliedThumbnail = cleanText(value?.thumbnail, 1400);
    const suppliedUrl = cleanText(value?.url, 1000);
    const suppliedChannelUrl = cleanText(value?.channelUrl, 1000);
    let url = `https://www.youtube.com/watch?v=${id}`;
    try {
      const parsed = new URL(suppliedUrl);
      if ((parsed.hostname === 'youtube.com' || parsed.hostname.endsWith('.youtube.com'))
          && (parsed.searchParams.get('v') === id || parsed.pathname === `/shorts/${id}`)) url = parsed.href;
    } catch {}
    let channelUrl = /^UC[\w-]{22}$/.test(channelId)
      ? `https://www.youtube.com/channel/${channelId}`
      : '';
    try {
      const parsed = new URL(suppliedChannelUrl, location.origin);
      if ((parsed.hostname === 'youtube.com' || parsed.hostname.endsWith('.youtube.com'))
          && /^\/(?:@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)/i.test(parsed.pathname)) {
        channelUrl = parsed.href;
      }
    } catch {}
    if (avatar) knownAvatar({ id, channelId, channelUrl, avatar });
    return {
      id,
      channelId: /^UC[\w-]{22}$/.test(channelId) ? channelId : '',
      title,
      channel,
      channelUrl,
      published,
      url,
      thumbnail: /^https:\/\/i\.ytimg\.com\/vi\//i.test(suppliedThumbnail)
        ? suppliedThumbnail
        : `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      avatar,
      meta: cleanVideoMeta(value?.meta, channel),
      duration: cleanText(value?.duration, 24),
      progress: Math.max(0, Math.min(100, Number(value?.progress) || 0)),
      source
    };
  }

  function friendlyDate(value) {
    const time = Date.parse(value);
    if (!Number.isFinite(time)) return '';
    const elapsed = Math.max(0, Date.now() - time);
    const minutes = Math.floor(elapsed / 60000);
    if (minutes < 1) return speak('Just now');
    const ago = new Intl.RelativeTimeFormat(words?.locale || 'en', { style: words?.locale ? 'short' : 'narrow' });
    if (minutes < 60) return ago.format(-minutes, 'minute');
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return ago.format(-hours, 'hour');
    const days = Math.floor(hours / 24);
    if (days < 7) return ago.format(-days, 'day');
    const weeks = Math.floor(days / 7);
    if (weeks < 8) return ago.format(-weeks, 'week');
    return new Intl.DateTimeFormat(words?.locale, { month: 'short', day: 'numeric' }).format(new Date(time));
  }

  function subscribedChannelNames() {
    const names = new Set();
    document.querySelectorAll('ytd-guide-section-renderer').forEach((section) => {
      const heading = cleanText(section.querySelector('#guide-section-title, h3')?.textContent);
      if (!/subscriptions|abos|abonnements/i.test(heading)) return;
      section.querySelectorAll('a[href]').forEach((anchor) => {
        const name = normalize(anchor.getAttribute('title') || anchor.textContent);
        if (name) names.add(name);
      });
    });
    return names;
  }

  function nativeCardVideo(card, subscribed) {
    if (card.closest('#still-youtube-home')) return null;
    const link = [...card.querySelectorAll('a[href*="/watch"]')].find((anchor) => {
      try { return /^[\w-]{11}$/.test(new URL(anchor.href, location.origin).searchParams.get('v') || ''); } catch { return false; }
    });
    if (!link) return null;
    let id = '';
    try { id = new URL(link.href, location.origin).searchParams.get('v') || ''; } catch { return null; }
    const title = cleanText(
      card.querySelector('#video-title, #video-title-link, h3 a, yt-lockup-metadata-view-model h3')?.textContent
      || link.getAttribute('title')
      || link.getAttribute('aria-label')
    );
    const channelElement = card.querySelector('#channel-name a, ytd-channel-name a, .yt-content-metadata-view-model__metadata-row a, .ytContentMetadataViewModelMetadataRow a[href^="/channel/"], .ytContentMetadataViewModelMetadataRow a[href^="/@"], [class*="byline"] a, a[href^="/channel/"], a[href^="/@"]');
    const channel = cleanText(channelElement?.textContent || card.querySelector('#channel-name, ytd-channel-name, [class*="byline"]')?.textContent);
    if (!title || !channel || !pickSource({ id, title, channel }, subscribed)) return null;
    const avatarImage = card.querySelector('#avatar img, #channel-thumbnail img, ytd-channel-name img, img.yt-spec-avatar-shape__image, .ytLockupMetadataViewModelAvatar img, yt-avatar-shape img, yt-decorated-avatar-view-model img');
    const avatar = safeAvatar(avatarImage?.currentSrc) || safeAvatar(avatarImage?.src)
      || safeAvatar(avatarImage?.getAttribute('data-src'));
    const channelId = cleanText(channelElement?.href?.match(/\/channel\/(UC[\w-]{22})/)?.[1], 32);
    const meta = cleanText(card.querySelector('#metadata-line, .inline-metadata-item, yt-content-metadata-view-model, .ytLockupMetadataViewModelMetadata')?.textContent, 220);
    const duration = cleanText(card.querySelector('ytd-thumbnail-overlay-time-status-renderer, badge-shape')?.textContent, 24);
    return safeVideo({ id, title, channel, channelId, channelUrl: channelElement?.href, avatar, published: '', meta, duration },
      pickSource({ id, title, channel }, subscribed));
  }

  // Which of YouTube's own recommendations a feed mode keeps, and as what.
  function pickSource({ id, title, channel }, subscribed) {
    const isAi = AI_TERMS.test(`${title} ${channel}`);
    const isSubscribed = subscribed.has(normalize(channel));
    const isMusic = isMusicVideo({ title, channel });
    if (feedMode === 'music' && !isMusic) return '';
    if (feedMode === 'selective' && !isAi && !isSubscribed) return '';
    if (feedMode === 'selective' && !isAi && isSubscribed) {
      const sample = [...id].reduce((sum, character) => sum + character.charCodeAt(0), 0);
      if (sample % 5 !== 0) return '';
    }
    return isMusic && feedMode === 'music' ? 'music' : isAi ? 'ai' : isSubscribed ? 'subscription' : 'recommended';
  }

  function harvestNativePicks() {
    if (!isHome()) return;
    const subscribed = subscribedChannelNames();
    // The page data first: it is there before YouTube builds its own (hidden)
    // grid, which it does not build at all while it is not displayed.
    const data = routeData();
    if (data?.contents?.twoColumnBrowseResultsRenderer) {
      initialVideos(data).forEach((video) => {
        if (nativePicks.has(video.id)) return;
        const source = pickSource(video, subscribed);
        const pick = source && safeVideo({ ...video, published: '' }, source);
        if (pick) nativePicks.set(pick.id, pick);
      });
    }
    document.querySelectorAll(CARD_SELECTOR).forEach((card) => {
      const video = nativeCardVideo(card, subscribed);
      if (video && !nativePicks.has(video.id)) nativePicks.set(video.id, video);
    });
    if (nativePicks.size > 200) {
      [...nativePicks.keys()].slice(0, nativePicks.size - 200).forEach((id) => nativePicks.delete(id));
    }
  }

  function largestImage(sources) {
    return (Array.isArray(sources) ? sources : [])
      .filter((source) => /^https:\/\/(?:yt3\.(?:googleusercontent\.com|ggpht\.com)|i\.ytimg\.com)\//i.test(source?.url || ''))
      .sort((left, right) => (Number(right.width) * Number(right.height)) - (Number(left.width) * Number(left.height)))[0]?.url || '';
  }

  function textValue(value) {
    return cleanText(value?.simpleText || value?.content || value?.runs?.map((run) => run?.text).join(''), 500);
  }

  function rendererVideo(renderer, fallbackChannel = null) {
    const id = cleanText(renderer?.videoId, 20);
    const title = textValue(renderer?.title);
    const channelRun = renderer?.ownerText?.runs?.[0] || renderer?.longBylineText?.runs?.[0] || renderer?.shortBylineText?.runs?.[0];
    const channel = cleanText(channelRun?.text || fallbackChannel?.title, 160);
    const channelId = cleanText(channelRun?.navigationEndpoint?.browseEndpoint?.browseId, 32);
    const channelUrl = cleanText(
      channelRun?.navigationEndpoint?.commandMetadata?.webCommandMetadata?.url
      || fallbackChannel?.baseUrl,
      1000
    );
    const target = cleanText(renderer?.navigationEndpoint?.commandMetadata?.webCommandMetadata?.url, 1000);
    const thumbnail = largestImage(renderer?.thumbnail?.thumbnails);
    const avatar = largestImage(
      renderer?.channelThumbnailSupportedRenderers?.channelThumbnailWithLinkRenderer?.thumbnail?.thumbnails
      || renderer?.channelThumbnail?.thumbnails
      || renderer?.avatar?.decoratedAvatarViewModel?.avatar?.avatarViewModel?.image?.sources
    ) || fallbackChannel?.avatar || '';
    const meta = [textValue(renderer?.viewCountText), textValue(renderer?.publishedTimeText)].filter(Boolean).join(' · ');
    const duration = textValue(renderer?.lengthText)
      || textValue(renderer?.thumbnailOverlays?.find((overlay) => overlay?.thumbnailOverlayTimeStatusRenderer)?.thumbnailOverlayTimeStatusRenderer?.text);
    const progress = renderer?.thumbnailOverlays
      ?.find((overlay) => overlay?.thumbnailOverlayResumePlaybackRenderer)
      ?.thumbnailOverlayResumePlaybackRenderer?.percentDurationWatched;
    return safeVideo({
      id,
      title,
      channel,
      channelId,
      channelUrl: new URL(channelUrl || `/channel/${channelId}`, location.origin).href,
      avatar,
      thumbnail,
      url: new URL(target || `/watch?v=${id}`, location.origin).href,
      meta,
      duration,
      progress
    }, fallbackChannel ? 'channel' : 'search');
  }

  function lockupVideo(model, fallbackChannel = null) {
    if (!model || (model.contentType && !/VIDEO/i.test(model.contentType))) return null;
    const id = cleanText(model.contentId || model.videoId, 20);
    const metadata = model.metadata?.lockupMetadataViewModel || {};
    const title = cleanText(metadata.title?.content || metadata.title?.runs?.map((run) => run.text).join(''), 500);
    const metadataParts = (metadata.metadata?.contentMetadataViewModel?.metadataRows || [])
      .flatMap((row) => row?.metadataParts || []);
    const channelCommand = metadataParts.flatMap((part) => part?.text?.commandRuns || [])
      .map((run) => run?.onTap?.innertubeCommand)
      .find((command) => command?.browseEndpoint) || null;
    const avatarCommand = metadata.image?.decoratedAvatarViewModel?.rendererContext?.commandContext?.onTap?.innertubeCommand;
    const channelId = cleanText((channelCommand || avatarCommand)?.browseEndpoint?.browseId, 32);
    const channelUrl = cleanText((channelCommand || avatarCommand)?.commandMetadata?.webCommandMetadata?.url, 1000);
    const parts = metadataParts
      .map((part) => cleanText(/views|aufrufe/i.test(part?.accessibilityLabel || '')
        ? part.accessibilityLabel : part?.text?.content, 160))
      .filter(Boolean);
    const command = model.onTap?.innertubeCommand
      || model.rendererContext?.commandContext?.onTap?.innertubeCommand
      || metadata.rendererContext?.commandContext?.onTap?.innertubeCommand;
    const target = cleanText(command?.commandMetadata?.webCommandMetadata?.url, 1000);
    const thumbnail = largestImage(
      model.contentImage?.thumbnailViewModel?.image?.sources
      || model.image?.thumbnailViewModel?.image?.sources
      || model.thumbnailViewModel?.image?.sources
    );
    const avatar = largestImage(
      metadata.avatar?.decoratedAvatarViewModel?.avatar?.avatarViewModel?.image?.sources
      || metadata.image?.decoratedAvatarViewModel?.avatar?.avatarViewModel?.image?.sources
      || metadata.image?.avatarViewModel?.image?.sources
      || metadata.avatar?.avatarViewModel?.image?.sources
      || model.avatar?.decoratedAvatarViewModel?.avatar?.avatarViewModel?.image?.sources
      || model.channelAvatar?.avatarViewModel?.image?.sources
    );
    const overlays = (model.contentImage?.thumbnailViewModel || model.thumbnailViewModel)?.overlays || [];
    const progress = overlays.map((overlay) => overlay?.thumbnailBottomOverlayViewModel?.progressBar
      ?.thumbnailOverlayProgressBarViewModel?.startPercent).find((value) => Number.isFinite(value));
    const duration = overlays.flatMap((overlay) => [
      ...(overlay?.thumbnailOverlayBadgeViewModel?.thumbnailBadges || []),
      ...(overlay?.thumbnailBottomOverlayViewModel?.badges || [])
    ]).map((badge) => badge?.thumbnailBadgeViewModel?.text).find((text) => /^\d+(?::\d{2}){1,2}$/.test(text || ''));
    return safeVideo({
      id,
      title,
      progress,
      duration,
      channel: fallbackChannel?.title || parts[0],
      channelId: fallbackChannel?.id || channelId,
      channelUrl: fallbackChannel?.baseUrl || channelUrl,
      avatar: fallbackChannel?.avatar || avatar,
      thumbnail,
      url: new URL(target || `/watch?v=${id}`, location.origin).href,
      meta: parts.filter((part) => normalize(part) !== normalize(fallbackChannel?.title)).join(' · ')
    }, fallbackChannel ? 'channel' : 'search');
  }

  // Walking a page's data is the costliest part of a render (a search page's
  // data is megabytes), and renders repeat while YouTube settles. The data of
  // a page never changes once loaded, so each walk happens once.
  const initialVideosCache = new WeakMap();
  function initialVideos(data, fallbackChannel = null) {
    if (!data || typeof data !== 'object') return [];
    const key = fallbackChannel ? JSON.stringify([fallbackChannel.id, fallbackChannel.title, fallbackChannel.baseUrl, fallbackChannel.avatar]) : '';
    let cached = initialVideosCache.get(data);
    if (!cached) initialVideosCache.set(data, cached = new Map());
    if (!cached.has(key)) cached.set(key, walkInitialVideos(data, fallbackChannel));
    return cached.get(key);
  }

  function walkInitialVideos(data, fallbackChannel) {
    const videos = new Map();
    const visited = new WeakSet();
    const walk = (value, depth = 0) => {
      if (!value || typeof value !== 'object' || depth > 30 || visited.has(value)) return;
      visited.add(value);
      const candidate = rendererVideo(value.videoRenderer || value.gridVideoRenderer, fallbackChannel)
        || lockupVideo(value.lockupViewModel, fallbackChannel);
      if (candidate && !videos.has(candidate.id)) videos.set(candidate.id, candidate);
      Object.values(value).forEach((child) => walk(child, depth + 1));
    };
    walk(data);
    return [...videos.values()].slice(0, 200);
  }

  function musicChannelKey(video) {
    return video.channelId || normalize(video.channel);
  }

  function isMusicVideo(video) {
    if (!video) return false;
    const known = config.musicChannels.some((channel) =>
      channel.id === video.channelId || normalize(channel.name) === normalize(video.channel));
    return (known || MUSIC_CHANNEL.test(video.channel) || MUSIC_RELEASE.test(video.title))
      && !NOT_A_SONG.test(video.title);
  }

  function loadSubscriptions(force = false) {
    if (subscriptionState === 'loading') return;
    if (!force && subscriptionUpdatedAt && Date.now() - subscriptionUpdatedAt < 5 * 60 * 1000) return;
    subscriptionState = 'loading';
    const url = new URL('/feed/subscriptions', location.origin).href;
    pageDataCache.delete(url);
    fetchRouteData(url).then((data) => {
      if (destroyed) return;
      subscriptionVideos = initialVideos(data).map((video) => ({ ...video, source: 'subscription' }));
      subscriptionState = 'ready';
      subscriptionUpdatedAt = Date.now();
      renderedSignature = '';
      renderHome();
    }).catch(() => {
      if (destroyed) return;
      subscriptionState = 'error';
      renderedSignature = '';
      renderHome();
    });
  }

  function loadHistory(force = false) {
    if (historyState === 'loading') return;
    if (!force && historyUpdatedAt && Date.now() - historyUpdatedAt < 60 * 1000) return;
    historyState = 'loading';
    const url = new URL('/feed/history', location.origin).href;
    pageDataCache.delete(url);
    fetchRouteData(url).then((data) => {
      if (destroyed) return;
      historyVideos = initialVideos(data).map((video) => ({ ...video, source: 'history' }));
      historyState = 'ready';
      historyUpdatedAt = Date.now();
      renderedSignature = '';
      renderHome();
    }).catch(() => {
      if (destroyed) return;
      historyState = 'error';
      renderedSignature = '';
      renderHome();
    });
  }

  async function musicChannelUploads(channel) {
    const response = await fetch(`/feeds/videos.xml?channel_id=${encodeURIComponent(channel.id)}`, {
      credentials: 'include',
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) return [];
    const xml = await response.text();
    const decode = (value) => String(value || '')
      .replace(/&#x([0-9a-f]+);/gi, (_match, code) => String.fromCodePoint(Number.parseInt(code, 16)))
      .replace(/&#(\d+);/g, (_match, code) => String.fromCodePoint(Number(code)))
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    const field = (entry, tag) => decode(entry.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i'))?.[1]);
    return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/gi)].map((match) => {
      const entry = match[1];
      const id = field(entry, 'yt:videoId');
      const title = field(entry, 'title');
      const published = field(entry, 'published');
      const views = entry.match(/<media:statistics\b[^>]*\bviews="(\d+)"/i)?.[1];
      return safeVideo({
        id, title, published, channelId: channel.id, channel: channel.name,
        meta: /^\d+$/.test(views || '')
          ? `${new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(Number(views))} views` : ''
      }, 'music');
    }).filter((video) => video && !NOT_A_SONG.test(video.title));
  }

  function loadMusicDiscovery() {
    if (musicDiscoveryState !== 'idle') return;
    musicDiscoveryState = 'loading';
    fetchRouteData('/feed/history').then(async (data) => {
      const history = initialVideos(data).filter(isMusicVideo);
      const channels = new Map();
      history.forEach((video) => {
        const key = musicChannelKey(video);
        musicHistoryChannels.set(key, (musicHistoryChannels.get(key) || 0) + 1);
        if (/^UC[\w-]{22}$/.test(video.channelId)) channels.set(video.channelId, {
          id: video.channelId, name: video.channel
        });
      });
      const ranked = [...channels.values()]
        .filter((channel) => !config.musicChannels.some((known) => known.id === channel.id))
        .sort((left, right) => (musicHistoryChannels.get(right.id) || 0) - (musicHistoryChannels.get(left.id) || 0))
        .slice(0, 10);
      const results = await Promise.allSettled(ranked.map(musicChannelUploads));
      if (destroyed) return;
      personalMusicVideos = results.flatMap((result) => result.status === 'fulfilled' ? result.value : []);
      musicDiscoveryState = 'ready';
      renderedSignature = '';
      renderHome();
    }).catch(() => {
      if (destroyed) return;
      musicDiscoveryState = 'error';
      renderedSignature = '';
      renderHome();
    });
  }

  function nativeSubscribeButton() {
    const header = document.querySelector('yt-page-header-renderer,ytd-c4-tabbed-header-renderer');
    return [...(header?.querySelectorAll('button') || [])].find((button) => {
      const text = cleanText(button.textContent, 80);
      const label = cleanText(button.getAttribute('aria-label'), 180);
      return /^(?:subscribe|subscribed|abonnieren|abonniert)$/i.test(text)
        || /(?:subscribe|subscription|notification setting|abonn)/i.test(label);
    }) || null;
  }

  // Read endpoints rather than translated labels. Never persist account identity:
  // YouTube owns account/Brand Account switching and supplies the active menu.
  function findEndpoint(value, predicate, seen = new Set()) {
    if (!value || typeof value !== 'object' || seen.has(value)) return null;
    seen.add(value);
    if (predicate(value)) return value;
    for (const child of Object.values(value)) {
      const found = findEndpoint(child, predicate, seen);
      if (found) return found;
    }
    return null;
  }

  function studioEndpoint(header) {
    const endpoint = findEndpoint(header, (node) => {
      try { return new URL(node.url).origin === 'https://studio.youtube.com'; } catch { return false; }
    });
    return endpoint?.url || '';
  }

  let accountTimer;
  let accountMasthead;
  const accountObserver = new MutationObserver(mountMyChannel);

  function clearAccountRequest() {
    document.documentElement.classList.remove('still-youtube-account-menu');
    for (const type of ['pointerdown', 'keydown', 'focusin']) document.removeEventListener(type, dismissAccountRequest, true);
    clearTimeout(accountTimer);
    document.querySelector('#still-youtube-account-menu')?.remove();
    const button = document.querySelector('#still-youtube-my-channel');
    button?.removeAttribute('aria-busy');
    button?.removeAttribute('aria-controls');
    button?.setAttribute('aria-expanded', 'false');
    if (destroyed || !button) {
      accountObserver.disconnect();
      accountMasthead?.removeEventListener('load', onAccountImageLoad, true);
      accountMasthead = null;
      accountPhotoJob = null;
    }
  }

  function dismissAccountRequest(event) {
    const menu = document.querySelector('#still-youtube-account-menu');
    if (event.type === 'keydown') {
      if (event.key !== 'Escape') return;
      if (menu) {
        event.preventDefault();
        event.stopPropagation();
      }
      clearAccountRequest();
      document.querySelector('#still-youtube-my-channel')?.focus({ preventScroll: true });
      return;
    }
    if (event.target.closest?.('#still-youtube-account-menu,#still-youtube-my-channel')) return;
    if (!menu && (event.type === 'focusin' || event.target.closest?.('ytd-popup-container'))) return;
    clearAccountRequest();
  }

  function nativeAccountButton() {
    return document.querySelector('ytd-masthead #avatar-btn, #masthead-container #avatar-btn');
  }

  function openNativeAccount(button) {
    const avatar = nativeAccountButton();
    if (!avatar) return;
    document.querySelector('#still-youtube-account-menu')?.remove();
    button.removeAttribute('aria-controls');
    button.setAttribute('aria-busy', 'true');
    document.documentElement.classList.add('still-youtube-account-menu');
    avatar.click();
    const deadline = performance.now() + 3000;
    const check = () => {
      for (const menu of document.querySelectorAll('ytd-popup-container ytd-multi-page-menu-renderer')) {
        const rect = menu.getBoundingClientRect();
        if (rect.width && rect.height && menu.contains(document.elementFromPoint(
          rect.left + rect.width / 2, rect.top + Math.min(32, rect.height / 2)
        ))) {
          button.removeAttribute('aria-busy');
          return;
        }
      }
      if (performance.now() >= deadline) openAccountMenu(button, true);
      else accountTimer = setTimeout(check, 100);
    };
    accountTimer = setTimeout(check, 100);
  }

  const accountIcon = 'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21a8 7 0 0 1 16 0';

  function myChannelUrl() {
    // CHANNEL_ID belongs to the viewer. Page metadata belongs to the creator being viewed.
    const id = window.ytcfg?.get?.('CHANNEL_ID');
    if (/^UC[\w-]{22}$/.test(id)) return '/channel/' + id;
    for (const entry of document.querySelectorAll('ytd-guide-entry-renderer')) {
      const data = entry.data;
      if (data?.icon?.iconType !== 'ACCOUNT_BOX' && data?.icon?.iconType !== 'MY_CHANNEL') continue;
      const channel = data.navigationEndpoint?.browseEndpoint?.browseId;
      if (/^UC[\w-]{22}$/.test(channel)) return '/channel/' + channel;
    }
    return '/feed/you';
  }

  // The account button and its menu can request the same missing profile.
  // Only share an in-flight lookup for the current button, never save it.
  let viewerRequest;
  function viewerData(avatar) {
    if (viewerRequest && viewerRequest.avatar === avatar) return viewerRequest.promise;
    const promise = fetch('/feed/you', {
      credentials: 'same-origin', mode: 'same-origin',
      signal: AbortSignal.any([avatarAbort.signal, AbortSignal.timeout(6000)])
    }).then(async response => response.ok ? assignedJson(await response.text()) : null)
      .finally(() => { if (viewerRequest?.promise === promise) viewerRequest = null; });
    viewerRequest = { avatar, promise };
    return promise;
  }

  function resolveProfileLinks(menu, profile, studio, channel) {
    const apply = id => {
      if (!/^UC[\w-]{22}$/.test(id)) return;
      profile.href = '/channel/' + id;
      profile.lastChild.textContent = speak('My channel');
      const edit = document.createElement('a');
      edit.href = 'https://studio.youtube.com/channel/' + id + '/editing/profile';
      edit.append(staticIcon('m4 16 12-12a2.83 2.83 0 0 1 4 4L8 20l-5 1ZM14 6l4 4'), speak('Customize channel'));
      const post = document.createElement('a');
      post.href = profile.href + '/posts#still-create-post';
      post.append(staticIcon('M12 5v14M5 12h14'), speak('Create post'));
      studio.after(edit, post);
    };
    if (channel !== '/feed/you') return apply(channel.split('/').pop());
    // Some Brand Accounts have no CHANNEL_ID in the masthead. Read only the
    // identity section on You, never browse IDs in history or recommendations.
    const avatar = nativeAccountButton();
    if (!avatar) return;
    viewerData(avatar).then(data => {
      if (!menu.isConnected || nativeAccountButton() !== avatar) return;
      const header = data?.header || data?.contents?.twoColumnBrowseResultsRenderer?.secondaryContents
        ?.browseSecondaryContentsRenderer?.contents?.find(item => item.profileColumnRenderer);
      const endpoint = findEndpoint(header, item => /^UC[\w-]{22}$/.test(item.browseEndpoint?.browseId));
      apply(endpoint?.browseEndpoint.browseId);
    }).catch(() => {}); // The profile and Studio links already work without the ID.
  }

  function openAccountMenu(button, nativeFailed = false) {
    clearAccountRequest();
    const menu = document.createElement('nav');
    menu.id = 'still-youtube-account-menu';
    menu.setAttribute('aria-label', speak('YouTube account'));
    const add = (label, href, icon) => {
      const row = document.createElement(href ? 'a' : 'button');
      if (href) row.href = href;
      else row.type = 'button';
      row.append(staticIcon(icon), label);
      menu.appendChild(row);
      return row;
    };
    const avatar = nativeAccountButton();
    const signIn = document.querySelector('ytd-masthead a[href*="accounts.google.com"], ytd-masthead a[href*="ServiceLogin"], ytd-masthead a[href^="/signin"]');
    if (!avatar && (signIn || window.ytcfg?.get?.('LOGGED_IN') === false)) {
      add(speak('Sign in'), signIn?.href || '/signin', accountIcon);
    } else {
      // Let YouTube resolve the active channel, even after switching Brand Accounts.
      const channel = myChannelUrl();
      const profile = add(channel === '/feed/you' ? speak('YouTube profile') : speak('My channel'), channel, accountIcon);
      const studio = add('YouTube Studio', 'https://studio.youtube.com/', 'M12 2 21 7v10l-9 5-9-5V7ZM10 8.5v7l6-3.5Z');
      resolveProfileLinks(menu, profile, studio, channel);
      menu.appendChild(document.createElement('hr'));
    }
    add(speak('Switch account'), '/channel_switcher', 'M3 8h17l-4-4M21 16H4l4 4');
    add(speak('Google Account'), 'https://myaccount.google.com/', 'M13 4h7v7M20 4 10 14M10 5H4v15h15v-6');
    if (avatar) {
      const native = add(speak('YouTube account menu'), '', 'M4 6h16M4 12h16M4 18h16');
      native.addEventListener('click', event => {
        event.stopPropagation();
        openNativeAccount(button);
      });
    }
    if (nativeFailed) {
      const status = document.createElement('p');
      status.setAttribute('role', 'status');
      status.textContent = speak('YouTube could not open its menu.');
      menu.appendChild(status);
    }
    menu.addEventListener('keydown', event => {
      const items = [...menu.querySelectorAll('a,button')];
      const index = items.indexOf(document.activeElement);
      const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: items.length - 1 }[event.key];
      if (next === undefined) return;
      event.stopPropagation();
      event.preventDefault();
      items[(next + items.length) % items.length].focus();
    });
    button.after(menu);
    button.setAttribute('aria-controls', menu.id);
    button.setAttribute('aria-expanded', 'true');
    for (const type of ['pointerdown', 'keydown', 'focusin']) document.addEventListener(type, dismissAccountRequest, true);
    menu.querySelector('a').focus({ preventScroll: true });
  }

  // The hidden masthead can leave a transparent pixel in #avatar-btn. Its
  // account renderer and YouTube's initial topbar often have the photo first.
  function accountPhotos(avatar, topbar) {
    const source = avatar?.querySelector('img');
    const renderer = avatar?.closest('ytd-topbar-menu-button-renderer')?.data;
    const buttons = topbar?.desktopTopbarRenderer?.topbarButtons || [];
    const initial = buttons.find(item => item.topbarMenuButtonRenderer?.avatar)?.topbarMenuButtonRenderer;
    const photos = new Set();
    function add(value) {
      if (!value) return;
      let url;
      try { url = new URL(value, location.origin); } catch { return; }
      if (url.origin !== location.origin && !(url.protocol === 'https:' &&
          /^(?:yt3\.(?:ggpht|googleusercontent)|lh\d+\.googleusercontent)\.com$/i.test(url.hostname))) return;
      if (url.protocol === 'https:' && url.origin !== location.origin && !url.search) {
        photos.add(url.href.replace(/=s\d+(?=-|$)/, '=s96'));
      }
      photos.add(url.href);
    }
    function addRenderer(data) {
      const images = data?.avatar?.thumbnails || data?.avatar?.avatarViewModel?.image?.sources;
      if (Array.isArray(images)) [...images].sort((a, b) => b.width - a.width).forEach(item => add(item.url));
    }
    if (source?.srcset) add(source.currentSrc);
    add(source?.getAttribute('src'));
    add(source?.getAttribute('data-thumb'));
    add(source?.getAttribute('data-src'));
    addRenderer(renderer);
    // Initial data can describe a previous account after a switch.
    if (!photos.size) addRenderer(initial);
    return [...photos];
  }

  let accountPhotoJob;
  function syncAccountPhoto(button) {
    const avatar = nativeAccountButton();
    const signedOut = window.ytcfg?.get?.('LOGGED_IN') === false || (!avatar &&
      document.querySelector('ytd-masthead a[href*="accounts.google.com"], ytd-masthead a[href^="/signin"]'));
    const channel = !signedOut && (avatar || window.ytcfg?.get?.('LOGGED_IN')) ? myChannelUrl() : '';
    const photos = signedOut ? [] : accountPhotos(avatar, window.ytInitialData?.topbar);
    const key = JSON.stringify(photos);
    if (accountPhotoJob?.button === button) {
      // Lazy image loads change the photo without changing the owner of the links.
      if (accountPhotoJob.channel !== channel || (channel === '/feed/you' && accountPhotoJob.avatar !== avatar)) {
        clearAccountRequest();
      } else if (accountPhotoJob.key === key) return;
    }
    const job = { button, key, channel, avatar };
    accountPhotoJob = job;
    const active = () => !destroyed && accountPhotoJob === job && button.isConnected;
    const previous = button.querySelector('img');
    if (!photos.includes(previous?.src)) previous?.remove();
    if (previous?.isConnected && photos[0] === previous.src) return;

    async function tryPhoto(url) {
      const image = new Image();
      image.alt = '';
      image.referrerPolicy = 'no-referrer';
      image.src = url;
      // decode() rejects in a tab that is not shown (Still's hidden slots), and
      // that used to fall through to a 2 MB fetch of /feed/you. A plain load
      // is enough here.
      const loaded = await new Promise((resolve) => {
        if (image.complete) return resolve(image.naturalWidth > 0);
        image.addEventListener('load', () => resolve(true), { once: true });
        image.addEventListener('error', () => resolve(false), { once: true });
      });
      if (!loaded) return false;
      if (!active() || image.naturalWidth < 8 || image.naturalHeight < 8) return false;
      previous?.remove();
      button.appendChild(image);
      return true;
    }
    async function load() {
      for (const url of photos) {
        if (!active() || await tryPhoto(url)) return;
      }
      if (!active() || !channel) return;
      // Use the viewer's own channel, never the channel currently on screen.
      if (channel !== '/feed/you') {
        const url = await fetchChannelAvatar(channel);
        if (active() && url && !photos.includes(url)) await tryPhoto(url);
      } else {
        const data = await viewerData(avatar);
        if (!active() || !data) return;
        const profile = findEndpoint(data?.contents, item => item.profileColumnUserInfoRenderer)?.profileColumnUserInfoRenderer;
        const alternatives = [
          ...accountPhotos(null, data.topbar),
          largestImage(profile?.thumbnail?.thumbnails),
          largestImage(data.header?.pageHeaderRenderer?.content?.pageHeaderViewModel
            ?.image?.decoratedAvatarViewModel?.avatar?.avatarViewModel?.image?.sources)
        ];
        for (const url of new Set(alternatives)) {
          if (!active() || (url && !photos.includes(url) && await tryPhoto(url))) return;
        }
      }
    }
    load().catch(() => {}); // Keep the account icon usable if YouTube is unavailable.
  }

  function onAccountImageLoad(event) {
    if (event.target.closest?.('#avatar-btn')) mountMyChannel();
  }

  function mountMyChannel() {
    const show = isCustomRoute(location.href) || location.pathname === '/watch' || isHome();
    let button = document.querySelector('#still-youtube-my-channel');
    if (!show || destroyed) { button?.remove(); clearAccountRequest(); return; }
    if (!button) {
      button = document.createElement('button');
      button.id = 'still-youtube-my-channel';
      button.type = 'button';
      button.setAttribute('aria-expanded', 'false');
      button.setAttribute('aria-label', speak('YouTube account'));
      button.title = speak('YouTube account');
      button.appendChild(staticIcon(accountIcon));
      button.addEventListener('click', () => {
        if (document.querySelector('#still-youtube-account-menu')) clearAccountRequest();
        else openAccountMenu(button);
      });
      document.body.appendChild(button);
    }
    // Watch renders skip playback mutations. Observe only the masthead once it arrives.
    const masthead = document.querySelector('ytd-masthead, #masthead-container') || document.body;
    if (masthead !== accountMasthead) {
      accountObserver.disconnect();
      accountMasthead?.removeEventListener('load', onAccountImageLoad, true);
      accountMasthead = masthead;
      accountMasthead.addEventListener('load', onAccountImageLoad, true);
      accountObserver.observe(masthead, { childList: true, subtree: true, attributeFilter: ['src', 'srcset', 'data-thumb', 'data-src'] });
    }
    syncAccountPhoto(button);
  }

  function channelPageData() {
    const data = routeData() || {};
    const metadata = data?.metadata?.channelMetadataRenderer || {};
    const viewModel = data?.header?.pageHeaderRenderer?.content?.pageHeaderViewModel || {};
    const useNativeDom = nativeDataUrl === location.href;
    const header = useNativeDom ? document.querySelector('yt-page-header-renderer,ytd-c4-tabbed-header-renderer') : null;
    const routeName = decodeURIComponent(location.pathname.split('/').filter(Boolean)[0] || '').replace(/^@/, '').replace(/[-_]+/g, ' ');
    const title = cleanText(
      metadata.title
      || viewModel.title?.dynamicTextViewModel?.text?.content
      || header?.querySelector('h1.dynamicTextViewModelH1,h1')?.textContent
      || (useNativeDom ? document.title.replace(/\s*-\s*YouTube\s*$/i, '') : routeName),
      160
    );
    const metadataParts = (viewModel.metadata?.contentMetadataViewModel?.metadataRows || [])
      .flatMap((row) => row?.metadataParts || [])
      .map((part) => cleanText(part?.text?.content, 100))
      .filter(Boolean);
    const handle = metadataParts.find((part) => part.startsWith('@'))
      || cleanText(header?.textContent.match(/@[\p{L}\p{N}_.-]+/u)?.[0], 100);
    const stats = metadataParts.filter((part) => part !== handle).join(' · ');
    const avatar = largestImage(metadata.avatar?.thumbnails)
      || largestImage(viewModel.image?.decoratedAvatarViewModel?.avatar?.avatarViewModel?.image?.sources)
      || cleanText(header?.querySelector('yt-avatar-shape img,img')?.src, 1400);
    const banner = largestImage(viewModel.banner?.imageBannerViewModel?.image?.sources)
      || cleanText(useNativeDom ? document.querySelector('#page-header-banner img')?.src : '', 1400);
    const description = cleanText(
      metadata.description
      || viewModel.description?.descriptionPreviewViewModel?.description?.content
      || header?.querySelector('yt-description-preview-view-model')?.textContent,
      900
    );
    const baseUrl = location.origin + location.pathname.match(/^\/(?:@[^/]+|(?:channel|c|user)\/[^/]+)/i)[0];
    const subscribeButton = useNativeDom && nativeSubscribeButton();
    const subscribeLabel = cleanText(subscribeButton?.textContent, 80) || speak('Subscribe');
    let tabs = [...(useNativeDom ? document.querySelectorAll('yt-tab-group-shape yt-tab-shape[tab-title]') : [])]
      .map((tab) => ({
        label: cleanText(tab.getAttribute('tab-title') || tab.textContent, 40),
        selected: tab.getAttribute('aria-selected') === 'true'
      }))
      .filter((tab) => /^(?:Home|Videos|Shorts|Live|Playlists|Posts|Community)$/i.test(tab.label));
    const dataTabs = (data.contents?.twoColumnBrowseResultsRenderer?.tabs || []).flatMap((entry) => {
      const tab = entry.tabRenderer;
      const href = tab?.endpoint?.commandMetadata?.webCommandMetadata?.url;
      if (!href) return [];
      try {
        const url = new URL(href, location.origin);
        if (url.origin !== location.origin || !tab.title || !/^\/(?:@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)(?:\/(?:featured|videos|shorts|streams|playlists|posts|community|podcasts|releases|courses|store|channels|membership))?\/?$/.test(url.pathname)) return [];
        // Featured is YouTube's native Home URL; Still's Home uses the base.
        return [{ label: cleanText(tab.title, 60), href: url.href.replace(/\/featured\/?$/, ''), selected: tab.selected === true }];
      } catch { return []; }
    });
    if (dataTabs.length) tabs = dataTabs;
    const posts = tabs.find(tab => tab.href && /\/posts\/?$/.test(new URL(tab.href).pathname));
    const owner = data.header?.c4TabbedHeaderRenderer?.isChannelOwner
      || (metadata.externalId && myChannelUrl() === '/channel/' + metadata.externalId);
    const studioUrl = studioEndpoint(data.header) || (owner ? 'https://studio.youtube.com/' : '');
    return {
      title,
      handle,
      stats,
      avatar,
      banner,
      description,
      baseUrl,
      studioUrl,
      postsUrl: posts?.href || baseUrl + '/posts',
      channelId: metadata.externalId,
      subscribeLabel,
      canSubscribe: Boolean(subscribeButton && !subscribeButton.disabled),
      subscribed: /subscribed|abonniert/i.test(subscribeLabel),
      tabs
    };
  }

  function channelCardVideo(card, channel) {
    if (card.closest('#still-youtube-channel')) return null;
    const link = [...card.querySelectorAll('a[href*="/watch"],a[href*="/shorts/"]')].find((anchor) => {
      try {
        const parsed = new URL(anchor.href, location.origin);
        return /^[\w-]{11}$/.test(parsed.searchParams.get('v') || parsed.pathname.match(/^\/shorts\/([\w-]{11})/)?.[1] || '');
      } catch { return false; }
    });
    if (!link) return null;
    let id = '';
    try {
      const parsed = new URL(link.href, location.origin);
      id = parsed.searchParams.get('v') || parsed.pathname.match(/^\/shorts\/([\w-]{11})/)?.[1] || '';
    } catch { return null; }
    const title = cleanText(
      card.querySelector('.ytLockupMetadataViewModelTitle,#video-title,#video-title-link,h3 a')?.textContent
      || link.getAttribute('title')
      || link.getAttribute('aria-label'),
      500
    );
    if (!title) return null;
    const thumbnail = cleanText(card.querySelector('yt-thumbnail-view-model img,#thumbnail img,img')?.src, 1400);
    const meta = cleanText(
      card.querySelector('yt-content-metadata-view-model,.ytLockupMetadataViewModelMetadata,#metadata-line')?.textContent,
      220
    );
    const duration = cleanText(card.querySelector('badge-shape,.ytd-thumbnail-overlay-time-status-renderer')?.textContent, 24);
    return safeVideo({
      id,
      title,
      channel: channel.title,
      channelUrl: channel.baseUrl,
      avatar: channel.avatar,
      thumbnail,
      url: link.href,
      meta,
      duration
    }, 'channel');
  }

  function initialShortVideos(channel, data = routeData()) {
    if (!/\/shorts\/?$/i.test(location.pathname)) return [];
    const videos = new Map();
    const visited = new WeakSet();
    const walk = (value, depth = 0) => {
      if (!value || typeof value !== 'object' || depth > 28 || visited.has(value)) return;
      visited.add(value);
      const model = value.shortsLockupViewModel;
      if (model) {
        const command = model.onTap?.innertubeCommand;
        const id = cleanText(command?.reelWatchEndpoint?.videoId, 20);
        const url = cleanText(command?.commandMetadata?.webCommandMetadata?.url, 1000);
        const title = cleanText(model.overlayMetadata?.primaryText?.content || model.accessibilityText?.split(',')?.[0], 500);
        const meta = cleanText(model.overlayMetadata?.secondaryText?.content, 120);
        const thumbnail = largestImage(model.thumbnailViewModel?.thumbnailViewModel?.image?.sources)
          || largestImage(command?.reelWatchEndpoint?.thumbnail?.thumbnails);
        const video = safeVideo({
          id,
          title,
          channel: channel.title,
          channelUrl: channel.baseUrl,
          avatar: channel.avatar,
          thumbnail,
          url: new URL(url || `/shorts/${id}`, location.origin).href,
          meta
        }, 'channel');
        if (video && !videos.has(video.id)) videos.set(video.id, video);
      }
      Object.values(value).forEach((child) => walk(child, depth + 1));
    };
    walk(data);
    return [...videos.values()];
  }

  function channelVideos(channel) {
    const unique = new Map();
    initialShortVideos(channel).forEach((video) => unique.set(video.id, video));
    if (!/\/shorts\/?$/i.test(location.pathname)) {
      initialVideos(routeData(), channel).forEach((video) => unique.set(video.id, video));
    }
    if (nativeDataUrl === location.href) {
      document.querySelectorAll(CARD_SELECTOR).forEach((card) => {
        const video = channelCardVideo(card, channel);
        if (video && !unique.has(video.id)) unique.set(video.id, video);
      });
    }
    return [...unique.values()].slice(0, 200);
  }

  function mixedVideos() {
    if (feedMode === 'normal') {
      const videos = new Map(nativePicks);
      const data = routeData();
      if (data?.contents?.twoColumnBrowseResultsRenderer) {
        initialVideos(data).forEach((video) => {
          const native = videos.get(video.id);
          videos.set(video.id, native ? {
            ...native,
            channelId: native.channelId || video.channelId,
            channelUrl: native.channelUrl || video.channelUrl,
            avatar: native.avatar || video.avatar,
            meta: video.meta || native.meta
          } : { ...video, source: 'recommended' });
        });
      }
      return [...videos.values()].slice(0, 200);
    }
    if (feedMode === 'music') {
      const unique = new Map();
      [
        ...personalMusicVideos,
        ...config.musicHomeFeed.videos.map((video) => safeVideo(video, 'music')).filter(isMusicVideo),
        ...subscriptionVideos.filter(isMusicVideo),
        ...[...nativePicks.values()].filter(isMusicVideo)
      ].filter(Boolean).forEach((video) => {
        if (!unique.has(video.id)) unique.set(video.id, video);
      });
      const score = (video) => {
        const affinity = musicHistoryChannels.get(musicChannelKey(video))
          || musicHistoryChannels.get(normalize(video.channel)) || 0;
        const age = video.published ? Date.now() - Date.parse(video.published) : Infinity;
        return Math.min(affinity, 8) * 8
          + (MUSIC_RELEASE.test(video.title) ? 18 : 0)
          + (video.source === 'subscription' ? 10 : 0)
          + (age < 7 * 86400000 ? 12 : age < 30 * 86400000 ? 6 : 0);
      };
      const buckets = new Map();
      [...unique.values()].forEach((video) => {
        const key = musicChannelKey(video);
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(video);
      });
      const ranked = [...buckets.values()];
      ranked.forEach((bucket) => bucket.sort((a, b) =>
        score(b) - score(a) || Date.parse(b.published || 0) - Date.parse(a.published || 0)));
      ranked.sort((a, b) => score(b[0]) - score(a[0]));
      const result = [];
      for (let round = 0; ranked.some((bucket) => bucket[round]) && result.length < 200; round += 1) {
        ranked.forEach((bucket) => { if (bucket[round] && result.length < 200) result.push(bucket[round]); });
      }
      return result;
    }
    if (feedMode === 'subscriptions') return subscriptionVideos.slice(0, 200);
    if (feedMode === 'history') return historyVideos.slice(0, 200);
    const selected = config.homeFeed.videos.map((video) => safeVideo(video, 'selected')).filter(Boolean);
    const selectedIds = new Set(selected.map((video) => video.id));
    const discoveries = [...nativePicks.values()].filter((video) => !selectedIds.has(video.id));
    const result = [];
    let discoveryIndex = 0;
    selected.forEach((video, index) => {
      result.push(video);
      if ((index + 1) % 6 === 0 && discoveries[discoveryIndex]) result.push(discoveries[discoveryIndex++]);
    });
    if (!selected.length) result.push(...discoveries);
    return result.slice(0, 200);
  }

  function staticIcon(path) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const shape = document.createElementNS(svg.namespaceURI, 'path');
    shape.setAttribute('d', path);
    svg.appendChild(shape);
    return svg;
  }

  function setFeedMode(nextMode) {
    if (!['normal', 'selective', 'music', 'subscriptions', 'history'].includes(nextMode) || feedMode === nextMode) return;
    nativePicks.clear();
    feedMode = nextMode;
    try { localStorage.setItem('still-youtube-feed-mode', feedMode); } catch {}
    window.dispatchEvent(new CustomEvent('still-youtube-mode-change', { detail: { mode: feedMode } }));
    if (feedMode === 'subscriptions') loadSubscriptions(true);
    if (feedMode === 'history') loadHistory(true);
    if (feedMode === 'music') {
      loadSubscriptions();
      loadMusicDiscovery();
    }
    renderedSignature = '';
    renderHome();
    document.querySelector('#still-youtube-home')?.scrollTo(0, 0);
  }

  function feedModeControl() {
    const control = document.createElement('nav');
    control.className = 'still-feed-mode';
    control.setAttribute('aria-label', speak('YouTube feeds'));
    [
      ['normal', speak('Normal')],
      ['selective', speak('Selective')],
      ['music', speak('Music')],
      ['subscriptions', speak('Subscriptions')],
      ['history', speak('History')]
    ].forEach(([value, label]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.mode = value;
      button.textContent = label;
      button.classList.toggle('selected', feedMode === value);
      button.setAttribute('aria-pressed', String(feedMode === value));
      button.addEventListener('click', () => setFeedMode(value));
      control.appendChild(button);
    });
    return control;
  }

  // Keep the Normal-mode shortcut off the native toolbar and account menus.
  function syncNativeModes() {
    const current = document.querySelector('#still-youtube-native-mode');
    if (feedMode !== 'normal' || isHome() || isCustomRoute(location.href)) {
      current?.remove();
      return;
    }
    if (current) return;
    const edge = document.createElement('div');
    edge.id = 'still-youtube-native-mode';
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.title = speak('YouTube feeds');
    trigger.setAttribute('aria-label', trigger.title);
    trigger.append(staticIcon('M9 6l6 6-6 6'));
    const modes = feedModeControl();
    modes.popover = 'auto';
    trigger.popoverTargetElement = modes;
    modes.addEventListener('click', () => { if (modes.matches(':popover-open')) modes.hidePopover(); });
    edge.append(trigger, modes);
    document.body.appendChild(edge);
  }

  function shelfAction(label, icon, action) {
    const link = typeof action === 'string';
    const item = document.createElement(link ? 'a' : 'button');
    item.className = 'still-shelf-link';
    if (link) item.href = action;
    else {
      item.type = 'button';
      item.addEventListener('click', action);
    }
    item.append(staticIcon(icon), document.createTextNode(label));
    return item;
  }

  function manageSources() {
    window.postMessage({ type: 'still-open-learn' }, location.origin);
  }

  function navigationList() {
    const nav = document.createElement('nav');
    nav.className = 'still-shelf-scroll';
    nav.setAttribute('aria-label', speak('YouTube navigation'));
    const group = (...items) => {
      const section = document.createElement('div');
      section.className = 'still-shelf-group';
      section.append(...items);
      nav.appendChild(section);
    };
    const mode = (label, icon, value) => {
      const row = shelfAction(label, icon, () => {
        setFeedMode(value);
        if (!isHome()) customNavigate('/');
      });
      row.dataset.feed = value;
      return row;
    };
    const home = shelfAction(speak('Home'), 'M3 10 12 3l9 7v11h-6v-7H9v7H3z', () => {
      if (!['normal', 'selective'].includes(feedMode)) setFeedMode('selective');
      if (!isHome()) location.assign('/');
      else document.querySelector('#still-youtube-home')?.scrollTo(0, 0);
    });
    home.dataset.feed = 'home';
    group(
      home,
      mode(speak('Subscriptions'), 'M8 3h8M5 6h14M3 10h18v11H3zM10 13l4 2.5-4 2.5z', 'subscriptions'),
      mode(speak('Music'), 'M9 17V5l11-2v12M9 17a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0Zm11-2a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0Z', 'music')
    );
    group(
      mode(speak('History'), 'M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v5l4 2', 'history'),
      shelfAction(speak('Playlists'), 'M3 5h16M3 10h11M3 15h8m5-2 6 4-6 4z', '/feed/playlists'),
      shelfAction(speak('Watch later'), 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l4 2', '/playlist?list=WL'),
      shelfAction(speak('Liked videos'), 'M7 10v11H3V10zm0 0 5-7q3 0 2 4l-1 3h6q3 0 2 3l-2 6q-.6 2-3 2H7', '/playlist?list=LL')
    );
    group(
      shelfAction('YouTube Studio', 'M12 2l9 5v10l-9 5-9-5V7zM10 8l6 4-6 4z', 'https://studio.youtube.com/'),
      shelfAction(speak('Manage sources'), 'M3 6h5m4 0h9M3 12h11m4 0h3M3 18h3m4 0h11M8 4h4v4H8zM14 10h4v4h-4zM6 16h4v4H6z', manageSources),
      colorToggle(),
      shelfAction(speak('YouTube settings'), 'M10 3h4l.6 2.4 2 .9 2.2-1.1 2 3.6-1.8 1.7v3l1.8 1.7-2 3.6-2.2-1.1-2 .9L14 21h-4l-.6-2.4-2-.9-2.2 1.1-2-3.6L5 13.5v-3L3.2 8.8l2-3.6 2.2 1.1 2-.9zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z', '/account')
    );
    return nav;
  }

  function shelfChannels(videos) {
    const channels = new Map();
    const sources = feedMode === 'music' ? config.musicChannels : feedMode === 'selective' ? config.enabled : [];
    for (const { id, name, avatar } of sources) {
      channels.set(id, { channelId: id, channel: name, avatar, channelUrl: '/channel/' + id });
    }
    for (const video of videos) {
      const key = video.channelId || video.channelUrl;
      if (!key || !video.channelUrl) continue;
      const known = channels.get(key);
      if (known) known.avatar ||= video.avatar;
      else if (feedMode !== 'selective') channels.set(key, {
        channelId: video.channelId, channel: video.channel, avatar: video.avatar, channelUrl: video.channelUrl
      });
    }
    return [...channels.values()];
  }

  function channelList(shelf) {
    const input = document.createElement('input');
    input.type = 'search';
    input.className = 'still-source-search';
    input.placeholder = speak('Find a channel');
    input.setAttribute('aria-label', input.placeholder);
    const list = document.createElement('div');
    list.className = 'still-source-list still-shelf-scroll';
    const message = document.createElement('p');
    message.className = 'still-source-message';
    message.setAttribute('role', 'status');
    const filter = () => {
      const query = normalize(input.value);
      let found = 0;
      for (const link of list.querySelectorAll('.still-source')) {
        link.hidden = !normalize(link.title).includes(query);
        if (!link.hidden) found++;
      }
      message.hidden = found > 0;
      message.textContent = found ? '' : query ? speak('No matching channels.') : list.dataset.empty;
    };
    input.addEventListener('input', filter);
    shelf.addEventListener('beforetoggle', (event) => {
      if (event.newState === 'closed' && input.value) {
        input.value = '';
        filter();
      }
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        list.querySelector('.still-source:not([hidden])')?.focus();
      }
    });
    const footer = document.createElement('div');
    footer.className = 'still-shelf-group';
    const subscriptions = shelfAction(speak('All subscriptions'), 'M3 5h18M3 12h18M3 19h18', '/feed/channels');
    const manage = shelfAction(speak('Manage sources'), 'M4 5h16M4 12h16M4 19h16M9 3v4m7 3v4m-9 3v4', manageSources);
    const refresh = shelfAction(speak('Refresh feed'), 'M20 5v6h-6M4 19v-6h6M20 11a8 8 0 0 0-14-4M4 13a8 8 0 0 0 14 4', () => {
      if (feedMode === 'subscriptions') loadSubscriptions(true);
      else if (feedMode === 'history') loadHistory(true);
      else location.reload();
    });
    refresh.hidden = !isHome();
    footer.append(subscriptions, manage, refresh);
    list.append(message);
    shelf.append(input, list, footer);
    let last = '';
    return (videos) => {
      const channels = shelfChannels(videos);
      const loading = feedMode === 'selective' ? config.homeFeed.loading :
        feedMode === 'music' ? config.musicHomeFeed.loading || musicDiscoveryState === 'loading' :
        feedMode === 'subscriptions' ? subscriptionState === 'loading' : feedMode === 'history' && historyState === 'loading';
      const key = JSON.stringify([feedMode, loading, channels]);
      if (last === key) return;
      last = key;
      shelf.querySelector('h2').textContent = ({
        normal: speak('In your feed'), music: speak('Music channels'), subscriptions: speak('Subscribed channels'),
        history: speak('Recently watched'), selective: speak('Your sources')
      })[feedMode];
      subscriptions.hidden = feedMode !== 'subscriptions';
      manage.hidden = feedMode === 'subscriptions';
      list.dataset.empty = loading ? speak('Loading channels…') : feedMode === 'selective' ? speak('Choose sources to fill this list.') : speak('No channels in this feed yet.');
      const rows = new Map([...list.querySelectorAll('.still-source')].map(row => [row.href, row]));
      const keep = new Set();
      let previous = message;
      for (const channel of channels) {
        const url = new URL(channel.channelUrl, location.origin).href;
        let row = rows.get(url);
        if (!row) {
          row = document.createElement('a');
          row.href = url;
          row.className = 'still-source';
          const avatar = document.createElement('span');
          avatar.className = 'still-channel-avatar';
          avatar.setAttribute('aria-hidden', 'true');
          row.append(avatar, document.createElement('span'));
        }
        if (row.title !== channel.channel || row.dataset.avatar !== channel.avatar) {
          row.title = row.lastChild.textContent = channel.channel;
          row.dataset.avatar = channel.avatar || '';
          hydrateAvatar(row.firstChild, channel);
        }
        if (previous.nextSibling !== row) previous.after(row);
        previous = row;
        keep.add(row);
      }
      for (const row of rows.values()) if (!keep.has(row)) row.remove();
      filter();
    };
  }

  function resizeShelf(shelf, side) {
    const grip = document.createElement('div');
    grip.className = 'still-shelf-grip';
    grip.setAttribute('role', 'separator');
    grip.setAttribute('aria-label', speak('Panel width'));
    grip.setAttribute('aria-orientation', 'vertical');
    grip.tabIndex = 0;
    const direction = side === 'left' ? 1 : -1;
    const setWidth = (width) => {
      const maximum = Math.min(540, Math.max(0, innerWidth - 16));
      const minimum = Math.min(260, maximum);
      const next = Math.max(minimum, Math.min(maximum, Math.round(width)));
      shelf.style.width = next + 'px';
      grip.setAttribute('aria-valuemin', minimum);
      grip.setAttribute('aria-valuemax', maximum);
      grip.setAttribute('aria-valuenow', next);
    };
    grip.onpointerdown = (event) => {
      if (event.button !== 0) return;
      const start = event.clientX;
      const width = shelf.offsetWidth;
      grip.setPointerCapture(event.pointerId);
      grip.onpointermove = move => setWidth(width + direction * (move.clientX - start));
    };
    grip.onlostpointercapture = () => { grip.onpointermove = null; };
    grip.onkeydown = (event) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      setWidth(shelf.offsetWidth + direction * (event.key === 'ArrowLeft' ? -16 : 16));
    };
    grip.ondblclick = () => setWidth(320);
    shelf.addEventListener('beforetoggle', (event) => {
      if (event.newState === 'open') setWidth(parseFloat(shelf.style.width) || 320);
    });
    shelf.appendChild(grip);
  }

  // Reveal controls before the pointer reaches them, without laying invisible
  // hit areas over thumbnails, links or the video player.
  let nearControls = '';
  function setControlZone(zone) {
    if (zone === nearControls) return;
    nearControls = zone;
    if (zone) document.documentElement.dataset.stillYoutubeNear = zone;
    else delete document.documentElement.dataset.stillYoutubeNear;
  }

  function trackControls(event) {
    if (event.pointerType === 'touch') return;
    const { clientX: x, clientY: y } = event;
    // Beside a watch page's chat or playlist column, the top right controls
    // sit at the column's edge (see --still-side-panel-inset).
    const inset = parseFloat(document.documentElement.style.getPropertyValue('--still-side-panel-inset')) || 0;
    const right = innerWidth - inset - x;
    if (y < 88 && right >= 0) {
      if (x < Math.min(148, innerWidth / 2)) return setControlZone('top-left');
      if (right < (innerWidth > 700 ? 228 : 132)) return setControlZone('top-right');
    }
    if (Math.abs(y - innerHeight / 2) < 112) {
      if (x < 64) return setControlZone('left');
      if (right < 64) return setControlZone('right');
    }
    setControlZone('');
  }

  function clearControlZone() {
    setControlZone('');
  }

  function createShelf(side) {
    const left = side === 'left';
    const edge = document.createElement('div');
    edge.className = 'still-edge still-edge-' + side;
    const shelf = document.createElement('aside');
    shelf.className = 'still-shelf';
    shelf.id = 'still-shelf-' + side;
    shelf.popover = 'auto';
    const label = left ? speak('YouTube navigation') : speak('Channels');
    shelf.setAttribute('aria-label', label);
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'still-shelf-trigger';
    trigger.title = label;
    trigger.setAttribute('aria-label', label);
    trigger.setAttribute('aria-controls', shelf.id);
    trigger.setAttribute('aria-expanded', 'false');
    trigger.popoverTargetElement = shelf;
    trigger.append(staticIcon(left ? 'M3 6h18M3 12h18M3 18h18' : 'M3 5h18v12H3zM7 21h10M10 8l5 3-5 3z'));
    if (!left) {
      const caption = document.createElement('span');
      caption.textContent = label;
      trigger.append(caption);
    }
    const header = document.createElement('header');
    const title = document.createElement('h2');
    title.textContent = 'YouTube';
    const close = document.createElement('button');
    close.type = 'button';
    close.setAttribute('aria-label', speak('Close {panel}', { panel: label }));
    close.append(staticIcon('M6 6l12 12M6 18 18 6'));
    close.popoverTargetElement = shelf;
    close.popoverTargetAction = 'hide';
    header.append(title, close);
    shelf.append(header);
    if (left) shelf.append(navigationList());
    const updateList = left ? null : channelList(shelf);
    resizeShelf(shelf, side);
    const rail = document.createElement('div');
    rail.className = 'still-shelf-rail';
    rail.setAttribute('aria-hidden', 'true');
    rail.append(staticIcon(left ? 'M9 6l6 6-6 6' : 'M15 6l-6 6 6 6'));
    let hoverTimer;
    let peek = false;
    rail.onpointerenter = (event) => {
      if (event.pointerType !== 'mouse') return;
      hoverTimer = setTimeout(() => {
        if (!shelf.isConnected || document.querySelector('.still-shelf:popover-open,#still-youtube-my-channel[aria-expanded=true],.still-channel-avatar-viewer')) return;
        peek = true;
        shelf.showPopover();
      }, 320);
    };
    rail.onpointerleave = () => clearTimeout(hoverTimer);
    rail.onclick = () => { clearTimeout(hoverTimer); shelf.showPopover(); };
    shelf.onpointerenter = () => clearTimeout(hoverTimer);
    shelf.onpointerleave = () => {
      if (peek) hoverTimer = setTimeout(() => { if (peek && shelf.isConnected) shelf.hidePopover(); }, 280);
    };
    shelf.onpointerdown = () => { peek = false; };
    shelf.addEventListener('focusin', () => { peek = false; });
    shelf.addEventListener('beforetoggle', (event) => {
      const open = event.newState === 'open';
      trigger.setAttribute('aria-expanded', String(open));
      if (!open) peek = false;
      else if (updateList) updateList(edge.videos);
    });
    shelf.addEventListener('toggle', (event) => {
      if (event.newState === 'open' && !peek) {
        (shelf.querySelector('input,.still-shelf-link') || close).focus({ preventScroll: true });
      }
    });
    shelf.addEventListener('click', (event) => {
      if (shelf.matches(':popover-open') && event.target.closest('.still-shelf-link:not(.still-home-color-toggle),a.still-source')) shelf.hidePopover();
    });
    shelf.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        shelf.hidePopover();
        trigger.focus({ preventScroll: true });
        return;
      }
      if (!['ArrowDown','ArrowUp'].includes(event.key) || event.target.matches('input')) return;
      const rows = [...shelf.querySelectorAll('a:not([hidden]),button:not([hidden])')];
      const index = rows.indexOf(document.activeElement);
      event.preventDefault();
      rows[(index + (event.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length]?.focus();
    });
    edge.append(trigger, rail, shelf);
    edge.update = (videos) => {
      if (left) {
        applyMutedColors(edge.closest('main'), shelf.querySelector('.still-home-color-toggle'));
        for (const item of shelf.querySelectorAll('[data-feed]')) {
          const selected = isHome() && (item.dataset.feed === 'home' ? ['normal','selective'].includes(feedMode) : item.dataset.feed === feedMode);
          if (selected) item.setAttribute('aria-current', 'page');
          else item.removeAttribute('aria-current');
        }
      } else {
        edge.videos = videos;
        if (shelf.matches(':popover-open')) updateList(videos);
      }
    };
    return edge;
  }

  function updateShelves(root, videos) {
    for (const side of ['left','right']) {
      let edge = root.querySelector('.still-edge-' + side);
      if (!edge) {
        edge = createShelf(side);
        root.insertBefore(edge, root.querySelector(':scope > header'));
      }
      edge.update(videos);
    }
  }

  // YouTube's dark wordmark, bundled: fetched from gstatic it arrived late or
  // not at all on a slow connection, and the page showed the word "YouTube".
  const YOUTUBE_LOGO = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 493 110"><path fill="#FF0000" d="M154.8,17.5c-1.8-6.7-7.1-12-13.8-13.8c-12.1-3.3-60.8-3.3-60.8-3.3s-48.7,0-60.8,3.3 c-6.7,1.8-12,7.1-13.8,13.8C2.4,29.7,2.4,55,2.4,55s0,25.3,3.3,37.5c1.8,6.7,7.1,12,13.8,13.8c12.1,3.3,60.8,3.3,60.8,3.3 s48.7,0,60.8-3.3c6.7-1.8,12-7.1,13.8-13.8c3.3-12.1,3.3-37.5,3.3-37.5S158.1,29.7,154.8,17.5z"/><polygon fill="#FFFFFF" points="64.7,78.4 105.1,55 64.7,31.6 "/><path fill="#FFFFFF" d="M228.4,99.7c-3.1-2.1-5.3-5.3-6.6-9.7c-1.3-4.4-1.9-10.2-1.9-17.5v-9.9c0-7.3,0.7-13.3,2.2-17.7 c1.5-4.5,3.8-7.7,7-9.7c3.2-2,7.3-3.1,12.4-3.1c5,0,9.1,1,12.1,3.1c3,2.1,5.3,5.3,6.7,9.7c1.4,4.4,2.1,10.3,2.1,17.6v9.9 c0,7.3-0.7,13.1-2.1,17.5c-1.4,4.4-3.6,7.6-6.7,9.7c-3.1,2-7.3,3.1-12.5,3.1C235.7,102.8,231.5,101.7,228.4,99.7z M245.7,89 c0.9-2.2,1.3-5.9,1.3-10.9V56.8c0-4.9-0.4-8.5-1.3-10.7c-0.9-2.3-2.4-3.4-4.5-3.4c-2.1,0-3.5,1.1-4.4,3.4 c-0.9,2.3-1.3,5.8-1.3,10.7v21.3c0,5,0.4,8.7,1.2,10.9c0.8,2.2,2.3,3.3,4.5,3.3C243.3,92.3,244.8,91.2,245.7,89z"/><path fill="#FFFFFF" d="M464.9,72.7v3.5c0,4.4,0.1,7.7,0.4,9.9c0.3,2.2,0.8,3.8,1.6,4.8c0.8,1,2.1,1.5,3.8,1.5 c2.3,0,3.9-0.9,4.7-2.7c0.9-1.8,1.3-4.8,1.4-8.9l13.3,0.8c0.1,0.6,0.1,1.4,0.1,2.4c0,6.3-1.7,11-5.2,14.1 c-3.5,3.1-8.3,4.7-14.6,4.7c-7.6,0-12.9-2.4-15.9-7.1c-3-4.7-4.6-12.1-4.6-22V61.6c0-10.2,1.6-17.7,4.7-22.4 c3.2-4.7,8.6-7.1,16.2-7.1c5.3,0,9.3,1,12.1,2.9c2.8,1.9,4.8,4.9,6,9c1.2,4.1,1.7,9.7,1.7,16.9v11.7H464.9z M466.9,43.9 c-0.8,1-1.3,2.5-1.6,4.7c-0.3,2.2-0.4,5.5-0.4,10v4.9h11.2v-4.9c0-4.4-0.1-7.7-0.4-10c-0.3-2.3-0.8-3.9-1.6-4.8 c-0.8-0.9-2-1.4-3.6-1.4C468.8,42.5,467.6,43,466.9,43.9z"/><path fill="#FFFFFF" d="M191,71.4L173.5,8.2h15.3l6.1,28.6c1.6,7.1,2.7,13.1,3.5,18h0.4c0.5-3.6,1.7-9.5,3.5-17.9l6.3-28.7h15.3 l-17.7,63.1v30.3H191V71.4z"/><path fill="#FFFFFF" d="M312,33.4v68.3h-12l-1.3-8.4h-0.3c-3.3,6.3-8.2,9.5-14.7,9.5c-4.5,0-7.9-1.5-10-4.5 c-2.2-3-3.2-7.6-3.2-13.9v-51h15.4v50.1c0,3,0.3,5.2,1,6.5c0.7,1.3,1.8,1.9,3.3,1.9c1.3,0,2.6-0.4,3.8-1.2 c1.2-0.8,2.1-1.9,2.7-3.1V33.4H312z"/><path fill="#FFFFFF" d="M390.9,33.4v68.3h-12l-1.3-8.4h-0.3c-3.3,6.3-8.2,9.5-14.7,9.5c-4.5,0-7.9-1.5-10-4.5 c-2.2-3-3.2-7.6-3.2-13.9v-51h15.4v50.1c0,3,0.3,5.2,1,6.5c0.7,1.3,1.8,1.9,3.3,1.9c1.3,0,2.6-0.4,3.8-1.2 c1.2-0.8,2.1-1.9,2.7-3.1V33.4H390.9z"/><path fill="#FFFFFF" d="M353.8,20.6h-15.3v81.1h-15V20.6h-15.3V8.2h45.5V20.6z"/><path fill="#FFFFFF" d="M441.7,44.3c-0.9-4.3-2.4-7.4-4.5-9.4c-2.1-1.9-4.9-2.9-8.6-2.9c-2.8,0-5.5,0.8-7.9,2.4 c-2.5,1.6-4.3,3.7-5.7,6.3h-0.1l0-36h-14.8v96.9h12.7l1.6-6.5h0.3c1.2,2.3,3,4.1,5.3,5.5c2.4,1.3,5,2,7.9,2c5.2,0,9-2.4,11.5-7.2 c2.4-4.8,3.7-12.3,3.7-22.4V62.2C443.1,54.6,442.6,48.6,441.7,44.3z M427.6,72.2c0,5-0.2,8.9-0.6,11.7c-0.4,2.8-1.1,4.8-2.1,6 c-1,1.2-2.3,1.8-3.9,1.8c-1.3,0-2.4-0.3-3.5-0.9c-1.1-0.6-1.9-1.5-2.6-2.7V49.3c0.5-1.9,1.4-3.4,2.7-4.6c1.3-1.2,2.6-1.8,4.1-1.8 c1.6,0,2.8,0.6,3.6,1.8c0.9,1.2,1.4,3.3,1.8,6.2c0.3,2.9,0.5,7,0.5,12.4V72.2z"/></svg>');

  function youtubeLogo() {
    const logo = document.createElement('a');
    logo.className = 'still-home-logo';
    logo.href = 'https://www.youtube.com/';
    logo.setAttribute('aria-label', speak('YouTube home'));
    const image = document.createElement('img');
    image.src = YOUTUBE_LOGO;
    image.alt = 'YouTube';
    image.width = 493;
    image.height = 110;
    logo.appendChild(image);
    return logo;
  }

  function cornerHomeButton() {
    const link = document.createElement('a');
    link.className = 'still-channel-corner-home';
    link.href = 'https://www.youtube.com/';
    link.setAttribute('aria-label', speak('YouTube home'));
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 68 48');
    svg.setAttribute('aria-hidden', 'true');
    const background = document.createElementNS(svg.namespaceURI, 'path');
    background.setAttribute('fill', '#ff0033');
    background.setAttribute('d', 'M66.5 7.5A8.4 8.4 0 0 0 60.6 1.6C55.4 0 34 0 34 0S12.6 0 7.4 1.4A8.6 8.6 0 0 0 1.5 7.5C0 12.8 0 24 0 24s0 11.2 1.5 16.5a8.4 8.4 0 0 0 5.9 5.9C12.6 48 34 48 34 48s21.4 0 26.6-1.4a8.4 8.4 0 0 0 5.9-5.9C68 35.4 68 24.2 68 24.2s0-11.4-1.5-16.7Z');
    const triangle = document.createElementNS(svg.namespaceURI, 'path');
    triangle.setAttribute('fill', '#fff');
    triangle.setAttribute('d', 'm27 34 18-10-18-10Z');
    svg.append(background, triangle);
    link.appendChild(svg);
    return link;
  }

  function openAvatarViewer(channel) {
    if (!channel.avatar) return;
    document.querySelector('.still-channel-avatar-viewer')?.remove();
    const viewer = document.createElement('div');
    viewer.className = 'still-channel-avatar-viewer';
    viewer.setAttribute('role', 'dialog');
    viewer.setAttribute('aria-modal', 'true');
    viewer.setAttribute('aria-label', speak('{channel} profile picture', { channel: channel.title }));
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'still-channel-avatar-close';
    close.setAttribute('aria-label', speak('Close profile picture'));
    close.textContent = '×';
    const image = document.createElement('img');
    image.src = channel.avatar;
    image.alt = speak('{channel} profile picture', { channel: channel.title });
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    const dismiss = () => {
      document.removeEventListener('keydown', onKeyDown);
      viewer.remove();
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') dismiss();
    };
    close.addEventListener('click', dismiss);
    viewer.addEventListener('click', (event) => {
      if (event.target === viewer) dismiss();
    });
    viewer.append(image, close);
    document.querySelector('#still-youtube-channel')?.appendChild(viewer);
    document.addEventListener('keydown', onKeyDown);
    close.focus({ preventScroll: true });
  }

  function youtubeSearch(initialValue = '', channel = null) {
    const form = document.createElement('form');
    form.className = 'still-home-search';
    if (channel) form.classList.add('still-channel-search');
    form.action = channel ? channel.baseUrl + '/search' : 'https://www.youtube.com/results';
    form.method = 'get';
    form.setAttribute('role', 'search');

    const input = document.createElement('input');
    input.type = 'search';
    input.name = channel ? 'query' : 'search_query';
    input.placeholder = channel ? speak('Search this channel') : speak('Search YouTube');
    input.value = cleanText(initialValue, 300);
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.enterKeyHint = 'search';
    input.setAttribute('aria-label', input.placeholder);

    const lens = staticIcon('M10.8 4.5a6.3 6.3 0 1 0 0 12.6 6.3 6.3 0 0 0 0-12.6m4.6 10.9 4.1 4.1');
    lens.classList.add('still-home-search-icon');
    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.setAttribute('aria-label', speak('Search'));
    submit.appendChild(staticIcon('M5 12h14m-6-6 6 6-6 6'));
    const syncSubmit = () => { submit.hidden = !input.value.trim(); };
    input.addEventListener('input', syncSubmit);
    syncSubmit();
    form.addEventListener('click', event => {
      if (event.target === form || lens.contains(event.target)) input.focus();
    });

    form.addEventListener('submit', (event) => {
      const query = input.value.trim();
      event.preventDefault();
      if (!query) {
        input.focus({ preventScroll: true });
        return;
      }
      customNavigate(channel
        ? `${new URL(channel.baseUrl, location.origin).pathname}/search?query=${encodeURIComponent(query)}`
        : `/results?search_query=${encodeURIComponent(query)}`);
    });
    form.append(lens, input, submit);
    return form;
  }

  function focusSearchShortcut(event) {
    if ((!isHome() && !isChannel() && !isSearch()) || event.defaultPrevented || event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target?.isContentEditable) return;
    if (document.querySelector('.still-shelf:popover-open,#still-youtube-account-menu:not([hidden])')) return;
    const input = document.querySelector('.still-home-search input');
    if (!input) return;
    event.preventDefault();
    input.scrollIntoView({ block: 'center' });
    input.focus({ preventScroll: true });
  }

  function applyMutedColors(root, button) {
    root?.classList.toggle('still-home-muted-colors', mutedColors);
    button?.setAttribute('aria-pressed', String(mutedColors));
    button?.setAttribute('aria-label', mutedColors ? speak('Use normal video colors') : speak('Mute video colors'));
  }

  function colorToggle() {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'still-shelf-link still-home-color-toggle';
    button.setAttribute('aria-pressed', 'false');
    const moon = staticIcon('M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z');
    moon.classList.add('still-color-moon');
    const sun = staticIcon('M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10Z');
    sun.classList.add('still-color-sun');
    button.append(moon, sun, document.createTextNode(speak('Muted colors')));
    button.addEventListener('click', () => {
      mutedColors = !mutedColors;
      try { localStorage.setItem('still-youtube-muted-colors', String(mutedColors)); } catch {}
      applyMutedColors(document.querySelector('#still-youtube-home,#still-youtube-search,#still-youtube-channel'), button);
    });
    applyMutedColors(document.querySelector('#still-youtube-home,#still-youtube-search,#still-youtube-channel'), button);
    return button;
  }

  function videoCard(video, { channelView = false, shorts = false } = {}) {
    const card = document.createElement('article');
    card.className = 'still-video-card';
    card.classList.toggle('still-video-card-channel', channelView);
    card.classList.toggle('still-video-card-short', shorts);
    const videoLink = document.createElement('a');
    videoLink.className = 'still-video-link';
    videoLink.href = video.url;
    videoLink.setAttribute('aria-label', video.title);
    const picture = document.createElement('div');
    picture.className = 'still-video-picture';
    const image = document.createElement('img');
    image.src = video.thumbnail;
    image.alt = '';
    image.loading = 'lazy';
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    picture.appendChild(image);
    if (video.duration) {
      const duration = document.createElement('span');
      duration.className = 'still-video-duration';
      duration.textContent = video.duration;
      picture.appendChild(duration);
    }
    if (video.progress > 0) {
      const progress = document.createElement('span');
      progress.className = 'still-video-progress';
      progress.style.setProperty('--still-progress', `${Math.max(3, video.progress)}%`);
      progress.setAttribute('role', 'img');
      progress.setAttribute('aria-label', speak('Watched {percent}%', { percent: Math.round(video.progress) }));
      picture.appendChild(progress);
    }
    videoLink.appendChild(picture);

    const details = document.createElement('div');
    details.className = 'still-video-details';
    if (!channelView) {
      const avatar = document.createElement(video.channelUrl ? 'a' : 'span');
      avatar.className = 'still-channel-avatar';
      if (video.channelUrl) {
        avatar.href = video.channelUrl;
        avatar.setAttribute('aria-label', speak('Open {channel} channel', { channel: video.channel }));
      }
      hydrateAvatar(avatar, video);
      details.appendChild(avatar);
    }
    const info = document.createElement('div');
    info.className = 'still-video-info';
    const titleLink = document.createElement('a');
    titleLink.className = 'still-video-title-link';
    titleLink.href = video.url;
    const title = document.createElement('h2');
    title.textContent = video.title;
    titleLink.appendChild(title);
    const meta = document.createElement('p');
    const source = video.source === 'ai' ? speak('AI pick')
      : video.source === 'subscription' && feedMode !== 'subscriptions' ? speak('From subscriptions') : '';
    if (!channelView) {
      const channelLink = document.createElement(video.channelUrl ? 'a' : 'span');
      channelLink.className = 'still-video-channel-link';
      if (video.channelUrl) channelLink.href = video.channelUrl;
      channelLink.textContent = video.channel;
      meta.appendChild(channelLink);
      [video.meta, friendlyDate(video.published), source].filter(Boolean).forEach((part) => {
        meta.append(document.createTextNode(' · '), document.createTextNode(part));
      });
    } else {
      meta.textContent = [video.meta, friendlyDate(video.published)].filter(Boolean).join(' · ');
    }
    info.append(titleLink, meta);
    details.appendChild(info);
    card.append(videoLink, details);
    return card;
  }

  function homeCards(videos) {
    const cards = videos.map((video) => {
      const key = [video.id, video.title, video.thumbnail, video.channel, video.channelUrl, video.source, video.avatar, video.meta, video.duration, video.progress, feedMode].join('|');
      let entry = cardCache.get(video.id);
      if (!entry || entry.key !== key) {
        entry = { key, card: videoCard(video) };
        cardCache.set(video.id, entry);
      }
      return entry.card;
    });
    if (cardCache.size > 600) {
      const keep = new Set(videos.map((video) => video.id));
      for (const id of cardCache.keys()) if (!keep.has(id)) cardCache.delete(id);
    }
    return cards;
  }

  function loadingCard({ channelView = false, shorts = false } = {}) {
    const card = document.createElement('div');
    card.className = 'still-video-card still-skeleton';
    card.classList.toggle('still-video-card-channel', channelView);
    card.classList.toggle('still-video-card-short', shorts);
    const picture = document.createElement('div');
    picture.className = 'still-video-picture';
    const details = document.createElement('div');
    details.className = 'still-video-details';
    const info = document.createElement('div');
    info.className = 'still-video-info';
    info.append(document.createElement('i'), document.createElement('i'));
    if (!channelView) {
      const avatar = document.createElement('i');
      avatar.className = 'still-channel-avatar';
      details.appendChild(avatar);
    }
    details.appendChild(info);
    card.append(picture, details);
    return card;
  }

  function channelTabHref(channel, label) {
    const suffixes = {
      home: '',
      videos: '/videos',
      shorts: '/shorts',
      live: '/streams',
      posts: '/posts',
      community: '/community',
      playlists: '/playlists'
    };
    return `${channel.baseUrl.replace(/\/+$/, '')}${suffixes[label.toLocaleLowerCase()] || ''}`;
  }

  // Only an explicit creator shortcut requests focus. Leave the entire editor,
  // attachments, scheduling and publishing in YouTube's native page.
  let cancelPostFocus;
  function focusPostEditor() {
    if (!isChannel() || !/\/posts\/?$/.test(location.pathname) || location.hash !== '#still-create-post') return;
    history.replaceState(history.state, '', location.pathname + location.search);
    const route = location.href;
    const deadline = Date.now() + 8000;
    let timer;
    let revealed = false;
    const cancel = () => {
      clearTimeout(timer);
      for (const type of ['pointerdown', 'keydown', 'pagehide', 'popstate']) window.removeEventListener(type, cancel, true);
      cancelPostFocus = null;
    };
    cancelPostFocus = cancel;
    for (const type of ['pointerdown', 'keydown', 'pagehide', 'popstate']) window.addEventListener(type, cancel, true);
    function findEditor() {
      if (destroyed || location.href !== route || document.activeElement !== document.body) return cancel();
      const box = [...document.querySelectorAll('ytd-backstage-post-creation-box-renderer, ytd-post-creation-box-renderer, yt-post-creation-box-view-model')]
        .find(node => !node.closest('[hidden], [inert], [aria-hidden="true"]'));
      const editor = [...(box?.querySelectorAll('[contenteditable="true"], [contenteditable="plaintext-only"], textarea:not(:disabled)') || [])]
        .find(node => node.getClientRects().length && getComputedStyle(node).visibility === 'visible');
      if (editor) {
        cancel();
        editor.scrollIntoView({ block: 'center' });
        editor.focus({ preventScroll: true });
        return;
      }
      // Some layouts mount the editable field only after opening the prompt.
      const prompt = box?.querySelector('#create-post-trigger, #placeholder');
      if (!revealed && prompt?.getClientRects().length && !prompt.closest('a,button,input,[type="submit"]')) {
        revealed = true;
        prompt.scrollIntoView({ block: 'center' });
        prompt.click();
      }
      if (Date.now() >= deadline) {
        cancel();
        const status = document.createElement('div');
        status.className = 'still-post-status';
        status.setAttribute('role', 'status');
        status.textContent = speak('Post editor unavailable. Check your channel or try Create at the top of YouTube.');
        document.body.appendChild(status);
        setTimeout(() => status.remove(), 6000);
        return;
      }
      timer = setTimeout(findEditor, 160);
    }
    findEditor();
  }

  function channelHeader(channel) {
    const hero = document.createElement('header');
    hero.className = 'still-channel-hero';
    if (channel.banner) {
      const banner = document.createElement('img');
      banner.className = 'still-channel-banner';
      banner.src = channel.banner;
      banner.alt = '';
      banner.decoding = 'async';
      banner.referrerPolicy = 'no-referrer';
      banner.onerror = () => banner.remove();
      hero.appendChild(banner);
    }

    const identity = document.createElement('div');
    identity.className = 'still-channel-identity';
    const avatar = document.createElement('button');
    avatar.type = 'button';
    avatar.className = 'still-channel-hero-avatar';
    avatar.setAttribute('aria-label', channel.avatar ? speak('View {channel} profile picture', { channel: channel.title }) : channel.title);
    avatar.disabled = !channel.avatar;
    if (channel.avatar) {
      const image = document.createElement('img');
      image.src = channel.avatar;
      image.alt = speak('{channel} profile picture', { channel: channel.title });
      image.decoding = 'async';
      image.referrerPolicy = 'no-referrer';
      image.onerror = () => {
        avatar.disabled = true;
        avatar.textContent = channel.title.slice(0, 1).toLocaleUpperCase();
        avatar.setAttribute('aria-label', channel.title);
      };
      avatar.appendChild(image);
    } else {
      avatar.textContent = channel.title.slice(0, 1).toLocaleUpperCase();
    }
    avatar.addEventListener('click', () => openAvatarViewer(channel));
    const copy = document.createElement('div');
    copy.className = 'still-channel-copy';
    const title = document.createElement('h1');
    title.textContent = channel.title;
    const metadata = document.createElement('p');
    metadata.className = 'still-channel-metadata';
    metadata.textContent = [channel.handle, channel.stats].filter(Boolean).join(' · ');
    const description = document.createElement('button');
    description.type = 'button';
    description.className = 'still-channel-description';
    const summary = document.createElement('span');
    summary.textContent = channel.description;
    description.append(summary, staticIcon('M9 6l6 6-6 6'));
    description.setAttribute('aria-label', speak('Show channel details'));
    description.setAttribute('aria-expanded', 'false');
    description.addEventListener('click', () => {
      const about = document.querySelector('ytd-browse:not([hidden]) yt-description-preview-view-model button.ytTruncatedTextAbsoluteButton:not(:disabled)');
      if (about && nativeDataUrl === location.href) {
        about.click();
        return;
      }
      const expanded = description.classList.toggle('expanded');
      description.setAttribute('aria-expanded', String(expanded));
      description.setAttribute('aria-label', expanded ? speak('Collapse channel description') : speak('Expand channel description'));
    });
    copy.append(title, metadata);
    if (channel.description) copy.appendChild(description);

    if (channel.studioUrl) {
      const actions = document.createElement('div');
      actions.className = 'still-channel-actions';
      const create = document.createElement('a');
      create.className = 'still-channel-create';
      create.href = channel.postsUrl;
      create.hash = 'still-create-post';
      create.append(staticIcon('M12 5v14M5 12h14'), speak('Create post'));
      const edit = document.createElement('a');
      edit.className = 'still-channel-edit';
      const studio = document.createElement('a');
      studio.className = 'still-channel-studio';
      const id = /^UC[\w-]{22}$/.test(channel.channelId) ? channel.channelId
        : new URL(channel.studioUrl).pathname.match(/^\/channel\/(UC[\w-]{22})(?:\/|$)/)?.[1];
      if (id) edit.href = 'https://studio.youtube.com/channel/' + id + '/editing/profile';
      edit.textContent = speak('Customize channel');
      studio.href = id ? 'https://studio.youtube.com/channel/' + id : 'https://studio.youtube.com/';
      studio.textContent = 'YouTube Studio';
      actions.append(create);
      if (id) actions.append(edit);
      actions.append(studio);
      identity.append(avatar, copy, actions);
    } else {
      const subscribe = document.createElement('button');
      subscribe.type = 'button';
      subscribe.className = 'still-channel-subscribe';
      subscribe.disabled = !channel.canSubscribe;
      subscribe.classList.toggle('subscribed', channel.subscribed);
      subscribe.textContent = channel.subscribeLabel;
      subscribe.setAttribute('aria-label', speak(channel.subscribed ? '{channel} subscription settings' : 'Subscribe to {channel}', { channel: channel.title }));
      subscribe.addEventListener('click', () => {
        const native = nativeSubscribeButton();
        if (!native) return;
        native.click();
        renderedSignature = '';
        scheduleRender(500);
      });
      identity.append(avatar, copy, subscribe);
    }
    hero.appendChild(identity);
    return hero;
  }

  function channelTabs(channel) {
    const nav = document.createElement('nav');
    nav.className = 'still-channel-tabs';
    nav.setAttribute('aria-label', speak('{channel} sections', { channel: channel.title }));
    const tabs = channel.tabs.length ? channel.tabs : [
      { own: true, label: speak('Home'), selected: !/\/(?:videos|shorts|streams)\/?$/i.test(location.pathname) },
      { own: true, label: speak('Videos'), selected: /\/videos\/?$/i.test(location.pathname) },
      { own: true, label: speak('Shorts'), selected: /\/shorts\/?$/i.test(location.pathname) },
      { own: true, label: speak('Live'), selected: /\/streams\/?$/i.test(location.pathname) }
    ];
    const visibleTabs = [...tabs];
    if (channel.studioUrl && !tabs.some(tab => tab.href === channel.postsUrl || (!tab.href && /^Posts$/i.test(tab.label)))) {
      visibleTabs.push({ label: speak('Posts'), href: channel.postsUrl });
    }
    visibleTabs.filter((tab) => tab.href || tab.own || /^(?:Home|Videos|Shorts|Live|Playlists|Posts|Community)$/i.test(tab.label)).forEach((tab) => {
      const link = document.createElement('a');
      link.href = tab.href || channelTabHref(channel, tab.label);
      link.textContent = tab.label;
      link.classList.toggle('selected', tab.selected);
      if (tab.selected) link.setAttribute('aria-current', 'page');
      nav.appendChild(link);
    });
    return nav;
  }

  // YouTube loads more of a feed when the end of its own (hidden) page comes
  // into view, so that page is laid out only while Still asks for more.
  let nativeLoadingTimer = 0;
  function showNativePage(ms = 2600) {
    document.documentElement.classList.add('still-youtube-native-loading');
    clearTimeout(nativeLoadingTimer);
    nativeLoadingTimer = setTimeout(() => document.documentElement.classList.remove('still-youtube-native-loading'), ms);
  }

  function requestMoreChannelVideos(root) {
    if (root.scrollTop + root.clientHeight < root.scrollHeight - 1200) return;
    const now = Date.now();
    if (now - lastChannelLoadRequest < 1400) return;
    lastChannelLoadRequest = now;
    const nativeScroller = document.scrollingElement;
    if (!nativeScroller) return;
    showNativePage();
    nativeScroller.scrollTop = nativeScroller.scrollHeight;
    setTimeout(() => {
      nativeScroller.scrollTop = nativeScroller.scrollHeight;
      scheduleRender(300);
    }, 280);
  }

  function requestMoreHomeVideos(root) {
    if (feedMode !== 'normal' || root.scrollTop + root.clientHeight < root.scrollHeight - 1100) return;
    const now = Date.now();
    if (now - lastHomeLoadRequest < 1400) return;
    lastHomeLoadRequest = now;
    const nativeScroller = document.scrollingElement;
    if (!nativeScroller) return;
    showNativePage();
    nativeScroller.scrollTop = nativeScroller.scrollHeight;
    setTimeout(() => {
      nativeScroller.scrollTop = nativeScroller.scrollHeight;
      harvestNativePicks();
      renderedSignature = '';
      scheduleRender(240);
    }, 320);
  }

  function renderSearch() {
    const inChannel = isChannelSearch();
    const query = cleanText(new URLSearchParams(location.search).get(inChannel ? 'query' : 'search_query'), 300);
    const data = routeData();
    const channel = inChannel ? channelPageData() : null;
    const videos = initialVideos(data, channel);
    const route = location.href;
    const signature = JSON.stringify({ route, ready: Boolean(data), videos: videos.map((video) => `${video.id}:${video.thumbnail}`) });
    if (signature === renderedSignature && document.querySelector('#still-youtube-search')) return;
    renderedSignature = signature;
    document.documentElement.classList.remove('still-youtube-custom-home', 'still-youtube-custom-channel');
    document.documentElement.classList.add('still-youtube-custom-search');
    document.querySelector('#still-youtube-home')?.remove();
    document.querySelector('#still-youtube-channel')?.remove();

    let root = document.querySelector('#still-youtube-search');
    if (!root) {
      root = document.createElement('main');
      root.id = 'still-youtube-search';
      document.body.appendChild(root);
    }
    const previousRoute = root.dataset.route;
    const previousScrollTop = root.scrollTop;
    root.dataset.route = route;
    root.replaceChildren();

    const hero = document.createElement('header');
    hero.className = 'still-search-hero';
    const heroContent = document.createElement('div');
    heroContent.className = 'still-search-hero-content';
    heroContent.append(youtubeLogo(), youtubeSearch(query, channel));
    hero.appendChild(heroContent);

    const heading = document.createElement('div');
    heading.className = 'still-search-heading';
    const title = document.createElement('h1');
    title.textContent = speak(channel?.title ? 'Results for “{query}” on {channel}' : 'Results for “{query}”', { query, channel: channel?.title });
    const count = document.createElement('span');
    count.textContent = data ? speak(videos.length === 1 ? '{count} video' : '{count} videos', { count: videos.length }) : speak('Searching…');
    heading.append(title, count);

    const feed = document.createElement('section');
    feed.className = 'still-search-feed';
    feed.setAttribute('aria-label', speak('Search results for {query}', { query }));
    if (videos.length) videos.forEach((video) => feed.appendChild(videoCard(video)));
    else if (!data) for (let index = 0; index < 12; index += 1) feed.appendChild(loadingCard());
    else {
      const empty = document.createElement('div');
      empty.className = 'still-home-empty';
      empty.textContent = speak('No videos found. Try another search.');
      feed.appendChild(empty);
    }
    root.append(hero, heading, feed);
    updateShelves(root, mixedVideos());
    root.scrollTop = previousRoute === route ? previousScrollTop : 0;
    ensureRouteData();
  }

  function renderChannel() {
    const channel = channelPageData();
    const videos = channelVideos(channel);
    const route = location.href;
    const shorts = /\/shorts\/?$/i.test(location.pathname);
    const headerSignature = JSON.stringify(channel);
    const signature = JSON.stringify({
      route,
      headerSignature,
      videos: videos.map((video) => `${video.id}:${video.thumbnail}:${video.meta}`)
    });
    if (signature === renderedSignature && document.querySelector('#still-youtube-channel')) return;
    renderedSignature = signature;
    document.documentElement.classList.remove('still-youtube-custom-home', 'still-youtube-custom-search');
    document.documentElement.classList.add('still-youtube-custom-channel');
    document.querySelector('#still-youtube-home')?.remove();
    document.querySelector('#still-youtube-search')?.remove();

    let root = document.querySelector('#still-youtube-channel');
    if (!root) {
      root = document.createElement('main');
      root.id = 'still-youtube-channel';
      document.body.appendChild(root);
    }
    const previousRoute = root.dataset.route;
    const previousScrollTop = root.scrollTop;
    if (previousRoute !== route) {
      root.dataset.route = route;
      root.replaceChildren(youtubeSearch('', channel), cornerHomeButton());
    }
    // A continuation should never reset a partially typed search or close a panel.
    if (previousRoute !== route || root.headerSignature !== headerSignature) {
      root.headerSignature = headerSignature;
      root.querySelector('.still-channel-hero')?.remove();
      root.querySelector('.still-channel-tabs')?.remove();
      root.append(channelHeader(channel), channelTabs(channel));
    }
    root.querySelector('.still-channel-feed')?.remove();
    const feed = document.createElement('section');
    feed.className = 'still-channel-feed';
    feed.classList.toggle('still-channel-shorts-feed', shorts);
    feed.setAttribute('aria-label', speak(shorts ? '{channel} Shorts' : '{channel} videos', { channel: channel.title }));
    if (videos.length) {
      videos.forEach((video) => feed.appendChild(videoCard(video, { channelView: true, shorts })));
    } else if (routeData()) {
      const empty = document.createElement('div');
      empty.className = 'still-home-empty';
      empty.textContent = shorts ? speak('No Shorts here yet.') : speak('No uploads here yet.');
      feed.appendChild(empty);
    } else {
      for (let index = 0; index < 12; index += 1) feed.appendChild(loadingCard({ channelView: true, shorts }));
    }
    root.appendChild(feed);
    updateShelves(root, mixedVideos());
    root.scrollTop = previousRoute === route ? previousScrollTop : 0;
    root.onscroll = () => requestMoreChannelVideos(root);
    ensureRouteData();
  }

  function renderHome() {
    if (destroyed || !document.body) return;
    clearTimeout(renderTimer);
    focusPostEditor();
    mountMyChannel();
    syncNativeModes();
    if (isHome() && feedMode === 'subscriptions' && subscriptionState === 'idle') loadSubscriptions();
    if (isHome() && feedMode === 'history' && historyState !== 'error') loadHistory();
    if (isHome() && feedMode === 'music') {
      if (subscriptionState === 'idle') loadSubscriptions();
      if (musicDiscoveryState === 'idle') loadMusicDiscovery();
    }
    if (isSearch()) {
      renderSearch();
      return;
    }
    if (isChannel() && isCustomRoute(location.href)) {
      renderChannel();
      return;
    }
    if (!isHome()) {
      renderedSignature = '';
      document.documentElement.classList.remove('still-youtube-custom-home');
      document.documentElement.classList.remove('still-youtube-custom-search');
      document.documentElement.classList.remove('still-youtube-custom-channel');
      document.querySelector('#still-youtube-home')?.remove();
      document.querySelector('#still-youtube-search')?.remove();
      document.querySelector('#still-youtube-channel')?.remove();
      return;
    }
    harvestNativePicks();
    const videos = mixedVideos();
    const activeFeed = feedMode === 'music' ? config.musicHomeFeed : config.homeFeed;
    const activeChannels = feedMode === 'music' ? config.musicChannels : config.enabled;
    const signature = JSON.stringify({
      mode: feedMode,
      ids: videos.map((video) => [video.id, video.title, video.channel, video.channelUrl, video.thumbnail, video.source, video.avatar, video.meta, video.duration, video.progress]),
      enabled: activeChannels,
      loading: activeFeed.loading,
      subscriptionState,
      historyState,
      musicDiscoveryState
    });
    if (signature === renderedSignature && document.querySelector('#still-youtube-home')) return;
    renderedSignature = signature;
    document.documentElement.classList.add('still-youtube-custom-home');
    document.documentElement.classList.remove('still-youtube-custom-search');
    document.documentElement.classList.remove('still-youtube-custom-channel');
    document.querySelector('#still-youtube-search')?.remove();
    document.querySelector('#still-youtube-channel')?.remove();

    let root = document.querySelector('#still-youtube-home');
    if (!root) {
      root = document.createElement('main');
      root.id = 'still-youtube-home';
      document.body.appendChild(root);
    }
    let hero = root.querySelector('.still-home-hero');
    if (!hero) {
      hero = document.createElement('header');
      hero.className = 'still-home-hero';
      const heroContent = document.createElement('div');
      heroContent.className = 'still-home-hero-content';
      heroContent.append(youtubeLogo(), youtubeSearch(), feedModeControl());
      hero.appendChild(heroContent);
    }
    hero.querySelectorAll('.still-feed-mode button').forEach((button) => {
      const selected = button.dataset.mode === feedMode;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    let feed = root.querySelector('.still-home-feed');
    if (!feed) {
      feed = document.createElement('section');
      feed.className = 'still-home-feed';
    }
    feed.replaceChildren();
    feed.setAttribute('aria-label', feedMode === 'music' ? speak('Music picked for you')
      : feedMode === 'subscriptions' ? speak('Videos from your subscriptions')
        : feedMode === 'history' ? speak('Your watch history') : speak('Latest videos from your channels'));
    if (videos.length) feed.append(...homeCards(videos));
    else if ((feedMode === 'music' && (activeFeed.loading || musicDiscoveryState === 'loading'))
      || (feedMode === 'subscriptions' && subscriptionState === 'loading')
      || (feedMode === 'history' && (historyState === 'loading' || historyState === 'idle'))
      || (feedMode === 'selective' && activeFeed.loading)) {
      for (let index = 0; index < 12; index += 1) feed.appendChild(loadingCard());
    } else {
      const empty = document.createElement('div');
      empty.className = 'still-home-empty';
      empty.textContent = feedMode === 'music'
        ? speak('No fresh music releases found yet.')
        : feedMode === 'subscriptions'
          ? subscriptionState === 'error'
            ? speak('Could not load your subscriptions. Check that YouTube is signed in.')
            : speak('No videos found in your YouTube subscriptions.')
        : feedMode === 'history'
          ? historyState === 'error'
            ? speak('Could not load your watch history. Check that YouTube is signed in.')
            : speak('Videos you watch will show up here.')
        : feedMode === 'normal'
          ? speak('YouTube did not provide recommendations for this page.')
          : speak('No fresh uploads yet.');
      feed.appendChild(empty);
      if (feedMode === 'selective') {
        const manage = document.createElement('button');
        manage.type = 'button';
        manage.className = 'still-home-retry';
        manage.textContent = speak('Manage sources');
        manage.onclick = manageSources;
        empty.appendChild(manage);
      } else if (feedMode === 'normal') {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'still-home-retry';
        retry.textContent = speak('Reload recommendations');
        retry.addEventListener('click', () => location.reload());
        empty.appendChild(retry);
      } else if (feedMode === 'history' && historyState === 'error') {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'still-home-retry';
        retry.textContent = speak('Try again');
        retry.addEventListener('click', () => loadHistory(true));
        empty.appendChild(retry);
      } else if (feedMode === 'subscriptions' && subscriptionState === 'error') {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'still-home-retry';
        retry.textContent = speak('Try again');
        retry.addEventListener('click', () => loadSubscriptions(true));
        empty.appendChild(retry);
      }
    }
    if (!hero.isConnected) root.append(hero, feed);
    updateShelves(root, videos);
    root.onscroll = () => requestMoreHomeVideos(root);
  }

  function ensureStyle() {
    let style = document.querySelector('#still-youtube-home-style');
    if (!style) {
      style = document.createElement('style');
      style.id = 'still-youtube-home-style';
      style.textContent = `
        html:is(.still-youtube-account-menu,.still-youtube-custom-channel) ytd-popup-container { position:relative;z-index:2147483500 }
        html.still-youtube-custom-channel tp-yt-iron-overlay-backdrop[opened] { z-index:2147483400 !important }
        html.still-youtube-custom-channel tp-yt-paper-dialog:has(ytd-about-channel-renderer) { background:#000 !important;border:1px solid #383838;box-shadow:none !important }
        html.still-youtube-custom-channel tp-yt-paper-dialog:has(ytd-about-channel-renderer) :is(#header,#content,ytd-engagement-panel-title-header-renderer) { background:#000 !important }
        /* Watch hides the native anchor entirely. Keep the dropdown in its
           original DOM so YouTube can replace its contents for switching. */
        html.still-youtube-account-menu ytd-popup-container tp-yt-iron-dropdown:has(ytd-multi-page-menu-renderer) { position:fixed !important;inset:72px 16px auto auto !important;max-height:calc(100dvh - 84px) !important;overflow-y:auto }
        #still-youtube-my-channel { position:fixed;z-index:2147483150;top:16px;right:20px;display:grid;place-items:center;box-sizing:border-box;width:40px;height:40px;padding:0;border:0;border-radius:50%;background:#000;color:#ededed;box-shadow:0 0 0 1px #fff4;cursor:pointer;transition:opacity 160ms cubic-bezier(0,0,.58,1),transform 140ms cubic-bezier(.2,.8,.2,1) }
        #still-youtube-my-channel img { position:absolute;inset:0;width:100%;height:100%;border-radius:50%;object-fit:cover }
        #still-youtube-my-channel:has(img) svg { visibility:hidden }
        html.still-youtube-side-panel #still-youtube-my-channel { right:calc(var(--still-side-panel-inset,0px) + 20px) }
        #still-youtube-my-channel:hover { box-shadow:0 0 0 2px #ffffffa6 }
        #still-youtube-my-channel:focus-visible { outline:2px solid rgba(197,202,198,.7);outline-offset:4px }
        #still-youtube-my-channel:active { transform:scale(.94) }
        #still-youtube-my-channel[aria-busy] { cursor:progress }
        #still-youtube-my-channel svg,#still-youtube-account-menu svg { width:20px;height:20px;flex:none;fill:none;stroke:currentColor;stroke-width:1.65;stroke-linecap:round;stroke-linejoin:round }
        #still-youtube-account-menu { position:fixed;z-index:2147483200;top:66px;right:20px;box-sizing:border-box;width:min(254px,calc(100vw - 40px));max-height:calc(100dvh - 82px);overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:#555 #000;padding:6px;border:1px solid #383838;border-radius:16px;background:#000;color:#ededed;font:500 14px/1.4 Roboto,Arial,sans-serif;transform-origin:top right;animation:still-account-in 160ms cubic-bezier(0,0,.58,1) }
        #still-youtube-account-menu :is(a,button) { display:flex;gap:14px;align-items:center;width:100%;min-height:44px;box-sizing:border-box;padding:9px 13px;border:0;border-radius:10px;background:transparent;color:inherit;text-decoration:none;text-align:start;overflow-wrap:anywhere;cursor:pointer;font:inherit;transition:background-color 120ms cubic-bezier(0,0,.58,1) }
        #still-youtube-account-menu :is(a,button):hover { background:#191919 }
        #still-youtube-account-menu :is(a,button):active { background:#2b2b2b }
        #still-youtube-account-menu :is(a,button):focus-visible { outline:2px solid rgba(197,202,198,.7);outline-offset:-2px }
        #still-youtube-account-menu hr { border:0;border-top:1px solid #282828;margin:5px 12px }
        #still-youtube-account-menu p { margin:8px 13px;color:#bfbfbf }
        @keyframes still-account-in { from { opacity:0;transform:translateY(-8px) scale(.97) } }
        @media(prefers-reduced-motion:reduce) { #still-youtube-my-channel,#still-youtube-account-menu,#still-youtube-account-menu :is(a,button) { animation:none;transition:none;transform:none !important } }
        html.still-youtube-custom-home,html.still-youtube-custom-home body,html.still-youtube-custom-search,html.still-youtube-custom-search body,html.still-youtube-custom-channel,html.still-youtube-custom-channel body { overflow:hidden !important;background:#000 !important }
        :is(#still-youtube-home,#still-youtube-search,#still-youtube-channel) {
          --still-ink:#f1f1f1;--still-muted:#aaa;--still-line:#292929;--still-hover:#181818;
          --still-ease-out:cubic-bezier(0,0,.58,1);--still-drawer:cubic-bezier(.32,.72,0,1);
          position:fixed;z-index:2147482000;inset:0;overflow-x:hidden;overflow-y:auto;isolation:isolate;
          background:#000;color:var(--still-ink);color-scheme:dark;font:400 15px/1.4 Roboto,Arial,sans-serif;
          scrollbar-color:#555 #000;scrollbar-width:thin;
        }
        .still-home-hero,.still-search-hero {
          display:grid;place-items:center;position:relative;isolation:isolate;
          padding:clamp(78px,11vh,148px) 0 clamp(36px,6vh,78px);
          /* Only the red channel emits light. Keep the outer pixels at OLED black. */
          background:#000 radial-gradient(ellipse 50% 94% at 50% -6% in srgb,
            #800000 0%,#620000 20%,#300000 45%,#0c0000 72%,#000 100%);
        }
        .still-home-hero-content,.still-search-hero-content { display:flex;flex-direction:column;align-items:center;width:min(782px,calc(100% - 48px));min-width:0 }
        .still-home-logo { display:block;width:clamp(390px,38vw,720px);max-width:92%;text-decoration:none }
        .still-home-logo img { display:block;width:100%;height:auto;aspect-ratio:4.5 }
        .still-search-hero { padding:72px 0 32px }
        .still-search-hero .still-home-logo { width:clamp(220px,25vw,410px) }
        .still-home-search { display:flex;align-items:center;box-sizing:border-box;cursor:text;width:100%;height:62px;margin-top:34px;padding:0 9px 0 20px;gap:14px;border:1px solid #ffffff30;border-radius:32px;background:rgb(0 0 0 / 85%);transition:border-color 150ms var(--still-ease-out) }
        .still-home-search:hover { border-color:#ffffff58 }
        .still-home-search:focus-within { border-color:#aaa }
        .still-home-search svg { flex:none;width:23px;height:23px;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round }
        .still-home-search-icon { color:var(--still-muted) }
        .still-home-search:focus-within .still-home-search-icon { color:var(--still-ink) }
        .still-home-search input { appearance:none;flex:1;min-width:0;height:100%;padding:0 6px 0 0;border:0;outline:0;color:var(--still-ink);background:transparent;font:400 19px/1.3 Roboto,Arial,sans-serif;caret-color:#fff }
        .still-home-search input::placeholder { color:#a59fa1;opacity:1 }
        .still-home-search button:not([hidden]) { display:grid;place-items:center;flex:none;width:42px;height:42px;margin:0;padding:0;border:0;border-radius:50%;color:var(--still-ink);background:#ffffff17;cursor:pointer;animation:still-search-in 150ms var(--still-ease-out);transition:background-color 130ms var(--still-ease-out) }
        .still-home-search button[hidden] { display:none }
        .still-home-search button:hover { background:#ffffff30 }
        .still-home-search button:focus-visible { outline:2px solid rgba(197,202,198,.7);outline-offset:2px }
        @keyframes still-search-in { from { opacity:0;transform:translateX(-4px) } }
        .still-feed-mode { display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:3px;box-sizing:border-box;margin-top:18px;padding:4px;max-width:100%;border:1px solid #ffffff22;border-radius:23px;background:#000 }
        #still-youtube-native-mode { --still-ink:#f1f1f1;--still-hover:#181818;--still-ease-out:cubic-bezier(0,0,.58,1) }
        #still-youtube-native-mode > button { position:fixed;z-index:2147482000;top:calc(50% - 24px);left:0;display:grid;place-items:center;width:24px;height:48px;padding:0;border:0;border-radius:0 8px 8px 0;color:#aaa;background:#000;cursor:pointer }
        #still-youtube-native-mode svg { width:20px;fill:none;stroke:currentColor;stroke-width:1.75 }
        #still-youtube-native-mode .still-feed-mode { display:none;position:fixed;inset:50% auto auto 30px;margin:0;padding:6px;max-width:calc(100vw - 56px);max-height:85dvh;transform:translateY(-50%);border:1px solid #333;border-radius:12px;background:#000 }
        #still-youtube-native-mode .still-feed-mode:popover-open { display:grid }
        .still-feed-mode button { position:relative;min-height:38px;padding:0 16px;border:0;border-radius:9px;color:#b1b1b1;background:transparent;font:500 15px/1.4 Roboto,Arial,sans-serif;cursor:pointer;transition:color 130ms var(--still-ease-out),background-color 130ms var(--still-ease-out) }
        .still-home-hero .still-feed-mode button { min-width:90px;min-height:34px;border-radius:18px;padding:0 15px;font-size:14px }
        .still-feed-mode button:hover { color:var(--still-ink);background:var(--still-hover) }
        .still-feed-mode button.selected { color:var(--still-ink);background:#222;font-weight:600 }
        .still-home-hero .still-feed-mode button.selected { color:#0b0b0b;background:var(--still-ink) }
        .still-feed-mode button:focus-visible,.still-home-logo:focus-visible,.still-video-link:focus-visible .still-video-picture,.still-channel-avatar:focus-visible { outline:2px solid rgba(197,202,198,.7);outline-offset:3px }
        .still-home-feed { position:relative;display:grid;grid-template-columns:repeat(auto-fill,minmax(min(310px,100%),1fr));gap:32px 20px;width:min(1900px,calc(100% - 80px));margin:0 auto 100px }
        .still-video-card { display:block;min-width:0;color:inherit;outline:none }
        .still-video-link,.still-video-title-link { display:block;color:inherit;text-decoration:none;outline:none }
        .still-video-picture { position:relative;overflow:hidden;width:100%;aspect-ratio:16/9;border-radius:12px;background:#080808;box-shadow:0 0 0 1px rgba(255,255,255,.045);transition:border-radius 180ms ease,box-shadow 180ms ease,transform 220ms cubic-bezier(.2,.8,.2,1) }
        .still-video-picture img { display:block;width:100%;height:100%;object-fit:cover;transform:scale(1.001);transition:filter 180ms ease,transform 360ms cubic-bezier(.2,.8,.2,1) }
        .still-video-progress { position:absolute;left:0;right:0;bottom:0;height:4px;background:linear-gradient(90deg,#f03 var(--still-progress),rgba(255,255,255,.28) var(--still-progress));pointer-events:none }
        .still-video-progress ~ .still-video-duration,.still-video-duration:has(~ .still-video-progress) { bottom:11px }
        .still-video-duration { position:absolute;right:7px;bottom:7px;padding:3px 5px;border-radius:4px;color:#fff;background:rgba(0,0,0,.82);font:600 12px/15px Roboto,Arial,sans-serif;letter-spacing:.01em }
        .still-video-card:hover .still-video-picture,.still-video-link:focus-visible .still-video-picture { border-radius:9px;box-shadow:0 0 0 1px rgba(255,255,255,.14) }
        .still-video-card:hover .still-video-picture img,.still-video-link:focus-visible .still-video-picture img { filter:brightness(1.045);transform:scale(1.018) }
        #still-youtube-home.still-home-muted-colors .still-video-picture img,#still-youtube-search.still-home-muted-colors .still-video-picture img,#still-youtube-channel.still-home-muted-colors .still-video-picture img,#still-youtube-channel.still-home-muted-colors .still-channel-banner { filter:saturate(.28) contrast(1.04) brightness(.97) }
        #still-youtube-home.still-home-muted-colors .still-video-card:hover .still-video-picture img,#still-youtube-search.still-home-muted-colors .still-video-card:hover .still-video-picture img,#still-youtube-channel.still-home-muted-colors .still-video-card:hover .still-video-picture img { filter:saturate(.28) contrast(1.04) brightness(1.01) }
        .still-video-details { display:grid;grid-template-columns:40px minmax(0,1fr);gap:12px;padding:12px 4px 0 }
        .still-channel-avatar { display:grid;place-items:center;width:38px;height:38px;margin-top:1px;overflow:hidden;border-radius:50%;background:#171717;color:#ddd;font-size:13px;font-weight:700;box-shadow:0 0 0 1px rgba(255,255,255,.08) }
        .still-channel-avatar img { display:block;width:100%;height:100%;object-fit:cover }
        .still-video-info { min-width:0;padding:0 }
        .still-video-info h2 { display:-webkit-box;overflow:hidden;margin:0;color:#f1f1f1;font:500 16px/22px Roboto,Arial,sans-serif;-webkit-line-clamp:2;-webkit-box-orient:vertical }
        .still-video-info p { overflow:hidden;margin:3px 0 0;color:#aaa;font:400 13px/18px Roboto,Arial,sans-serif;text-overflow:ellipsis;white-space:nowrap }
        .still-video-title-link:focus-visible h2 { color:#fff;text-decoration:underline;text-underline-offset:3px }
        .still-video-channel-link { color:#aaa;text-decoration:none }.still-video-channel-link:hover,.still-video-channel-link:focus-visible { color:#fff;text-decoration:underline;text-underline-offset:2px;outline:none }
        .still-video-card-channel .still-video-details { grid-template-columns:minmax(0,1fr);padding-right:2px;padding-left:2px }
        .still-edge svg { flex:none;width:21px;height:21px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round }
        .still-edge :is(button,a) { cursor:pointer;box-sizing:border-box;border:0;border-radius:9px;color:inherit;background:#000;font:500 15px/1.4 Roboto,Arial,sans-serif;text-decoration:none;transition:background-color 130ms var(--still-ease-out) }
        .still-edge :is(button,a):hover { background:var(--still-hover) }
        .still-edge :is(button,a):active { background:#303030 }
        .still-edge :is(button,a,input,[role=separator]):focus-visible { outline:2px solid rgba(197,202,198,.7);outline-offset:-2px }
        .still-edge [hidden] { display:none !important }
        .still-shelf-trigger { position:absolute;z-index:25;top:16px;display:flex;align-items:center;justify-content:center;gap:9px;height:40px;padding:0 12px }
        :is(#still-youtube-home,#still-youtube-search) .still-edge .still-shelf-trigger:not(:hover,:active) { background:transparent }
        .still-edge-left .still-shelf-trigger { left:20px;width:40px;padding:0 }
        .still-edge-left .still-shelf-trigger svg { width:24px;height:24px }
        .still-edge-right .still-shelf-trigger { right:68px }
        .still-shelf-rail { position:fixed;z-index:21;top:calc(50% - 48px);display:grid;place-items:center;width:24px;height:96px;color:#898989;cursor:pointer;transition:color 130ms var(--still-ease-out) }
        .still-edge-left .still-shelf-rail { left:0 }
        .still-edge-right .still-shelf-rail { right:0 }
        .still-shelf-rail:hover { color:var(--still-ink) }
        .still-shelf { position:fixed;inset:0 auto 0 0;box-sizing:border-box;margin:0;padding:0 12px 12px;border:0;border-right:1px solid var(--still-line);width:320px;max-width:calc(100vw - 16px);height:100dvh;max-height:none;overflow:hidden;flex-flow:column;background:#000;color:var(--still-ink);--still-from:-24px }
        .still-edge-right .still-shelf { inset:0 0 0 auto;--still-from:24px;border:0;border-left:1px solid var(--still-line) }
        .still-shelf:popover-open { display:flex;animation:still-shelf-in 250ms var(--still-drawer) }
        @keyframes still-shelf-in { from { opacity:0;transform:translateX(var(--still-from)) } }
        .still-shelf header { flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:68px;padding:0 4px 0 12px }
        .still-shelf header button { display:grid;place-items:center;width:38px;height:38px;flex:none }
        .still-shelf h2 { margin:0;color:inherit;font:600 20px/1.25 Roboto,Arial,sans-serif;letter-spacing:-.025em;overflow-wrap:anywhere }
        .still-shelf-scroll { flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:#555 #000 }
        .still-shelf-group { padding:10px 0;border-top:1px solid var(--still-line) }
        .still-shelf-group:first-child { padding-top:0;border:0 }
        .still-shelf :is(.still-shelf-link,.still-source) { display:flex;align-items:center;gap:16px;min-height:46px;width:100%;padding:10px 13px;text-align:start }
        .still-shelf-link:is([aria-current=page],[aria-pressed=true]) { background:#222;font-weight:600 }
        .still-home-color-toggle .still-color-sun,.still-home-color-toggle[aria-pressed=true] .still-color-moon { display:none }
        .still-home-color-toggle[aria-pressed=true] .still-color-sun { display:block }
        .still-source-search { box-sizing:border-box;flex:none;height:42px;width:calc(100% - 16px);margin:0 8px 14px;padding:0 12px;border:1px solid #646464;border-radius:9px;background:#000;color:inherit;font:400 15px/1.4 Roboto,Arial,sans-serif }
        .still-source-search::placeholder { color:var(--still-muted);opacity:1 }
        .still-shelf .still-source { gap:13px;padding:8px 12px }
        .still-source .still-channel-avatar { flex:none;width:36px;height:36px;margin:0 }
        .still-source span:last-child { overflow-wrap:anywhere }
        .still-source-message { margin:10px 12px;color:var(--still-muted) }
        .still-shelf-grip { position:absolute;top:0;bottom:0;right:0;width:8px;cursor:ew-resize;touch-action:none }
        .still-edge-right .still-shelf-grip { left:0;right:auto }
        .still-shelf-grip:active { background:#fff3 }
        .still-skeleton .still-video-picture,.still-skeleton .still-channel-avatar,.still-skeleton .still-video-info i { display:block;background:linear-gradient(100deg,#080808 25%,#151515 43%,#080808 61%);background-size:300% 100%;animation:still-shimmer 1.4s linear infinite }
        .still-skeleton .still-video-info i { height:14px;margin:0 0 0;border-radius:5px }.still-skeleton .still-video-info i:last-child { width:56%;height:10px;margin-top:9px }
        @keyframes still-shimmer { to { background-position:-150% 0 } }
        .still-home-empty { grid-column:1/-1;min-height:280px;display:grid;place-items:center;color:#aaa;font-size:16px;text-align:center;align-content:center }
        .still-home-retry { display:block;margin:12px auto 0;padding:10px 16px;border:1px solid #333;border-radius:10px;background:#171717;color:#eee;font:500 13px Roboto,Arial,sans-serif;cursor:pointer }
        .still-home-retry:hover { background:#242424 }
        .still-search-heading { position:relative;z-index:2;display:flex;align-items:baseline;justify-content:space-between;gap:24px;box-sizing:border-box;width:min(1840px,calc(100% - 76px));min-height:52px;margin:0 auto 26px;padding-top:12px;overflow:visible }
        .still-search-heading h1 { margin:0;color:#f3f3f3;font:650 clamp(24px,2.2vw,36px)/1.2 Roboto,Arial,sans-serif;letter-spacing:-.025em }.still-search-heading span { flex:none;color:#aaa;font:500 13px/1 Roboto,Arial,sans-serif }
        .still-search-feed { display:grid;grid-template-columns:repeat(auto-fill,minmax(min(300px,100%),1fr));gap:36px 18px;width:min(1840px,calc(100% - 76px));min-height:440px;margin:0 auto;padding:0 0 110px }
        #still-youtube-channel { --channel-width:min(1680px,calc(100% - 76px)) }
        .still-home-search.still-channel-search { gap:10px;width:min(460px,calc(100% - 400px));height:40px;margin:16px auto;padding:0 4px 0 15px;border-color:#363636 }
        .still-channel-search:focus-within { border-color:#aaa }
        .still-home-search.still-channel-search input { font-size:15px }
        .still-home-search.still-channel-search button:not([hidden]) { width:30px;height:30px }
        .still-channel-search svg,.still-channel-create svg { width:19px;height:19px;flex:none;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round }
        .still-channel-hero { width:var(--channel-width);margin:0 auto }
        .still-channel-banner { display:block;width:100%;aspect-ratio:6.2;object-fit:cover;border-radius:16px }
        .still-channel-identity { display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:22px;padding:24px 0 12px }
        .still-channel-hero-avatar { display:grid;place-items:center;width:108px;aspect-ratio:1;padding:0;overflow:hidden;border:0;border-radius:50%;color:#fff;background:#191919;font:600 36px Roboto,Arial,sans-serif;cursor:zoom-in }
        .still-channel-hero-avatar:disabled { cursor:default }
        .still-channel-hero-avatar img { width:100%;height:100%;object-fit:cover }
        .still-channel-copy { min-width:0;overflow-wrap:anywhere }
        .still-channel-copy h1 { margin:0;color:#fff;font:700 clamp(28px,3vw,40px)/1.12 Roboto,Arial,sans-serif;letter-spacing:-.03em }
        .still-channel-metadata { margin:6px 0 0;color:#ccc;font:500 14px/20px Roboto,Arial,sans-serif }
        .still-channel-description { display:flex;align-items:center;gap:4px;max-width:min(760px,100%);margin:5px 0 0;padding:0;border:0;color:#aaa;background:transparent;font:400 14px/20px Roboto,Arial,sans-serif;text-align:start;cursor:pointer }
        .still-channel-description span { text-overflow:ellipsis;white-space:nowrap;overflow:hidden }
        .still-channel-description svg { width:16px;height:16px;flex:none;fill:none;stroke:currentColor;stroke-width:1.8 }
        .still-channel-description:hover { color:#eee }
        .still-channel-description.expanded span { overflow-wrap:anywhere;white-space:pre-line }
        .still-channel-description.expanded svg { transform:rotate(-90deg) }
        .still-channel-actions { display:flex;flex-wrap:wrap;gap:8px }
        .still-channel-subscribe,.still-channel-actions a { display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:40px;padding:0 17px;border:0;border-radius:22px;color:#0b0b0b;background:#f1f1f1;font:600 14px/1.25 Roboto,Arial,sans-serif;text-decoration:none;cursor:pointer;transition:background-color 140ms ease }
        .still-channel-subscribe:hover,.still-channel-actions a:hover { background:#fff }
        .still-channel-subscribe:disabled { opacity:.55;cursor:default }
        .still-channel-subscribe.subscribed,.still-channel-actions a:not(.still-channel-create) { color:#eee;background:#1a1a1a }
        .still-channel-subscribe.subscribed:hover,.still-channel-actions a:not(.still-channel-create):hover { background:#2b2b2b }
        .still-channel-hero :is(button,a):focus-visible,.still-channel-tabs a:focus-visible { outline:2px solid rgba(197,202,198,.7);outline-offset:3px }
        .still-channel-tabs { position:sticky;z-index:20;top:0;display:flex;align-items:center;gap:28px;height:56px;padding:0 max(38px,calc((100% - 1680px)/2));padding-right:max(80px,calc((100% - 1680px)/2));border-bottom:1px solid var(--still-line);background:#000;overflow-x:auto;scrollbar-width:thin;scrollbar-color:#454545 #000 }
        .still-channel-tabs a { position:relative;display:grid;align-items:center;flex:none;height:100%;color:#aaa;font:500 16px/1 Roboto,Arial,sans-serif;text-decoration:none;transition:color 140ms ease }
        .still-channel-tabs a:hover,.still-channel-tabs a.selected { color:#fff }
        .still-channel-tabs a:focus-visible { outline-offset:-2px }
        .still-channel-tabs a.selected::after { content:'';position:absolute;right:0;bottom:0;left:0;height:3px;border-radius:3px 3px 0 0;background:#f1f1f1 }
        .still-channel-feed { display:grid;grid-template-columns:repeat(auto-fill,minmax(min(280px,100%),1fr));gap:32px 18px;width:var(--channel-width);min-height:440px;margin:0 auto;padding:24px 0 110px }
        .still-channel-shorts-feed { grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:32px 16px }
        .still-post-status { position:fixed;z-index:2147483200;bottom:24px;left:50%;transform:translateX(-50%);width:max-content;max-width:80vw;pointer-events:none;border:1px solid #444;border-radius:12px;padding:14px 18px;background:#000;color:#eee;font:500 15px/1.4 Roboto,Arial,sans-serif }
        /* Preserve the native editor and media controls on Posts, channel search
           and collections. Only compact the header when actions fit beside it. */
        @media(min-width:1100px) {
          html[data-still-youtube-surface="native"] ytd-browse[page-subtype="channels"] .ytPageHeaderViewModelHeadlineInfo { display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:20px;align-items:center }
          html[data-still-youtube-surface="native"] ytd-browse[page-subtype="channels"] .ytPageHeaderViewModelHeadlineInfo > * { grid-column:1 }
          html[data-still-youtube-surface="native"] ytd-browse[page-subtype="channels"] .ytPageHeaderViewModelHeadlineInfo > yt-flexible-actions-view-model { grid-column:2;grid-row:1/5;max-width:38vw }
          html[data-still-youtube-surface="native"] ytd-browse[page-subtype="channels"] .ytSpecAvatarShapeAvatarSizeGiant { width:112px;height:112px }
        }
        ytd-browse[page-subtype="channels"] ytd-backstage-items { margin-inline:auto !important;max-width:min(780px,100%) !important }
        ytd-browse[page-subtype="channels"] :is(ytd-backstage-post-creation-box-renderer,ytd-post-creation-box-renderer,yt-post-creation-box-view-model) { background:#000 !important;color:#eee !important;border-color:#393939 !important;scroll-margin-block:120px }
        ytd-browse[page-subtype="channels"] :is(ytd-backstage-post-creation-box-renderer,ytd-post-creation-box-renderer,yt-post-creation-box-view-model):focus-within { border-color:#999 !important }
        .still-channel-shorts-feed .still-video-picture { aspect-ratio:9/16;border-radius:12px }.still-channel-shorts-feed .still-video-info h2 { -webkit-line-clamp:2 }
        .still-channel-corner-home { position:absolute;z-index:25;top:16px;left:68px;display:grid;place-items:center;width:48px;height:40px;border-radius:9px;background:#000 }
        .still-channel-corner-home svg { width:32px;height:24px }
        .still-channel-corner-home:focus-visible { outline:2px solid rgba(197,202,198,.7);outline-offset:2px }
        @media(hover:hover) and (pointer:fine) {
          .still-edge .still-shelf-trigger,.still-shelf-rail,.still-channel-corner-home,#still-youtube-native-mode > button {
            transition:opacity 140ms ease-out,background-color 130ms ease-out,color 130ms ease-out;
          }
          html:not([data-still-youtube-near="top-left"]) :is(.still-edge-left .still-shelf-trigger,.still-channel-corner-home):not(:focus-visible,[aria-expanded=true]),
          html:not([data-still-youtube-near="top-right"]) :is(.still-edge-right .still-shelf-trigger,#still-youtube-my-channel):not(:focus-visible,[aria-expanded=true]),
          html:not([data-still-youtube-near="left"]) #still-youtube-native-mode:not(:has(:popover-open)) > button:not(:focus-visible) {
            opacity:0;pointer-events:none;
          }
          /* A fast move can land directly on the rail. Its first pointerenter
             starts the preview timer even before the arrow fades in. */
          html:not([data-still-youtube-near="left"]) .still-edge-left .still-shelf-rail,
          html:not([data-still-youtube-near="right"]) .still-edge-right .still-shelf-rail { opacity:0 }
        }
        .still-channel-avatar-viewer { position:fixed;z-index:2147483600;inset:0;display:grid;place-items:center;padding:48px;background:rgba(0,0,0,.9);backdrop-filter:none;cursor:zoom-out;animation:still-avatar-in 150ms ease-out }
        .still-channel-avatar-viewer img { display:block;width:min(720px,78vw,78vh);height:min(720px,78vw,78vh);border-radius:50%;object-fit:cover;box-shadow:0 28px 100px rgba(0,0,0,.8) }
        .still-channel-avatar-close { position:fixed;top:24px;right:28px;display:grid;place-items:center;width:44px;height:44px;padding:0;border:0;border-radius:50%;color:#fff;background:#202020;font:300 32px/1 Arial,sans-serif;cursor:pointer }.still-channel-avatar-close:hover { background:#303030 }.still-channel-avatar-close:focus-visible { outline:2px solid #3ea6ff;outline-offset:3px }
        @keyframes still-avatar-in { from { opacity:0 } to { opacity:1 } }
        @media(max-width:700px) {
          .still-home-hero,.still-search-hero { padding:76px 0 26px }
          .still-home-hero-content,.still-search-hero-content,.still-search-heading,.still-search-feed,.still-home-feed { width:calc(100% - 32px) }
          .still-edge-right .still-shelf-trigger span,.still-shelf-rail,.still-search-heading span { display:none }
          .still-home-hero .still-home-logo { width:min(76vw,460px) }
          .still-home-search { height:52px;margin-top:24px;padding:0 6px 0 15px;gap:10px }
          .still-home-search input { font-size:17px }
          .still-home-search button:not([hidden]) { width:38px;height:38px }
          .still-home-hero .still-feed-mode button { min-width:0;padding:0 10px;font-size:13px }
          .still-feed-mode { gap:2px;margin-top:12px }
          .still-feed-mode button { padding:0 9px;font-size:14px }
          .still-home-feed { gap:26px 16px }
        }
        @media(max-width:455px) {
          .still-home-hero .still-feed-mode { width:100%;gap:0 }
          .still-home-hero .still-feed-mode button { flex:auto;padding:0 5px;font-size:12px }
        }
        @media(max-width:365px) { .still-home-hero .still-feed-mode button { flex:1 0 30%;font-size:13px } }
        @media(max-height:320px) { .still-shelf { overflow-y:auto }.still-shelf-scroll { flex:none } }
        @media(max-width:1060px) {
          .still-channel-actions { grid-column:2 }
          .still-channel-identity:has(.still-channel-actions) { grid-template-columns:auto minmax(0,1fr);row-gap:14px }
        }
        @media(max-width:900px) {
          #still-youtube-channel { --channel-width:calc(100% - 40px) }
          .still-channel-identity { gap:16px;padding-top:18px }
          .still-channel-hero-avatar { width:84px }
          .still-channel-tabs { gap:22px;padding-inline:20px 76px }
          .still-channel-shorts-feed { grid-template-columns:repeat(auto-fill,minmax(160px,1fr)) }
        }
        @media(max-width:700px) {
          .still-home-search.still-channel-search { width:calc(100% - 256px) }
          .still-channel-identity { grid-template-columns:auto minmax(0,1fr) }
          .still-channel-hero-avatar { width:72px }
          .still-channel-subscribe,.still-channel-actions { grid-column:1/-1;justify-self:start }
          .still-channel-subscribe,.still-channel-actions a { padding-inline:13px }
          .still-channel-banner { border-radius:10px }
          .still-channel-tabs a { font-size:15px }
          .still-channel-avatar-viewer { padding:22px }
        }
        @media(max-width:470px) {
          .still-home-search.still-channel-search { width:var(--channel-width);margin:72px auto 16px }
          .still-channel-shorts-feed { grid-template-columns:repeat(2,minmax(0,1fr));gap:26px 10px }
          .still-channel-actions a { font-size:13px;padding-inline:12px }
        }
        @media(prefers-reduced-motion:reduce) { #still-youtube-home *,#still-youtube-search *,#still-youtube-channel *,#still-youtube-native-mode > button { animation:none !important;transition:none !important } }
      `;
      (document.head || document.documentElement).appendChild(style);
    }
  }

  // youtube-early.js asks for this when Still's page is slow to appear.
  function forceRender() {
    renderedSignature = '';
    renderHome();
  }

  function scheduleRender(delay = 80) {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(renderHome, delay);
  }

  function update(nextConfig) {
    if (destroyed) return;
    ensureStyle();
    // Drawn in another language than Still's, the first time only: again from the start.
    if (words?.use(nextConfig?.language)) {
      for (const drawn of document.querySelectorAll('#still-youtube-home,#still-youtube-search,#still-youtube-channel,#still-youtube-my-channel,#still-youtube-native-mode')) drawn.remove();
      renderedSignature = '';
    }
    config = {
      enabled: Array.isArray(nextConfig?.enabled)
        ? nextConfig.enabled.filter((channel) => /^UC[\w-]{22}$/.test(channel?.id) && cleanText(channel?.name)).slice(0, 80).map((channel) => ({ id: channel.id, name: cleanText(channel.name, 160), avatar: safeAvatar(channel.avatar) }))
        : [],
      musicChannels: Array.isArray(nextConfig?.musicChannels)
        ? nextConfig.musicChannels.filter((channel) => /^UC[\w-]{22}$/.test(channel?.id) && cleanText(channel?.name)).slice(0, 80).map((channel) => ({ id: channel.id, name: cleanText(channel.name, 160), avatar: safeAvatar(channel.avatar) }))
        : [],
      homeFeed: {
        videos: Array.isArray(nextConfig?.homeFeed?.videos) ? nextConfig.homeFeed.videos.slice(0, 200) : [],
        failed: Array.isArray(nextConfig?.homeFeed?.failed) ? nextConfig.homeFeed.failed.map((name) => cleanText(name, 160)).slice(0, 80) : [],
        loading: nextConfig?.homeFeed?.loading !== false
      },
      musicHomeFeed: {
        videos: Array.isArray(nextConfig?.musicHomeFeed?.videos) ? nextConfig.musicHomeFeed.videos.slice(0, 200) : [],
        failed: Array.isArray(nextConfig?.musicHomeFeed?.failed) ? nextConfig.musicHomeFeed.failed.map((name) => cleanText(name, 160)).slice(0, 80) : [],
        loading: nextConfig?.musicHomeFeed?.loading !== false
      }
    };
    renderHome();
    const other = document.querySelector('#still-youtube-channel,#still-youtube-search');
    if (other) updateShelves(other, mixedVideos());
  }

  observer = new MutationObserver((mutations) => {
    if (waitingForBody && document.body) { waitingForBody = false; renderHome(); return; }
    // Watch-page playback and comment mutations cannot update a feed which
    // is not mounted. Route events still handle entering/leaving watch pages.
    if ((isHome() || isSearch() || isChannel()) && mutations.some(({ target }) =>
      !target.closest?.('#still-youtube-home,#still-youtube-search,#still-youtube-channel,#still-youtube-account-menu'))) scheduleRender();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  document.addEventListener('DOMContentLoaded', renderHome, { once: true });
  document.addEventListener('yt-navigate-finish', handleNativeNavigateFinish);
  document.addEventListener('keydown', focusSearchShortcut);
  document.addEventListener('pointermove', trackControls, { capture: true, passive: true });
  document.addEventListener('pointerleave', clearControlZone);
  window.addEventListener('blur', clearControlZone);
  document.addEventListener('click', handleCustomLinkClick, true);
  window.addEventListener('popstate', handleHistoryChange);
  window.addEventListener('still-youtube-render', forceRender);
  window.__stillYouTubeHome = {
    version: VERSION,
    update,
    destroy() {
      destroyed = true;
      cancelPostFocus?.();
      document.querySelector('.still-post-status')?.remove();
      destroyAvatars();
      clearTimeout(renderTimer);
      observer?.disconnect();
      document.removeEventListener('DOMContentLoaded', renderHome);
      document.removeEventListener('keydown', focusSearchShortcut);
      document.removeEventListener('pointermove', trackControls, true);
      document.removeEventListener('pointerleave', clearControlZone);
      window.removeEventListener('blur', clearControlZone);
      clearControlZone();
      document.removeEventListener('yt-navigate-finish', handleNativeNavigateFinish);
      document.removeEventListener('click', handleCustomLinkClick, true);
      window.removeEventListener('popstate', handleHistoryChange);
      window.removeEventListener('still-youtube-render', forceRender);
      document.documentElement.classList.remove('still-youtube-custom-home', 'still-youtube-custom-search', 'still-youtube-custom-channel');
      document.querySelector('#still-youtube-home')?.remove();
      document.querySelector('#still-youtube-search')?.remove();
      document.querySelector('#still-youtube-channel')?.remove();
      clearAccountRequest();
      document.querySelector('#still-youtube-native-mode')?.remove();
      clearTimeout(nativeLoadingTimer);
      document.documentElement.classList.remove('still-youtube-native-loading');
      document.querySelector('#still-youtube-my-channel')?.remove();
      document.querySelector('#still-youtube-home-style')?.remove();
    }
  };
  update(window.__stillLearningFilterConfig || {});
})();
