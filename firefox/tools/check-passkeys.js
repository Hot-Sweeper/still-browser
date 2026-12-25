// Still's own passkeys end to end, against a local relying party that checks
// them the way a server does (attestation, COSE key, origin, challenge,
// ES256 signatures), plus exclude lists, a wrong account password, abort,
// the security key fallback and a foreign rpId, and a damaged file: the copy
// before it is used, and when both are damaged nothing is overwritten.
// Disposable profile and keyring. --sandbox runs it inside Still's outer sandbox, as you use it.
const http=require('http'),crypto=require('crypto'),fs=require('fs'),path=require('path'),os=require('os'),assert=require('assert/strict');
const {launch}=require('./session');const {keyring}=require('./keyring');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const b64u=b=>Buffer.from(b).toString('base64url'); const unb=s=>Buffer.from(s,'base64url');
function cborDecode(buf){let i=0;const rd=()=>{const ib=buf[i++],mt=ib>>5,ai=ib&31;let v=ai;if(ai===24)v=buf[i++];else if(ai===25){v=buf.readUInt16BE(i);i+=2}else if(ai===26){v=buf.readUInt32BE(i);i+=4}
 if(mt===0)return v;if(mt===1)return -1-v;if(mt===2){const o=buf.subarray(i,i+v);i+=v;return o}if(mt===3){const o=buf.subarray(i,i+v).toString();i+=v;return o}
 if(mt===5){const m=new Map();for(let k=0;k<v;k++){const key=rd();m.set(key,rd())}return m}throw new Error('cbor '+mt)};const out=rd();return{out,rest:buf.subarray(i)}}
const PAGE=`<!doctype html><title>Passkey RP</title><body>RP<script>
const enc=new TextEncoder(); const out=(o)=>{document.documentElement.dataset.out=JSON.stringify(o)};
window.doCreate=async(uv,exclude,abortMs)=>{document.documentElement.dataset.out='';try{const ac=new AbortController(); if(abortMs) setTimeout(()=>ac.abort(),abortMs);
 const c=await navigator.credentials.create({signal:ac.signal,publicKey:{rp:{name:'RP'},user:{id:enc.encode('user-123'),name:'tim@example.com',displayName:'Tim'},challenge:enc.encode('create-challenge-xyz'),pubKeyCredParams:[{type:'public-key',alg:-7},{type:'public-key',alg:-257}],authenticatorSelection:{userVerification:uv,residentKey:'required'},excludeCredentials:(exclude||[]).map(id=>({type:'public-key',id:Uint8Array.from(atob(id.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0))})),extensions:{credProps:true}}});
 out({ok:true,pkc:c instanceof PublicKeyCredential,resp:c.response instanceof AuthenticatorAttestationResponse,json:c.toJSON(),rawIdLen:c.rawId.byteLength,spki:btoa(String.fromCharCode(...new Uint8Array(c.response.getPublicKey()))),alg:c.response.getPublicKeyAlgorithm(),tr:c.response.getTransports(),ext:c.getClientExtensionResults(),att:c.authenticatorAttachment,uvpa:await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(),cond:await PublicKeyCredential.isConditionalMediationAvailable()})}catch(e){out({ok:false,name:e.name,msg:e.message})}};
window.doGet=async(uv,allow,rpId)=>{document.documentElement.dataset.out='';try{const c=await navigator.credentials.get({publicKey:{challenge:enc.encode('get-challenge-abc'),rpId,userVerification:uv,allowCredentials:(allow||[]).map(id=>({type:'public-key',id:Uint8Array.from(atob(id.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0))}))}});
 out({ok:true,pkc:c instanceof PublicKeyCredential,resp:c.response instanceof AuthenticatorAssertionResponse,json:c.toJSON()})}catch(e){out({ok:false,name:e.name,msg:e.message})}};
</script>`;
(async()=>{
  const srv=http.createServer((q,s)=>{s.setHeader('Content-Type','text/html');s.end(PAGE)});
  await new Promise(r=>srv.listen(0,'127.0.0.1',r)); const origin=`http://localhost:${srv.address().port}`;
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'still-pk-'));
  const keys=await keyring();
  const s=await launch({profile,headless:true,sandbox:process.argv.includes('--sandbox')});const m=s.marionette;
  const page=async(js)=>{await m.content(); await m.run(`const sc=document.createElement('script'); sc.textContent=arguments[0]; document.body.append(sc); sc.remove();`,[js]); await m.chrome();};
  const result=async(ms=8000)=>{await m.content();for(let i=0;i<ms/100;i++){const o=await m.run('return document.documentElement.dataset.out');if(o){await m.chrome();return JSON.parse(o)}await wait(100)}await m.chrome();return null};
  const sheet=async()=>{for(let i=0;i<50;i++){const t=await m.run(`const s=document.getElementById('still-passkey-sheet'); return s&&s.classList.contains('visible')?s.textContent:null`);if(t)return t;await wait(100)}return null};
  const click=(sel)=>m.run(`document.querySelector('#still-passkey-sheet '+arguments[0]).click()`,[sel]);
  try{
    await m.chrome(); for(let i=0;i<100;i++){if(await m.run('return !!window.StillChrome?.state.restored && !!window.StillPasskeyUI'))break;await wait(150)}
    await m.run(`gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0],{triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()})`,[origin+'/']); await wait(1500);
    // 1. register
    await page(`doCreate('discouraged')`); let t=await sheet(); console.log('sheet:',t);
    let r;  await click('.passkey-button.primary'); r=await result(); if(!r?.ok) console.log('ERRS', await m.run(`return Services.console.getMessageArray().map(x=>x.message||x.errorMessage||String(x)).filter(x=>/asskey|Error/.test(x)).slice(-6).join(' || ')`)); assert.ok(r?.ok, 'create failed '+JSON.stringify(r));
    assert.ok(r.pkc&&r.resp,'instanceof'); assert.equal(r.alg,-7); assert.deepEqual(r.tr,['internal']); assert.equal(r.att,'platform'); assert.deepEqual(r.ext,{credProps:{rk:true}}); assert.equal(r.uvpa,true); assert.equal(r.cond,false);
    const cd=JSON.parse(unb(r.json.response.clientDataJSON)); assert.equal(cd.type,'webauthn.create'); assert.equal(cd.origin,origin); assert.equal(unb(cd.challenge).toString(),'create-challenge-xyz');
    const att=cborDecode(unb(r.json.response.attestationObject)).out; assert.equal(att.get('fmt'),'none');
    const ad=att.get('authData'); assert.ok(ad.subarray(0,32).equals(crypto.createHash('sha256').update('localhost').digest()),'rpIdHash');
    assert.equal(ad[32]&0x41,0x41,'UP+AT'); const idLen=ad.readUInt16BE(53); const credId=ad.subarray(55,55+idLen); assert.equal(b64u(credId),r.json.id); assert.equal(r.rawIdLen,idLen);
    const cose=cborDecode(ad.subarray(55+idLen)).out; const jwk=crypto.createPublicKey({key:Buffer.from(r.spki,'base64'),format:'der',type:'spki'}).export({format:'jwk'});
    assert.equal(b64u(cose.get(-2)),jwk.x); assert.equal(b64u(cose.get(-3)),jwk.y); assert.equal(cose.get(3),-7);
    console.log('PASS register: instanceof, clientData, attestation, rpIdHash, COSE key == SPKI');
    const pub=crypto.createPublicKey({key:Buffer.from(r.spki,'base64'),format:'der',type:'spki'}); const credIdB64=r.json.id;
    // stored encrypted
    const store=fs.readFileSync(path.join(profile,'still-passkeys.json'),'utf8'); assert.ok(!/"d"\s*:/.test(store) && !store.includes('"kty"'),'private key in plaintext'); console.log('PASS stored encrypted:', JSON.parse(store).passkeys.map(p=>p.userName));
    // 2. sign in with allowCredentials
    await page(`doGet('discouraged',[${JSON.stringify(credIdB64)}])`); t=await sheet(); console.log('sheet:',t); await click('.passkey-button.primary'); r=await result(); assert.ok(r?.ok,'get failed '+JSON.stringify(r)); assert.ok(r.pkc&&r.resp);
    const verify=(r,label)=>{const cdj=unb(r.json.response.clientDataJSON); const c=JSON.parse(cdj); assert.equal(c.type,'webauthn.get'); assert.equal(c.origin,origin); assert.equal(unb(c.challenge).toString(),'get-challenge-abc');
      const a=unb(r.json.response.authenticatorData); assert.ok(a.subarray(0,32).equals(crypto.createHash('sha256').update('localhost').digest()));
      const ok=crypto.verify('sha256',Buffer.concat([a,crypto.createHash('sha256').update(cdj).digest()]),pub,unb(r.json.response.signature)); assert.ok(ok,'signature'); assert.equal(unb(r.json.response.userHandle).toString(),'user-123'); console.log('PASS',label,': signature verifies, userHandle, origin, challenge');};
    verify(r,'sign-in (allowCredentials)');
    // 3. discoverable sign in
    await page(`doGet('discouraged',[])`); t=await sheet(); console.log('sheet:',t); await click('.passkey-button.primary'); r=await result(); assert.ok(r?.ok); verify(r,'sign-in (discoverable)');
    // 4. exclude existing
    await page(`doCreate('discouraged',[${JSON.stringify(credIdB64)}])`); t=await sheet(); console.log('sheet:',t); await click('.passkey-button.primary'); r=await result(); assert.equal(r.name,'InvalidStateError'); console.log('PASS exclude -> InvalidStateError');
    // 5. wrong password
    await page(`doGet('required',[])`); t=await sheet(); assert.ok(await m.run(`return !!document.querySelector('#still-passkey-sheet .passkey-password')`),'password field');
    await m.run(`const p=document.querySelector('#still-passkey-sheet .passkey-password'); p.value='definitely-wrong-pw'; p.dispatchEvent(new Event('input'));`); await click('.passkey-button.primary');
    let err=null; for(let i=0;i<60&&!err;i++){await wait(100); err=await m.run(`return document.querySelector('#still-passkey-sheet .passkey-error')?.textContent||null`);} console.log('wrong password ->',err); assert.ok(/Wrong password/.test(err||''));
    await click('.passkey-cancel'); r=await result(); assert.equal(r.name,'NotAllowedError'); console.log('PASS wrong password refused, cancel -> NotAllowedError');
    // 6. abort
    await page(`doCreate('discouraged',[],700)`); await sheet(); r=await result(); assert.equal(r.name,'AbortError'); await wait(300); assert.equal(await m.run(`return !!document.getElementById('still-passkey-sheet')`),false,'sheet stays after abort'); console.log('PASS abort closes the sheet');
    // 7. fallback to security key (Firefox's own flow)
    await page(`doGet('discouraged',['AAAAAAAAAAAAAAAAAAAAAA'])`); await wait(1500);
    const ids=await m.run(`return PopupNotifications._currentNotifications.map(n=>n.id)`); console.log('unknown key -> Firefox prompts:',ids, 'sheet:', await m.run(`return !!document.getElementById('still-passkey-sheet')`));
    // 8. rpId for another domain is refused
    await page(`doGet('discouraged',[],'example.com')`); r=await result(); console.log('foreign rpId ->', r?.name); assert.equal(r?.name,'SecurityError');
    // 9. a damaged file: a fresh reading of the module, as the next start of Still would do it
    const file=path.join(profile,'still-passkeys.json'); const saved=()=>JSON.parse(fs.readFileSync(file,'utf8')).passkeys.length;
    const fresh=(body)=>m.runAsync(`const done=arguments[arguments.length-1], bust=arguments[0]; (async()=>{const ns=ChromeUtils.importESModule('resource://still/StillPasskeys.sys.mjs?'+bust); const P=ns.StillPasskeys;
      const add=(name)=>P.create({rpId:'other.test',origin:'https://other.test',challenge:new Uint8Array(8),user:{id:new TextEncoder().encode(name),name,displayName:name},verified:false}); ${body}})().then(done,(e)=>done({error:String(e)}))`,[Math.random()]);
    const good=fs.readFileSync(file); fs.writeFileSync(file,good.subarray(0,40)); const copy=fs.readFileSync(file+'.bak');
    let f=await fresh(`const before=(await P.list()).length; await add('a'); return {before,after:(await P.list()).length}`);
    assert.deepEqual(f,{before:1,after:2},'the copy steps in'); assert.equal(saved(),2); assert.ok(fs.readFileSync(file+'.bak').equals(copy),'the good copy stays'); assert.equal(fs.readFileSync(file+'.damaged').length,40);
    await fresh(`await add('b')`); assert.equal(saved(),3); assert.equal(JSON.parse(fs.readFileSync(file+'.bak','utf8')).passkeys.length,2,'the copy is the version before');
    fs.rmSync(file); f=await fresh(`return (await P.list()).length`); assert.equal(f,2,'a missing file: the copy');
    fs.writeFileSync(file,'{"pass'); fs.writeFileSync(file+'.bak','');
    f=await fresh(`const say=[]; for(const go of [()=>P.list(),()=>add('c'),()=>P.remove('x')]) say.push(await go().then(()=>'went on',()=>'refused')); return say`);
    assert.deepEqual(f,['refused','refused','refused']); assert.equal(fs.readFileSync(file,'utf8'),'{"pass','nothing was overwritten');
    fs.rmSync(file); fs.rmSync(file+'.bak'); f=await fresh(`return (await P.list()).length`); assert.equal(f,0,'no file yet: no passkeys');
    console.log('PASS damaged and missing files');
    // 10. the sheet says so; the site is not told "none"
    await m.run(`const {StillPasskeys:P}=ChromeUtils.importESModule('resource://still/StillPasskeys.sys.mjs'); window.stillList=P.list; P.list=async()=>{throw new Error('unreadable')}`);
    await page(`doGet('discouraged',[])`); t=await sheet(); console.log('sheet:',t); assert.ok(t?.includes('Your passkeys could not be read. Nothing was changed.')&&!t.includes('undefined'),'the sheet says it'); await click('.passkey-cancel'); r=await result(); assert.equal(r.name,'NotAllowedError');
    await page(`doCreate('discouraged')`); t=await sheet(); assert.ok(t?.includes('could not be read')); await click('.passkey-cancel'); r=await result(); assert.equal(r.name,'NotAllowedError'); console.log('PASS unreadable passkeys are said');
    console.log('ALL PASS');
  }catch(e){console.error('FAIL',e.message);process.exitCode=1}finally{await s.stop();keys.stop();fs.rmSync(profile,{recursive:true,force:true});srv.close();}
})();
