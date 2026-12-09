// Page fullscreen (a video's fullscreen button) stays on instead of
// jumping straight back, in an isolated profile.
const assert = require('node:assert/strict');
const { launch } = require('./session');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const inner = `<body style=margin:0><div id=v style="width:400px;height:300px;background:black"></div><button id=b onclick="parent.postMessage('click','*');document.getElementById('v').requestFullscreen().catch(e=>parent.postMessage('err '+e,'*'))">full</button></body>`;
const page = `data:text/html,<title>FS</title><body><iframe allowfullscreen width=600 height=400 srcdoc="${inner.replace(/"/g, '&quot;')}"></iframe><script>window.log=[];addEventListener('message',e=>log.push(e.data));document.addEventListener('fullscreenchange',()=>log.push('change '+!!document.fullscreenElement+' '+Math.round(performance.now())));document.addEventListener('fullscreenerror',()=>log.push('error'))</script></body>`;

async function main() {
  const headless = !process.argv.includes('--visible');
  const session = await launch({ headless, args: ['--width', '1400', '--height', '900'] });
  const m = session.marionette;
  try {
    await m.chrome();
    await wait(1500);
    await m.run(`window.__fsLog = []; Services.console.registerListener({ observe: (msg) => { if (/full ?screen/i.test(msg.message || "")) window.__fsLog.push(msg.message); } });
      for (const t of ["fullscreen", "MozDOMFullscreen:Entered", "MozDOMFullscreen:Exited", "sizemodechange"]) window.addEventListener(t, () => window.__fsLog.push(t + " fs=" + window.fullScreen));
      gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });`, [page]);
    await wait(2000);
    await m.content();
    const frame = (await m.send('WebDriver:FindElement', { using: 'css selector', value: 'iframe' })).value;
    await m.send('WebDriver:SwitchToFrame', { element: Object.values(frame)[0] });
    const button = (await m.send('WebDriver:FindElement', { using: 'css selector', value: '#b' })).value;
    await m.send('WebDriver:ElementClick', { id: Object.values(button)[0] });
    await wait(3000);
    await m.send('WebDriver:SwitchToParentFrame');
    const pageLog = await m.run('return window.log;');
    await m.chrome();
    const chromeLog = await m.run('return { log: window.__fsLog, fs: window.fullScreen, dom: document.documentElement.hasAttribute("inDOMFullscreen") };');
    console.log(JSON.stringify({ pageLog, chromeLog }, null, 1));
    assert.ok(chromeLog.dom, 'the page is still fullscreen 3 s later');
    console.log('fullscreen ok');
  } finally {
    await session.stop();
  }
}
main().catch((error) => { console.error(error); process.exit(1); });
