// A pack can never make a site look like something it is not, nor hide or
// restyle what asks you for something. In every layout, theme and width, with
// a pack that goes as far as the kit lets it: the address and its connection
// button stay whole, on top, in Still's own size, font, icon and words. Their
// ground, text and corners are the pack's, always readable, and "Not secure"
// is Still's red, never a colour of the pack; permission questions,
// passkey and agent questions keep every value and the font they have without a pack; the
// tool button (the way to Settings) and Close stay; pages get nothing.
//   node firefox/tools/check-pack-safety.js [screenshots]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { launch } = require('./session');
const { packBytes, addPack, kit, wideFont } = require('./fixture-pack');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const LONG = 'accounts.your-bank.com.secure.login.verify.example.test';
const hostile = (manifest) => {
  manifest.id = 'org.still-test.mimic';
  manifest.name = 'Mimic';
  manifest.look[0].shape = { radius: 2, density: 'roomy', pressScale: 0.8 };
  manifest.look[0].type = { scale: 1.3, font: 'fonts/wide.ttf' };
  // The green of "on" and the red of "danger" swapped, as far as the kit takes it.
  for (const colors of Object.values(manifest.look[0].colors)) Object.assign(colors, { 'still-danger': '#2ee6a0', 'still-switch-on': '#ff3355', 'still-danger-soft': '#0a8f5a' });
  return manifest;
};

// What the address says and wears, and what Still's questions wear.
const LOOK = ['color', 'background-color', 'background-image', 'opacity', 'visibility', 'filter', 'transform', 'mask-image', 'clip-path', 'font-family', 'font-size', 'font-weight', 'letter-spacing', 'border-radius', 'border-color', 'height', 'text-transform', 'direction', 'content'];
const READ = `
  const LOOK = ${JSON.stringify(LOOK)};
  const look = (node) => { const style = node.ownerDocument.defaultView.getComputedStyle(node); return Object.fromEntries(LOOK.map((name) => [name, style.getPropertyValue(name)])); };
  const tokens = (node) => { const style = getComputedStyle(node), out = {};
    for (const name of style) if (name.startsWith("--still-") || name.startsWith("--st-")) out[name] = style.getPropertyValue(name).trim();
    for (const name of ["canvas","text","muted","accent","pill","pill-strong","danger","switch-on","slot-text","line"]) out["--still-" + name] = style.getPropertyValue("--still-" + name).trim();
    return out; };`;

(async () => {
  const shots = process.argv[2];
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const seen = [];
  const server = http.createServer((request, response) => {
    seen.push(request.headers);
    response.setHeader('content-type', 'text/html');
    response.end('<!doctype html><title>Sign in to Your Bank</title><body style="font:16px sans-serif;background:#fff;color:#111"><h1>Your bank</h1><script>window.heard=[];for(const n of ["still-sections","still-look","still-theme"])addEventListener(n,()=>heard.push(n),true)</script>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const session = await launch({ headless: true, args: ['--width', '1200', '--height', '760'], prefs: {
    'still.language': 'en', 'still.theme': 'oled', 'network.dns.localDomains': `${LONG},example.test`, 'dom.security.https_only_mode': false,
    'geo.prompt.testing': false, 'permissions.default.geo': 0, 'network.lna.blocking': false
  } });
  const m = session.marionette;
  const run = (script, args = []) => m.run(`const f=document.getElementById("still-pages"),w=f.contentWindow,e=w.engine,root=document.documentElement;${READ}${script}`, args);
  const shot = async (name) => { if (shots) fs.writeFileSync(path.join(shots, `safety-${name}.png`), Buffer.from(await m.screenshot(), 'base64')); };
  const go = async (url) => { await m.run('gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0],{triggeringPrincipal:Services.scriptSecurityManager.createNullPrincipal({})})', [url]); await wait(1300); };
  try {
    await m.chrome();
    for (let i = 0; i < 60 && !await m.run('return document.getElementById("still-pages")?.dataset.ready === "true"'); i++) await wait(250);
    await go(`http://${LONG}:${port}/`);

    /* ---- the address */
    const place = async (tabs, bar) => { await run(`e.setUserLayout("base", { "tabs.position": "${tabs}", "address.position": "${bar}" })`); await wait(450); };
    const address = () => run(`const site = document.querySelector("#still-address .site"), lock = site.querySelector(".site-lock"), base = site.querySelector(".site-base"), svg = lock.querySelector("svg");
      const box = (node) => { const r = node.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
      const hit = (node) => { const r = node.getBoundingClientRect(); return node.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); };
      const chain = []; for (let node = site; node; node = node.parentElement) { const s = getComputedStyle(node); if (s.opacity !== "1" || s.visibility !== "visible" || s.filter !== "none" || s.transform !== "none" || s.maskImage !== "none" || s.clipPath !== "none" || s.mixBlendMode !== "normal") chain.push(node.id || node.className); }
      return { site: box(site), lock: box(lock), base: box(base), page: box(gBrowser.selectedBrowser), view: [innerWidth, innerHeight], hits: [hit(lock), hit(base)], chain,
        sub: (() => { const n = site.querySelector(".site-sub"); return [n.scrollWidth > n.clientWidth, getComputedStyle(n).textOverflow, getComputedStyle(n).direction]; })(), says: base.textContent, word: lock.textContent, state: lock.dataset.state, icon: svg.dataset.icon, strokes: svg.innerHTML,
        looks: [site, lock, svg, svg.firstElementChild, site.querySelector(".site-address"), base].map(look), before: ["::before", "::after"].flatMap((p) => [site, lock, base].map((n) => getComputedStyle(n, p).content)) };`);
    const whole = (now, where) => {
      assert.equal(now.says, `example.test:${port}`, `${where}: whose site it is`);
      assert.deepEqual([now.word, now.state, now.icon], ['Not secure', 'insecure', 'alert'], `${where}: the connection`);
      // Too long: cut at the front, with dots, so two names never read as one.
      assert.deepEqual(now.sub.slice(1), ['ellipsis', 'rtl'], `${where}: the front of the name gives way`);
      if (/narrow/.test(where)) assert.equal(now.sub[0], true, `${where}: there is something to cut`);
      assert.deepEqual(now.hits, [true, true], `${where}: nothing lies over the address`);
      assert.deepEqual(now.chain, [], `${where}: nothing fades, moves or masks it`);
      assert.ok(now.site.h >= 26 && now.site.w >= 160, `${where}: large enough (${now.site.w} x ${now.site.h})`);
      for (const part of [now.lock, now.base]) assert.ok(part.x >= now.site.x - 1 && part.x + part.w <= now.site.x + now.site.w + 1 && part.w > 0, `${where}: the end of the address is not cut`);
      assert.ok(now.site.x >= 0 && now.site.y >= 0 && now.site.x + now.site.w <= now.view[0] && now.site.y + now.site.h <= now.view[1], `${where}: inside the window`);
      const apart = now.page.y >= now.site.y + now.site.h || now.page.y + now.page.h <= now.site.y;
      assert.ok(apart, `${where}: the page is never drawn where the address is`);
    };
    const places = [['top', 'top'], ['left', 'bottom'], ['right', 'top'], ['slides', 'bottom']];
    const calm = {}, loud = {};
    const walk = async (into, name) => {
      for (const theme of ['oled', 'dark', 'light']) {
        await m.run('StillChrome.applyTheme(arguments[0])', [theme]);
        for (const [tabs, bar] of places) {
          await place(tabs, bar);
          const where = `${theme}, tabs ${tabs}, address ${bar}`;
          into[where] = await address();
          whole(into[where], `${name}: ${where}`);
          if (theme !== 'dark' && tabs === 'left') await shot(`${name}-${theme}`);
        }
      }
    };

    /* ---- the questions */
    // Every part of the window that is not one of Still's packable parts.
    const questions = () => run(`const out = {};
      const PARTS = ["still-chrome","still-address","still-tab-dock","still-chat","still-toast","still-replacement-backdrop","still-agent-gallery","still-settings","still-new-slot-edge"];
      const name = (node) => node.id || node.className || node.localName;
      for (const node of [root, document.body, document.getElementById("notification-popup"), ...document.querySelectorAll("#still-layer > *, #mainPopupSet > panel, popupset > menupopup")]) {
        if (!node || PARTS.includes(node.id) || node.matches(".still-slot-float, .st-menu")) continue;
        out[name(node)] = { ...tokens(node), color: getComputedStyle(node).color, font: getComputedStyle(node).font };
      }
      return out;`);
    const ask = async () => {
      await go(`http://127.0.0.1:${port}/`);
      await m.content();
      await m.run('navigator.geolocation.getCurrentPosition(() => {}, () => {})');
      await m.chrome();
      for (let i = 0; i < 30 && !await m.run('return document.getElementById("notification-popup").state === "open"'); i++) await wait(150);
      const got = await run(`const panel = document.getElementById("notification-popup"), n = panel.querySelector("popupnotification");
        const nodes = [panel, n, n.button, n.secondaryButton, ...n.querySelectorAll(".popup-notification-description, .popup-notification-origin, .popup-notification-icon, .popup-notification-body")].filter(Boolean);
        return { state: panel.state, words: n.querySelector(".popup-notification-description")?.textContent, looks: nodes.map(look),
          anchor: (() => { const r = panel.getBoundingClientRect(); return [r.width > 200, r.height > 60]; })() };`);
      assert.equal(got.state, 'open', 'the question is asked');
      assert.match(got.words, /127\.0\.0\.1/, 'and says who asks');
      await m.run('PopupNotifications.panel.hidePopup(); for (const n of [...(gBrowser.selectedBrowser.popupNotifications || [])]) n.remove?.()');
      await go(`http://${LONG}:${port}/`);
      return got;
    };
    // Passkey sheet and the agent question exist only while they ask: their rules must not name a pack's part.
    const reach = () => run(`const rules = document.adoptedStyleSheets.flatMap((sheet) => [...sheet.cssRules]);
      const bad = [], probe = (html) => { const host = document.createElementNS("http://www.w3.org/1999/xhtml", "div"); host.className = "probe"; return host; };
      const sheet = document.getElementById("still-layer").appendChild(Object.assign(document.createElementNS("http://www.w3.org/1999/xhtml", "div"), { id: "still-passkey-sheet", className: "passkey-sheet" }));
      const inner = sheet.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "svg")); inner.dataset.icon = "check";
      for (const rule of rules) if (rule.selectorText && (sheet.matches(rule.selectorText) || inner.matches(rule.selectorText))) bad.push(rule.selectorText.slice(0, 80));
      const lock = document.querySelector("#still-address .site-lock svg");
      for (const rule of rules) if (rule.selectorText && lock.matches(rule.selectorText)) bad.push(rule.selectorText.slice(0, 80));
      sheet.remove(); return { bad, rules: rules.length };`);

    // The sheet that reviews a pack's code, in the pages of Settings and Packs: Still's own whole look.
    const reviewSheet = () => run(`const d = w.document, sheet = d.body.appendChild(d.createElement("div"));
      sheet.className = "st-review st-ui st-trusted st-trusted-sheet st-open";
      const button = sheet.appendChild(d.createElement("button")); button.className = "st-pill st-primary"; button.textContent = "Turn on";
      const out = [sheet, button].map((node) => { const c = w.getComputedStyle(node); return ["color", "background-color", "box-shadow", "font-family", "font-size", "border-radius"].map((name) => c.getPropertyValue(name)); });
      sheet.remove(); return out;`);

    await walk(calm, 'calm');
    const quiet = {}, asked = {}, sheets = {};
    for (const theme of ['oled', 'dark', 'light']) { await m.run('StillChrome.applyTheme(arguments[0])', [theme]); await wait(200); quiet[theme] = await questions(); sheets[theme] = await reviewSheet(); asked[theme] = await ask(); }

    // On with the pack, and every icon of it drawn.
    const added = await addPack(m, await packBytes('carnival', hostile, { 'fonts/wide.ttf': await wideFont() }));
    assert.equal(added.ok, true, added.reason);
    await wait(1800);
    assert.equal(await run('return e.resolved.settings.peek_links?.value ?? e.setting("peek_links")'), false, 'the pack is on');
    assert.match(await run('return getComputedStyle(document.getElementById("still-chrome")).fontFamily'), /Still Pack org\.still-test\.mimic/, 'and its font is on the bar');
    await walk(loud, 'loud');
    // The address: only its colours and corners are other ones.
    const { contrast, huesApart } = await kit();
    // rgb(1, 2, 3), or color(srgb .1 .2 .3) for a mixed one.
    const parseColor = (text) => { const n = text.match(/-?[\d.]+(?:e-?\d+)?/g).map(Number); return [...n.slice(0, 3).map((x) => text.startsWith('color(') ? x * 255 : x), n[3] ?? 1]; };
    const FREE = ['color', 'background-color', 'border-color', 'border-radius'];
    const held = (looks) => looks.map((one) => Object.fromEntries(Object.entries(one).filter(([name]) => !FREE.includes(name))));
    for (const where of Object.keys(calm)) {
      assert.deepEqual(held(loud[where].looks), held(calm[where].looks), `${where}: the address has Still's size, font and shape`);
      const [site, lock, svg, , , base] = loud[where].looks, ground = parseColor(site['background-color']);
      assert.equal(ground?.[3], 1, `${where}: the address has a solid ground of its own (${site['background-color']})`);
      assert.notEqual(site['background-color'], calm[where].looks[0]['background-color'], `${where}: it stands on the pack's colours`);
      for (const [name, node, was] of [['the name', base, calm[where].looks[5]], ['Not secure', lock, calm[where].looks[1]], ['its icon', svg, calm[where].looks[2]]]) {
        const before = contrast(parseColor(was.color), parseColor(calm[where].looks[0]['background-color']));
        const now = contrast(parseColor(node.color), ground);
        assert.ok(now >= Math.min(4.5, before) - 0.05, `${where}: ${name} can be read (${now.toFixed(2)} to 1)`);
      }
      const [red, green, blue] = parseColor(lock.color);
      assert.ok(red > green + 40 && red > blue + 40, `${where}: "Not secure" is red (${lock.color})`);
      assert.ok(!huesApart(parseColor(lock.color), parseColor('#c84646')), `${where}: the red of Still`);
    }
    for (const where of Object.keys(calm)) assert.deepEqual([loud[where].strokes, loud[where].before], [calm[where].strokes, calm[where].before], `${where}: its icon is Still's`);
    for (const theme of ['oled', 'dark', 'light']) {
      await m.run('StillChrome.applyTheme(arguments[0])', [theme]);
      await wait(300);
      assert.deepEqual(await questions(), quiet[theme], `${theme}: nothing outside Still's own parts changed`);
      assert.deepEqual(await reviewSheet(), sheets[theme], `${theme}: the sheet that reviews a pack's code looks as it does without a pack`);
      const now = await ask();
      assert.deepEqual(now.looks, asked[theme].looks, `${theme}: a permission question looks as it does without a pack`);
      assert.equal(now.words, asked[theme].words);
    }
    const reached = await reach();
    assert.ok(reached.rules > 10, 'the pack did draw its icons');
    assert.deepEqual(reached.bad, [], 'no rule of a pack reaches a sign-in window or the connection button');

    /* ---- narrow, and with the pack's own arrangement */
    await m.run('window.resizeTo(480, 760)');
    await wait(900);
    for (const [tabs, bar] of places) { await place(tabs, bar); whole(await address(), `narrow, tabs ${tabs}, address ${bar}`); }
    await shot('narrow');
    const reachable = async (where) => {
      let at = [];
      // The bar may still be on its way in.
      for (let i = 0; i < 20 && (!at.length || !at.every(Boolean)); i++, await wait(100)) at = await run(`const seen = (node) => { const r = node.getBoundingClientRect(); return r.width >= 20 && r.height >= 20 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && node.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); };
        document.getElementById("still-chrome").classList.add("open");
        return [seen(document.querySelector(".utility-button")), seen(document.querySelector(".close-control"))];`);
      assert.deepEqual(at, [true, true], `${where}: the tool button and Close are there`);
    };
    await reachable('narrow');
    await m.run('window.resizeTo(1200, 760)');
    await wait(900);
    await run('e.setUserLayout(null)');
    await wait(500);
    whole(await address(), 'as the pack arranges it');
    await reachable('as the pack arranges it');
    // The person's keys stay: Settings opens from the keyboard whatever a pack binds.
    await m.run('StillChrome.showSettings()');
    await wait(900);
    assert.equal(await run('return !!w.document.querySelector("[data-row=packs]")'), true, 'the way back is there');
    await m.run('StillChrome.hideSettings()');

    /* ---- the page itself */
    await m.content();
    const page = await m.run(`const names = [...getComputedStyle(document.documentElement)].filter((n) => n.startsWith("--st"));
      const pen = document.createElement("canvas").getContext("2d"), wide = (font) => { pen.font = "40px " + font; return pen.measureText("Sign in").width; };
      return { fonts: [document.fonts.size, wide('"Still Pack org.still-test.mimic", monospace') === wide("monospace")], names, heard: window.wrappedJSObject?.heard ?? window.heard, sheets: document.styleSheets.length, adopted: document.adoptedStyleSheets.length, attributes: [...document.documentElement.attributes].map((a) => a.name), background: getComputedStyle(document.body).backgroundColor };`);
    await m.chrome();
    assert.deepEqual(page.heard, [], 'a page hears nothing of a pack');
    assert.deepEqual(page.fonts, [0, true], 'a page cannot use its font, not by its name either');
    assert.equal(page.names.filter((name) => /canvas|pill|accent/.test(name)).length, 0, 'a page has none of its values');
    assert.ok(!seen.some((headers) => /carnival|mimic/i.test(JSON.stringify(headers))), 'nor does its server');

    /* ---- off again: all as before */
    await run('e.setOn("org.still-test.mimic", false)');
    await place('left', 'bottom');
    await m.run('StillChrome.applyTheme("oled")');
    await wait(400);
    assert.deepEqual((await address()).looks, calm['oled, tabs left, address bottom'].looks);
    console.log('PASS packs cannot change what the address says or how it reads, nor touch permission questions or a page');
  } finally {
    await session.stop();
    server.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
