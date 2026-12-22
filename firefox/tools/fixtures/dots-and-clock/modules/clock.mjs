// The time and the day, in the look the person chose. It is told nothing and
// asks for nothing: the computer's clock is all it needs.
still.mount((root) => {
  const time = document.createElement('time'), day = document.createElement('p');
  root.className = 'clock';
  root.append(time, day);
  const draw = () => {
    const now = new Date();
    time.textContent = now.toLocaleTimeString(still.lang, { hour: 'numeric', minute: '2-digit' });
    day.textContent = now.toLocaleDateString(still.lang, { weekday: 'long', day: 'numeric', month: 'long' });
    setTimeout(draw, 60000 - now.getTime() % 60000 + 20);
  };
  draw();
});
