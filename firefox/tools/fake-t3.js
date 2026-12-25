#!/usr/bin/env node
// A stand-in for T3 Code's command line, for check-chat.js. A thread works
// until the file "done" lies in STILL_FAKE_T3, and nothing answers while
// "gone" does. Every call is written down in "calls".
const fs = require('node:fs');
const path = require('node:path');

const dir = process.env.STILL_FAKE_T3;
const args = process.argv.slice(2);
const here = (name) => fs.existsSync(path.join(dir, name));
fs.appendFileSync(path.join(dir, 'calls'), `${args.slice(0, 3).join(' ')}\n`);
if (here('gone')) { console.log('Could not reach T3 Code.'); process.exit(1); }
if (args[1] === 'start') {
  const count = fs.readFileSync(path.join(dir, 'calls'), 'utf8').split('\n').filter((line) => line.startsWith('thread start')).length;
  console.log(JSON.stringify({ threadId: `thread-${count}` }));
} else if (args[1] === 'show') {
  const done = here('done');
  console.log(JSON.stringify({ thread: { status: done ? 'completed' : 'running', latestRunId: `${args[2]}-run` },
    messages: done ? [{ role: 'assistant', runId: `${args[2]}-run`, text: `Answer from ${args[2]}` }] : [] }));
} else {
  console.log('{}');
}
