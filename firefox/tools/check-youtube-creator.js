// Run through the hidden workspace with its dedicated agent Firefox profile.
// Local fixture navigation only, no Still profile or account writes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { Marionette } = require('./marionette');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const first = 'UC' + 'a'.repeat(22), second = 'UC' + 'b'.repeat(22);
const source = fs.readFileSync(path.join(__dirname, '../../src/youtube-home.js'), 'utf8');
const early = fs.readFileSync(path.join(__dirname, '../extension/youtube-early.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '../extension/youtube-early.css'), 'utf8');
const server = http.createServer((req, res) => {
  const own = req.url.includes(first);
  if (req.url === '/broken-photo') {
    res.writeHead(404).end();
    return;
  }
  if (req.url === '/photo-a' || req.url === '/photo-b') {
    const size = req.url === '/photo-a' ? 96 : 120;
    res.setHeader('Content-Type', 'image/svg+xml');
    res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="100%" height="100%" fill="teal"/></svg>`);
    return;
  }
  if (req.url === '/feed/subscriptions') {
    res.end('<script>var ytInitialData = ' + JSON.stringify({ contents: [{ videoRenderer: {
      videoId: 'abcdefghijk', title: { simpleText: 'Recent upload' },
      ownerText: { runs: [{ text: 'Subscribed channel', navigationEndpoint: { browseEndpoint: { browseId: second } } }] }
    } }] }) + ';</script>');
    return;
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Security-Policy', "require-trusted-types-for 'script'");
  const id = own ? first : second;
  const tab = (title, path, selected = false) => ({ tabRenderer: {
    title, selected, endpoint: { commandMetadata: { webCommandMetadata: { url: `/channel/${id}/${path}` } } }
  } });
  const data = {
    metadata: { channelMetadataRenderer: { title: own ? 'My channel' : 'Other channel', externalId: id } },
    header: own ? { pageHeaderRenderer: { actions: [{ url: `https://studio.youtube.com/channel/${first}/editing/profile` }] } } : {},
    contents: { twoColumnBrowseResultsRenderer: { tabs: [
      tab('Videos', 'videos', true), tab('Podcasts', 'podcasts'), tab('Beiträge', 'posts?view=published')
    ] } }
  };
  data.topbar = { desktopTopbarRenderer: { topbarButtons: [
    { topbarMenuButtonRenderer: { avatar: { thumbnails: [{ url: '/photo-a', width: 96 }] } } }
  ] } };
  res.end(`<!doctype html><html><head><style>${css}</style><script>window.ytInitialData=${JSON.stringify(data)};</script><script>${early}</script><script>${source}</script></head><body><ytd-app><ytd-masthead><button id="avatar-btn"><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"></button></ytd-masthead><ytd-page-manager><ytd-browse page-subtype="channels"></ytd-browse></ytd-page-manager><ytd-popup-container></ytd-popup-container></ytd-app><script>
  window.published = false;
  if (location.pathname.endsWith('/posts')) setTimeout(() => {
    const box = document.createElement('ytd-backstage-post-creation-box-renderer');
    const editor = document.createElement('div');
    editor.id = 'contenteditable-root';
    editor.contentEditable = 'true';
    editor.setAttribute('role', 'textbox');
    const publish = document.createElement('button');
    publish.textContent = 'Post';
    publish.onclick = () => { window.published = true; };
    if (${own} && location.search) {
      const prompt = document.createElement('div');
      prompt.id = 'placeholder';
      prompt.textContent = 'Write a post';
      prompt.onclick = () => prompt.replaceWith(editor);
      box.append(prompt);
    } else {
      box.append(editor);
    }
    box.append(publish);
    document.querySelector('ytd-browse').append(box);
  }, 300);
  if (!${own}) {
    const header = document.createElement('yt-page-header-renderer');
    const subscribe = document.createElement('button');
    subscribe.textContent = 'Subscribe';
    subscribe.onclick = () => {
      const dialog = document.createElement('div');
      dialog.id = 'signin-dialog';
      dialog.style.cssText = 'position:fixed;inset:30%;background:black;color:white';
      dialog.textContent = 'Sign in';
      document.querySelector('ytd-popup-container').append(dialog);
    };
    header.append(subscribe);
    document.querySelector('ytd-browse').append(header);
  }
  window.activeChannel=${JSON.stringify(first)};
  window.ytcfg = { get: key => key === 'CHANNEL_ID' ? window.activeChannel : undefined };
  const dropdown = document.createElement('tp-yt-iron-dropdown');
  dropdown.style.cssText = 'position:fixed;left:-500px;top:0;width:280px;background:#282828;color:white';
  dropdown.hidden = true;
  const menu = document.createElement('ytd-multi-page-menu-renderer');
  menu.style.cssText = 'display:grid;gap:12px;padding:20px;font:16px sans-serif';
  dropdown.append(menu);
  document.querySelector('ytd-popup-container').append(dropdown);
  document.addEventListener('click', event => {
    if (event.target.id !== 'avatar-btn' && !dropdown.contains(event.target)) dropdown.hidden = true;
  });
  document.querySelector('#avatar-btn').onclick = () => {
    setTimeout(() => {
      const channel = window.activeChannel;
      menu.data = { header: { activeAccountHeaderRenderer: { browseEndpoint: { browseId: channel } } } };
      const link = document.createElement('a');
      link.textContent = 'View your channel';
      link.style.color = '#3ea6ff';
      link.href = '/channel/' + channel;
      const switcher = document.createElement('button');
      switcher.textContent = 'Switch account';
      switcher.onclick = () => menu.replaceChildren('Choose account');
      menu.replaceChildren(channel === ${JSON.stringify(first)} ? 'Account A' : 'Account B', link, switcher);
      dropdown.hidden = false;
    }, 100);
  };
  </script></body></html>`);
});
async function main() {
  let child, m;
  try {
    const port = 2828;
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    child = spawn('/home/spacestation/.local/bin/agent-firefox', ['--marionette', '--remote-allow-system-access'], { stdio: ['ignore', 'inherit', 'inherit'] });
    m = await new Marionette(port).connect(); await m.session(); await m.content();
    const base = `http://127.0.0.1:${server.address().port}`;
    const navigate = async route => { await m.send('WebDriver:Navigate', { url: base + route }); await wait(250); };
    await navigate('/watch?v=abcdefghijk');
    assert.equal(await m.run('return !!document.querySelector("#still-youtube-my-channel")'), true);
    const move = async (x, y) => {
      await m.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' },
        actions: [{ type: 'pointerMove', origin: 'viewport', x: Math.round(x), y: Math.round(y) }] }] });
      await wait(190);
    };
    const opacity = selector => m.run('return Number(getComputedStyle(document.querySelector(arguments[0])).opacity)', [selector]);
    const [width, height] = await m.run('return [innerWidth, innerHeight]');
    await move(width / 2, height / 2);
    assert.equal(await opacity('#still-youtube-my-channel'), 0);
    await move(width - 72, 65);
    assert.equal(await opacity('#still-youtube-my-channel'), 1);
    const click = async selector => {
      if (['#still-youtube-my-channel', '#still-youtube-native-mode > button'].includes(selector) || selector.endsWith('.still-shelf-trigger')) {
        const [x, y] = await m.run('const r=document.querySelector(arguments[0]).getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]', [selector]);
        await move(x, y + 6);
        await move(x, y);
      }
      const element = await m.send('WebDriver:FindElement', { using: 'css selector', value: selector });
      await m.send('WebDriver:ElementClick', { id: Object.values(element.value)[0] });
    };
    const openAccount = async name => {
      const before = await m.run('return location.href');
      await click('#still-youtube-my-channel');
      const urls = await m.run('return [...document.querySelectorAll("#still-youtube-account-menu a")].map(a=>a.href)');
      assert.equal(urls[0], base + '/channel/' + (name === 'Account A' ? first : second));
      assert.ok(urls.includes('https://studio.youtube.com/'));
      assert.ok(urls.some(url => url.startsWith('https://studio.youtube.com/channel/') && url.endsWith('/editing/profile')));
      assert.ok(urls.includes(urls[0] + '/posts#still-create-post'));
      assert.ok(urls.includes(base + '/channel_switcher'));
      await click('#still-youtube-account-menu button');
      await wait(400);
      assert.equal(await m.run('return location.href'), before);
      assert.equal(await m.run(`const menu = document.querySelector('ytd-multi-page-menu-renderer');
        const rect = menu.getBoundingClientRect();
        return menu.contains(document.elementFromPoint(rect.x + 30, rect.y + 20)) && menu.firstChild.textContent`), name);
      assert.equal(await m.run('return document.querySelector("#still-youtube-my-channel").hasAttribute("aria-busy")'), false);
    };
    const photoWidth = () => m.run('return document.querySelector("#still-youtube-my-channel img")?.naturalWidth || 0');
    // Watch hides the masthead. A transparent lazy pixel must never replace a real photo.
    assert.equal(await photoWidth(), 96);
    await click('#still-youtube-my-channel');
    await move(width / 2, height / 2);
    await m.run(`const img = document.querySelector('#avatar-btn img');
      img.src = '/broken-photo'; img.setAttribute('data-src','/photo-b');`);
    await wait(180);
    assert.equal(await photoWidth(), 120);
    assert.equal(await opacity('#still-youtube-my-channel'), 1);
    assert.equal(await m.run('return document.querySelector("#still-youtube-account-menu a")?.pathname'), '/channel/' + first);
    // The channel can change even when both accounts use the same picture.
    const switchChannel = id => m.run(`window.activeChannel = arguments[0];
      window.__stillYouTubeHome.update({});`, [id]);
    await switchChannel(second);
    assert.equal(await m.run('return !!document.querySelector("#still-youtube-account-menu")'), false);
    await click('#still-youtube-my-channel');
    assert.equal(await m.run('return document.querySelector("#still-youtube-account-menu a")?.pathname'), '/channel/' + second);
    await switchChannel(null);
    await click('#still-youtube-my-channel');
    await wait(250);
    const unresolved = await m.run('return [...document.querySelectorAll("#still-youtube-account-menu a")].map(a=>a.href)');
    assert.ok(unresolved.includes(base + '/feed/you'));
    assert.equal(unresolved.filter(url => url.startsWith('https://studio.youtube.com/')).length, 1);
    assert.ok(!unresolved.some(url => url.includes('/editing/profile') || url.includes('still-create-post')));
    await switchChannel(first);
    console.log('PASS: photo refresh preserves the menu, account change closes it, unresolved channel keeps Studio only');
    await openAccount('Account A');
    await click('ytd-multi-page-menu-renderer button');
    assert.equal(await m.run('return document.querySelector("ytd-multi-page-menu-renderer").innerText'), 'Choose account');
    await m.run('document.body.click()');
    await openAccount('Account A');
    await click('ytd-multi-page-menu-renderer a'); await wait(500);
    assert.equal(await m.run('return location.pathname'), `/channel/${first}`);
    assert.equal(await m.run('return document.querySelector(".still-channel-studio").href'), `https://studio.youtube.com/channel/${first}`);
    assert.equal(await m.run('return !!document.querySelector("button.still-channel-subscribe")'), false);
    assert.equal(await m.run('return document.querySelector(".still-channel-edit").href'), `https://studio.youtube.com/channel/${first}/editing/profile`);
    assert.equal(await m.run('return [...document.querySelectorAll(".still-channel-tabs a")].find(a=>a.textContent==="Beiträge").pathname'), `/channel/${first}/posts`);
    await m.run('document.querySelector("#still-youtube-my-channel").focus()'); await wait(250);
    assert.equal(await photoWidth(), 96);
    const size = await m.run('const r=document.querySelector("#still-youtube-my-channel").getBoundingClientRect();return [r.width,r.height]');
    assert.deepEqual(size, [40,40]);

    assert.equal(await m.run('return document.querySelector(".still-channel-tabs a[href*=podcasts]")?.pathname'), `/channel/${first}/podcasts`);
    await click('.still-channel-create');
    await wait(800);
    assert.equal(await m.run('return location.pathname + location.search + location.hash'), `/channel/${first}/posts?view=published`);
    assert.equal(await m.run('return document.documentElement.dataset.stillYoutubeSurface'), 'native');
    assert.equal(await m.run('return document.activeElement.id'), 'contenteditable-root');
    const editor = await m.send('WebDriver:FindElement', { using: 'css selector', value: '#contenteditable-root' });
    await m.send('WebDriver:ElementSendKeys', { id: Object.values(editor.value)[0], text: 'Unpublished / draft' });
    assert.equal(await m.run('return document.activeElement.innerText'), 'Unpublished / draft');
    assert.equal(await m.run('return window.published'), false);

    await navigate(`/channel/${second}/videos`);
    assert.equal(await m.run('return !!document.querySelector(".still-channel-create")'), false);
    assert.equal(await m.run('return !!document.querySelector(".still-channel-studio")'), false);
    assert.equal(await m.run('return !!document.querySelector(".still-channel-subscribe")'), true);
    await click('.still-channel-subscribe');
    assert.equal(await m.run('return document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.id'), 'signin-dialog');
    await m.run('document.querySelector("#signin-dialog").remove()');
    await openAccount('Account A');
    await m.run(`document.body.click();
      history.pushState({}, '', '/watch?v=secondvideo');
      const old = document.querySelector('#avatar-btn');
      const fresh = old.cloneNode(true);
      fresh.onclick = old.onclick;
      fresh.querySelector('img').srcset = '/photo-b 1x';
      old.replaceWith(fresh);
      window.activeChannel = ${JSON.stringify(second)};
      document.dispatchEvent(new Event('yt-navigate-finish'));`);
    await wait(250);
    assert.equal(await photoWidth(), 120);
    await openAccount('Account B');
    await click('ytd-multi-page-menu-renderer a'); await wait(500);
    assert.equal(await m.run('return location.pathname'), `/channel/${second}`);
    await click('.still-channel-tabs a[href*="/posts"]');
    await wait(650);
    assert.equal(await m.run('return document.documentElement.dataset.stillYoutubeSurface'), 'native');
    assert.equal(await m.run('return !!document.querySelector("#still-youtube-channel")'), false);
    assert.equal(await m.run('return getComputedStyle(document.querySelector("#contenteditable-root")).visibility'), 'visible');
    assert.equal(await m.run('return document.activeElement.id'), '');
    await m.run(`history.pushState({}, '', '/channel/${first}/videos');
      const response = { metadata: { channelMetadataRenderer: { title: 'Active channel', externalId: '${first}' } } };
      document.dispatchEvent(new CustomEvent('yt-navigate-finish', { detail: { response: { response } } }));`);
    await wait(200);
    assert.equal(await m.run('return document.querySelector(".still-channel-copy h1")?.textContent'), 'Active channel');
    await click('.still-channel-search input');
    const search = await m.send('WebDriver:FindElement', { using: 'css selector', value: '.still-channel-search input' });
    await m.send('WebDriver:ElementSendKeys', { id: Object.values(search.value)[0], text: 'my music\uE007' });
    await wait(350);
    // A channel's search stays a Still page too.
    assert.equal(await m.run('return location.pathname + location.search'), `/channel/${first}/search?query=my%20music`);
    assert.equal(await m.run('return document.documentElement.dataset.stillYoutubeSurface + !!document.querySelector("#still-youtube-search .still-channel-search")'), 'customtrue');
    await navigate(`/channel/${first}/community`);
    assert.equal(await m.run('return !!document.querySelector("#still-youtube-channel")'), false);
    await navigate('/');
    const controls = ['.still-edge-left .still-shelf-trigger', '.still-edge-right .still-shelf-trigger', '#still-youtube-my-channel',
      '.still-edge-left .still-shelf-rail', '.still-edge-right .still-shelf-rail'];
    const checkControls = async (x, y, expected) => {
      await move(x, y);
      assert.deepEqual(await m.run('return arguments[0].map(selector => Number(getComputedStyle(document.querySelector(selector)).opacity))', [controls]), expected);
    };
    await checkControls(width / 2, height / 2, [0,0,0,0,0]);
    await checkControls(85, 72, [1,0,0,0,0]);
    await checkControls(width - 95, 72, [0,1,1,0,0]);
    await checkControls(46, height / 2, [0,0,0,1,0]);
    await checkControls(width - 46, height / 2, [0,0,0,0,1]);
    await checkControls(width / 2, height / 2, [0,0,0,0,0]);
    await move(10, height / 2);
    await wait(300);
    assert.equal(await m.run('return document.querySelector(".still-shelf:popover-open")?.id'), 'still-shelf-left');
    await move(width / 2, height / 2);
    await wait(320);
    assert.equal(await m.run('return !!document.querySelector(".still-shelf:popover-open")'), false);
    await openAccount('Account A');
    await m.run('document.body.click();document.querySelector("#avatar-btn").onclick = null');
    await click('#still-youtube-my-channel');
    await click('#still-youtube-account-menu button');
    await wait(3400);
    assert.match(await m.run('return document.querySelector("#still-youtube-account-menu [role=status]").textContent'), /could not open/);
    const escape = async () => {
      await m.send('WebDriver:PerformActions', { actions: [{ type: 'key', id: 'kbd', actions: [
        { type: 'keyDown', value: '\uE00C' }, { type: 'keyUp', value: '\uE00C' }
      ] }] });
      await wait(100);
    };
    await escape();
    assert.equal(await m.run('return document.activeElement.id'), 'still-youtube-my-channel');
    await m.run('document.querySelector("#avatar-btn").remove();window.ytcfg.get=()=>false;');
    await click('#still-youtube-my-channel');
    assert.equal(await photoWidth(), 0);
    assert.equal(await m.run('return document.querySelector("#still-youtube-account-menu a").pathname'), '/signin');
    await escape();

    const updateSources = async names => m.run(`
      window.__stillYouTubeHome.update({enabled:arguments[0].map((name,i)=>({name,id:"UC"+String(i).padStart(22,"0")})),homeFeed:{loading:false,videos:[]}});
    `, [names]);
    await updateSources(['Alpha', 'Beta']);
    const openShelf = async side => {
      await click('.still-edge-' + side + ' .still-shelf-trigger');
      await wait(300);
      assert.equal(await m.run('return document.querySelector(".still-shelf:popover-open")?.id'), 'still-shelf-' + side);
    };
    await openShelf('right');
    assert.equal(await m.run('return document.activeElement.className'), 'still-source-search');
    await m.run('const input=document.activeElement;input.value="bet";input.dispatchEvent(new Event("input"));');
    await updateSources(['Alpha','Beta','Beta Two']);
    assert.deepEqual(await m.run('return [...document.querySelectorAll(".still-source:not([hidden])")].map(a=>a.title)'), ['Beta','Beta Two']);
    assert.equal(await m.run('return document.activeElement.value'), 'bet');
    await escape();
    assert.equal(await m.run('return !!document.querySelector(".still-shelf:popover-open")'), false);
    await openShelf('left');
    assert.equal(await m.run('const grip=document.querySelector("#still-shelf-left .still-shelf-grip");grip.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight"}));return grip.parentElement.offsetWidth'), 336);
    await click('.still-home-color-toggle');
    assert.equal(await m.run('return document.querySelector(".still-home-color-toggle").ariaPressed'), 'true');
    await click('.still-shelf-link[data-feed=subscriptions]');
    await wait(400);
    assert.equal(await m.run('return document.querySelector(".still-feed-mode .selected").dataset.mode'), 'subscriptions');
    await openShelf('right');
    assert.equal(await m.run('return document.querySelector(".still-source")?.title'), 'Subscribed channel');
    await escape();
    await click('.still-feed-mode [data-mode=normal]');
    const searchState = value => m.run(`
      const input=document.querySelector('.still-home-search input');
      input.value=arguments[0];
      input.dispatchEvent(new Event('input'));
      return [input.form.querySelectorAll('.still-home-search-icon').length, input.form.querySelector('button').offsetWidth > 0];
    `, [value]);
    assert.deepEqual(await searchState(''), [1, false]);
    assert.deepEqual(await searchState('   '), [1, false]);
    assert.deepEqual(await searchState('fixture'), [1, true]);
    await click('.still-home-search button');
    await wait(500);
    // Search is Still's own page in every feed mode, Normal included.
    assert.equal(await m.run('return document.documentElement.dataset.stillYoutubeSurface'), 'custom');
    assert.equal(await m.run('return location.pathname'), '/results');
    assert.equal(await m.run('return !!document.querySelector("#still-youtube-search") && !document.querySelector("#still-youtube-native-mode")'), true);
    await m.run('localStorage.removeItem("still-youtube-feed-mode");localStorage.removeItem("still-youtube-muted-colors")');
    await navigate('/');
    await click('#still-youtube-my-channel');
    await click('#still-youtube-account-menu a');
    await wait(300);
    assert.equal(await m.run('return location.pathname'), '/channel/' + first);
    await click('#still-youtube-my-channel');
    await click('#still-youtube-account-menu a[href*="#still-create-post"]');
    await wait(750);
    assert.equal(await m.run('return document.activeElement.id'), 'contenteditable-root');
    assert.equal(await m.run('return window.published'), false);
    console.log('PASS: account image loading, broken image recovery, photo switch, single search icon and submit, direct account links, sign-in, keyboard dismissal, panel refresh and filtering, subscriptions, Normal search');
    if (process.argv.includes('--live')) {
      await m.send('WebDriver:Navigate', { url: 'https://www.youtube.com/@YouTube/videos' });
      await wait(2500);
      const consent = await m.run('return location.hostname === "consent.youtube.com"');
      if (consent) {
        const rejected = await m.run('const button=[...document.querySelectorAll("button")].find(b=>/Reject all|Alle ablehnen/i.test(b.textContent));if(button)button.click();return !!button');
        assert.equal(rejected, true, 'YouTube consent: Reject all button missing');
        await wait(3500);
      }
      // Inject the same shipping page scripts into this separate agent browser.
      await m.run(early); await m.run(source); await wait(500);
      const live = await m.run('return {url:location.href,title:document.title,channel:!!document.querySelector("#still-youtube-channel"),tabs:[...document.querySelectorAll(".still-channel-tabs a")].map(a=>({text:a.textContent,href:a.href}))}');
      console.log('Live anonymous channel:', JSON.stringify(live));
      assert.equal(live.channel, true);
      const publicPhoto = await m.run('return document.querySelector(".still-channel-hero-avatar img")?.src');
      assert.ok(publicPhoto, 'Public channel photo missing');
      const posts = live.tabs.find(tab => /\/(?:posts|community)$/.test(tab.href));
      assert.ok(posts, 'Live Posts endpoint was not discovered');
      await m.send('WebDriver:Navigate', { url: posts.href });
      await m.run(early); await m.run(source); await wait(500);
      assert.equal(await m.run('return document.documentElement.dataset.stillYoutubeSurface'), 'native');
      assert.equal(await m.run('return !!document.querySelector("#still-youtube-channel")'), false);
      console.log('PASS: live YouTube Posts route remains native');

      // Exercise a real CDN URL in the local account control without signing in.
      await navigate('/');
      await m.run('document.querySelector("#avatar-btn img").src = arguments[0]', [publicPhoto]);
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && !await m.run('return document.querySelector("#still-youtube-my-channel img")?.src.startsWith("https://")')) await wait(100);
      assert.equal(await m.run('return document.querySelector("#still-youtube-my-channel img")?.src.startsWith("https://")'), true);
      assert.ok(await photoWidth() >= 40);
      console.log('PASS: public YouTube photo displayed in the local account control');
    }
    console.log('PASS: account menu on watch and channel, reopen, switcher, SPA navigation with cached menu, owner Studio, visitor subscribe, localized Posts link, Create post focus and typed draft, native Posts/Community, channel search, keyboard reveal, target size, account loading error');
  } finally {
    if (m) { try { await m.send('Marionette:Quit', { flags: ['eForceQuit'] }); } catch {} m.close(); }
    if (child && child.exitCode === null) child.kill();
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
