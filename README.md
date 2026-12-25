# Still Browser

Still is a calm, open-source Chromium browser built around five fixed browsing slots. It keeps a small working set visible, restores it between launches, and avoids the usual ever-growing tab bar.

[![CI](https://github.com/Hot-Sweeper/still-browser/actions/workflows/ci.yml/badge.svg)](https://github.com/Hot-Sweeper/still-browser/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

## Highlights

- Five persistent slots with drag-to-reorder behavior
- Middle-click and incoming web links use an empty slot or ask which slot to replace
- Back, forward, reload, hard reload, and address-search shortcuts
- A bundled, loopback-only SearXNG instance as the default search engine
- Type `editor` for a blank writing page. Reloading keeps the draft in that tab. Press Ctrl+S to save a text file before closing it.
- Type `timer` to set a countdown or `stopwatch` to time something. Keep the tab open. Suspended tabs may sound late.
- Type `learn` to manage the channels allowed in the balanced feed and on YouTube Home; optional suggestions are discovered from local watch history
- Downloads view with pause, resume, retry, reveal, and recovery support
- YouTube video, audio, and thumbnail downloads through a verified bundled `yt-dlp` (the Windows build; not on Firefox yet)
- Per-site camera, microphone, location, and notification permissions
- Light, dark, and system themes
- External application links (`mailto:`, Zoom, Teams, Spotify, and similar) require confirmation
- Windows-only first-run migration for Opera GX bookmarks, history, cookies, and compatible extensions

## Install a release

Download the newest build from [GitHub Releases](https://github.com/Hot-Sweeper/still-browser/releases):

- Linux: use the portable `.AppImage`, or install the `.deb` on Debian, Ubuntu, or Linux Mint.
- Windows: run the portable `.exe`.

Still keeps itself current: **Settings, Updates** shows the version (press it to check), and **Update by itself** downloads new builds quietly and installs them when you close Still. The build before stays, so you can go back. A copy run from source says so there and stays with Git.

On Linux, `still install` (or `node firefox/launcher.js install`) copies this build to `~/.local/share/still/app` and points the `still` command at it, which lets it update.

To publish a release (maintainers): `npm run release:desktop -- --notes "First line|Second line"` builds and signs `build/releases/still-desktop-<platform>-<build>.tar.gz` with its manifest; `--publish` uploads both to the `desktop-v<version>` GitHub release. The signing key is `~/.config/still/release-key.pem` and never goes into the repository.

Each version can carry a "What's new" in `firefox/whatsnew/<version>/whatsnew.json` (everyday words, pictures beside it; English, with the same in German under `de`). Still shows it once on the first start after an update, and again from Settings, Updates. When it exists, the release takes its notes from it and `--notes` is optional.

FFmpeg is recommended for merging high-quality YouTube video/audio streams. Install it with your operating system's package manager and ensure `ffmpeg` is on `PATH`.

## Run from source

Requirements:

- Node.js 22.12 or newer
- npm 10 or newer
- Git

```bash
git clone https://github.com/Hot-Sweeper/still-browser.git
cd still-browser
npm ci
npm start
```

`npm ci` downloads the official `yt-dlp` executable for the current platform and verifies it against the release's SHA-256 checksum before storing it under the ignored `build/vendor` directory.

`npm start` and packaging builds also prepare the pinned SearXNG sidecar. Its official source archive is checksum-verified and shipped beside the executable. Python 3.10 or newer is required only to build the sidecar; release packages include their own runtime and do not require Python or Docker.

## Keyboard and mouse controls

- `Ctrl+L` — search or enter an address
- `Ctrl+T` — use the next empty slot
- `Ctrl+W`: close the current slot
- `Ctrl+Shift+T`: bring back the slot you closed last
- `Ctrl+Z`: the Undo a notice offers, while it is there
- `Ctrl+1` through `Ctrl+5` — switch slots
- `Alt+Left` / `Alt+Right` — back / forward
- Mouse Back / Forward buttons — back / forward
- Middle-click a link — open it using the same slot chooser as an incoming URL
- Drag a slot off the bar to a page's edge or corner — show it beside the current page as a tile, in up to three columns (drop on the line between two columns to put it in between); let go in the middle to open it on its own. Drag the line between tiles to resize them; double-click it to even out its two sides. Tiled slots merge into one double slot in the bar with both icons (click a half to show that page); double-click it to split the tiles back into separate slots
- Shift+click a link — peek at it in a card over the current slot; `Esc` closes it, "Open in slot" keeps it
- `Ctrl+R` or `F5`: reload (a slot stuck grey loads its page again)
- `Ctrl+Shift+R`, or right-click a slot and pick **Reopen slot**: reopen it fresh in a new process, past the cache, keeping its place, tiles and back history
- `Ctrl+Shift+R` — hard reload without cache
- `Ctrl+,`: open Settings, and close it again (a web app that uses the key keeps it)
- `Ctrl++` / `Ctrl+-` — zoom only the active page
- `Ctrl+0` — reset the active page to 100%

Move the pointer to the physical top edge of the window to reveal the slot rail. On a touch screen, pull it down from the top edge instead, slide along it to move between slots (two fingers on a touchpad do the same over the open bar), tap the page to put it away, and press and hold a slot for its menu. Double-click an occupied slot to edit its address (a double slot splits apart instead; Enter on one of its halves still edits it), or click an empty slot to search immediately.

## Build packages

```bash
npm run check
npm run pack
```

Platform-specific distributables:

```bash
npm run dist:linux
npm run dist:win
npm run dist:mac
```

Linux builds produce AppImage and Debian packages. Windows packaging additionally requires the .NET 8 SDK to compile the small native mouse-navigation helper. macOS source support is included, while automated release artifacts currently target Linux and Windows.

## Platform notes

Still stores each device's browsing profile locally; cloning the repository synchronizes the application code, not private cookies or history.

Still Search listens only on `127.0.0.1`, generates an on-device instance secret, proxies result images, disables SearXNG metrics and remote autocomplete, and excludes Google-family engines. SearXNG remains a metasearch engine: queries leave the device only for the independent upstream engines needed to retrieve results.

- Windows profile: `%APPDATA%\Focus Slots` (kept for compatibility with early Still builds)
- Linux profile: `~/.config/Still`
- macOS profile: `~/Library/Application Support/Still`

Opera GX migration runs only on Windows because Opera GX's profile encryption uses Windows DPAPI. It reads from the default Opera GX profile and never writes to it. Imported cookie values are decrypted in memory and immediately stored through Chromium's cookie API.

Electron supports only a subset of Chromium extension APIs. Content-script extensions generally work after migration, while browser-toolbar popups and Opera-specific APIs may not.

## Development

The main process and platform integration live in `src/main.js`. The browser shell is implemented in `src/index.html`, `src/renderer.js`, and `src/styles.css`. Website content runs in isolated Electron webviews using the persistent `persist:still` session.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the development workflow. Please report security issues according to [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
