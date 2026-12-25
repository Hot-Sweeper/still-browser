# Still's security and privacy on Firefox

Still aims for the protection of a hardened browser such as GrapheneOS's
Vanadium while keeping every site usable. Each setting below either comes
from Firefox itself or is a Firefox setting Still turns on. Nothing
replaces Firefox's own security code. `npm run firefox:check-security`
verifies the whole list in a fresh profile. With `STILL_TEST_UBLOCK=1` it
also checks the ad blocker.

## What Still does

**Current engine.** Still runs its own copy of the installed Firefox.
Firefox's application.ini records a version and build ID. When the system
Firefox's pair changes, the next start of Still copies the new build and
swaps it in whole (`install-runtime.js`). Still is never more than one
restart behind a Firefox security release. A running Still is never touched.
Before this change, the copy was made once and never refreshed.

**Outer sandbox (Linux).** The launcher starts Still inside bubblewrap
(`sandbox.js`), a second wall around the whole browser, like Flatpak's.
Still keeps its own Firefox sandbox inside it, unchanged. Inside, Still sees
only:
- its profile, side chat folder and icons;
- the packs folder all Still apps share, which it can write: packs, your look
  settings and the list of pack code you allowed;
- one folder for its agent socket (`$XDG_RUNTIME_DIR/still/browser`);
- Downloads, which it can write;
- Desktop, Documents, Pictures, Videos and Music, read only, so uploads and
  drag and drop just work;
- its own processes, none of the computer's others: it can neither see nor end
  them;
- its own runtime, read only, so nothing inside can change Still itself. One
  small data file in it is the exception: what the start page needs to know
  (language, search address, summary server). The launcher makes it new for
  every run, outside every folder Still can write to.

The rest of the home folder is not there: SSH and GPG keys, other apps'
settings and tokens, T3's data, projects, shell startup files and autostart.
Other files reach Still through the system file picker (the document
portal). That goes for importing too: other browsers' folders are not there,
so you hand over one bookmarks file or one profile folder yourself. X11 is
not available, so Still cannot read other windows' input. It uses Wayland
only.

A system call filter (seccomp) covers everything inside, like the one
Android puts on every app. It refuses kernel features that exploits use to
break out of a compromised browser and that Firefox never needs: io_uring,
userfaultfd, bpf, perf events, the kernel keyring, kernel modules and
kexec, file handles by number, 32-bit calls, and typing into a terminal
(TIOCSTI). This also covers Firefox's main process, which has no filter of
its own. Firefox's stricter filters for page, media and network processes
apply on top. `STILL_SECCOMP=0` leaves it out.

D-Bus passes only through a filter: the portals, notifications, the file
manager, the keyring (for passkeys), media keys and screen-saver inhibit.
Everything else on the session bus is refused.

A host broker in the launcher runs a fixed list of programs outside for
Still:
- the side chat's agents (codex, claude, t3, gemini, opencode, qwen);
- `tailscale serve` and `tailscale status` for phone sync;
- the system password check for passkeys;
- Plasma's menu cache.

- Still's own `devices.js`, for the Devices group in Settings. It passes on a
  fixed list of calls to the sync service all Still apps share, and the call
  behind Continue in the Connect sheet installs and starts that service. The
  request names only "devices", never a program, a path, arguments or
  variables. The service's own socket and its keys are not inside the
  sandbox: they were kept out on purpose, by giving the agent socket a folder
  of its own, so nothing inside can go around the list or put another socket
  in its place.
- Still's own `quiet.js`, only while a pack's sounds are on. It answers yes or
  no: the computer is in Do Not Disturb or plays something. What plays is
  never read.

It also reads three settings files (T3's server address and settings,
GridUI's server) and sets Still's app icon. Anything else is refused. This
includes `bash` and `tailscale up`, which `npm run firefox:check-sandbox`
checks. Agents outside still reach Still through its agent socket.
`STILL_SANDBOX=0` starts Still without the outer sandbox.

What the outer sandbox does not stop:
- A Still taken over completely can change the shared packs folder, and what
  changes there goes to your other Still apps and connected devices: packs,
  look, layout, keys. Nothing about safety, permissions, sign-ins, search or
  agents is in it. It could also ask the sync service for what the Devices
  group can, such as Disconnect. A new device still needs a person who
  presses Connect on that device too.
- The side chat's agents and T3 run outside on purpose, with your full
  access. A Still taken over completely could ask them to do things, as you
  can.
- The keyring is reachable, because passkeys need it, so its secrets are too.
- With `STILL_GPU_VIDEO=1`, video decodes on an NVIDIA GPU, and the
  decoder process then runs without Firefox's own media sandbox. Only the
  outer sandbox contains it (`identity.js`).

**Raw mouse for games (Linux).** A small library of Still's own
(`raw-mouse/raw-mouse.c`) is preloaded into the browser's main process to read
the raw mouse movement the desktop already sends (README, "Raw mouse for
games"). It lies in the read-only runtime, takes itself out of the environment
before Firefox starts anything, and so is in no page, media or network process.
A page can only say whether it wants raw movement, only for a pointer lock that
Firefox itself allowed (a click, focus, the frame's permissions), and only
while its tab is the one on screen. `STILL_RAW_MOUSE=0` leaves it out.

**Process isolation and sandbox.** These are Firefox defaults, written down
so nothing can weaken them by accident. Every site runs in its own process
(Fission). Content processes run in Firefox's strictest Linux sandbox
(seccomp and namespaces). Network access runs in its own socket process.

**Video in the media sandbox.** Video and audio decoders are a common
attack path (a libvpx flaw was exploited in the wild in 2023). They stay in
Firefox's media decoder sandbox. On NVIDIA that means decoding on the CPU,
because NVIDIA's decoder needs device access the sandbox blocks. Tested on
an i9-13900K, 4K60 AV1 and VP9 took about half of one core and played as
smoothly as on the GPU. Intel and AMD GPUs decode inside the sandbox.
`STILL_GPU_VIDEO=1` trades the media sandbox for NVIDIA GPU decoding.
Firefox 160's Vulkan decoder works in the sandbox on NVIDIA, but it was
not ready in tests: it dropped AV1 frames, and H.264 kept a core busy.

**JavaScript JIT for what you open, not for what comes along.** Most browser
attacks go through the JavaScript JIT compiler, which is why Vanadium turns it
off. Without it there is no WebAssembly either, and many games and web apps do
not start. Still decides per site, using Firefox's own per-site switch
(`StillJit.sys.mjs`):
- The page you open keeps the full engine.
- A frame from another site (an ad, an embed) is judged by its own site. It
  keeps the full engine if you know that site: visited on two different days
  in the last year, typed into the address bar, bookmarked, or with a saved
  sign-in.
- So does a frame that starts loading within three seconds of a mouse or key
  press of yours in that page, such as a game's Run button on itch.io. Still's
  own window sees the press before the page does, so a page cannot pretend one,
  and a press on a link counts for nothing on the page it leads to.
  It holds for that site inside that page's site until Still closes.
- Every other frame, which nobody asked for, runs without any JIT, in its own
  kind of process. Its scripts are interpreted and it has no WebAssembly. That
  is safer but slower (in tests, plain loops ran about 15 times slower).
- A few sign-in checks that other sites embed (Google, reCAPTCHA,
  hCaptcha, Cloudflare, Arkose) keep the JIT, so signing in to a new site
  never breaks.
- The site panel turns it on or off for one site, and that choice wins. On
  for a page's site also covers the frames in it. A system policy in
  `/etc/firefox/policies` that turns the JIT off for a site always wins over
  Still.
- Compiled code of a page may be written and run in the same memory, as in
  Firefox. `javascript.options.content_process_write_protect_code` would
  part the two (0 such places in a page's process instead of 7 to 9). It cost
  7 to 8 % on a page that compiles all the time (14 runs each way) and
  nothing in frame times or steady code; the limit set for it was 5 %. So it
  stays off here. The phone has it on.
- `still.security.jit` sets the mode: `opened` is the default; `familiar`
  also wants the page you open to be a site you know (Still's default until
  0.3.1); `off` means only the sites you turn on, as in Vanadium; `on` is
  Firefox's default, with the JIT everywhere.

What this gives up against `familiar`: a hostile page you open yourself, on a
site you never saw before, has the JIT to attack. Firefox's own sandbox and the
outer one still stand around it.

**WebGPU.** On, for games, 3D tools and models that run in a page. Firefox
leaves it off on Linux, where it runs in the browser's own process, without a
sandbox of its own but inside the outer one. A fault in it or in the graphics
driver is worth more there than one in a page. `dom.webgpu.enabled` turns it off.

**Protected video.** On, for Netflix, Spotify and the like. The module
(Widevine, closed source, by Google) comes from Mozilla's update server and
runs in Firefox's sandbox for such modules. `media.eme.enabled` turns it off.

Firefox's ready spare processes stay on for these, so they open as
fast as before. The list of known sites is worked out from history once an
hour and kept in `still-familiar-sites.json` in the profile.

**Strict tracking protection.** Firefox's Strict mode blocks known trackers,
fingerprinters, cryptominers and social trackers in every window. It keeps
each site's cookies in their own jar (Total Cookie Protection). Mozilla's
fixes for sites that Strict would break stay on. Still chooses Strict once,
as your own value, so a later choice in Firefox's settings stays.

**Ad blocker.** uBlock Origin blocks ads, trackers and known malicious
sites, much like Vanadium's content filter. Still installs it once from
addons.mozilla.org, a few seconds after the first window opens. The add-on
is signed by Mozilla, and Firefox keeps it updated from there. If you remove
it in about:addons, it stays removed. A failed download tries again at the
next start.

**HTTPS only.** Every page loads over HTTPS. A site without HTTPS shows
Firefox's notice with a "Continue to HTTP site" button, which remembers that
site. Loopback addresses (Still Search) are exempt.

**Local network.** Websites cannot reach this machine or the home network
(Still Search, sync, routers, printers) without asking. Trackers and plain
HTTP pages cannot reach them at all. What Still itself fetches to darken a
page (`extension/background.js`) never asks an address that names such a
place either, unless the page is there, and follows no redirect. A public name
that leads into the home network is not noticed there: it gets one plain
request, without cookies.

**Smaller leaks.**
- WebRTC uses only the default route, so pages cannot list this machine's
  local addresses.
- Other sites learn only which site sent you, never the page.
- Tracking parameters are stripped from links, and Global Privacy Control
  is sent.
- There are no background pings for region, captive portals, connectivity,
  telemetry or studies.

**Documents.** PDFs never run their own scripts, which is a common exploit
path. Forms in PDFs still fill and print.

**Certificates and bad sites.** Revoked certificates are refused (CRLite).
Phishing, malware and download checks use Firefox's local Safe Browsing
lists. Each download's details are not uploaded.

**DNS.** DNS stays with the system resolver, with no DNS over HTTPS. The
system's own DNS filtering and tailnet names keep working. A system policy
in `/etc/firefox/policies` may also lock this. Firefox then uses that file
instead of any policy file of Still's, so Still never relies on its own
policy file.

**No private windows yet.** Still has none, so nothing offers one: the menus
and the shortcut are gone (`StillPrivate.sys.mjs`). An address another program
sends with `--private-window` is not opened, because it would land in your
normal session and history. Still says so in one line.

**Logins and passkeys.** Passkeys are encrypted with the system keyring
(libsecret) and confirmed with the account password
(`StillPasskeys.sys.mjs`). A passkey file Still cannot read never counts as
an empty one: the last good copy (`still-passkeys.json.bak`) takes its place,
and without one the sheet says so and nothing is written.
Phone sync seals logins and cookies end to end.
It only answers the owner's own tailnet (`StillSync.sys.mjs`). The agent
socket is a Unix socket only this user can open.
In the list of saved logins only keys you pressed yourself count, never ones a
page made up, and a login of another site is filled only after you went into
the list's own search field.

**Agents are off until you let them in.** An agent acts as you: it uses
your sign-ins, clicks, types, reads pages and can sign in with saved
passwords. Password fields read as dots to it, also ones you filled, and a
password `log_in` typed reads as dots in every answer about that tab while it
stays on the site. That keeps passwords out of a chat. It does not stop an agent
that means harm: the page has the password then, and an agent may run scripts
in it. So Settings > Agents starts off, and turning it on first says exactly
that, with Not now and Allow. Then each
agent asks once by name ("Claude Code wants to use Still as you") in a
pill at the bottom; Allow is remembered and can be taken back under
Settings > Agents, Not now turns it away. While off, or before an agent
is allowed, the socket refuses every call and sends it no events, and an
agent kept out never counts as connected (`StillAgent.sys.mjs`). The name
is what the agent's client says, so this guards your attention, not your
account: the socket itself (yours only) is what keeps other users out.

The side chat is the one exception: typing to an agent there is already
asking it to act, so its own agent works while agents are off and does
not ask. Still knows it by a pass made fresh each launch (agents Still
starts itself) or, for a T3 Code chat, by the thread's scratch folder,
where Still's MCP server starts. Like names, these keep out agents you
did not mean, not programs of yours that set out to pretend.

Agents can change Still's own settings (`settings`, `change_settings`):
the theme, pages following it, search, the tool button and the like,
checked all at once so a bad change changes nothing. Agent access, sign-ins
and the phone are not on that list, so an agent never widens what agents
may do.

Updates are signed. A release's manifest carries an Ed25519 signature
over its version, build, notes, file, size and sha256; Still knows the
public keys (`src/update-keys.json`) and refuses a manifest that is not
signed by one of them, then refuses an archive whose size or sha256
differs. A check is one GET of the manifest and sends nothing about you.
Nothing is installed while Still runs: a ready build goes in when Still
closes (or on Restart to update). With "Update by itself" off it waits for
Restart to update, however often Still is closed and opened. The build before
is kept so Settings can go back to it when Still closes, and Undo takes that
back until then. What runs inside the sandbox may check, download, go back and
take that back, but cannot install (`still update apply` and `still install`
are not on the sandbox's list).

**Packs.** A pack is a file from someone else, so it is treated as hostile.
It can change Still's own parts (`contracts/`) and nothing more.

- *Values.* Colours, sizes and choices pass the shared kit's checks and are
  written as single property values, never as style text. They reach only
  the parts listed in `PARTS` (`still-packs.js`). Sites never see them; the
  one page that does is Still's own new tab page.
- *Always Still's own.* The permissions panel is inside those parts, so it
  gets Still's colours back (`OWN`). Permission questions, passkeys, sign-in
  windows, an agent asking to be let in and every other prompt are not in the
  list at all. A pack cannot hide, cover, move or recolour them, and cannot
  replace an icon about safety (lock, shield, key, camera).
- *The address.* The site part of the address bar, the address sheet and a
  slot being edited (`SITE`) stand on the pack's ground, with its text colours
  and corners, so the bar is one piece. That is all a pack changes there:
  words, order, size, weight, font, opacity and the connection's icon are
  Still's, and nothing can lie over it. Still works the colours out itself
  (`siteLook` in `pages.js`): the ground is always solid, text has at least
  4.5 to 1 on it or becomes black or white, and "Not secure" is Still's own
  red, moved towards black or white only as far as the ground needs, never a
  colour of the pack. `check-pack-safety.js` holds all of it against a pack
  that tries.
- *Pictures and sounds* are files a decoder must read, so no decoder runs on
  them in the browser's own process. An empty page in a sandboxed content
  process reads them and answers with plain pixels or samples, which are
  checked for kind and size (`safePicture`, `safeSound`). SVG is cleaned by
  the kit before. Nothing is ever loaded from the network.
- *Fonts.* A font file is read by old, native code, and that code would run in
  the window's process and in the one of Still's extension, which may read
  every site and your history. So no reader ever gets the pack's file.
  `StillFont.sys.mjs` takes the numbers out of it in JavaScript (which letter
  is which shape, the shape's points, its width, a few heights, how close two
  letters stand), checks each one and writes a new, plain font. Hinting, letter
  rules and variations are programs or close to it and stay behind, and so does
  all that was not understood; a file that is not clean is no font, and the
  words stay Inter. Only plain TrueType outlines (`.ttf`) can be read this way,
  not `.otf` or `.woff2`. The new font is on the parts a pack may change, in
  Settings and Packs and on Still's own new tab page, under a name no website
  can ask for: pages do not get it. The address, the permissions panel and
  every question keep Still's own font, since a font could draw one word as
  another. `check-font.mjs` damages a font in hundreds of ways and holds every
  answer to the format; `check-packs.js` and `check-pack-safety.js` look at the
  places. On the phone a pack's font is still left out (`"fonts": false` in
  `contracts/images.json`).
- *Settings.* Packs, and settings from your other devices, can only name
  what `contracts/settings.json` lists: five settings about look and feel.
  Privacy, permissions, protection, sign-ins, search and sites are not in
  it, and `check-contract.js` fails if one is added.
- *Keys.* A pack cannot take Ctrl+W, Ctrl+T, Ctrl+L, zoom or the way to
  Settings, and none of its keys work on a site or while you type.
- *The way back.* Settings, Packs and Close are always reachable.

**Modules.** A pack can bring code of its own for the places listed in
`contracts/slots.json`: a section on the new tab page and a small strip in
the bar. It is treated as an attacker. Each module gets a page with a process
of its own, and nothing in Still, no site and no extension is in that process
(`ui/slot-guard-firefox.sys.mjs`, from the shared kit; Linux only).

What was tried first and is not used: a sandboxed frame in Still's window
runs in the browser's own process, and one in the new tab page runs with
Still's extension, which may read every site.

| It cannot | because |
| --- | --- |
| Run unasked | Off until you approve it on this computer, for exactly the files the question was about (`packs/approvals.json`). It says what the module sees and which hosts it wants. If the pack changes while the question is open, nothing is allowed and it asks again |
| Share a process | Its page is in a container used once and by nothing else, which Firefox gives a process of its own. Checked before any of its code runs; if the process, the rights or the flags are not as expected, it does not start |
| Read anything | No origin, no session, no cookies or storage, every sandbox flag but scripts. Still's helpers, Firefox's password manager and those for tabs do not work in its page. A few of Firefox's small ones for every page (scrolling, form history, popup blocking, printing) do; they hold nothing of yours by themselves. It gets numbers for the strip and nothing for the section |
| Reach the internet | The browser's process refuses every request its process makes, whatever the request says about itself, except https to hosts you approved, and sends those without cookies, sign-in or cache, never to this computer or your home network (the name is looked up just like the connection that follows). Its own process refuses the rest before it is a request (names looked up early, WebRTC, WebTransport) |
| Leave its place | One load, then no navigation, not even a `#`. No popups, menus, lists, pickers, tooltips, link addresses, dialogs, fullscreen, drags or sounds without a press. Everything of Still lies above it, and the section is cut off at the page's edges. The section belongs to one page of one tab and is drawn only while that page is Still's own new tab page: Back, Forward, a redirect, a crash, another slot, tile or window ask again |
| Pass for Still | The section stands under "From the pack X", and Still's own mark stands beside the strip, in Still's look, outside the module's reach: it names the pack and turns it off. No password field, no page title and no media information reach you or the desktop from a module, and a pack may not be called "Sign in to Still" or the like |
| Take the keyboard | Focus comes only with a press on it or Tab. Keys typed elsewhere never reach it |
| Freeze or fill the browser | The kernel bounds its memory. A thread of the browser's looks at it four times a second and ends it when it takes over 400 MB, works 15 s without rest, or makes the browser stall or grow. No WebGL, no filters or blending, which Firefox draws in its own process |
| Stay | Turned off, changed or failed: its process is killed and the place is empty again |
| Go through your slots | The strip's actions count only within a second of a real press on it, one for each press |

Tracking protection, uBlock Origin and every preference are the same with and
without modules: the guard adds its own observers for its own containers and
changes no preference.

What remains, worst case:

- A module can cost about a second and some 300 MB, once, before it is ended.
- Inside its place it can draw what it likes, also a picture of a lock or of a
  password field. A module never needs a sign-in: do not type one there. The
  heading and the mark say whose place it is, and a real password field ends it.
- Someone who breaks out of Firefox's page sandbox with a module has what
  anyone has who does that with a site: that one process, inside Firefox's
  sandbox. The browser's process knows every request by the process it came
  from, so naming another container, or none, does not help. Names could still
  be looked up (DNS) without a request, since only the module's own process
  refuses that, and what Firefox's other messages between processes allow is
  Firefox's own boundary, not Still's.
- The least tested part of the internet rule is a host you approved that
  points Firefox elsewhere through its own DNS records or an Alt-Svc answer.
- An approved host sees your IP address, like any site you open.
- Still for Android runs no modules.

`npm run firefox:check-modules` runs the example pack and broken ones in the
real window (`--sandbox`: inside the outer sandbox). Every single attack is in
the kit's `ui/packs/test/slot-firefox.test.mjs`.

`npm run firefox:check-pack-safety` puts a pack that tries all of this in the
real window.

## When a site breaks

Right-click its slot and choose **Site protection and permissions**. The
panel is also under the utility button.

- **Tracking protection: Turn off** lets that one site load its trackers,
  then reloads it. **Turn on** blocks them again.
- **Fast JavaScript in embeds: Turn on for embeds** gives every frame in the
  page the full JavaScript engine, for a game or editor that loaded by itself.
  It is there only when something in the page runs without it. **Fast
  JavaScript: Turn off** runs the site itself without the JIT. The page loads again in the right kind of process.
- **Ad blocker: Controls** opens uBlock Origin's own panel for the page in
  a small card. Its power button pauses blocking for the site.

## Left out on purpose

These would cost more in everyday use than they protect.

- **resistFingerprinting.** It fixes the time zone to UTC, breaks dark
  mode, and letterboxes windows. Strict's fingerprinting protection covers
  the known fingerprinting scripts instead.
- **A primary password.** It would mean typing a password at every start.
  Passkeys already use the system keyring.
- **Punycode for every international domain.** Firefox already shows
  punycode for mixed-script lookalikes. Always showing it would turn
  umlaut domains into `xn--` names.

## Compared with Vanadium

Still now matches Vanadium on:
- keeping the engine current;
- blocking trackers and ads;
- HTTPS only;
- protecting the local network;
- leaking less;
- walling the browser off from the rest of the system (bubblewrap instead
  of GrapheneOS's app sandbox).

Still also has the per-site JIT switch. Vanadium's default is stricter, with
the JIT off until you turn it on for a site; set `still.security.jit` to `off`
for exactly that. Still's default takes it only from frames nobody asked for.

Still beats it on ad blocking, because uBlock Origin has full blocking
power in Firefox. Vanadium stays ahead on compiled exploit protections
(below) and on GrapheneOS's own hardening underneath it.

## What only a custom Firefox build could add

Vanadium is compiled with extra exploit mitigations: type-based control
flow integrity, and hardware memory tagging on recent Pixels. GrapheneOS
also gives it a hardened memory allocator. Still uses the signed Firefox
build from the system and cannot add these:
- Firefox release builds have no way to swap their memory allocator
  (no replace-malloc), and its JavaScript heap is its own anyway.
- The CachyOS build carries no CET marks, so the CPU's shadow stack
  cannot be turned on for it, and Firefox's JIT is not ready for it.
- Desktop x86 processors have no memory tagging.
- Firefox's GPU process has no sandbox on Linux, so turning it on would
  move graphics work without walling it in.

Building Firefox ourselves could add compiler hardening, but every
security update would then wait for a two hour build. Keeping the build
current is the biggest protection Still controls, which is why the engine
follows the system's Firefox.

## Still for Android

The phone app runs the same Gecko engine through GeckoView 162, so most of
the desktop baseline carries over. It lives in
`android/app/src/main/java/app/still/browser/web/Protection.kt`, which
builds the engine's settings and writes the few prefs GeckoView has no
setting for into a config file the engine reads at start.

What matches desktop:
- **Tracking protection: strict.** Enhanced Tracking Protection in its
  strict set (trackers, cryptominers, fingerprinters, social trackers),
  Total Cookie Protection (cookie behaviour 5, also in private pages),
  bounce tracking protection, and the baseline and convenience allow
  lists, so sign-ins and embeds that need them keep working.
- **HTTPS only, with a way through.** A site without HTTPS shows Still's
  own notice ("This site has no secure version") instead of loading over
  plain HTTP. "Continue to HTTP site" makes a lasting exception for that
  site only; it counts only as a tap on the notice shown for that very
  page, so no page can make an exception for itself.
- **Safe Browsing** for phishing and malware, with Still's own warning page.
- **Query stripping and Global Privacy Control.**
- **Local network access** blocked for public sites, for trackers and for
  insecure pages, like desktop. Sites that really need your network ask.
- **WebRTC** only shows the default route's address.
- **PDF scripts off**, cross-site referrers trimmed to the origin, CRLite
  revocation checks on.
- **No phoning home:** region lookups, captive portal and connectivity
  checks, telemetry, studies and data reporting are off.
- **DNS stays with the system** (GrapheneOS's Private DNS if you set it);
  Gecko's own DNS over HTTPS is off, as on desktop.
- **uBlock Origin**, installed once from addons.mozilla.org (signed by
  Mozilla) and updated daily from there. No other extension can install.

What the phone adds:
- **Site protection card.** The shield in the address sheet shows tracking
  protection and the ad blocker for the page. Tracking protection can be
  turned off for one site (and back on); "Controls" opens uBlock Origin's
  own panel, where its power button pauses it for that site.
- **A process per site.** Fission gives every site, and cross-site frames,
  its own content process.
- **No backups, no device transfer.** Cloud backup and device-to-device
  transfer exclude everything, so cookies and logins never leave the phone
  that way.
- **Sealed secrets.** Saved passwords and pairing secrets are encrypted
  with a key in the Android Keystore. Cookies (synced ones too) go straight
  into Gecko's own cookie database, which Gecko must read directly, so it
  cannot be wrapped in a Keystore key; it sits in the app's private
  storage under Android's file-based encryption, whose keys come from the
  phone's secure hardware and your lock screen. Between phone and desktop,
  logins and cookies travel end-to-end encrypted.
- **No storage permissions.** Still asks for none of the broad file or
  photo permissions. Uploads go through Android's own picker, which hands
  the page only the files you choose; downloads land in the system's
  Downloads. Camera, microphone and location are asked per site, only when
  a site wants them.
- **The app sandbox is the outer wall.** Desktop Still wraps Firefox in
  bubblewrap; on GrapheneOS the app sandbox already gives Still only its
  own data, and its page processes sit in a tighter sandbox inside that.
- **Plain HTTP only to the phone itself** (127.0.0.1, for Still Search),
  never to the network.
- **Nothing exported that does not need to be.** Only the launcher entry
  and link handling are open to other apps; the rest is either private or
  behind system-only permissions (two unused Play Core components that
  came open were removed).
- **Engine updates.** `npm run android:check-engine` compares the pinned
  GeckoView with Mozilla's newest release (and its security builds); every
  `npm run android:publish` runs it and warns when the phone is behind.
- **Every update is tried first.** `npm run android:check-update` puts the
  new build over the published one on an emulator, starts it cold five times
  with pages open and compares what Still kept. `android:publish` refuses a
  build that has not passed.

Compared with Vanadium, honestly:
- **Per-site JIT: not possible.** Desktop Still turns the JavaScript JIT
  off per site through Firefox's enterprise policy hook. GeckoView has no
  such hook, only a global switch that needs a restart, so the phone keeps
  the JIT on everywhere. Vanadium can do this per site.
- **No control flow integrity.** Vanadium is compiled with Clang CFI and
  other hardening flags; GeckoView is Mozilla's release build and Still
  does not rebuild it.
- **Memory tagging and hardened_malloc reach Gecko only partly.** The phone
  supports MTE and GrapheneOS's hardened_malloc is the system allocator,
  but Gecko brings its own allocator (mozjemalloc) for its heap, so page
  memory is neither tagged nor hardened. Vanadium's Chromium uses
  PartitionAlloc with MTE support. Turning on memory tagging for Still in
  GrapheneOS's app settings covers the system parts only.
- **Process isolation is Gecko's, not Chromium's.** Both put sites in
  their own processes, but Chromium's site isolation and renderer sandbox
  on Android are older and more tested than GeckoView's Fission, which
  is newer on Android.
- **Page processes are not in Android's isolated sandbox.** Vanadium runs
  each renderer as an `isolated_app` with no access to the app's files.
  GeckoView 162 can do the same (0.8.4 to 0.8.8 did), but its isolated
  processes cannot reach the phone's media decoders: MP4 video (H.264 with
  AAC sound, which is most video on the web, TikTok included) would not
  play at all. Still turns it back on once a GeckoView release plays MP4
  in isolated processes; the check is one test page with an MP4 and a
  WebM video.
- **Updates come one step later.** Vanadium ships with each Chromium
  security release; Still needs a new GeckoView build, then a rebuild and
  publish, which the engine check above keeps visible.

Still is ahead on ad and tracker blocking (strict tracking protection plus
uBlock Origin, which Vanadium does not have), and every normal site,
Google sign-in included, keeps working.
