// Two disposable Still profiles. The only simulated link is Tailscale Serve.
const assert = require('node:assert/strict');
const { launch } = require('./session');
const prefs = { 'still.sync.testLogin': 'owner@example.test', 'still.sync.noServe': true };
async function start(name) {
  const session = await launch({ headless: true, prefs: { ...prefs, 'still.sync.name': name } });
  const m = session.marionette;
  await m.chrome();
  async function run(script, ...args) {
    const result = await m.runAsync(`const done=arguments[arguments.length-1];
      const {StillSync:s}=ChromeUtils.importESModule("resource://still/StillSync.sys.mjs");
      const {PlacesUtils:P}=ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
      (async()=>{await s.start(); ${script}})().then(value=>done({value}), e=>done({error:String(e),stack:e.stack}));`,args);
    if (result.error) throw new Error(result.error+' '+result.stack);
    return result.value;
  }
  return {run, stop:session.stop, m};
}
async function main() {
  const desk = await start('Desk');
  let laptop;
  try {
    laptop = await start('Laptop');
    await laptop.run('StillChrome.showSettings();');
    await new Promise(resolve => setTimeout(resolve, 600));
    await laptop.run(`const r=document.querySelector(".phone-rows");
      [...r.querySelectorAll("button")].find(b=>b.textContent.includes("Connect to Home")).click();
      r.scrollIntoView({block:"center",behavior:"instant"});`);
    await new Promise(resolve => setTimeout(resolve, 650));
    if (process.argv[2]) {
      const row = await laptop.m.send('WebDriver:FindElement', {using:'css selector',value:'.phone-rows'});
      const shot = await laptop.m.send('WebDriver:TakeScreenshot', {id:Object.values(row.value)[0],full:false,hash:false});
      require('node:fs').writeFileSync(process.argv[2]+'/sync.png',Buffer.from(shot.value || shot,'base64'));
    }
    await laptop.run('StillChrome.hideSettings?.()');
    const [port,code] = await desk.run(`const p=await s.beginPairing();return [s.port,p.short]`);
    await laptop.run(`
      s.tailnetInfo={at:Date.now(),host:"laptop.test.ts.net",peers:["desk.test.ts.net"]};
      const port=arguments[0];
      s.homeRequest = (url,options) => {
        options.headers["Tailscale-User-Login"]="owner@example.test";
        return window.fetch("http://127.0.0.1:"+port+new URL(url).pathname,options);
      };`, port);
    await assert.rejects(laptop.run('await s.joinHome("wrong.test.ts.net",arguments[0])',code),/tailnet/);
    const seed=`const name=arguments[0], origin="https://"+name+".example";
      const info=Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(Ci.nsILoginInfo);
      info.init(origin,origin,null,name,"test-only","user","pass");
      await Services.logins.addLoginAsync(info);
      await P.bookmarks.insert({parentGuid:P.bookmarks.toolbarGuid,url:origin+"/book",title:name});
      await P.history.insert({url:origin+"/read",title:name,visits:[{date:new Date()}]});`;
    await desk.run('await P.history.clear()');
    await laptop.run('await P.history.clear()');
    await desk.run(seed,'desk');
    await laptop.run(seed,'laptop');
    const same = seed.split('await P.bookmarks')[0];
    await desk.run(same,'shared');
    await laptop.run(same,'shared');
    const result=await laptop.run('await s.joinHome("desk.test.ts.net",arguments[0]);return (await s.status()).home',code);
    console.log('first sync',result);
    assert.ok(result.lastSeen && !result.problem);
    await laptop.run('await s.syncHome()');
    for (const profile of [desk,laptop]) {
      const counts=await profile.run(`const db=await P.promiseDBConnection();
        const visits=await db.execute("SELECT COUNT(*) AS n FROM moz_historyvisits v JOIN moz_places p ON p.id=v.place_id WHERE p.url LIKE :pattern",{pattern:'https://%.example/read'});
        const logins=await Services.logins.getAllLogins();
        const marks=await db.execute("SELECT COUNT(*) AS n FROM moz_bookmarks b JOIN moz_places p ON p.id=b.fk WHERE p.url LIKE :pattern",{pattern:'https://%.example/book'});
        return [visits[0].getResultByName("n"),logins.filter(l=>l.password==="test-only").length,marks[0].getResultByName("n")];`);
      assert.deepEqual(counts,[2,3,2]);
    }
    await desk.run('await P.history.insert({url:"https://late.example/read",visits:[{date:new Date(Date.now()-86400000)}]})');
    await laptop.run('await s.syncHome()');
    assert.ok(await laptop.run('return !!(await P.history.fetch("https://late.example/read"))'));
    await laptop.run('await P.history.clear()');
    await laptop.run('await s.syncHome()');
    assert.ok(await desk.run('return !!(await P.history.fetch("https://desk.example/read"))'),'clearing history stays on the laptop');
    await desk.run('await s.revoke((await s.status()).devices[0].id)');
    await laptop.run('await s.syncHome()');
    assert.ok(await laptop.run('return !!(await s.status()).home.problem'));
    await laptop.run('await s.leaveHome()');
    assert.equal(await laptop.run('return (await s.status()).home'),null);
    console.log('PASS desktop pairing, two-way bookmarks, logins, visits, no repeated visits, revocation and disconnect');
  } finally { await laptop?.stop(); await desk.stop(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
