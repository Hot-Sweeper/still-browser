# Still on Firefox Desktop

Still running on a real, signed Firefox instead of Electron. It does not
install Firefox, change Windows defaults, copy cookies, or replace the
existing Electron build.

Why: Google's OAuth policy rejects embedded user agents. Still needs a real
desktop browser foundation; changing Electron's user agent or view type is not
a supported fix.

## How it is built

Two layers on top of an unmodified Firefox desktop runtime. The daily Windows
deployment currently uses signed Firefox **159.0.1**; the extension's minimum
version is 156. Linux migration must use the Firefox implementation below,
with a matching or newer native Linux runtime and a copy of the existing
profile. The older `dist:linux` target packages the Electron implementation.

1. **Window layer** (`chrome/`). Firefox's enterprise autoconfig hook
   (`still-autoconfig.js` + `still.cfg`) loads `chrome/content/still-window.js`
   and `still-window.css` into every normal browser window. This replaces the
   Firefox toolbars with Still's chrome: the auto-hiding five-slot bar, window
   controls, utility button and panels, slot dock, new-slot edge, wall bumps,
   slot editor with history suggestions, and the five-slot limit dialog.
   Firefox tabs *are* the slots, so session restore, permissions prompts,
   downloads, zoom, find, and sign-in popups stay native Firefox.
2. **Page layer** (`extension/`). The WebExtension with Still's start page,
   local SearXNG search, YouTube scripts, and channel manager. The window layer
   loads it as a temporary add-on at each start (release Firefox only runs
   unsigned extensions that way); its storage and address are kept between
   starts. It never injects into `accounts.google.com`.

`install-runtime.js` copies the signed runtime from
`D:\Still Firefox Prototype\runtime\core` to `runtime\still` once and installs
both layers there. The original runtime folder is never modified.

### Slot switching

All slots sit side by side on one strip moved by a spring. Each input
(Ctrl+wheel, dock, Ctrl+1..5, Ctrl+Tab, slot clicks) retargets the spring from
its current position and speed, so a fast wheel spin glides through slots with
momentum instead of restarting an animation per notch. At the first or last
slot a notch pushes the strip and it rubber-bands back; quick repeated notches
stretch further (capped). Past the last slot, the strip leans toward a "+" and
one more notch opens a slot that slides in.

The spring is sampled ahead of time into keyframes that run on Firefox's
compositor at the display refresh rate. Firefox keeps the five most recent
tabs painted (`browser.tabs.remote.tabCacheSize = 5`), so the strip shows live
pages. Back/forward slides vertically with the same spring curve. Reduced
motion turns all slides off.

Ctrl+wheel over pages comes from Still's existing mouse helper
(`npm run build:mouse-helper`), which the window layer starts automatically when
it was built.

### Performance budget

Last measured by hand on Windows 11 (Firefox 156, a 144 Hz screen, three
animated WebGL shader pages). `npm run firefox:check-ui` judges what does not
depend on the machine: both pages slide on the compositor, turning round does
not jump, a fast spin has no jump and leaves nothing behind.

| Measure | Result |
| --- | --- |
| Input to slide start | 3 to 4 ms |
| Slide runs on the compositor (not blocked by a busy UI thread) | yes, both pages |
| Shader frame rate while its slot slides in | ~150 fps, same as at rest |
| Reversing mid-slide | continues from the on-screen position (1 px difference) |
| Frame interval during a Ctrl+wheel spin | 6.9 ms (144 Hz display) |
| Edge rubber band | stretches ~80 px, settles with ~1 px overshoot |
| Back/forward snapshot | ~8 to 40 ms on normal pages, capped at 90 ms |

Rules that keep it that way:

- No `backdrop-filter`: it cannot see page content in Firefox but still costs a
  render pass every frame.
- No page captures for decoration: surfaces are solid tints. A capture can
  never be live and costs a full repaint of the page (on a video tab, a copy of
  the video frame through the CPU).
- Nothing copies a video frame with a 2D canvas or `-moz-element`: in Firefox
  each copy of a hardware-decoded frame goes through the CPU (10 ms or more at
  1080p). The YouTube edge fill uses WebGL and uploads each newly presented video
  frame once, gated by the native presented-frame counter. It samples during
  the paint cycle without uploading a 24/30 fps frame again on every 144 Hz
  display refresh.
- Neighbouring slots and hovered slots are warmed so their first paint is ready
  before the switch.

### WebGL on NVIDIA (Linux)

Release Firefox hands WebGL frames to the compositor by reading each one back
through the CPU on NVIDIA's proprietary driver, because zero-copy DMA-BUF
WebGL is blocklisted there (bug 1924578, wrong content on driver 550). Nightly
allows it again from driver 580.76.05 (470.256.02 on the legacy branch, bug
1981326), and `still.cfg` applies the same rule through the default of
`gfx.blacklist.dmabuf-webgl`. `node firefox/tools/bench-webgl.js` measures it
on the LEMON three.js scene at 3840x2160 (hidden KWin desktop, RTX 3080,
driver 620.73, i9-13900K):

| | Readback (Firefox default) | DMA-BUF (Still) | Chromium 156, same machine |
| --- | --- | --- | --- |
| Uncapped fps | ~40 | 250 to 295 | 184 to 222 |
| Frame time p50 / p99 | 29 / 55 ms | 3.2 / 7 to 8 ms | 2.7 to 3.8 / 22 to 30 ms |
| At 60 Hz vsync | ~37 fps, frames of 33 and 50 ms | 60 fps, every frame 16.7 ms | |

The remaining cost is the page's own JavaScript (three.js, about 3 ms a
frame). Tried and left off: the native Wayland compositor
(`gfx.webrender.compositor.force-enabled`, slower: ~205 fps), the GPU process,
`webgl.gl_khr_no_error` and `__GL_THREADED_OPTIMIZATIONS` (no measurable
change). To undo, set `gfx.blacklist.dmabuf-webgl` to 4 in about:config.

### Raw mouse for games (Linux)

Firefox on Wayland gives a page that locks the pointer the desktop's
accelerated movement, times the screen's scale, cut to whole pixels: slow
movement partly disappears. The compositor sends the raw movement in the same
event, but Firefox does not read it and refuses
`requestPointerLock({ unadjustedMovement: true })` with `NotSupportedError`.

Still grants it. What a page sees:

- The promise resolves: `movementX/Y` are raw mouse counts, one for one, without
  acceleration or the screen's scale. Parts of a count wait for the next event.
- The promise rejects with `NotSupportedError`: raw movement is not to be had
  and the pointer is not locked. Ask again without the option for the usual lock.
- A page that does not ask, or passes `false`, gets Firefox's own movement.
- Asking again on the same element while it is locked switches between the two.

How: `raw-mouse/raw-mouse.c` is a small library the launcher compiles beside
Still's Firefox (a release brings it ready made) and preloads into the main
process only. It stands in for one listener, `zwp_relative_pointer_v1`, and
hands Firefox numbers that its own arithmetic (`(int)(dx * scale)`) turns into
the raw count. `StillMouse.sys.mjs` tells it when a page asked;
`StillMouseChild.sys.mjs` is the page's side. Without a compiler, with
`STILL_RAW_MOUSE=0`, or when the library is not in place, Still starts without
all of it. If Firefox grants the option by itself one day, its own answer is used.

`npm run firefox:check-raw-mouse` feeds known movements through a KWin of its
own at scales 1, 1.3 and 1.5. Run it after a new Firefox version: it also
notices when Firefox's arithmetic changed.

### Startup

The browser starts its own Still Search service (port 48230; reuses one that
is already running) and the mouse helper, and stops both on quit. Firefox's
pre-start placeholder window, onboarding, and default-browser prompt are off.
The first window plays the Still mark: the five bars slide in from alternating
sides, a slow wave runs through them while Firefox finishes, then the mark lifts
away, the start page settles in, and the slots drop in once. The bars are images
so the animation runs on the compositor even while startup keeps the main
thread busy. It never waits longer than about three seconds, and reduced motion
shows a plain fade. On a brand-new profile Firefox's graphics self-test window
flashes once; that check protects hardware video decoding and is left on.

The window and taskbar icon is set from `build/icon.ico` through the Windows
API, because Firefox no longer reads icon overrides.

### Still Search

The start page is also the search page. Searching keeps you there: results
from the bundled SearXNG arrive in Still's design with All, Images, Videos,
and News, a topic panel (for example Wikipedia), and an in-page image
preview. SearXNG's own pages never show: when Firefox is about to open one
(right-click "Search for...", a typed address, a SearXNG link), the window layer
opens the same query in Still Search instead.

SearXNG is pinned in `scripts/searxng-pin.json` (commit plus the SHA-256 of
its source archive). `npm run searxng:update` moves the pin to the newest
upstream commit, verifies and rebuilds it, and restores the previous pin if the
build fails. The runtime copies a new build in on the next start of Still.

### Surfaces

Firefox cannot apply `backdrop-filter` to page content (pages render in another
process), so the slot bar, panels and dock use solid tints instead of blur. The
current slot is lit (brighter fill, outline and title). Switching hands that
light from slot to slot on the page strip's spring, in step with the pages.
`node firefox/tools/capture-slots.js [theme] [scale]` captures close-ups of
the bar at rest, hovered, pressed, mid-drag and frozen moments of a switch.

### Saved logins

Return submits the page unless you used the arrow keys to select a
suggestion. Typing or pasting a password dismisses the picker immediately.
When no login matches the site, the picker stays closed on focus. Click
the field again or press Down to browse saved logins.

Sign-in fields open Still's own list (`still-logins.js`, page side
`StillLoginChild`/`StillLoginParent`) instead of Firefox's login dropdown.
It lists the logins for this site first, including other subdomains and
related sites (webgo.de and goserver.host share one account; add your own
groups in `about:config` under `still.logins.related`, for example
`example.com example-mail.net; a.de b.net`), scrolls with the wheel,
touchpad, scrollbar and arrow keys, filters as you type a username, and
searches every saved login ("Show all saved logins", or type in its search
box). A login of another site asks for one step more on purpose: Return on it
goes to the search box first, and only Return there fills it. Keys count only
when you pressed them; ones a page makes up do nothing. Picking one fills it
through Firefox's login manager; Still never reads passwords. Fields for a new
password keep Firefox's dropdown, which offers a generated password. `npm run
firefox:check-logins` tests it with made-up logins in a throwaway profile.

### Passkeys

Linux has no passkey store, so Firefox there only offers a USB security key.
Still keeps passkeys itself, as Chrome does (`StillPasskeys.sys.mjs`, page
side `StillPasskeyChild`/`StillPasskeyParent`, sheet `still-passkeys.js`).
"Create passkey" and "Sign in with a passkey" on a site open a short Still
sheet; sites that want to know it is you get your computer password, checked
by the system (`unix_chkpwd`). Keys are P-256, made with WebCrypto, encrypted
with Firefox's OS key store (the system keyring) and saved in the profile
(`still-passkeys.json`, the last good copy beside it as `.bak`); nothing
syncs. A damaged file is kept as `.damaged` and Still goes on from the copy.
When neither can be read, Still says so and changes nothing. The origin
comes from Firefox, never from the page, and a site may only use its own domain
or a parent domain.
"Security key" in the sheet, a key Still does not have, cross-origin frames
and autofill-style requests go to Firefox's own flow. Firefox's prompts open
centred at the top of the page in Still's look. `node
firefox/tools/check-passkeys.js` checks registration and sign-in against a
local server that verifies them, in a throwaway profile.

### YouTube

- Watch pages hide recommendations (beside and under the video, the
  fullscreen grid, the pause overlay and the end-screen wall). A playlist or
  live chat keeps its column.
- Playback always uses the native video surface. Live mirrored edges are an
  optional GPU effect, disabled by default.
- The home page has a History view (YouTube's own watch history, with watch
  progress). Channel feeds are cached across restarts, shown at once, and
  refreshed in the background only from the home page, six requests at a time.

## Agents (MCP and CLI)

AI agents such as Claude Code, Codex and T3 Code can use Still, with your own
tabs, cookies and saved sign-ins.

- `still mcp` is an MCP server (stdio). Register it once with
  `still agent setup`, which adds it to Claude Code and Codex. T3 Code runs
  those agents, so it picks it up too. Any other MCP client can use the
  command `still` with the argument `mcp`.
- `still agent <command>` does the same from a shell. Run `still agent help`
  for the list (tabs, open, snapshot, click, type, login, signed-in and more).
- Inside Still, `chrome/content/StillAgent.sys.mjs` listens on
  `$XDG_RUNTIME_DIR/still/browser/agent.sock`, which only your user can open. When an
  agent connects, it starts Firefox's own WebDriver BiDi engine in its
  "dynamic" mode, which Firefox built for AI assistants: `navigator.webdriver`
  stays false and no preferences change. It connects to that engine
  in-process. Firefox puts these sessions in a separate container, so Still
  points them at the default one to keep your sign-ins.
- Page snapshots (an accessibility tree with refs like `e12`, including
  cross-origin frames) come from Playwright's injected script. It is vendored
  as `chrome/content/still-agent-playwright.js` (Apache-2.0), and
  `tools/agent/extract-playwright-injected.js` refreshes it from a
  playwright-core package.
- Pages an agent opens are hidden agent tabs, outside the five slots. A mark
  in the bar shows that an agent is connected and turns while it works, with
  the agent's tabs as small icons beside it. Its panel lists the agent's
  tabs (drag one into the slots, or click to show it in a slot), the recent
  steps and where they happened, and stops agent access.
- After each action Still waits for the page to finish reacting by watching
  it (DOM changes, scrolling, a page load, fetches the action started), not
  for a fixed time: done after 30 ms without changes once the page's event
  loop has gone idle (80 ms at most, and 80 ms after a new page loads, when
  banners and late scripts still arrive). The result lists only what changed
  since the agent last looked (`+` new lines, `-` gone ones). A page that has
  not changed at all since its last snapshot (no DOM change, typing, focus,
  hover or transition) returns that snapshot again without reading the page.
  `find` returns just the parts of a long page that mention some text, and
  `batch` runs several steps in one call. Tabs the agent works in stay awake
  while it uses them (hidden tabs otherwise run their timers about once a
  second).
- Harder pages work the same way: custom dropdowns and hover menus (hover
  and typing into search or autocomplete fields wait a little longer for
  menus and suggestions that come after a pause), web components (open
  shadow roots are watched for changes), rich text editors (a contenteditable
  area reads as a textbox with its text), cross-origin frames and endless
  lists (`scroll` says how far down the page is; hidden tabs are scrolled
  directly, since they ignore the wheel).
- Using a page by hand works as for a person. `select_option` takes any
  dropdown, not only `<select>`: it opens a combobox or menu button (or types
  into an autocomplete field), waits for the options and clicks the match,
  in one call. A modal menu that hides the page from screen readers shows as
  the menu plus one line for the page behind it, and the page comes back as a
  diff against how it was before the menu opened (refs stay with their
  element while its name changes). `mouse` clicks, hovers or drags at
  coordinates of a screenshot, for canvases, maps and drawings; canvases show
  in the snapshot as `img [canvas 400x300]`. Each point of a drag gets a
  frame, since drawing apps such as Excalidraw take the pointer once a frame,
  and a point on a panel over the canvas is refused with what covers it. `fill_form` sets sliders to a
  number, and `drag` works with HTML drag and drop. Results wait for a menu
  that is fading out to be gone. Hidden agent tabs do not have focus, so
  Firefox moves focus there without focus events; Still fires them, so
  search boxes that wake up on focus (Wikipedia's) suggest as they should.
- A link with `target=_blank` or a `window.open` popup comes back with the
  action that opened it: the new tab's id and its page. A tab opened from
  an agent tab is an agent tab too. A click on something covered (a cookie
  wall, a modal) is refused with what covers it and its buttons, plus what
  changed on the page.
- Dialogs are seen in Firefox's own dialog manager and answered with their
  own buttons, so an alert right after a confirm and dialogs with the "don't
  allow more" box (which the automation engine misses or refuses) work too.
- `node tools/bench-agent.js [--visible] [--runs 3]` measures this through
  the real MCP server on local test sites: time, calls and characters per
  task, for core tasks and harder patterns (`BENCH_HARD=0` skips those,
  `BENCH_ONLY=name,name` picks tasks). With `STILL_AGENT_PROFILE=1` and
  `STILL_TEST_LOG=file`, each request writes its engine calls and waits with
  their times to that file. Hidden tabs, median of 3: core tasks 3.4 s, harder
  ones 4.6 s, hands-on ones (a modal dropdown, a search box that wakes on
  focus, drawing, drag and drop, a slider) 2.1 s, all 24 passing.
- On the page in front of you the agent has its own pointer: it moves to the
  element the agent is about to use, rings it and says what it does
  ("Clicking “Sign in”"). Pointer and ring travel together on one spring
  (quick hops between nearby fields, a longer glide across the page), the
  ring gives as a click lands, a light runs around a field while it types,
  and what changed afterwards (a dialog, a loaded list) glows for a moment.
  Reading the page passes a soft band down it. In the bar, the title of the
  slot the agent works in shimmers like a loading title; work in its hidden
  tabs shows in the agent dock beside the window controls, a circle with
  that site's icon that a soft sheen passes over (click it for the gallery).
  Other steps appear in a pill centered along the bottom edge. Hover over
  it or focus Stop to reveal the button. A thin light runs along the top edge.
- The agent panel's Live view switch (pref `still.agent.liveView`, off by
  default) shows background work as a pill at the bottom centre that opens
  into a live picture of the tab on hover or click; clicking the picture
  brings the tab into a slot. The preview stays off while you browse YouTube so
  it never covers player controls. Agent tabs remain available in the bar.
- `log_in` fills a sign-in form from Firefox's saved passwords. The password
  is typed into the page and kept out of everything Still shows the agent:
  password fields read as dots, also those you filled yourself
  (`npm run firefox:check-agent-secrets`). A Primary Password, if you set one,
  still asks you first.
- Turn agent access off with the pref `still.agent.enabled` = false.

### Side chat

A chat panel on the right where you tell an agent what to do on the web; it
does it in Still with your tabs and sign-ins (and you see its pointer, steps
and live view as above).

- Open it with **Ctrl+E**, the universal button's **Side chat** mode, or by
  resting the pointer at the window's right edge for a moment (pref
  `still.chat.edgeOpen`). Close it with its close button or Ctrl+E. Drag its
  left edge to resize.
- It tells the agent which page you are looking at (the chip above the
  message field; click it to leave the page out), so "this page" works.
- **Codex** and **Claude Code** run directly through the Agent Client
  Protocol (ACP): `still acp codex|claude` starts the pinned adapters in
  `firefox/agent/` (`@agentclientprotocol/codex-acp`,
  `@agentclientprotocol/claude-agent-acp`) with your existing Codex or Claude
  login. Replies stream, tool steps show as they run, permission questions
  wait in the chat, and the agent's own model and reasoning choices sit in
  the header (remembered per agent). Each session is given Still's MCP
  server.
- **T3 Code** sends the chat to a T3 thread (in T3's "No project") through the
  `t3` command line, so it shows in T3 with its history. The model menu lists
  the provider and model pairs of your recent T3 chats. Replies arrive per
  message, not streamed. Stop cannot interrupt a T3 turn, but the chat is
  free again at once. When T3 Code goes away in the middle, the chat says so.
- Any other ACP agent: add it to the pref `still.chat.agents`, for example
  `[{"id": "gemini", "name": "Gemini CLI", "command": "gemini", "args": ["--experimental-acp"]}]`.
- Install the adapters with `npm install --prefix firefox/agent` (they are in
  its package.json).
- Install the client's dependencies once with
  `npm install --prefix firefox/agent`.

## Run and check

- `npm run firefox:shortcut` creates **Still (Firefox)** shortcuts on the
  Desktop and in the Start menu that open the browser directly (no terminal).
  `node firefox/tools/create-shortcut.js --remove` deletes them.
- `npm run firefox:run` builds the extension, installs the runtime layers, and
  opens Still with the persistent profile `D:\Still Firefox Prototype\profile`
  (override with `STILL_FIREFOX_PROFILE`). No automation is attached.
  Started from a checkout any other way, Still builds the extension itself when
  a source changed since the last build (`check-build` tests it).
- `npm run firefox:check` checks syntax and lints the extension.
- `npm run firefox:check-first-paint` records a screen of its own (Xvfb and
  ffmpeg) with the browser slowed down and looks at every picture of a first
  start, a later start and three new tabs, in OLED, dark, light and with a pack:
  the right ground from the first one on, no flash. `STILL_CHECK_OUT=<folder>`
  keeps the pictures.
- `npm run firefox:check-packs`, `check-pack-parts`, `check-pack-safety` and
  `check-own-settings` put a loud pack (`tools/fixtures/carnival`) and a hostile
  one in a disposable window: every part on, changed and off, every type of
  option on the Packs page, the address readable, questions untouched, your own choice on top, changes from another device.
- `npm run firefox:check-compat` checks what demanding sites need, in Still as
  it comes and on the real graphics card: WebAssembly, WebGL 2, WebGPU (it draws
  and computes), video and sound formats, protected video.
- `npm run firefox:check-chat` checks the side chat with a fake ACP agent
  (`tools/fake-acp-agent.js`); `-- --real` adds one plain Codex reply and
  `-- --t3` one T3 Code thread (both without tools).
- `npm run firefox:check-private-window` checks that nothing offers a private
  window and that an address sent with `--private-window` is not opened.
- `npm run firefox:check-arrange` drags slots, drops links, text and agent
  tabs on them, and checks the agent's pointer, panel and a real agent client
  on disposable headless profiles. Set `STILL_CHECK_THEME=dark` for another
  appearance. Captures go to `firefox/.local/checks/arrange-*.png`.
- `node firefox/tools/bench-webgl.js suite --configs FILE --out FILE` runs a
  WebGL frame-rate benchmark: each config (`[{ "name", "prefs", "env" }]`)
  gets its own browser on a disposable profile and a separate runtime copy.
  On Linux it runs on a desktop of its own.
- `npm run firefox:check-session` checks idle unload and wake, draft and scroll
  preservation, selection during unload, slow first loads, rapid slot switching,
  and reopening the same disposable profile. Idle sleep flushes Firefox's session
  state before unloading and leaves loading, restoring, and visible pages awake.
- `npm run firefox:check-words` reads Still's own code: every line a person can
  read, hover or hear goes through `localize` and has German in
  `still-strings.js`. `npm run firefox:check-german` opens Still in German and
  reads the window, its panels, Settings and the side chat out as they stand.
- `npm run firefox:check-first-minutes` checks what someone new meets: no
  bookmarks of Firefox's own, the gear until Settings was opened once, Base
  with tabs from the left and a plus, and the restart a new language needs
  (that Still really comes back is in `firefox:check-linux-launch`).
- `npm run firefox:check-ui` drives Still's window on a disposable profile (bar,
  slides, wheel, edges, dock, tool panel, the sixth page) and judges every step;
  one wrong thing ends it with 1. `node firefox/tools/check-ui.js slide,dock`
  runs only these steps. Pictures go to `firefox/.local/checks/`. Pages there
  see a remote-controlled browser, so never use it for sign-in testing.
- On Linux no check can open a window on the desktop you work on: the shared
  helpers (`tools/desktop.js`, `session.js`) forget its address and give every
  browser that needs a window a KWin of its own without a screen. A check whose
  browser was never stopped ends with 1. `npm run firefox:check-own-screen`
  proves both.

Rollback: `git switch main` returns to the pre-migration branch, and the
installed Electron Still is unchanged.

## Gates before switching the default browser

- [ ] Google sign-in and Claude desktop OAuth callback
- [ ] Google Drive preview, downloads, and popup flows
- [x] Five-slot window chrome, slot editor, dock, slide animations (checked in captures)
- [ ] Navigation gestures on real hardware (Ctrl+wheel, mouse back/forward)
- [x] New-tab search through local SearXNG
- [ ] YouTube Normal / Selective / Music / Subscriptions / History modes and manager
- [ ] YouTube downloads (nothing answers the button on Firefox yet, so it is not shown)
- [ ] Bookmarks, history, downloads, permissions, zoom, keyboard shortcuts
- [ ] Microphone, camera, file uploads, and external app links (passkeys: Still's own, see Passkeys)
- [ ] Default-browser registration, profile migration, and update/rollback path

## Local tools

Type `editor`, `timer` or `stopwatch` in a slot or the start page. These exact words open bundled pages without searching. The editor keeps its draft for the tab session. Save it with Ctrl+S before closing the tab. Set the countdown by typing hours, minutes and seconds. Both clocks can run together in one tab. Keep it open for the chime.

## Not ported yet

- YouTube downloads (yt-dlp bridge), the back/forward history timeline, Browser
  Setup panel and Opera import.
- The page-edge stretch behind wall bumps (Firefox shows black there).

## Native fork (later)

A sparse upstream checkout is at `D:\StillFirefoxSource`, branch `still-chrome`,
pinned to `cdc95c93c91b09d3a4c38be355b5ef5bfd631075`. The portable MozillaBuild
toolchain is unpacked to `D:\MozillaBuild`; its installer has **not** run.
A compiled fork is only needed if autoconfig stops being enough (branding,
installer, signing Still's extension).

## Linux setup

Use Node 22.12 or newer and a native Firefox 159.0.1 or newer. On Arch and
CachyOS, the default source runtime is `/usr/lib/firefox`. Override it with
`STILL_FIREFOX_SOURCE_RUNTIME` on distributions using another directory.

```sh
npm ci --ignore-scripts
npm run firefox:check
node scripts/build-searxng.js
npm run firefox:shortcut
npm run firefox:run
```

The Linux runtime and profile live under `$XDG_DATA_HOME/still`, defaulting to
`~/.local/share/still`. Runtime executables, permissions and distro library
symlinks are preserved. Still Search uses its native Linux executable. Linux uses a private `still` executable as well as the `still` app ID and a separate remote-command namespace,
so the taskbar groups them under Still and links reach the existing Still
process even when Firefox is also running. Windows
icon APIs remain gated; page actors handle gestures inside Firefox on Wayland.
`node firefox/tools/create-shortcut.js --remove` removes the Linux desktop entry.

Copy personal profiles only while the source browser is closed. Preserve an
untouched backup and use a separate working profile. Login sessions, external
authentication, audio/video and gesture behavior still require normal manual
checks. Never attach the UI automation harness to a personal profile.

The runtime is a private copy. After a system Firefox security update, close
Still, remove only its runtime `.still-runtime-complete` marker, and rerun the
launcher to refresh the runtime. Never remove the profile to update Firefox.

Unchanged launches do not recopy the window layer or invalidate Firefox's
compiled startup caches. The installer hashes the deployable Still files and
only installs when those inputs change. Firefox keeps its compiled copies of
them in each profile, so a profile notes the hash it last ran with
(`still-layer`), and the launcher starts Still once with `MOZ_PURGE_CACHES=1`
when that is another one, after an update or after going back.

`npm run firefox:check-linux-launch` uses a disposable profile and test runtime
to check Linux identity, startup, repeated-launch link routing, cache reuse and
that no old compiled script outlives an update.
On KDE it also checks Plasma’s actual task model with `qml6`, including the
application name and launcher association.
It does not attach automation to the personal profile.

### Scrolling

Middle-button hold/drag and click-to-latch use Firefox's native autoscroll,
including nested scroll containers. Still enables `general.autoScroll` and
disables Linux selection paste (`middlemouse.paste`) so it does not steal that
gesture. Smooth scrolling and APZ autoscroll are enabled as defaults; user
preferences still win. Display refresh remains automatic, with no forced FPS
or graphics-driver overrides.

The page actor's Ctrl+wheel listener is passive. Firefox's native Ctrl+wheel
action is already disabled, so ordinary wheel input does not need to wait for
Still on the content thread. YouTube action-row discovery is coalesced to one
animation frame and ignores mutations inside Still's own controls.

`npm run firefox:check-scrolling` checks native autoscroll, nested wheel
scrolling, Ctrl+wheel slot switching, and YouTube video-frame scheduling and
pause/cleanup on local fixtures using a disposable profile. WebDriver targets
content rather than native popup events, so the check cancels autoscroll via
Firefox's native browser API; physical mouse-release behavior needs a manual
check.

Still enables Firefox's native mass-spring-damper wheel physics to preserve
velocity between notches. APZ samples the motion at the display's vsync cadence;
`layout.frame_rate` stays automatic so lower-refresh displays and idle windows
do not waste work. The YouTube feed's search, mode controls and shelves use
solid tints instead of backdrop blur to avoid extra render passes while scrolling.

`npm run firefox:check-refresh` scrolls Still's actual YouTube home UI with
200 cards and local thumbnails. It records content animation intervals and
compositor frame intervals. On Linux it runs on a desktop of its own at 144 Hz
and scrolls with real wheel notches; elsewhere it measures against the detected
monitor refresh rate. This is a local rendering workload, not a guarantee for arbitrary live
website scripts or network activity.

### Native watch-page playback

The native video element always supplies the picture. Still does not cover it
with a canvas, duplicate its decoder, or resample the main picture through
WebGL. The shared picture/edge renderer was removed because it added work and
could reduce playback frame rate.

Live mirrored edges are now off by default. The one-time
`still-youtube-native-playback-v1` migration also disables the earlier saved
edge default while retaining other Player Lab settings. After that migration,
an explicit opt-in is preserved. Player Lab labels this effect as extra GPU work.

If enabled, the edges are copies of the video element that play its own captured
stream, below the native video. They share its decoded frames, upload nothing
themselves, and keep moving during scrolling. They never replace the picture.
A looping video that has already been round once can stand still when Firefox
captures it; the edges notice that and seek it to where it is.

Player time/control and comment mutations do not trigger broad page scans.
The home helper skips watch-page mutations. Native smooth scrolling, spring
physics and middle-button autoscroll remain enabled.

`npm run firefox:check-watch-refresh` checks a decoded 1080p60 fixture with all
three YouTube helpers. It verifies native video cadence/dropped frames, zero
WebGL contexts and texture uploads by default, no repeated playback/comment
scans, scroll frame pacing, migration of old saved settings, and explicit
optional edge opt-in/opt-out and live updates during scrolling. This local
workload does not cover all live YouTube codecs, quality levels or third-party scripts.

### YouTube first paint

The custom home shell is a declarative MAIN-world document-start script. It
mounts as soon as body exists, before DOMContentLoaded and slow resources, with
its own loading cards until cached channel data arrives. A small route-aware
user-origin stylesheet suppresses native feed/toolbars before the first paint.
The filter and player UI initialize at document_end instead of waiting for the
full page-load event. Cached configuration is hydrated independently, without
reinjecting all three scripts on every update.

The first-paint guard follows native SPA navigation and feed-mode changes,
allows native-only pages/dialogs, and has a three-second fallback if the shell
fails to mount. It never hides the native video surface during playback.

`npm run firefox:check-youtube-startup` installs a temporary copy of the actual
extension with local URL matches. Slow scripts/images and a strict page CSP
exercise pre-page-script bootstrap, no original-feed exposure, early custom
rendering, SPA route changes, normal-mode routes and failed-shell recovery.
