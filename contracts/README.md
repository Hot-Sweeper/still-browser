# What packs can change in Still

These files say what a Still pack (still-ecosystem `plans/PACK-FORMAT.md`) may change in the browser. Both forms read the same ids: `desktop` is the Linux app, `phone` is Still for Android.

- `settings.json`: settings about look and feel a pack may give a new default. A value you set yourself always wins.
- `images.json`: the logo, the icons, the picture behind the new tab page, and the six sounds.
- `layouts.json`: Still and Base, and how each can be arranged.
- `gestures.json`: what a click, the wheel or a key does on Still's own parts.
- `slots.json`: the places a pack's own code may draw, on the desktop: a section on the new tab page and a strip in the bar. What each one tells the code is in its `sees` line. Both have `adds`: Still has nothing of its own there, so the question says a module adds the place, not that it replaces one. How the code is sealed: `firefox/SECURITY.md`, Modules.

Desktop builds `firefox/chrome/content/still-contract.js` from them: `node firefox/tools/build-contract.js` (`--check` fails when it is stale). `node firefox/tools/check-contract.js` checks that everything listed here is really read by the code.

Never here: the address of the page, its connection button, permission questions, sign-in and passkey windows, downloads, protection, content filters, agents, updates and Home.
