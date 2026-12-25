# Still on Firefox: design notes

Still is a calm browser: the page fills the window, and five glass slots plus
the window controls slide in from the top edge when the pointer reaches it.

The visual language behind these notes, written for every Still family
project, is `design/VISUAL-LANGUAGE.md`. This file is how desktop Still
applies it, detail by detail.

## Surfaces and colour
- Bookmarks and history share a row with the site icon, title and short address.
  The full address stays in the tooltip. Slots, suggestions and these lists
  can use a saved Firefox icon without contacting the site.
- Search stays above both lists. Bookmarks searches all saved titles and
  addresses, highlights matches and shows the count. Down and Up move
  between results, Enter opens a page and Escape clears the search before
  closing the panel. Undo restores a removed bookmark to its folder.
- Both lists start with 16 rows and add another group near the end. The
  tab dock follows the latest pointer position once per frame.
- Slots and controls are solid tints (`--still-pill`, `--still-pill-hover`,
  `--still-pill-strong`). There are no blurs, because Firefox cannot blur
  another process's page.
- One edge treatment per theme, never a hairline plus a diffuse shadow:
  light slots float on a small shadow (`--still-slot-shadow`), dark and OLED
  slots get one quiet hairline (`--still-slot-edge`, 7.5% / 10% white) and no
  shadow, since the bar's scrim already separates them. No inner highlight
  lines, corner shines or glows.
- The current slot is lit (the soul): a brighter fill (`--still-soul-fill`),
  a brighter hairline in the dark themes (`--still-soul-edge`), its title at
  full strength (`--still-title-lit`) with a heavier weight. Other
  slots sit a step lower (`--still-slot-fill`, `--still-title-rest`).
- Switching moves the soul (`--soul-p`, a slot position) on the page strip's
  own spring, so the light hands over from slot to slot in step with the
  sliding pages. Each slot is lit as a whole by how near the soul is (an
  S-curve reaching 0 at 0.83 slots), never cut in half; a jump across slots
  briefly lights the ones in between. No glow, stretch or shape of its own,
  and at rest it is simply the current slot, so nothing fades out at the end.
- The five slot centers stay fixed. Hover or keyboard focus expands a
  round tab equally at both ends and reveals Close opposite the favicon.
  The controls share the same inset. Icons and titles never scale.
  A loading title shimmers until the page is ready. Reduced motion and
  forced colors keep the title steady.
- Themes: system, light, dark and OLED. OLED sets the surfaces to pure black
  and removes the light behind the five bars of the startup mark.
- The app icon follows the theme, the same on the computer and the phone:
  the #1D1D1E tile with #F1F1EE bars for dark, a #F1F1EE tile with #252625
  bars for light, a pure black tile for OLED. "System" picks dark or light
  and changes with the system. On Linux Still points still.desktop at
  `still-icon-<look>.svg` (copied to ~/.local/share/still/icons), so the
  launcher, taskbar and window switcher all change with it.
  Text uses `--still-text` and `--still-muted`.
- Empty slots are open places, not slots: no fill of their own (5% white),
  a dashed 38% white outline, a plus icon and "Slot N" at 80% white, the same
  in every theme because the open bar always sits on its dark scrim. Hover
  fills them to 11% and turns the plus a quarter.
- The row is elastic, the same as on the phone: pages sit side by side
  from the left and exactly one open place follows them while a slot is
  free; the other free slots are not shown, and the slots share the row's
  full width. When a new page takes the open place's spot it simply
  becomes the page, and the next open place grows in after it from
  nothing. A closed page narrows away where it was, riding the right edge
  of the slot before it, while the ones after it close up and widen. Every
  slot goes from where it was to its new place and width on the room
  spring (critically damped, ω 30), fading in or out with its width; with
  five pages there is no open place. Without motion it changes at once,
  and while a slot is carried the row moves the way it always has. The
  slot overview (Ctrl+Alt) shows the same places: the pages and one open
  place.
- The slot overview (Ctrl+Alt) is a full pill with round items and
  round letter placeholders.
- A saved bookmark shows a star, the confirmation and a round Undo button
  in a single pill. If the agent is narrating, the confirmation sits above
  its pill.

## Notices and Undo
- The window's notice (`#still-toast`) behaves as the kit's: 3.2 s, 6 s with a
  button. It waits while the pointer moves on it or the keyboard is in it, then
  stays 2.4 s more. Ctrl+Z is the Undo it offers. A page that uses the key
  itself keeps it, and in a text field it first takes back what was typed.
- What did not work goes through `showError`: Still's own look under every
  pack, the sound of a failure, and a screen reader says it at once. The words
  are Still's. What Firefox or another program said stays in the console; the
  import passes on only lines written for a person (`plain` in
  `StillImport.sys.mjs`).
- A page you close says "Slot closed" with Undo, however you closed it. Undo
  brings it back to its place with its way back. With five pages open again the
  chooser asks which one makes room. Nothing is said for a start page, an agent
  tab, a page that closed itself, or one that made room for another.
- Remove in the menu of a history row takes the page out of the history here
  and on your other devices, with Undo. The bookmark stays.
- Checked by `tools/check-undo.js`.

## A page is not opened twice
Going to an address another slot shows (address field, Bookmarks, History,
another app) brings that slot forward and says "This page is open already",
with Open anyway. The same page ignores www., http or https, a closing slash
and its #part. This is the phone's rule (`Slots.kt`), with room for what a
computer is for: links in pages, windows a page opens, Ctrl+click, middle click
and tiles may show a page twice. Only the slots of the same window count.

## Icons
- Every icon is from the Still icon set (`still-ecosystem/ui/icons`,
  Still Music's phone style: 24 grid, round 1.8 strokes), copied into
  `chrome/content/StillIcons.sys.mjs` by `tools/sync-icons.js` (`--check`
  fails when stale). Code names icons (`icon("settings")`), never paths;
  a missing meaning goes into the shared `icons.json` first.
- Each stroke of an icon can carry a class (`parts`), so Still still moves
  pieces on their own: the agent star's orbit, the dock pill's fill when
  dock slide is on, the wheel badge folding plus into minus, the restore
  square (the second stroke of `window-restore`) sliding in behind
  maximize. The theme glyph fills its circle in dark and adds a ring
  (an outline round the svg) in OLED.
- The shared close spans 11 of 24 units, so small crosses (slot close,
  page close, peek close) draw it at 14 to 15 px with a heavier stroke
  to keep their old 1.5 px line.

## Motion tokens
- `--still-ease`: `cubic-bezier(.16, 1, .3, 1)`, for the bar's entrance and
  for slots sliding.
- `--still-ease-out`: `cubic-bezier(0, 0, .58, 1)`, for things entering and
  for hover fades.
- `--still-ease-out-strong`: `cubic-bezier(.23, 1, .32, 1)`, for presses
  settling and small glyph motions.
- `--still-ease-overshoot`: `cubic-bezier(.34, 1.56, .64, 1)`, for small
  confirmations only.
- `--still-ease-in-out`: `cubic-bezier(.77, 0, .175, 1)`, for the agent
  mark's breathing.
- Hover takes 130 ms. Press takes 70 ms in and springs back over 220 ms.
  Bar entrance: 430 ms, staggered.

## Focus
- The keyboard's place has one ring, the kit's: the accent at 70 %, 2 px, in the
  shape of what it is on. On a row it lies 2 px inside, with the row's corners.
  Hover fills, focus rings: no second fill under the ring, no hard white. In a menu
  the lit row is the ring, for the pointer and the keys alike.
- A text field that has the keyboard gets a 1 px accent hairline at 55 %.
- It is the same on the start page, the results, the notices and Still's parts of
  YouTube. `tools/check-syntax.js` reads the stylesheets for another ring.

## Window controls
- Round: the tool button, the agent dock, minimize, maximize and close are
  all circles of the bar's height.
- The top band and the open bar's empty space are a title bar: drag moves the
  window, and double-click follows the system setting.
- The square button maximizes and restores, and morphs into two squares when
  the window fills the screen.
- Hover lifts the surface toward the text colour (13% light, 9% dark and
  OLED) and brightens the rim. Press scales to 0.93 using `scale`, which stays
  separate from the entrance transform.
- Each glyph has its own hover motion: minimize nudges down, close turns 90°,
  and maximize grows.
- While the side chat is open, the top edge over its column (from the chat's
  left edge to the window's right edge) does not reveal the bar, so a pointer
  heading for the chat's close button never meets the window's. The page
  area still reveals it, and the open bar stays open under the pointer all
  the way across to the window controls.
- Minimize, maximize and close ignore a pointer click within 400 ms of the
  bar showing itself, so a pointer arriving as the bar slides in never fires
  them. Keyboard presses always count. Checked by
  `tools/check-window-controls.js`.

## Packs
Packs change how Still looks and is arranged (still-ecosystem
`plans/PACK-FORMAT.md`). What they may touch is listed in `contracts/`;
`tools/check-contract.js` fails when something listed there is not really
read by the code. What they never touch is in `SECURITY.md`, Packs.

- With no pack nothing here applies: the window draws exactly as without
  packs. `still-packs.js` puts a pack's answer on the window as attributes and
  one adopted style sheet, and takes both away again when it is off.
- **Tabs** (`tabs.position`): the slots that slide in, a row at the top, or a
  column at the left or right. A column needs room beside the page: in a
  narrow window it becomes the row until the window is wide again.
- **Address bar** (`address.position`): in the slot itself, or a bar of its
  own at the top or the bottom (`still-address.js`). It always starts with
  the connection button and the site, in Still's own colours. A long host is
  cut at its front, so the part that says whose site it is always shows.
- **Buttons** (`bar.buttons`): which and in what order. The tool button and
  Close cannot be left out, and the tool button always reaches Settings.
- **New tab** (`newtab.sections`): name, search, often visited, bookmarks,
  in any order (`extension/newtab-sections.js`). Search cannot be left out.
  A picture behind it lies under a veil, so the words stay readable.
- **Base** is a row of tabs with the address bar under it, as most browsers
  have it: tabs of 240 px at most, from the left, and a plus right after the
  last one instead of an open place ("New tab"). With five tabs there is no
  plus. Still is the bar that slides in, with slots that share its width.
- **Icons and the logo** are drawn once and tinted like Still's own. Icons
  that say something about safety cannot be replaced.
- **Its font** is on everything a pack changes: the bar, menus and panels,
  Settings and Packs, the new tab page and the results. The address, a
  question, Devices and Updates stay in Inter, and so does a website. The file
  itself is never opened: `StillFont.sys.mjs` writes a new font from its
  numbers (`SECURITY.md`, Packs; `tools/check-font.mjs`). It reads `.ttf`;
  with an `.otf` the words stay Inter.
- **Sounds** are off until the person turns a pack's sounds on. One at a
  time: of a press and the message it brings, the one that says more plays.
  Never inside a question about trust, and silent in Do Not Disturb and while
  a page or another app plays (`StillQuiet.sys.mjs`).
- **Clicks, the wheel and single keys** work on Still's own bar only, and
  keys only while a slot or button there has the focus and nothing is typed.

`tools/fixtures/carnival` is a deliberately loud pack that uses all of it.
Checked by `npm run firefox:check-packs`, `check-pack-parts` (every part on,
changed and off again), `check-pack-safety` and `check-own-settings`.

## Words
- English is the key, German the other language (`still-strings.js`). A sentence is
  whole and has `{name}` where something goes in, never put together from parts:
  the order of the words is another one in German. Modules without a window use
  `StillWords.sys.mjs`.
- The window is built in one language. A new one says so and offers Restart now.
- One word per thing, the same as on the phone and in the kit: Allow is Erlauben,
  Not now is Nicht jetzt, Stop is Stopp, Try again is Nochmal versuchen, Peek at links
  is Links in der Vorschau, Tracking protection is Schutz vor Trackern, What's new is
  Was ist neu, a slot stays a Slot. A search without a hit says Nothing found. The
  computer that writes summaries and takes dictation is the person's home (Zuhause),
  never GridAPI or a server. `tools/check-words.js` holds the ones that slipped before.
- The update row and "Synced 2 min ago" speak the kit's words (`StillUI.updateState`,
  `sinceWords`). Going back is for the next start: a toast with Undo, no restart.
- The pages Still draws inside YouTube have a table of their own
  (`src/youtube-words.js`, with the phone's words). They follow Still's language, not
  YouTube's. `tools/check-youtube-words.js` reads them out in German.
- YouTube's video page has no download button on Firefox until something there answers
  it: only the old Windows build switches it on (`downloads` in `src/main.js`).

## Settings
- Someone new finds it at once: until Settings was opened once on this device the
  tool button is the gear, then it is the bookmarks star, or what was chosen on it.
- The page is the shared kit's (`StillUI.settingsPage`), in the kit's order:
  what is Still's own first (Search, Side chat, Reading, Browsing, Tool
  button), then Look, Agents, Devices, More with the language, and Updates.
  It lives in a frame over the window (`pages.html`) together with Packs.
- A choice made on the page never draws the page again; a change from
  elsewhere (a pack, another device, an agent) does.
- What the person chose about look and feel is kept with the packs
  (`contracts/settings.json`): it wins over every pack and goes along to
  their other devices. Nothing about safety is in that list.
- Rows sit in rounded groups. The first and last visible row of each group
  carry its 12 px corners (`:nth-child(1 of :not([hidden]))`), so hover fills
  follow them; an opened import picker takes the bottom corners from its row.
  Popup menus are not clipped.
- Reasoning is a meter of rising steps that is also the slider, the same
  in Settings and the side chat. One step per level, 9 to 30 px tall
  (side chat 7 to 22), 5 px apart, 3 px corners. Lit steps are the text
  colour toned from 62% (first) to full (last); unlit 10%. Press, drag or
  click anywhere; Left/Right, Home and End. Hover brightens the unlit
  steps up to the pointer (24%) and its word. A step fills from its foot
  in 260 ms on `--still-ease-out-strong`, 34 ms after the one before it,
  and empties from the top down the same way, so a choice reads as effort
  rising or settling; the steps rise in turn when the meter first shows.
  Short words sit centred under their steps (Low, Medium, High, XHigh,
  Max; the full name on hover and as aria-valuetext), the chosen one in
  the text colour. No hue, glow or thumb. Ultrathink stays off the scale
  unless it is in use (it is Max asked for in the prompt). In Settings
  the meter sits right of the label, and under the label a line says
  what the level does (the harness's own words, else Still's).
- Tool button: the button's wheel as it is, not a list of switches. The
  modes on it are the bar's 44 px circles with their names, left to right
  in scroll order; the one the button shows now has the chosen swatch's
  tight 1.5 px ring. The others wait on a shelf below as open places (a
  22% outline, the icon at 55%). Click a shelf mode to add it at the end,
  a wheel mode to put it on the button now, its minus (shown on hover or
  focus) to take it off; drag to reorder or between wheel and shelf. A
  held tile lifts like a dragged slot (`--still-slot-lifted`, 1.035) and
  leans with its speed; the others make room on `ROOM_SPRING`, and it
  lands on `DROP_SPRING`. One caption line says what the pointed mode
  does, or what just changed. Keys: arrows move along, Alt+arrows move
  the mode, Delete takes it off. Settings always stays on the wheel.
  Checked by `tools/check-wheel.js`.
- Ultracode is a switch, not a level: its note says it hands big tasks to
  many agents at once and uses more of your limits.
- Ultracode's switch is purple when on (#8b5cf6, the side chat's
  `--chat-ultracode`); other switches keep their green.
- Import from browser: one row opening a picker of every browser with data,
  found generically (any Chromium "Local State" whose settings mark a
  browser, any Firefox-style profiles.ini), so new installs appear by
  themselves. Programs built on Chromium (Electron apps, web views) are left
  out. On Linux the user folders of mounted Windows drives are searched too;
  their browsers read "on Windows", with the account when several have some.
  Inside Still's sandbox (Linux, as people run it) none of those folders are
  there. The picker says so and takes what you hand over in the system's own
  dialog: a bookmarks file (the main action) or one profile folder.
- Logos are each browser's own art: the Linux desktop entry's icon from the
  icon theme, a Windows browser's VisualElements tile (trimmed of its
  margin), else Firefox's bundled importer brand image, else a letter.
- Sign-ins and passwords Chromium encrypted for another system show as
  locked pills with a short reason; they are never faked. History and
  bookmarks come over for real, read from a copy.

## The agent, visible
- Its colour is `--still-agent-rgb` (deep green light, mint dark and OLED).
  It marks what the agent touches on a page (its pointer, the ring round
  its aim, permission cards) and where it works in the bar, nothing else.
- Where it works, in the bar: the slot's edge turns the agent's green, a
  1.5 px ring at 42% with a full-strength band sweeping across it, and its
  title shimmers with a green band; both at the shimmer's pace (1.6 s,
  linear). The ring replaces the slot's white hairlines while it shows; no
  glow. Its own hidden tabs show in the agent dock beside the controls: a
  circle like them holding the icon of the site the agent works in (or
  used last); the count and names are in its tooltip and the gallery.
  While it works there, a soft green band (26%) passes over the circle at
  the same pace. All of it lingers 8 s after the last step and fades over
  600 ms. Reduced motion and forced colours: a steady ring, no sweep.
- On the page: pointer and ring on one spring that arrives in the agent's
  aim time (90 to 220 ms), the ring gives 4% on a click, a comet runs around
  a field being typed in, changes glow once (1.1 s), reading passes one band
  down the page (760 ms).


### Live view: one stream per run

Live view is off by default. When enabled in the agent gallery, a pill at
the bottom centre follows a background tab for the duration of a run.
Opening YouTube or switching to a YouTube tab clears it so the player
remains fully clickable. The gallery and slot shimmer still show agent
activity.

- At rest it is the agent notice's twin: the same surface, edge and
  height (a 30 px circle 5 px inside, so a 21 px radius), holding the
  site's icon in its circle, the site in bold, the step and the run's time
  in tabular figures. It is the agent notice while it shows: one pill,
  never two. The notice steps aside, and opened, the pill carries the
  notice's Stop at the end of its row.
- Hover (after 90 ms) or a click opens it upward into the page itself: the
  width glides to 360 px (measured, Web Animations, so it turns around from
  anywhere) while the picture unrolls above the caption (grid rows 0fr to
  1fr, 380 ms on `--still-ease`; closing 240 ms on
  `--still-ease-out-strong`). The corners go from the pill's to 18 px, the
  picture's 13 px (concentric with the 5 px inset). Leaving closes it after
  260 ms, unless it was clicked open; a second click closes it. Keyboard:
  the pill is a button with `aria-expanded`.
- Opened, the picture is the button that shows the tab (in its slot, or
  the agent tab in front) and presses to 98.5%. A 28 px round close sits on
  its corner and turns its cross 90 degrees on hover.
- Frames are taken only while it is open: about 5 a second while the agent
  acts, 1 a second while it thinks; each fades in over the last (two
  canvases), so pages move like video. Before the first frame the picture
  already has the tab's proportions, so nothing jumps. The aim is a plain
  1.5 px ring in the agent colour with its pointer, no halo.
- No agent mark, harness logo, spinner or hue. While the run goes on, the
  step shimmers like a loading title.
- Done (the side chat's reply finished, the agent left, or it closed its
  tab): the step stops and reads "Done · N steps" in the text colour, the
  time stops, then the pill goes after 2.6 s (or when you stop pointing at
  it). A minute without any step ends the run quietly.
- Moving to another tab swaps the caption and frames inside the same pill.
  Reduced motion keeps only the fades.
- The close button hides it until the next run; the gallery switch turns it off.

## Dark pages
- While Still is dark (Dark or OLED, or System when the computer is
  dark), bright sites turn dark too. Sites with their own dark look keep
  it: every site is asked for dark first, and a page whose own background
  is already dark is left alone. Canvas tools, maps, video and school
  sites that break when recoloured are left out (YouTube, Google Docs and
  Maps, Figma, Canva, Excalidraw, GeoGebra, bettermarks and a few more;
  `extension/dark-pages.js`). Wikipedia and its sister sites get their own
  night theme (the `skin-theme-clientpref-night` class) instead of Dark Reader.
- The rest get Dark Reader's dynamic theme (MIT, `extension/darkreader.js`,
  loaded only into pages that need it) in Still's colours: #151716 with
  #e8eae8 text in Dark, pure black with #e4e5e3 in OLED. Until the page is
  known, its canvas is already dark, so nothing flashes white.
- Settings > Browsing > Dark pages turns it off; a slot's right-click menu
  keeps one site bright ("Keep this site bright", then "Darken this site").
  Changes and theme switches reach open pages at once, without reloading.
  Website processes cannot read Still's prefs, so the window shares the
  setting, OLED and the kept sites as shared data (`still:dark-pages`).

## Rearranging slots
- A slot is picked up after 5 px of movement. Its surface lifts (scale
  1.035 over 240 ms, opaque `--still-slot-lifted` fill, a deeper shadow or a
  brighter hairline in the dark themes) without leaning. It follows the pointer one to one, moves a little
  vertically under resistance, and rubber-bands past the first or last
  place.
- The other slots make room on critically damped springs (`ROOM_SPRING`,
  ω 30, ζ 1) as soon as the dragged slot crosses half a slot. Letting go
  drops it from where it is with its release speed (`DROP_SPRING`, ω 24,
  ζ 1). Nothing bounces. Springs retarget from their current state, so
  nothing restarts. Motion uses `translate`, never `transform` (the bar's
  entrance owns that).
- Escape puts the slot back. Ctrl+Shift+Left/Right moves the focused slot
  on the same springs, and a screen reader hears where it went.
- Drops onto the row: a link, text or file from a page shows "Open here" on
  a page slot and "Open in a new slot" on an empty one, inside the slot.
  An agent tab dragged from the agent panel makes the slots part around a
  dashed placeholder; with all five in use the slot under it turns red and
  says "Replace", and the toast offers Undo.

## Agents
- The agent has its own colour, `--still-agent-rgb` (green, lighter in dark
  mode), used for its pointer, rings and lights.
- The agent mark (a four-point star) appears only while an agent is
  connected. It breathes at rest and turns while the agent works. When the
  agent stops, it eases on to the next resting angle. The agent's hidden
  tabs sit beside the mark as overlapping 16 px icons (three, then a count);
  the one it works in is ringed.
- On the page in front of you the agent has a pointer: an arrow in the
  agent colour with a white rim, gliding on a spring (ω 21, ζ .9) to the
  element it is about to use. A label beside it says the step and the
  element ("Clicking “Sign in”"), a ring outlines the element in its own
  shape (each of its corners plus the 4 px gap, so a round button gets a
  round ring and a square field a 4 px one), and a click
  spreads a ring from the tip. The agent waits 220 ms (`AIM_MS`) so the
  pointer arrives first. It fades 2.6 s after the last step and leaves when
  you switch slots.
- The connection notice and steps without a target share one line at the
  bottom center. The notice and live view show the active client's logo from
  Settings. Unknown clients and mixed connections use the Still star.
  The name stays bold. A light sweeps across the current step unless
  reduced motion or forced colors are active. Connected stays still.
  Hovering the pill or focusing Stop expands it equally to both sides.
  Only Stop takes clicks, and it stays in place as steps change.
  On touch screens it shows immediately.
  Connection notices last 4.2 seconds. Activity fades after 2.6 seconds or
  gives way to the pointer at the next target. Hover or focus keeps the
  controls available through either timeout.
- The optional 340 px live view shows the agent's pointer, the target ring
  and the current step. "Show" brings the tab into a slot.
- A slot behind the current one that the agent works in is outlined, and a
  small light pulses on its icon (it dims to 45%, never off).
- The agent panel reuses the utility panel's surface: a live status line
  with a light, the agent tabs (drag them into the slots, or click to show
  one), and the recent steps with where each happened and when. Repeats of
  one step on one page update a single entry; new steps slide in on top.
- A 2 px light runs along the top edge while the agent acts on the visible
  page. It loops by exactly one tile, so it never jumps.
- Reduced motion keeps the colour changes and drops movement.

## YouTube

Home, search, channels, the account menu and both side panels use an OLED
black canvas. Text is Roboto or Arial, #f1f1f1 for primary information and
#aaa for secondary text. Panels have a single #292929 edge. The header
glow fades from #800000 to #000 in sRGB before the first row of videos.
Green and blue stay at zero throughout the gradient. The logo has no shadow.
The round search field has one magnifier on the left. A submit arrow
appears on the right when the query contains text. Enter also submits.
The current feed has a light fill and dark text. The / shortcut brings
search into view even after scrolling. Normal uses YouTube's native search
and channel views, with a feed selector at the left edge.

With a mouse, approaching a top corner reveals just that corner's controls.
Approaching the middle of either edge reveals its arrow. Keyboard focus
also reveals a control, and touch screens keep the buttons visible.
The top left menu opens navigation and the top right Channels button opens
a searchable list for the current feed. Hovering over an edge chevron for
320 ms previews its panel. Clicking keeps it open. Each panel starts at
320 px and can be resized using the inner edge or arrow keys. Escape,
outside click and the close button dismiss it. The panel enters over
250 ms on the drawer curve. Reduced motion skips the movement. Channels
reuse feed images, with initials while loading or if an image fails.

The account picture sits beside Channels. Still waits for the image to load
before replacing the generic icon and ignores one-pixel placeholders.
The button opens shortcuts for channel management, Studio, Google Account
and switching. YouTube handles sign-in and account changes. Still reads the active channel when the menu opens
and keeps the native menu available for other account actions. A profile
image refresh keeps the menu open. Changing accounts closes it. Until the
channel ID resolves, the profile link opens YouTube's You page and Studio
remains available. Channel editing and posting links need a confirmed ID.

Channel pages use a wide banner above a compact identity row. The rounded
search field searches within that channel. Clicking the description opens
YouTube's About panel with the creator's links. Native dialogs sit above
the video grid. Channel tabs keep YouTube's labels and destinations.

Owners can create a post, customize their channel or open Studio. Create
post also appears in the account menu when Still knows the active channel.
It opens the native Posts tab and focuses the editor once. Browsing Posts
normally leaves focus alone. YouTube handles drafts, media and publishing.
Community, playlists, podcasts and channel search results also stay native.

Live chat keeps YouTube's own messages, mode switch (Top chat or Live chat),
menu and input, on the same OLED black with #f1f1f1 and #aaa text and one
#292929 edge above and below the messages. The message field is a pill with
a 6% fill. Still removes what asks for attention: the XP counter, the paid
ticker, gift and shopping buttons and the floating reactions. The chat runs
in its own document (a frame beside the player, or the popout), so it gets
only `youtube-chat.js` and `youtube-chat.css`, never the feed UI. When
YouTube's chat stylesheet fails to load or apply, the chat falls apart into
raw parts (a huge chevron, columns of digits, bare buttons). Still notices,
loads the sheet again and, if that fails, reloads the chat once a minute at
most. `firefox/tools/check-youtube-chat.js` covers this on a real stream.

YouTube always runs on its dark palette in Still, even when YouTube itself is
set to light (signed out with a light system theme): the root keeps YouTube's
`dark` attribute from the first paint, so titles, channel names and actions
never turn dark on black. Filled mono buttons (Subscribe) keep the dark
theme's light pill with dark text. While a chat or playlist column is open,
the account button sits at the column's edge instead of over the chat's menu
and close buttons.

Speed: the YouTube wordmark ships inside Still as an inline SVG, so it paints
with the first frame and never shows as plain text while an image loads.
YouTube's own page stays under Still's home, search and channel views, but it
is not laid out (`display: none`) while hidden; it only comes back for a few
seconds while Still scrolls it to fetch more videos. Video lists read from
YouTube's page data are cached per page, so repeated renders do not walk the
data again, and the normal home feed takes its first picks from that data
instead of waiting for YouTube to draw its own grid.

## Side chat
- A panel on the right of the page (`#still-chat`, last in Firefox's
  `#browser` row), default 400 px, 320 px to 60% of the window, resized from
  its left edge (an agent-green line shows on hover).
- Entrance: the panel arrives over the page from beyond the right edge
  (380 ms, drawer curve `cubic-bezier(.32, .72, 0, 1)`); its header,
  conversation and composer follow 30 px behind it, fading in (360 ms,
  `--still-ease-out-strong`, 80/125/170 ms delays). Once it lands it takes
  its place beside the page, so the page reflows once and no empty strip
  ever shows. Exit: the page takes its full width back at once and the
  panel leaves over it on ease-in (210 ms). Reopening mid-exit turns the
  panel around from where it is. Reduced motion: a 150 ms fade in, 120 ms
  out. Web Animations, so the motion is interruptible.
- Surface `--still-pill-strong` (OLED: pure black) with one hairline on
  its left (11% text colour). Header: the agent's logo and name in a pill
  with its menu (direct, T3 Code, plain chat), then new chat and close as
  32 px circles (close turns 90 degrees on hover).
- Your messages are bubbles on the right (10% text colour, 18/18/6/18 px
  corners) with the page they were about under them. Replies are plain text
  with light Markdown. Tool steps are one muted line each with a spinner,
  an agent-green check or a red cross.
- Working: one line under the reply says what the agent does ("Working",
  "Reading the page", "Thinking", "Writing", "Working in T3 Code") with the
  agent pill's text shimmer. No dots. The send button turns into an
  agent-green stop button.
- Permission questions are a card with an agent-green outline, 30 px pill
  buttons 10 px from its edge and a 25 px corner; the first choice is
  filled agent green. It never takes the keyboard, and a press in its first
  half second counts for nothing, so typing on answers nothing. Errors use
  the same card with a red outline and "Start again".
- Composer: above the island, the model picker (left) and the page chip
  (right, struck through when left out), both 30 px pills. The island is
  a 46 px pill (23 px radius, 1 px hairline, 5% text fill; OLED black) whose
  32 px round buttons sit 7 px inside, concentric with its ends. An empty
  field shows only the mic at the end. Text (typed or dictated) brings
  send: it pops in at the end (from 60% with a fade, 180 ms,
  `--still-ease-out-strong`) while its place opens, so the mic slides left
  without a jump; clearing the field reverses it in 130 ms. While the agent
  works, stop always shows. Enter on an empty field does nothing. Taller
  text keeps the radius, so the buttons stay concentric with the bottom
  corners.
- Model picker: the harness logo, the model name and the reasoning level
  in muted words. It opens upward into one opaque sheet grouped by harness
  with logos (T3 Code: one group per T3 harness; a direct agent: one
  group). Rows and the "Find a model" field are 34 px pills (17 px radius)
  inset 6 px, so the sheet's corner is 24 px (row radius + inset + 1 px
  hairline); the agent menu's 44 px rows make a 29 px sheet. Five models
  per group, then "N more"; the search field shows past ten models, and
  typing anywhere in the sheet goes there.
- Reasoning is its own section under the list (10 px below, no hairline):
  "Reasoning" and, when the step's word shortens it, the level's full
  name share a line; under them the reasoning meter from Settings (steps
  7 to 22 px, inset 12 px to line up with the head). Up/Down move between
  the rows, the meter and the switches. Answers from the agent update it
  in place, and the sheet stays open while it changes.
- A model's on/off options (T3 Code's Ultracode and Fast Mode) are 34 px
  pill rows with a switch (30 x 18 px, 14 px knob) under the reasoning: on is the text colour, except
  Ultracode, which is purple (`--chat-ultracode: #8b5cf6`, the same as
  Settings; 5:1 on OLED black, 4:1 on the light sheet).
  Logos come from `resource://still/logos/`; a missing one becomes its
  letter.
- Every message tells the agent about the whole browser, fresh each time:
  all open slots (up to five, title and address, the one in front marked
  with `*`) and the page in front of the user, so switching slots
  mid-conversation stays correct. The page chip follows the slot in front
  (and navigation inside it); turning the chip off leaves the slot list and
  the page out.
- Dictation: the mic records in the window (getUserMedia, raw samples from
  the audio graph, resampled to 16 kHz mono). With the T3 Code agent it
  uses T3 Code's own dictation (`/api/voice/transcribe` on the local T3
  server, T3's speech model and custom words, a bearer token from
  `t3 auth session issue`) when T3 has a speech model; otherwise, and for
  every other agent, GridAPI's speech/transcribe. Without either the mic is
  hidden. Recording: the field shows the live level as bars scrolling left
  and the time; the mic becomes a filled check (stop and insert, also
  Enter), a round cancel appears on the left (also Esc). "Transcribing"
  shimmers until the words land where the cursor was. Problems show as one
  line above the island.
- Menus grow from their button (190 ms, `--still-ease-out-strong`, from
  97% and 6 px), keep inside the panel, close on Escape (focus returns to
  the button), Tab or a click outside.

## Touch

A touch screen has no pointer to reach the top edge with, so the finger
does what the pointer does. The shared touch rules apply (the finger owns
what it touches 1:1, the axis locks after 8 px of slop, commit at 28 % or a
.75 widths/s flick, release hands the speed to the spring, edges stretch
`.075·d/(d+.35)`). Checked by `tools/check-touch.js`.

- Pull down from the top edge: the bar comes down with the finger
  (`--pull`, 0 to 1 over 96 px, a little more under resistance). Past 28 %
  or with a quick pull it opens; a short slow pull goes back up. A tap on
  the edge opens it too.
- A bar opened by touch stays until a tap or scroll on the page, a swipe up
  on the bar, or 900 ms after a slot is tapped (unless an address is being
  typed or a panel is open). A finger leaves `:hover` wherever it last
  touched, so touch never asks whether the bar is hovered.
- Slide along the bar: the pages move with the finger on the strip, as on
  the phone's bar. Sliding left brings the next slot. Letting go hands the
  position and speed to the strip's spring. Past the first or last slot the
  page stretches toward the finger; far enough past the last, with room for
  another, the "+" shows and letting go opens a new slot.
- Press and hold a slot (500 ms) for its menu. A finger never picks a slot
  up to rearrange it; that stays with the pointer and the keyboard.
- Ctrl+Left and Ctrl+Right move between open slots and stop at either end.
  Text fields keep word navigation. Ctrl+Shift+Left and Ctrl+Shift+Right
  still rearrange a focused slot.
- A horizontal touchpad stroke over a page or the open bar starts one
  continuous slide after 48 pixels of movement. A small nudge leaves the
  page still. Momentum in the same direction cannot advance a second
  slot. Swiping back can reverse a slide while it is moving.
- With the bar hidden, swipe sideways on the page with one finger on a
  touchscreen or two on a touchpad. Swipe left for the next slot, right
  for the previous one. A stroke can move one slot at most. At the ends
  it springs back without creating a tab. Vertical scrolling, pinch zoom,
  horizontal scrollers, images in the viewer and embedded frames keep
  their own gestures. The open bar works over those pages too.
- Hold Ctrl and swipe horizontally on the touchpad to switch tabs even
  over a carousel or frame. The first clear direction locks the gesture.
  A short movement returns to the current tab. Ctrl with a vertical
  touchpad stroke goes Back on scroll up and Forward on scroll down,
  once per stroke. A notched mouse wheel with Ctrl still switches tabs.
- On a touchscreen, move two fingers together up for Back or down for
  Forward. Spreading them, bringing them together or adding a second
  finger mid-drag leaves navigation alone.
- On touch screens the lines between tiles have a 28 px grip.

## Peek
- Shift+click a link opens it in a card over the current slot; it takes
  none of the five. The card is a solid `--still-pill-strong` surface with
  a 16px radius and one soft shadow, over a plain 32% black dim (no blur).
- Its bar holds the site icon, title and host, "Open in slot" and close.
  Esc (unless the page uses Esc itself), a click beside the card, the close
  button or switching slots puts it away.
- Entrance: the dim fades in over 180 ms, the card rises 18px from 96.5%
  scale over 320 ms on `--still-ease`. Exit: 160 ms ease-in, 8px down to 98%.
  Reduced motion keeps only the fades.
- "Open in slot" loads the page in a free slot (or the start page's slot)
  while the card stays in front, then the card grows 3.5% and fades as the
  slot shows the same page. With every slot in use, the slot chooser decides.
- A compact card (380 x 600 px at most) holds a small tool for the page
  behind it: the ad blocker's controls. Its bar shows the tool's title and
  that page's icon and host, never an extension address, and has no "Open
  in slot".

## Site protection
- Right-click a slot, then **Site protection and permissions** (also under
  the utility button). Above the saved permissions sit three rows in the
  same style: Tracking protection ("Turn off" or "Turn on" for this site,
  reloading it), Fast JavaScript (on for sites you know, off for new ones;
  the note says which and why, and switching loads the page again) and Ad
  blocker ("Controls" opens uBlock Origin's panel in the compact peek card,
  in its portrait layout).
- What is blocked and why: `firefox/SECURITY.md`.

## Still Search
- Home and results use Still Music’s shared search field on desktop and
  Android. The 52 px pill stays round as suggestions open 6 px below it.
  The list has a 26 px radius around 40 px pill rows inset by 6 px.
  Whenever the field holds text, a concentric 36 px round clear button sits
  in its right 8 px inset; pressing it clears the query and keeps focus in
  the field. On phones, pulling down at the top of results follows the
  finger on Still Music's rubber band, brightens the pill and ticks at
  44 px, and focuses and selects the query on release (or on a quick flick).
  Home centres the shared 36 px wordmark above the field. The results
  toolbar uses the small home link in its place.
- Switching kinds of results never searches again: page-one answers are
  kept per search and kind for ten minutes, and built result panes are
  kept in memory for the current search so switching between All and Images
  never rebuilds the DOM or re-decodes images. Only All and Images show by
  default on desktop and phone. After an All search, Images are found
  quietly, so the first switch to Images is instant too. On desktop, Images
  use the whole width; the box and the kinds glide there (520 ms, a hair of
  overshoot) instead of jumping.
- In Still Search a picture grows out of its own tile (420 ms) and folds
  back into the current tile (330 ms). The grid stays in place. The frame
  fits the full picture, including small originals. Wheel zoom follows the
  pointer, click toggles between fit and 2.5×, and dragging with the left
  or middle button pans. The percentage is relative to fit. Click it or
  press 0 to reset. Escape or a click outside returns to the grid. The
  arrows and close button are circles. Reduced motion skips the travel.
- On the phone, tap the picture to hide or show the controls. Double-tap
  to zoom at that point or fit again. Pinch around two fingers and lift
  one to keep panning. The point you touched stays under your fingers at
  every touch frame, with nothing eased on top; zoomed in, it follows from
  the first pixel. Past its edges or past the largest zoom it gives like
  rubber instead of stopping. Pinching inward below fit shrinks directly
  under your fingers, uncovers the results and fades the shade; letting go
  closes back to the grid (from fit, or once clearly shrunk when zooming
  all the way out from zoomed in), while a tiny pinch or a small overshoot
  from zoomed in springs back to fit. Let go and it keeps the flick's
  speed, slows like a thrown page and springs back inside its edges and
  zoom range (spring ω 21 to 24, critically damped). While fingers hold
  it, it is one moving layer, sharpened again once it settles. Pulled
  up or down, it hangs from the finger 1:1 and shrinks around it, blending
  its corners from square to the tile's 14 px radius (compensated for
  scale) as it shrinks or opens. Everything after
  the fingers lift (the glide, the spring back, opening and closing) runs
  on the compositor as transform and opacity only, worked out in advance
  and sampled every 1/120 s, so a busy page never slows it. Opening and
  closing crossfade the picture with its tile instead of cropping it.
  While a picture is open the results behind it are not drawn; a pull or
  pinch below fit uncovers them. At fit, swipe sideways to browse, swipe
  up or down or pinch inward to return to the grid. A short pull springs back.
  Back closes the entire gallery in one step. The 48 px controls sit above
  the floating bar.
- Right-click an image in the search grid or viewer for three actions:
  open the image in a new tab, copy its pixels or save it with the file
  picker. The menu shares the slot menu’s shape and uses Still’s icons.
- When the engine already answers the question itself (an answer of at
  least 80 characters, or a topic panel summary of at least 120), there is
  no AI summary: two summaries of the same thing only make you read twice.
  The engine's text gets the AI summary's marks instead (`emphasised()` in
  newtab.js): the topic's name, the query's words where the text has them
  as names (capitalised, not starting a sentence), dates and figures with
  their units, each marked once, in the summary's bold.
- AI summaries always receive today's date, each result's publication date
  when known, and pre-calculated elapsed years for full past dates in the
  snippets, so small models calculate current ages and durations accurately
  instead of copying stale numbers from older snippets.
- For calculations, equations, unit conversions and translations, the summary
  model can opt into a dedicated card inside the summary surface using a
  leading `@math` (`expr`, `result`, optional `steps`) or `@translate` (`from`,
  `to`, `source`, `result`, optional `pron`, `alt`, `note`) directive. Streaming
  holds off on rendering the leading tag so raw markup never flashes, renders
  the card with `tabular-nums` / language header and a one-tap copy button,
  and falls back to normal prose for all other queries or incomplete cards.

## Reading progress
- A slot fills from the left (6% of the text colour) as you scroll down its
  page, and empties as you scroll back. Only pages with at least one and a
  half screens to read count; a new page starts empty.

## Tiles (split view)
- Slots share a window as tiles on a grid of up to three columns and two
  rows. Tiles fill the window edge to edge with square corners; a 1px
  black line between them is the only separation. No ring marks the
  selected tile. Firefox's splitter and page footers stay hidden.
- Drag a slot off the bar and over a page: the page dims (22% black) and a
  preview (13% white with a 55% white inner ring, 14px radius) glides to the
  tile it would get, labelled at its top, below the open bar. Within 26% of
  the left or right edge it becomes a new column on that side (with three
  columns already, it takes the edge column over); in the top or bottom 30%
  of that band, a quarter of the edge column. Within 56px of a line between
  two columns (while there are fewer than three) it becomes a column
  between them. The tiles already there give up what it covers and grow
  back into free space; empty columns close. In the middle: "Open here"
  from another window, "Own window" from this one, "Show on its own" for a
  tiled slot.
- Seams: grab the line between tiles to resize (12px hit area, col-resize
  or row-resize cursor). Each column line moves on its own between its
  neighbours. It stays invisible at rest, shows 16% white on hover after
  120 ms and 45% white while held. Each side keeps at least 240px.
  Double-click glides the two sides back to even over 260 ms. Sizes are
  kept per split across switches and restarts; a new column gets an even
  share and the others keep their proportions.
- A split rides the page strip as one page: switching into or out of it
  slides like any slot, its tiles side by side (and in their proportions)
  the whole way. Moving between the pages of one split does not slide.
- Double slot: a split's pages share one slot in the bar, so five pages
  with one split read as four places. One part per page (icon, title,
  close on hover), in the order the tiles sit, parted by a hairline (24%
  text colour, half the slot's height) that fades beside the hovered or
  current part. The current part has a soft fill (8% text colour). All
  parts are the same width, 4px apart, and each icon keeps the 10px from
  the slot's edge a single slot has. A part under 88px shows its icon
  only, centred. A click on a part shows that page; the double
  slot drags and moves (Ctrl+Shift+Left/Right) as one piece and never
  tears off. Double-click (or Backspace on a part) splits it apart: the
  slots grow out of their parts on the drop spring (surface widening from
  the part's width over 420 ms). Joining, the parts fly in from where
  their slots were (460 ms) and the slot gives a small pop (0.95, 1.03, 1).
  Empty places keep counting pages ("Slot 5").

## Slots arriving from another window
- They settle into the row from where they were let go (or rise in from
  below when they come back on their own), on the drop spring, while their
  page comes up 56px from below over 420 ms. A slot alone in its window can
  be pulled off too; let go anywhere, it goes back to the main window.
- Slot edges are inner rings, not borders: a scaled border breaks into
  visible segments at the corners while a slot is dragged.


## Error pages
- Firefox's error pages (server errors, unreachable sites, certificate
  problems) wear Still's start page palette through a user sheet
  (still-errors.css, registered by still.cfg): canvas #f7f7f5 / #111312
  (OLED #000), text #202220 / #eceeec, muted #6c716d / #959a96. Native controls and certificate
  checks stay intact. The standard certificate warning centers the site
  name and a short explanation above two 44px pill buttons. Go back is
  primary. Show details opens a separate, left aligned panel with the
  original diagnostics. Where Firefox allows an exception, Connect anyway
  (risky) follows the diagnostics and keeps the native safety delay.
  Still shortens the generic English copy only.
- Still's mark replaces the fox, 78px, above the words: four of its five
  bars arrive from the left (620 ms, 60 ms apart); the long middle one
  comes in with them, holds, then slips 128 units right and empties into a
  50% outline (1.3 s), the slot whose page did not arrive. The words rise
  8px into place after it (520 ms). Reduced motion: final state.
- Title 24 to 30px, weight 620, -0.035em. Hints marked by a 10 by 4px bar.
  The main button is ink on the canvas (38px, radius 12px), others use the
  field colour with a hairline edge.
- An empty 5xx answer shows this page instead of a blank one
  (browser.http.blank_page_with_error_response.enabled set off once).

## Asking: one line

When a site asks for something (location, camera, notifications, a passkey),
Still shows one line at the top centre of the page instead of a dialog card:
an icon bubble for what is asked, the site in bold with a short sentence
("github.com wants to know your location", "Sign in to github.com"), then at
most "Not now" and one filled button. A pill like the slots, 46px high.

- No titles, "Learn more" links, checkboxes or keyboard letters.
- Allow is remembered for the site; Not now and Esc only count this time.
- Passkeys read as one sentence: "Sign in to **github.com** as you@example.com ⌄".
  The account opens a small menu with the other accounts and "Use a security
  key". The password field opens in the line only when the site wants to know
  it is you; its own arrow signs in (quiet until something is typed). Wrong
  shakes it red; while checking, a ring turns around the key; after a right
  password Still does not ask again for 5 minutes. "Not now" is a small ×.
  Done: the key turns into a green check, the line shrinks to "Signed in to
  github.com" and goes.
- Prompts with their own fields (saving a password, add-ons) keep a card.
  Device permissions put the microphone or camera inside a 42 px row.
  For a single site, lead with its full name above the request. The native
  remember choice is a Settings switch. Tap the row, press Space or drag
  the knob. Only the decision buttons grant or deny access. Block and
  Allow share the width with 40 px pills, 12 px inside a 32 px corner.
  Firefox owns the device list, previews, warnings and decisions.
- Short confirmations appear at the top centre with the origin and question
  beside the native actions. On narrow windows the buttons wrap underneath.
  The 32 px controls sit 10 px from the edge. The 26 px outer radius puts
  the button and the corner on the same centre even after wrapping.
  The agent notice applies the same rule with 30 px controls and 5 px
  of padding inside the hairline.
  Resend uses a reload icon and a short warning in English and German.
  Site text stays unchanged. Longer prompts and forms keep the centred
  layout. Firefox owns focus, modal behaviour and actions. Forced colours
  stay native.
- Menus under a field are round: rows, the search and suggestions are
  pills, and each sheet's corner is the row radius plus its 6 px inset and
  hairline (saved logins: 42 px rows, 28 px corners).
- Saved logins group exact matches under one site icon and origin. Related
  sites keep the host on each row. Search stays pinned for long lists and
  opens with Show all. Hover gives visual feedback only. A Return glyph
  shows which account a keyboard selection will fill.
  Password edits dismiss the list and Return stays with the page until
  the user explicitly navigates the suggestions.
- The popup's shadow must fit inside `--panel-box-shadow-margin`, or the
  window cuts it off into a grey box.

## Phone (Still for Android)
- Shared tokens: `design/tokens.json` holds the colours per theme, easing
  curves, springs and timings. `npm run tokens` writes the Android tokens
  (`android/.../ui/StillTokens.kt`) and checks that `still-window.css` and
  `still-window.js` still use the same values; `npm run tokens:check` fails
  on any drift. Change a token there and on desktop together.
- The phone speaks the shared Still design (still-ecosystem `DESIGN.md`):
  the canvas is `still-canvas` (OLED #000, dark #050605, light #f2f2ee, the
  built-in pages too), switches are `still-switch-on`, the one red is
  `still-danger`. Every glyph comes from the shared icon set
  (`ui/StillIcons.kt`, copied from `ui/icons`; the app's `Glyph` names map
  onto it). Buttons press to .93; rows, tiles and cards to .98. The sheet
  closes past 35% of its height or at 900 dp/s. Short notices (Bookmarked,
  Slot closed, an update) are the shared toast: a true pill at the bottom
  centre above the bar (just above the keyboard when it is up) and over
  sheets, 3200 ms, 6000 ms with Undo. Headings weigh 650.
- Settings > Devices lists connected devices with a phone or computer glyph,
  a name, when they last synced and Disconnect. Share bookmarks and passwords
  shows the home computer's address and a short code. On a second computer,
  Connect to Home takes both values and offers Sync now and Disconnect.
- Disconnect asks nothing and has Undo. A device is refused at once, as a lost
  phone must be, and what it had agreed on is put back on Undo, so it goes on
  without a new code. A computer that leaves its home tells it only when the
  notice is over (`leaveHome`, `returnHome`, `finishLeaving`), because Home
  forgets its side when told; a Still closed in between tells it at its next start.
- Computers share bookmarks, saved web logins and up to 90 days of visits.
  The laptop checks every two minutes while Still is open. Both computers
  must run Still on the same Tailscale account. A laptop keeps its own
  sessions, tabs and passkeys. Deleting a page travels between computers.
  Clearing all history on a computer stays local to that computer as far
  as other computers are concerned. The phone keeps its existing rules.
  Run `npm run firefox:check-desktop-sync` to test with two temporary profiles.
- The pairing card opens inside the group (240 ms, `--still-ease`): a 20 px
  card, the code on a white 12 px tile 8 px in (concentric), dark round dots
  with rounded-ring corner marks, readable in every theme. The code fades
  up from 96% (320 ms, `--still-ease-out-strong`). "Runs out in 1:42"
  counts down in tabular figures; a code that ran out dims to 18% and offers
  "New code". Pairing turns the card into a round agent-green check that
  draws itself (420 ms) and "Paired with Pixel 10 Pro XL", then it closes
  after 2.6 s. Reduced motion: no movement.
- History: a page last opened on a phone ends its row with a small phone
  glyph (muted, 15 px) and says so to screen readers. Pages from this
  computer carry nothing.
- Sync itself (`StillSync.sys.mjs`): reachable only through `tailscale
  serve` from the owner's tailnet login, a secret per device, logins and
  cookies sealed end to end, tabs never. Checked by `tools/check-sync.js`.
- The phone keeps desktop's extras in a thumb-sized form. A site asking
  for the camera, microphone, location or notifications gets the same one
  line at the top. Allow is remembered, and Not now counts once. Android's
  own permission is asked only after Allow. A long press on a link offers
  Peek, a new slot, copy and share. Images can be saved. Peek is the same
  card with the same entrance, and dragging its bar down puts it away. The
  slot chooser matches desktop. Loading and reading progress
  are one thin bar along the pill's foot, between its round ends: a fill
  across part of a small dark pill read as a colour glitch. On the slot you
  are on a faint track (the title's colour at 12%) shows where the end is,
  so a short fill reads as progress, not a stray line; the fill moves on
  the ring spring. A load runs on to the end and fades (260 ms), then
  reading fades in on the same track. The slot you are
  on shows Close at its far end, opposite the icon (as desktop reveals it);
  closing slides to the nearest page beside it and offers Undo in a toast.
  In the bar the closed slot draws away at once, while the page slides
  away: the pill draws in (to 90%) and fades as it narrows to nothing on
  the room spring, and the pages after it close up; once gone it moves to
  the end of the row. Undo brings it back where it was. Find on
  the page is the first suggestion while you type. Downloads show one line
  with a ring of progress, then Open. A video filling the screen hides the
  bar and the system bars and turns the phone sideways when the video is wide.
- Tapping the lit slot widens it in place into the address bar: the sheet
  rises under it while the bar stays where the slot was and grows to the
  sheet's width, its title giving way to the address (host strong, path
  quiet); star and reload fade in once it is wide. Pulling the sheet down
  shrinks the bar back into the slot the same way. One sheet: Bookmarks,
  History and Settings (the three glyphs) at the top, the lists, and the
  bar at the bottom under the thumb. It uses the same 52 dp search pill
  as the start page, with the site icon in the search icon's place.
  The sheet is not clipped, so the bar can be drawn above it while it
  rises; the lists clip themselves. Opening does not bring the keyboard:
  a tap on the bar does. Typing keeps the sheet's top where it is and
  lifts the bar above the keyboard; suggestions fill from the bar upward,
  what Go does right above it. Bookmarks,
  History and Settings are pages side by side: swipe across the sheet to
  move between them, with the keyboard up as well, and the pill rides
  along with the swipe; drag or throw the pill itself to pick. Reaching
  Settings puts the keyboard away, since it is not for typing.
- The star in the bar fills and pops (1.35 on the overshoot), and a small
  star flies on a curve into the Bookmarks glyph (620 ms, drawer curve),
  landing with a faint tick and a "+1" in the changed colour. Taking the
  star off says so in the toast, with Undo. Reload spins once (600 ms)
  and puts the sheet away; Stop while loading.
- Holding the bar (the system's long press time) raises the page's
  actions above it, one after another 30 ms apart on the overshoot curve,
  while everything above the bar dims: Share, Protection (web pages),
  Copy, and Close page. Slide onto one and let go to use it, or let go on
  the bar and they stay for a tap; a tap on the site icon raises them
  too, back or a tap on the dim puts them away. The one under the finger
  grows 1.14 with a tick; the whole band of the row counts, nearest
  across. Close page is the only red, drawn as the shared close-page icon
  (Still's page pill with a cross), never a plain cross, which reads as
  closing a menu. A quiet line under the bar says the hold is there until
  it has been used three times. TalkBack gets them as the bar's actions.
- The sheet's outline runs over the top and down the sides, never along
  the bottom of the screen. Pulling the sheet up from the bar opens it on
  Bookmarks, the bar following the thumb out of the slot. Theme is the shared picker:
  four round swatches (System split diagonally), the others at 55%, the
  chosen one grown 1.36 on the overshoot curve with a tight 1.5 dp ring,
  its name gliding along to sit under it (300 ms, strong ease-out). The search engine is desktop's logo row with desktop's own logos:
  the others grey at 36%, the chosen one in colour at 1.36x on a spring,
  its name gliding under it, what it means on the phone in a muted line.
  The logos spread across the width like the swatches. Plain SearXNG is
  one of them: SearXNG's own pages from the phone (Still Search's page
  answers while it starts).
- Site icons are the site's sharpest: the largest icon its page names
  (apple-touch-icon, sized links, GitHub's fluid-icon, the web app
  manifest's icons; SVG left out), a square page image (`itemprop=image`,
  Google's 128 px "G"), then /apple-touch-icon.png, then the computer's and
  favicon.ico. A host left with a small icon is asked
  again after a day; small icons from earlier versions were dropped once.
- The page is the whole screen, always: Gecko gets the full height (no
  dynamic toolbar room), so a site's own bottom bar sits at the bottom and
  a video fills down to the edge. Still's bar floats over the page only
  while it is there. Reading down puts it away entirely, and it also goes
  by itself: 2.4 s after arriving on a page, 1.2 s after a thumb leaves
  the edge, 1.6 s after the bar was last touched (a touch on the bar keeps
  it, and catches it on its way out). An open place (Still Search) does
  the same, so it stands alone too; the bottom edge brings the bar back.
- The bottom edge (56 dp above the system's gesture area) can call the
  bar even while it is gone, but a plain tap there is only the page's, so
  a site's own bottom bar or floating island keeps working. The system's
  home bar strip below it is Android's alone: a swipe there (going home,
  or half way and back) neither calls the bar nor keeps it. A swipe up
  from the edge is the bar's own pull, in one swipe: the page lets go,
  the bar comes and the sheet rises under the thumb from the first move,
  opening on a flick or past 30% and going again otherwise, exactly as
  pulling it from the bar. Sliding along
  the edge brings the bar (the slots rise one after another outward from
  the thumb, each on its own part of the entrance, the far ones starting
  up to 42% later, the shade fading in under them) and is the bar's own
  sideways swipe from the first move: the page is let go, the pages ride
  with the thumb, the light hands over between slots, and letting go
  lands on the next page or springs back, on the same thresholds and
  springs. No slot lights up under the thumb on the way and nothing is
  picked on release. Going away, the far slots leave first.
- The sheet goes on below its bottom edge, so a pull past the top or the
  spring's landing never shows a black band under it. No back and
  forward: the system's back gesture does that.
- Haptics on every control (still-ecosystem DESIGN.md, Haptics), through
  `Haptic` in `ui/Feel.kt` and the system's constants, so the touch
  feedback setting is respected: buttons, pills and rows tap lightly as
  they go down; a switch plays Android's TOGGLE_ON or TOGGLE_OFF on each
  flip (CONTEXT_CLICK before Android 14; never CLOCK_TICK, which Pixels
  barely play; its row does not also tap); segments, theme swatches, the
  engine choice and colour swatches tick on each change (SEGMENT_TICK,
  CONTEXT_CLICK before 14); tapping the current slot or an open place taps, another
  slot ticks; the status bar and the start page's box tap; closing a slot
  confirms; long presses, thresholds and drops keep their own. Every tap
  comes as the finger goes down (`pressRow`, `pillPress`, `tapClick`).
  Gestures (`Feel`) use the system constants too, never a raw vibration
  and never a buzz while dragging: SEGMENT_TICK when something settles,
  GESTURE_THRESHOLD_ACTIVATE when a threshold arms and _DEACTIVATE if it
  is pulled back short, LONG_PRESS when a hold fires.
- Back is predictive (manifest `enableOnBackInvokedCallback`, `BackFollow`
  in `ui/Back.kt`): the address sheet, What's new, every card (long press
  menu, slot chooser, Protection, Peek, the ad blocker's panel), the find
  bar and the lifted search follow the back swipe and show what is behind
  before you let go; a short pull springs back on DROP. Every sheet and
  card is the one shared sheet: grab handle (`SheetHandle`), drag down from
  anywhere to close past 35 % of its height or at 900 dp/s, DROP spring
  back. Cards that hold a web page (Peek, the ad blocker) leave the drag
  to the page and close by back, their handle row or the close button.
- Switches you can grab (`StillSwitch` in `ui/Sheet.kt`): the row's tap
  still flips; holding the knob widens it 6 dp toward the middle, sliding
  moves it 1:1 with the track blending to green, crossing the middle ticks,
  and letting go lands on the nearer side or where a 300 dp/s flick sends
  it, on the overshoot curve. One flip per gesture; a gesture that starts
  vertical scrolls the settings instead.
- Show how far you have read starts off on the phone (desktop keeps it on).
- Swiping across the sheet's pages ticks as each page takes over.
- Holding a slot in the bar picks it up (scale 1.035 over 240 ms, a
  click): it follows the finger along the row, pushing back softly past
  either end, and the others step aside on ROOM_SPRING with a tick as
  each place changes. Let go and it settles into its place on DROP_SPRING
  with a notch; the row takes the new order in that same frame, and each
  slot keeps its page, picture and saved state. Only pages change place,
  among pages; the open place lifts too but only gives a little under the
  finger (22%) and flies back on release. TalkBack offers Move left and Move right. Swiping between
  pages goes to the slot beside, the open place included.
- The row is elastic, with no gaps: pages sit side by side from the left
  and exactly one open place (Still Search) follows them; the other free
  slots are not shown. When the open place gets a page, a new open place
  grows in after it on the room spring (the pages make room, the row stays
  full width), until all five hold pages. A closed page narrows away and
  the rest close up. Pages saved with gaps close up on start. Each slot
  keeps 3 dp of air either side, gone with it (the bar's edge is 5 dp). Holding no longer opens the sheet; a tap does.
- A page is never open twice (on the computer see "A page is not opened
  twice"). Going to an address another slot already
  shows (address bar, Still Search, a link that opens a new window,
  another app) switches to that slot: the light glides there, the bar
  shows, a segment tick. The same page ignores its #part, a closing
  slash, www. and http or https (`Slots.showing`).
- The + of an open place you are not on starts its slide and, 120 ms in,
  the search starts to lift: one motion, not a slide and then a lift. The
  strip's picture of the open place lifts in step with the real one, so
  when the strip hands over nothing jumps.
- The keyboard goes with the search box every way it settles (a slow drag
  held down, a throw, the list pulled past its top, a tap on the empty
  space, Back): focus leaves the field before the field is switched off,
  and the window is asked to hide the keyboard directly as well. Drawn all
  the way down to rest, it counts as settled at once, even when the
  release never arrives (the list under the finger used to vanish as the
  box reached rest, which cut the drag off and left the keyboard up).
- An open place uses the shared Home and search component from Still Music
  (still-ecosystem/ui/COMPONENTS.md). Centre the five bars and Still in
  Inter 650 at 36 dp over the 52 dp pill. The field keeps its height,
  16 dp gutters and 600 dp width limit while it moves. Use 16 sp Inter
  and a muted 20 dp search icon on a flat 7% mix of text over canvas.
  Press takes it to 10%. Focus lights the icon and the 1 dp accent edge.
  Tapping the pill, or the + of an open place,
  lifts that same pill to the top on DROP_SPRING while the brand rides up
  and fades and the keyboard comes. A swipe up does it by hand: the pill
  follows the thumb all the way (resisting past the top), with a firmer
  tap where letting go will finish (30% of the way, or a throw) and again
  if it is pulled back short;
  short of it, it sinks back on ROOM_SPRING. A swipe down at rest only
  stretches the page on an elastic (it gives up to 120 dp, harder the
  further you go) and lets go with a tick and a small bounce (damping
  .42). One shared account of what is playing (`Pulse` in `ui/Feel.kt`)
  keeps fast swipes felt: a weaker haptic never cuts a stronger one short
  (each new one cancels the one playing), and a flick that finishes
  before its line was crossed by hand still taps. Under it your sites wait as their own icons, large, with
  their names (no cards; bookmarks first, then the most opened), and typing
  turns them into suggestions. A swipe down (or a list pulled past its
  top) brings the pill back down with the thumb, notches rising in
  strength; past 30% it settles, short of it it springs back up. Back, or
  a tap on the empty space with nothing typed, settles it too; what was
  typed stays in the box.
- Still Search on the phone is the computer's own results page
  (firefox/extension/newtab.*), copied into the app at build time with
  `android/app/src/phone-search`. SearXNG runs inside the app: the
  computer's pinned SearXNG and launcher, with the computer's settings, on
  Python from Chaquopy (`android/app/src/main/python/still_search.py`,
  `web/LocalSearch.kt`). It starts when the app opens and serves on
  127.0.0.1:48230, the same address as on the computer. While it starts,
  or when all its engines fail, phone-engines.js answers instead: DuckDuckGo
  and Bing (web), DuckDuckGo (images, videos, news) and Wikipedia, without
  cookies, in SearXNG's JSON. Settings shows which of the two is answering.
  Nothing may leave the page waiting: questions to the app go by the page's
  own native message or, failing that, through the background script's
  port, each with a short limit, and the settings from last time answer at
  once. Problems are reported to the computer with the crash reports.
  msgspec has no Android build anywhere, so `android/tools/build-msgspec-wheel.sh`
  builds one into `android/wheels/`. The computer only supplies the
  engines added in its Settings and the summary model's address
  (`/v1/search/config`), which the phone keeps for when the computer is off.
- Summaries on the phone itself: Gemma 4 (E2B by default; E4B, 3.7 GB,
  writes better) runs with LiteRT-LM (`web/OnDeviceModel.kt`). Phones with
  a Google Tensor chip Gemma was built for (G5, G6) get that build, 3.2 GB,
  on the chip's NPU; the rest get the general one, 2.6 GB, on the GPU, else
  the CPU. Speculative decoding is on where the model allows it, thinking
  is off. Measured on a Pixel 10 Pro XL with a real summary prompt: NPU,
  first words 0.44 s and done in 2.85 s; GPU 1.5 s and 5 s; CPU 3.1 s and
  6.4 s. LFM3 1.7B (LiteRT-LM) was slower there (6.6 tokens/s on the GPU
  against Gemma's 13.5 without speculative decoding), so it is not offered.
  `web/ModelBench.kt` measures model files from USB debugging only. Settings, under AI summaries, downloads it
  once over Wi-Fi with the phone's own progress notice, needs 1.5 GB to
  spare beyond it, and removes it with one tap. The computer's model still
  answers first: when it has not started answering within 4 s, answers with
  an error, or there is none, Gemma writes the summary, and the computer
  rests for 90 s so follow-ups go straight to the phone. The page asks the
  app for the answer as it grows (`gemma-start`, `gemma-read`,
  `gemma-stop`) and streams it out as the same server events the computer
  sends, so newtab.js is unchanged. The model leaves memory after 3 minutes
  unused. Nothing leaves the phone. "Phone first" in Settings turns it
  round: Gemma answers, and the computer only when Gemma cannot start.
- Dark pages on the phone are the computer's (`dark-pages.js` with Dark
  Reader, copied into the app's extension at build time): the app tells the
  extension its theme, which every page gets before anything else runs
  (`assets/still-ext/dark-phone.js`), so nothing flashes white. Settings >
  Browsing > Pages follow your theme turns it off. Wikipedia and its sister sites get
  their own night theme instead of Dark Reader, on both.
- Results on the phone swipe sideways between All, Images, Videos and
  News, as tapping their names does: the results follow the finger, the
  underline glides between the two names, the first and last kind give
  like a rubber band (0.22), and a release past 22 % of the width or a
  quick flick (0.35 px/ms) goes on, the old results leaving in the swipe's
  direction (70 to 130 ms, quicker for a faster flick) and the new ones
  arriving from the other side (320 ms, Still's ease). Up-and-down
  scrolling stays the page's own (`touch-action: pan-y`); swipes that
  start in a field, in something that scrolls sideways or in the image
  preview are left alone.
- The results' bar gives the page the room: Still's mark sits beside the
  field only at the very top and folds away (width, fade and a 0.6 scale,
  320 ms) as the page leaves the top, so the field takes the width. Reading
  down, the field steps up out of view after 28 px; 28 px back up brings
  it back as just the field (360 ms, Still's ease; a fade with reduced
  motion). With its suggestions open it stays. The four kinds share the
  width evenly (space-evenly), each its own name's width, 15 px.
- That swipe stays at the screen's full rate. The finger's position is
  applied once per frame on a layer of its own (only while moving), the
  names' positions are measured once per swipe, and the kinds beside the
  one shown are fetched as soon as a sideways swipe begins. The new kind is
  built while nothing shows, then slides in as one piece (no one-by-one
  entrance). Only the first screens are built at once (24 images, 14
  results, 8 videos, 12 news); the rest follow a dozen at a time when the
  phone is idle. Results enter by sliding and fading only (the computer's
  clip unrolls every result on each frame). Measured on the Pixel 10 Pro
  XL: switching kinds used to stop for 80 to 150 ms; now it stays under
  42 ms between frames once a kind has loaded.
- Still runs at the screen's highest rate (120 Hz on the Pixel) while a
  finger is down, a page scrolls or a fling coasts: its window and the
  pages' surfaces ask Android for it (`ui/Smooth.kt`), and stop 1.2 s after
  the last movement, so a still page lets the display slow down and save
  the battery. Left alone, neither asked, and a fling or an animation after
  the finger lifted could drop to 60.
- Still can be the phone's browser: Settings > Browsing > "Make Still your
  browser" asks Android (its own dialog; its list of default apps after
  two refusals), and then only says "Still is your browser". A link from
  another app, like a page's link that would open a new tab, goes into the
  first free slot; with all five in use, the slot chooser asks which one to
  replace, as on the computer. That holds when the link starts Still too:
  it waits for the screen and asks then, never replacing a slot unasked. A
  rebuilt activity, one reopened from recent apps, or one rebuilt after an
  update does not open its link a second time.
- Updates are the last group in Settings, as in every Still app
  (`sync/Updater.kt`). Tap "Still 0.14.4, up to date" to check. Keep
  "Checking" visible for at least 600 ms. The shared `StillUpdateRow`
  puts a muted icon beside "Update ready, 0.14.5", up to three lines of
  notes and the live status. Only the words wrap. Centre Install at the
  right, with a progress ring inside while downloading. After a failure
  the pill says "Try again". Desktop uses the same layout with "Restart
  to update". Sync both versions with `node firefox/tools/sync-ui.js`.
  "Update by itself" (on by
  default) downloads quietly on Wi-Fi and installs only when Still is not
  on screen. Builds come from the paired computer, or with none from the
  newest `android-*` GitHub release (`publish --github`, never run unasked),
  asked with nothing but "Still/<version>". Every build must match its
  sha256 and Still's signing key, and the running build is kept. "Go back
  to the previous version" folds open under the row. When the computer has
  prepared the way back (`npm run android:publish -- --rollback`: the
  previous release's commit built in a worktree on the AI Drive with a
  versionCode above the published one, served at `/v1/app-back.apk`), the
  fold offers "Go back to 0.12.2", which installs like an update and keeps
  everything. Otherwise it says plainly that Android only installs an older
  build after Still is removed, and saves the kept build to Downloads. The
  next release has to go past the way back's versionCode; publish refuses
  until it does, and then drops the way back.
- What's new (`ui/WhatsNew.kt`, the phone's form of `StillUI.whatsNew`):
  the first open after an update raises the sheet once, over everything:
  a muted "What's new", "Still 0.13" big, the summary, headline features as
  16:10 pictures or silent loops (radius 14) with a green New tag, then
  New (green plus), Changed (amber `changed` token, pencil, the old way
  struck through, an arrow, the new way) and Removed (red minus, struck
  through). Parts rise 10 dp one after another (80 ms, then 45 ms apart;
  none with reduced motion); one Continue pill, and a swipe down (35 % or
  900 dp/s), Back or the scrim close it. A "What's new" pill on the
  version row opens it again. The notes live in
  `android/whatsnew/<version>/whatsnew.json` with their pictures; publish
  copies them beside the build, desktop serves `/v1/app/whatsnew`, GitHub
  releases carry them as `still-android-whatsnew.json`, and the phone keeps
  them so they show offline. Without notes the old "Updated" toast stays.
- YouTube on the phone is the computer's YouTube made for one hand
  (`assets/still-ext/youtube-phone.js` and `.css`, on m.youtube.com):
  OLED black with #f1f1f1 and #aaa text and #292929 edges from the first
  paint, YouTube's dark palette even when YouTube is set to light, no ads.
  The home page opens with Still's header in place of YouTube's bar: the
  #800000 glow, the wordmark, one round search field (the arrow appears
  with text) and the five feeds as pills, Normal, Selective, Music,
  Subscriptions and History, also switched by swiping the feed sideways
  (the same feel as Still Search's kinds). The light pill is one shape: it
  slides to a tapped feed (240 ms, the segment curve) and rides along under
  the finger while you swipe, each word dark exactly where the pill covers
  it. The feed follows the finger every frame; a flick or a pull past 28%
  of the width changes feed, anything less springs back. Normal keeps YouTube's own feed
  under the header without its chips and Shorts shelves; the other four are
  Still's own list, one column of 16:9 pictures with 12 px corners, the
  channel's face, the title in two lines and the channel, views and age.
  Selective and Music read the computer's channel lists (src/main.js,
  built into `channel-catalog.json`) through YouTube's public channel feeds
  in the extension's background page, six at a time, kept 15 minutes and
  across restarts, newest first and one channel after another; Selective
  adds one of YouTube's own AI picks after every six. Subscriptions reads
  the channels you follow the same way, after YouTube's newest few; History
  is YouTube's, with the red watched bar. A feed shows what it had at once
  and updates in place; shapes shimmer only the first time. The feed is
  remembered on the phone. Watching stays focused: under the video only
  its details and the comments, nothing recommended under it, after it or
  over it when it pauses. As on the computer, under the title and buttons
  comes the description in a box (12px corners, white at 10%, 12px in):
  the date in bold (the views and age already stand under the title), the
  text with its links in three lines and "mehr"/"more" (in YouTube's
  language), a tap opens it all; times in it seek the video. YouTube's own
  "more" under the title opens this box instead of its sheet. Then the
  comments, YouTube's own panel (replies, likes and writing work as
  YouTube made them) opened once per video and laid into the page under
  the box instead of over it, the pinned player and YouTube's bar staying
  above as they scroll underneath. "Kommentare 200" is the heading (20 px,
  bold), the field to write one a true pill at a 6% fill, the comments 10
  px apart above and below whether or not they have replies. Replies open
  from the reply count in the row with the likes, so no line of its own:
  with replies it keeps the colour of the like and dislike icons beside
  it (never blue) and gets a small chevron, a tap opens them under the comment (YouTube's own button,
  hidden) and turns the chevron up (240 ms), the next folds them away.
  Further "more replies" inside an open thread are a quiet link in the
  comment's light grey.
  The comment's menu has the buttons' #aaa at 20 px. More load
  only as the end of the list comes within two and a half screens.
  Built-in pages may send the app native messages only with
  `nativeMessagingFromContent`, which the extension asks for.
- Typing in the sheet: the first row is what Go does (search with the
  chosen engine, or open the address), then at most five pages ranked as
  desktop's suggestions are, with the typed words in bold, then "Find on
  this page".
- Site protection: Protection in the bar's hold (only for web pages) raises a card like the slot chooser, opaque so nothing
  shows through, with the slot bar tucked away: "Site protection" and the
  host, a round close at the top right, then Settings' rows straight on
  the card (no card inside the card), a hairline between them. Tracking protection is a switch, the whole
  row ("Trackers can't follow you on github.com" or "Off for github.com.
  Trackers can follow you here"); it moves at once, the page loads again
  and the card stays. Ad blocker is a row with a chevron (uBlock Origin)
  that raises its own panel in a card with a close button, where its
  power button pauses it for the site. Outside the card or Back closes it.
  The slot chooser has the same opaque card and round close (no Cancel).
- Error pages wear the app's own theme (OLED #000, dark #111312, light
  #f7f7f5, the app's text and muted greys) and Inter, the same file the app
  uses. Everything is centred: Still's mark (the middle bar slips out, the
  page that did not arrive) and the words a little above the middle, the
  site as a small pill under them. The one thing to do is a full-width
  52px pill at the bottom, just above where the slot bar shows, so a thumb
  reaches it and the bar never covers it. If a page ever loses its details,
  it still takes the last theme it was given (else OLED, or light when the
  phone is light) and the failed address.
- HTTPS-only notice: an error page kind of its own, "This site has no
  secure version", with Go back as the main button and a quiet "Continue
  to HTTP site" under it (no fill, muted). It only works as a tap on the
  notice for that page.
- Switches are desktop's: track the text at 18% when off, the agent green
  when on (#34805c light, #84d6aa dark, OLED's deeper #1fa35c), and a white
  knob with a soft shadow.
- The status bar continues the page: it carries the colours of the page's
  top edge, left to right in 12 stops (each the average of its twelfth of
  the width over the first rows), so a header, YouTube's red glow or a
  gradient reaches the top of the screen without a band. A new page, a load
  settling (looked at again 1.4 s after loading ends) or another slot fades
  over 280 ms; with the sheet open or on an open place it is the theme's
  canvas.
- Scrolled, the page itself goes up behind the clock, sharp and fully
  see-through, as in a native app: no strip, no blur, no veil
  (`ui/PageView.kt`). At its top it rests below the clock; the first pull up
  moves the page there under the finger, then it scrolls on. A flick carries
  through both at one speed, and a page coasting up to its top comes back
  down on a spring. A site whose header (or dialog) stays at the top keeps it
  below the clock, with the header's colour behind the clock, so nothing you
  tap is ever covered (`still-ext/ends.js` says which). One whose header
  steps away as you read (Still Search's field) goes up once it is gone and
  comes down again with it. Part way down a page with a fixed header
   the bar has one plain colour, never stripes of what is passing. The
  clock and icons go light or dark by what lies right behind them, the
  page's margins aside, with a margin of their own (dark icons above 62%
  brightness, light ones below 52%).
- Pages stretch past their ends, as Android's own lists do: pull down at
  the top or up at the bottom and the page grows away from that edge with
  the finger (at most 12% of its height, rubber-banded, so it slows as you
  pull), then springs back on release (ω19, ζ1, no bounce). The page tells
  Still at touch down whether it, or the scroll box under the finger,
  stands at an end; sideways drags, two fingers and the bottom edge never
  stretch.
- Slot pills are desktop's solid tints, no blur: a slot is the pill colour
  (OLED black at 96%, dark #171918 at 92%, light #eaebe7 at 95%), and the
  light of the slot you are on lies on top of that fill (white at 7% in
  OLED, 9% dark, 96% light), never in place of it. An open place is the
  pill colour at 70% with its dashed outline.
- TikTok: a TikTok someone sends you (vm.tiktok.com, /@name/video/…,
  picture posts too) opens in Still's own player instead of TikTok's phone
  page, which only shows a still frame and "Watch on TikTok". OLED black
  like YouTube: the video centred and whole, a 76px round play button in
  the middle, and under it the creator (avatar, name, @handle), the caption
  in two lines with More, the sound, and a seek line with times. One tap
  plays it from the start with sound; at the end it stops on a replay
  button. Nothing comes after it: no feed, no next video, no app prompts
  (TikTok's own scripts don't run on these pages). If the video cannot
  load, the page says so with "Load again" and "Show TikTok's page".
