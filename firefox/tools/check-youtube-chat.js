// YouTube live chat on a real live stream (needs the network): the chat
// frame keeps YouTube's layout in Still's OLED look, the chat mode switch
// works, a chat whose stylesheet is lost repairs itself, and the popout chat
// gets no feed UI. STILL_SHOTS=<dir> saves screenshots.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launch } = require('./session');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const LIVE = process.env.STILL_LIVE_URL || 'https://www.youtube.com/@LofiGirl/live';
const shots = process.env.STILL_SHOTS;
let last = null;

async function until(fn, ms, label) {
  const end = Date.now() + ms;
  for (;;) {
    let value;
    try { value = await fn(); } catch {}
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out: ${label} (last chat state: ${JSON.stringify(last)})`);
    await wait(500);
  }
}

const STATE = `const d = document; const app = d.querySelector('yt-live-chat-app');
  const renderer = d.querySelector('yt-live-chat-renderer');
  const label = d.querySelector('#view-selector #label, #live-chat-view-selector-sub-menu #label');
  const message = d.querySelector('yt-live-chat-text-message-renderer #message');
  const visible = (sel) => { const e = d.querySelector(sel); return Boolean(e && e.getClientRects().length && getComputedStyle(e).display !== 'none'); };
  return {
    styled: Boolean(app) && getComputedStyle(app).display !== 'inline',
    background: renderer && getComputedStyle(renderer).backgroundColor,
    messages: [...d.querySelectorAll('yt-live-chat-text-message-renderer')].filter((e) => {
      const r = e.getBoundingClientRect(); return r.height > 0 && r.bottom > 0 && r.top < innerHeight;
    }).length,
    messageColor: message && getComputedStyle(message).color,
    mode: label && label.textContent.trim(),
    xp: visible('#viewer-leaderboard-entry-point'),
    // Signed out, the input panel holds YouTube's sign-in button instead.
    input: visible('#input-panel'),
    feedUi: Boolean(d.querySelector('#still-youtube-native-mode, #still-youtube-home-style'))
  };`;

async function main() {
  let s;
  try {
    s = await launch({ headless: true, extension: true });
    const m = s.marionette;
    await m.content();
    await m.send('WebDriver:SetWindowRect', { width: 1600, height: 1000 }).catch(() => {});
    // Skip YouTube's cookie consent page (EU) with its "reject all" cookie.
    await m.send('WebDriver:Navigate', { url: 'https://www.youtube.com/robots.txt' });
    await m.send('WebDriver:AddCookie', { cookie: { name: 'SOCS', value: 'CAI', domain: '.youtube.com', path: '/', secure: true } });
    await m.send('WebDriver:Navigate', { url: LIVE });
    const id = await until(() => m.run('return document.querySelector("ytd-watch-flexy")?.getAttribute("video-id")'), 30000, 'live video');
    await m.send('WebDriver:Navigate', { url: `https://www.youtube.com/watch?v=${id}` });

    const enterChat = async () => {
      await m.send('WebDriver:SwitchToParentFrame');
      const frame = await until(() => m.run('return document.querySelector("#chatframe")'), 30000, 'chat frame');
      await m.send('WebDriver:SwitchToFrame', { element: frame[Object.keys(frame)[0]] });
    };
    // YouTube puts a new chat frame in the old one's place while the page starts: then into that one.
    const state = async () => {
      try { return (last = await m.run(STATE)); } catch { await enterChat(); return (last = await m.run(STATE)); }
    };
    const shot = async (name) => {
      if (!shots) return;
      fs.mkdirSync(shots, { recursive: true });
      await m.send('WebDriver:SwitchToParentFrame');
      fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(await m.screenshot(), 'base64'));
    };

    await enterChat();
    let chat = await until(async () => { const v = await state(); return v.styled && v.messages && v; }, 60000, 'styled chat with messages');
    assert.equal(chat.background, 'rgb(0, 0, 0)', 'chat is not OLED black');
    assert.notEqual(chat.messageColor, chat.background, 'message text is invisible');
    assert.equal(chat.xp, false, 'XP counter still shows');
    assert.equal(chat.input, true, 'chat input missing');
    assert.equal(chat.feedUi, false, 'feed UI injected into the chat frame');
    await shot('chat');

    // The watch page around the chat stays readable even when YouTube itself
    // is set to light (a signed-out headless run is), and the account button
    // keeps clear of the chat's menu and close buttons.
    await m.send('WebDriver:SwitchToParentFrame');
    const page = await until(() => m.run(`const title = document.querySelector('ytd-watch-metadata h1');
      const subscribe = document.querySelector('ytd-watch-metadata #subscribe-button button');
      const account = document.querySelector('#still-youtube-my-channel');
      const chat = document.querySelector('ytd-live-chat-frame');
      if (!title || !subscribe || !account || !chat) return null;
      const s = getComputedStyle(subscribe);
      return { title: getComputedStyle(title).color, subscribe: [s.color, s.backgroundColor],
        accountRight: account.getBoundingClientRect().right, chatLeft: chat.getBoundingClientRect().left };`), 20000, 'watch page parts');
    assert.equal(page.title, 'rgb(241, 241, 241)', 'video title is not light on black');
    assert.notEqual(page.subscribe[0], page.subscribe[1], 'Subscribe is a blank pill');
    assert.ok(page.accountRight <= page.chatLeft, 'account button covers the chat header');

    // Top chat <-> Live chat.
    await enterChat();
    const before = chat.mode;
    await until(() => m.run('return Boolean(document.querySelector("#view-selector #label"))'), 20000, 'chat mode button');
    await m.run('document.querySelector("#view-selector #label").click()');
    await wait(600);
    await m.run(`const items = [...document.querySelectorAll('#view-selector tp-yt-paper-listbox > a')];
      items.find((item) => !item.classList.contains('iron-selected')).click();`);
    chat = await until(async () => { const v = await state(); return v.mode && v.mode !== before && v; }, 10000, 'chat mode switch');
    console.log(`mode: ${before} -> ${chat.mode}`);
    await shot('chat-mode');

    // A disabled stylesheet comes back.
    await enterChat();
    await m.run('document.querySelectorAll("link[rel~=stylesheet]").forEach((l) => { if (l.href.includes("/s/")) l.disabled = true; })');
    assert.equal((await state()).styled, false, 'disabling the sheet did not break the chat');
    await shot('chat-broken');
    await enterChat();
    await until(async () => (await state()).styled, 20000, 'repair of a disabled sheet');

    // A stylesheet that never arrived: the chat loads again once.
    await m.run('document.querySelectorAll("link[rel~=stylesheet]").forEach((l) => { if (l.href.includes("/s/")) l.remove(); })');
    assert.equal((await state()).styled, false, 'removing the sheet did not break the chat');
    await wait(1000);
    await until(async () => { await enterChat(); const v = await state(); return v.styled && v.messages; }, 40000, 'reload of an unstyled chat');
    await shot('chat-repaired');

    // The popout chat is the chat alone.
    await m.send('WebDriver:SwitchToParentFrame');
    await m.send('WebDriver:Navigate', { url: `https://www.youtube.com/live_chat?is_popout=1&v=${id}` });
    chat = await until(async () => { const v = await state(); return v.styled && v.messages && v; }, 30000, 'popout chat');
    assert.equal(chat.feedUi, false, 'feed UI injected into the popout chat');
    assert.equal(chat.background, 'rgb(0, 0, 0)');
    await shot('chat-popout');
    console.log('PASS: live chat styled in Still OLED, mode switch, self-repair, clean popout');
  } finally {
    if (s) await s.stop();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
