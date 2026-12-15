'use strict';
const byId = id => document.getElementById(id);
const fields = ['hours', 'minutes', 'seconds'].map(byId);
const modes = ['timer', 'watch-mode'].map(byId);
const toggle = byId('toggle');
const reset = byId('reset');
const statusLine = byId('status');
const words = german
  ? ['Timer', 'Stoppuhr', 'Start', 'Pause', 'Weiter', 'Zurücksetzen', 'Zeit ist um', 'Stunden', 'Minuten', 'Sekunden']
  : ['Timer', 'Stopwatch', 'Start', 'Pause', 'Resume', 'Reset', 'Time’s up', 'Hours', 'Minutes', 'Seconds'];
const clocks = [{ value: 300000, initial: 300000 }, { value: 0, initial: 0 }];
let mode = location.hash === '#stopwatch' ? 1 : 0;
let job, frame, audio;
const pad = n => String(n).padStart(2, '0');
const parts = seconds => [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(pad);
// Always measure against the start time, including after a throttled tab wakes.
function elapsed(i, now) {
  const c = clocks[i];
  const delta = c.started == null ? 0 : Math.max(0, now - c.started);
  return Math.max(0, c.value + (i ? delta : -delta));
}
function chime() {
  if (!audio) return;
  for (const [delay, hz] of [[0, 660], [.24, 880]]) {
    const tone = audio.createOscillator(), gain = audio.createGain();
    const t = audio.currentTime + delay;
    tone.frequency.value = hz;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(.14, t + .015);
    gain.gain.exponentialRampToValueAtTime(.0001, t + 1);
    tone.connect(gain).connect(audio.destination);
    tone.start(t);
    tone.stop(t + 1);
  }
}
// Keep the clock in the tab at second precision. Only the visible
// stopwatch needs animation frames for its hundredths.
function paintStopwatch() {
  const ms = elapsed(1, Date.now());
  const digits = parts(Math.floor(ms / 1000));
  const long = ms >= 3600000;
  byId('elapsed').classList.toggle('long', long);
  const whole = digits.slice(long ? 0 : 1).join(':');
  if (byId('whole').textContent !== whole) byId('whole').textContent = whole;
  byId('fraction').textContent = (german ? ',' : '.') + pad(Math.floor(ms / 10) % 100);
  if (!document.hidden && clocks[1].started != null) frame = requestAnimationFrame(paintStopwatch);
}
function draw() {
  cancelAnimationFrame(frame);
  if (mode) paintStopwatch();
  clearTimeout(job);
  const now = Date.now();
  const timer = clocks[0];
  if (timer.started != null && !elapsed(0, now)) {
    timer.started = null;
    timer.value = 0;
    timer.done = true;
    chime();
  }
  const clock = clocks[mode];
  const running = clock.started != null;
  const seconds = (mode ? Math.floor : Math.ceil)(elapsed(mode, now) / 1000);
  const digits = parts(seconds);
  fields.forEach((field, i) => {
    field.readOnly = !!mode || !!running;
    field.tabIndex = field.readOnly ? -1 : 0;
    if (field.readOnly || field !== document.activeElement) field.value = digits[i];
  });
  const label = timer.done ? words[6] : '';
  if (statusLine.textContent !== label) statusLine.textContent = label;
  document.title = label || (clock.active ? digits.join(':') + ' · ' : '') + words[mode];
  toggle.textContent = running ? words[3] : clock.active && !clock.done ? words[4] : words[2];
  toggle.disabled = !mode && !clock.value && !clock.done;
  if (clocks.some(c => c.started != null)) {
    const next = clocks.map((c, i) => {
      if (c.started == null) return Infinity;
      const ms = elapsed(i, now);
      return i ? 1000 - ms % 1000 : ms % 1000 || 1000;
    });
    job = setTimeout(draw, Math.min(...next));
  }
}
function selectMode(i) {
  mode = i;
  byId('duration').hidden = !!mode;
  byId('elapsed').hidden = !mode;
  modes.forEach((button, j) => button.setAttribute('aria-pressed', String(i === j)));
  draw();
}
modes.forEach((button, i) => {
  button.textContent = words[i];
  button.onclick = () => {
    history.replaceState(null, '', location.pathname + location.search + (i ? '#stopwatch' : ''));
    selectMode(i);
  };
});
reset.textContent = words[5];
reset.onclick = () => {
  const c = clocks[mode];
  clocks[mode] = { value: c.initial, initial: c.initial };
  draw();
};
toggle.onclick = () => {
  const c = clocks[mode];
  const now = Date.now();
  if (!mode && c.started != null && !elapsed(0, now)) { draw(); return; }
  if (c.started != null) {
    c.value = elapsed(mode, now);
    c.started = null;
  } else {
    if (c.done) { c.value = c.initial; c.done = false; }
    if (!mode) {
      try { audio ||= new AudioContext(); audio.resume().catch(() => {}); } catch {}
    }
    c.active = true;
    c.started = now;
  }
  draw();
};
fields.forEach((field, i) => {
  field.setAttribute('aria-label', words[i + 7]);
  field.onfocus = field.onclick = () => { if (!field.readOnly) field.select(); };
  field.oninput = () => {
    field.value = field.value.replace(/\D/g, '').slice(0, 2);
    const seconds = fields.reduce((sum, f, j) => sum * 60 + Math.min(j ? 59 : 99, Number(f.value)), 0);
    clocks[0] = { value: seconds * 1000, initial: seconds * 1000 };
    draw();
    if (field.value.length === 2 && fields[i + 1]) fields[i + 1].focus();
  };
  field.onblur = () => { field.value = pad(Math.min(i ? 59 : 99, Number(field.value))); };
});
document.addEventListener('keydown', event => {
  if (event.repeat || event.ctrlKey || event.altKey || event.metaKey || event.target.closest('button')) return;
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    document.activeElement.blur();
    toggle.click();
  }
});
document.addEventListener('visibilitychange', draw);
window.addEventListener('hashchange', () => selectMode(location.hash === '#stopwatch' ? 1 : 0));
selectMode(mode);
