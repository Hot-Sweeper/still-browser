const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { launch } = require('./session');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function main() {
  const out = process.argv[2] || require('node:os').tmpdir() + '/still-media-prompt';
  fs.mkdirSync(out, { recursive: true });
  const server = http.createServer((req,res) => {
    res.setHeader('Content-Type','text/html');
    res.end('<body style="background:#777"><script>navigator.mediaDevices.getUserMedia({audio:true}).then(s=>{s.getTracks().forEach(t=>t.stop());document.title="allowed"},e=>document.title=e.name)</script>');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let session;
  try {
    session = await launch({ headless:true, prefs:{'media.navigator.streams.fake':true,'media.navigator.permission.fake':true,'media.navigator.permission.disabled':false,'still.theme':'oled'} });
    const m = session.marionette;
    await m.chrome();
    await wait(2500);
    await m.run('gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0],{triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()})',['http://127.0.0.1:'+server.address().port]);
    await wait(2500);
    const get = `const panel = document.getElementById("notification-popup"), n=document.getElementById("webRTC-shareDevices-notification");`;
    assert.equal(await m.run(get+'return panel.state'), 'open');
    for (const theme of ['oled','light','dark']) {
      await m.run('StillChrome.applyTheme(arguments[0])',[theme]);
      await wait(600);
      const sizes = await m.run(get+`return [n.button,n.secondaryButton,n.checkbox,
        n.querySelector('#webRTC-selectMicrophone .webRTC-selectDevice-selector-container')]
        .map(e=>[e.clientWidth,e.clientHeight])`);
      assert.deepEqual(sizes[0],sizes[1],theme + ' equal actions');
      assert.ok(sizes[0][1] >= 40 && sizes[2][1] >= 24 && sizes[3][1] >= 42,theme);
      assert.equal(await m.run(get+'return n.checkbox.checked'),false,'no remembered choice by default');
      // Marionette omits native popup windows. Capture the Firefox controls
      // in the document with the same panel tokens, then restore them.
      const shot=await m.runAsync(get+`
        const done=arguments[arguments.length-1];
        const host=document.createXULElement("vbox");
        host.id="notification-popup";
        host.style.cssText="position:fixed;top:40px;left:40px;z-index:2147483647;background:var(--panel-background-color);border:1px solid var(--panel-border-color);border-radius:var(--panel-border-radius);box-shadow:var(--panel-box-shadow)";
        const sibling=n.nextSibling;
        document.documentElement.append(host);
        host.append(n);
        const menu=n.querySelector("#webRTC-selectMicrophone-menulist");
        const label=n.querySelector("#webRTC-selectMicrophone-single-device-label");
        const wasHidden=menu.hidden;
        const oldLabel=menu.selectedItem?.getAttribute("label");
        if(wasHidden){
          label.hidden=true;
          menu.hidden=false;
          // Exercise the selector layout even with just one fake device.
          menu.selectedItem?.setAttribute("label","USB Live camera Analog Stereo");
        }
        setTimeout(()=>{
          const canvas=document.createElementNS("http://www.w3.org/1999/xhtml","canvas");
          canvas.width=(host.clientWidth+64)*2;
          canvas.height=(host.clientHeight+64)*2;
          const ctx=canvas.getContext("2d");
          ctx.scale(2,2);
          ctx.drawWindow(window,9,9,canvas.width/2,canvas.height/2,"#777");
          if (oldLabel) menu.selectedItem.setAttribute("label",oldLabel);
          menu.hidden=wasHidden;
          label.hidden=!wasHidden;
          panel.insertBefore(n,sibling);
          host.remove();
          done(canvas.toDataURL().split(",")[1]);
        },350);`);
      fs.writeFileSync(out+'/'+theme+'.png', Buffer.from(shot,'base64'));
    }
    await m.run(get+'n.secondaryButton.click()');
    await wait(500);
    assert.equal(await m.run('return gBrowser.selectedBrowser.contentTitle'),'NotAllowedError');
    // A different local origin avoids Firefox's temporary block.
    await m.run('gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0],{triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()})',['http://localhost:'+server.address().port]);
    await wait(2600);
    assert.equal(await m.run(get+'return panel.state'), 'open');
    await m.run(get+'n.button.click()');
    await wait(1500);
    assert.equal(await m.run('return gBrowser.selectedBrowser.contentTitle'),'allowed');
    console.log('PASS virtual microphone, Block, Allow and three themes');
  } finally { await session?.stop(); server.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
