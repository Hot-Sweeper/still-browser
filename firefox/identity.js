// Keep GTK/Wayland window identity and Firefox's remote-command namespace in
// agreement with still.desktop. Do not use -no-remote for normal launches:
// subsequent links must reach the existing Still, even while Firefox is open.
function browserArgs() {
  return process.platform === 'linux' ? ['--class', 'still', '--name', 'still'] : [];
}

// Video decodes inside Firefox's media decoder sandbox (RDD), on the CPU.
// Decoders are a common attack path, and on a desktop CPU this is smooth
// (4K60 AV1 or VP9 takes about half of one core). STILL_GPU_VIDEO=1 decodes
// on an NVIDIA GPU instead, through nvidia-vaapi-driver: its direct backend
// needs NVIDIA device nodes and calls that the sandbox blocks, so that mode
// turns the decoder's sandbox off (Still's outer sandbox still contains it).
// Variables already set in the environment win.
function nvidiaVideoEnv() {
  if (process.env.STILL_GPU_VIDEO !== '1') return {};
  const fs = require('node:fs');
  const drivers = ['/usr/lib/dri', '/usr/lib64/dri', '/usr/lib/x86_64-linux-gnu/dri']
    .map((dir) => `${dir}/nvidia_drv_video.so`);
  if (!drivers.some((file) => fs.existsSync(file))) return {};
  return { LIBVA_DRIVER_NAME: 'nvidia', NVD_BACKEND: 'direct', MOZ_DISABLE_RDD_SANDBOX: '1' };
}

function browserEnv() {
  return process.platform === 'linux'
    ? { ...nvidiaVideoEnv(), ...process.env, MOZ_APP_REMOTINGNAME: 'still', MOZ_APP_TITLE: 'Still' }
    : { ...process.env };
}

module.exports = { browserArgs, browserEnv };
