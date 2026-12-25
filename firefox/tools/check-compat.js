// What demanding sites need, in Still as it comes: a fresh profile in the
// outer sandbox on a KWin of its own, on this computer's real graphics card.
// WebAssembly, WebGL 2 and WebGPU (it must draw and compute right), the usual
// video and sound formats, and protected video. Needs the network, once, for
// the protected video module.
const assert = require('node:assert/strict');
const http = require('node:http');
const { desktop } = require('./desktop');

const PROBE = `const done = arguments[arguments.length - 1]; (async () => {
  const out = { WebAssembly: typeof WebAssembly === 'object' };
  const gl = document.createElement('canvas').getContext('webgl2');
  const info = gl?.getExtension('WEBGL_debug_renderer_info');
  out.WebGL2 = Boolean(gl) && !/llvmpipe|softpipe/i.test(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  for (const name of ['OffscreenCanvas', 'VideoDecoder', 'VideoEncoder', 'AudioWorkletNode', 'RTCPeerConnection', 'WebTransport', 'IntersectionObserver']) out[name] = typeof window[name] === 'function';
  for (const name of ['getGamepads', 'requestMIDIAccess', 'wakeLock', 'locks', 'serviceWorker']) out[name] = name in navigator;
  const video = document.createElement('video');
  for (const type of ['video/mp4;codecs="avc1.640028"', 'video/webm;codecs="vp9"', 'video/mp4;codecs="av01.0.05M.08"', 'audio/mp4;codecs="mp4a.40.2"', 'audio/ogg;codecs="opus"']) out[type] = video.canPlayType(type) === 'probably';
  const adapter = await navigator.gpu?.requestAdapter();
  out.WebGPU = Boolean(adapter) && !adapter.info.isFallbackAdapter;
  if (adapter) {
    const device = await adapter.requestDevice(), errors = [];
    device.addEventListener('uncapturederror', (event) => errors.push(event.error.message));
    const size = 4096, store = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const read = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const module = device.createShaderModule({ code: '@group(0) @binding(0) var<storage, read_write> b: array<u32>; @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) i: vec3u) { b[i.x] = i.x * i.x + 7u; }' });
    const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: store } }] });
    let encoder = device.createCommandEncoder(), pass = encoder.beginComputePass();
    pass.setPipeline(pipeline); pass.setBindGroup(0, group); pass.dispatchWorkgroups(16); pass.end();
    encoder.copyBufferToBuffer(store, 0, read, 0, size);
    device.queue.submit([encoder.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    out['WebGPU computes'] = new Uint32Array(read.getMappedRange()).every((value, i) => value === i * i + 7);
    const canvas = document.createElement('canvas');
    document.body.append(canvas);
    const context = canvas.getContext('webgpu');
    context.configure({ device, format: navigator.gpu.getPreferredCanvasFormat() });
    encoder = device.createCommandEncoder();
    encoder.beginRenderPass({ colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 1, b: 0, a: 1 } }] }).end();
    device.queue.submit([encoder.finish()]);
    const plain = new OffscreenCanvas(4, 4).getContext('2d');
    plain.drawImage(canvas, 0, 0);
    out['WebGPU draws'] = [...plain.getImageData(1, 1, 1, 1).data].join() === '0,255,0,255';
    await device.queue.onSubmittedWorkDone();
    out['WebGPU without errors'] = errors.length === 0;
  }
  return out;
})().then(done, (error) => done({ [String(error)]: false }));`;

async function main() {
  const desk = await desktop();
  // Before sandbox.js is read: it takes the runtime folder from here.
  Object.assign(process.env, desk.env);
  const { launch } = require('./session');
  const server = http.createServer((request, response) => { response.setHeader('content-type', 'text/html'); response.end('<!doctype html><title>Compat</title><body>'); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  let session;
  try {
    session = await launch({ sandbox: true });
    const m = session.marionette;
    // session.js gives every site the full engine; here Still is as it comes.
    await m.chrome();
    await m.run('Services.prefs.clearUserPref("still.security.jit"); return true;');
    await m.content();
    await m.send('WebDriver:Navigate', { url: `http://127.0.0.1:${server.address().port}/` });
    const found = await m.runAsync(PROBE);
    const missing = Object.keys(found).filter((name) => !found[name]);
    assert.deepEqual(missing, [], `missing: ${missing.join(', ')}`);
    console.log(`works: ${Object.keys(found).join(', ')}`);

    await m.chrome();
    const module = await m.runAsync(`const done = arguments[arguments.length - 1]; (async () => {
      const { GMPInstallManager } = ChromeUtils.importESModule("resource://gre/modules/GMPInstallManager.sys.mjs");
      await new GMPInstallManager().simpleCheckAndInstall();
      return Services.prefs.getStringPref("media.gmp-widevinecdm.version", "");
    })().then(done, (error) => done("failed: " + error));`);
    assert.match(module, /^\d/, `the protected video module: ${module || 'not installed'}`);
    await m.content();
    const keys = await m.runAsync(`const done = arguments[arguments.length - 1];
      navigator.requestMediaKeySystemAccess('com.widevine.alpha', [{ initDataTypes: ['cenc'], videoCapabilities: [{ contentType: 'video/mp4;codecs="avc1.42E01E"' }] }])
        .then((access) => access.createMediaKeys()).then(() => done('ok'), (error) => done(String(error)));`);
    assert.equal(keys, 'ok', 'protected video');
    console.log(`works: protected video (Widevine ${module})`);
    console.log('PASS: what demanding sites need');
  } finally {
    await session?.stop();
    server.close();
    await desk.stop();
  }
}
main().then(() => process.exit(process.exitCode || 0), (error) => { console.error(error); process.exit(1); });
