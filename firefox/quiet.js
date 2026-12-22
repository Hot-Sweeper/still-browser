// `still quiet`: whether a pack's sounds stay silent now, because the computer
// is in Do Not Disturb or an app plays music or a film (the shared kit's
// still-quiet.mjs). Still cannot ask that itself: its sandbox does not reach
// other players. One line now and one at every change, "1" or "0", and nothing
// about what plays. It runs only while a pack's sounds are on.
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function main({ input = process.stdin, output = process.stdout, options } = {}) {
  const { watchQuiet } = await import(pathToFileURL(path.join(__dirname, 'chrome', 'content', 'ui', 'still-quiet.mjs')).href);
  output.on('error', () => {});
  const watch = watchQuiet((quiet) => output.write(quiet ? '1\n' : '0\n'), options);
  // The sounds are off, or Still has closed (the broker then sends SIGTERM).
  await new Promise((resolve) => { input.on('close', resolve); input.on('end', resolve); input.resume(); process.once('SIGTERM', resolve); });
  watch.stop();
}

module.exports = { main };
