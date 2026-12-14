# ASCII Saver

A Windows tray app that shows an ASCII screensaver on every monitor after a set idle time.
Modes: your own videos (pre-converted to ASCII-ready clips on import), Mystify (the modern Windows one), Digital rain,
Plasma, Starfield, Fire, Pipes (the old Windows 3D Pipes), and Shuffle.

## Run it
From the GitHub Releases page (built automatically on every push to `main`), either:
- **Install:** download `ASCII-Saver-Setup-vX.Y.Z.exe` and run it. It installs for your Windows account
  (no admin prompt) into `%LOCALAPPDATA%\Programs\ASCII Saver`, adds a Start menu entry and an
  uninstaller in Settings > Apps, or
- **Portable:** download the zip, extract it anywhere and run `ASCII Saver.exe`.

It lives in the system tray; click the tray icon for settings.

**macOS:** the releases also have `mac-arm64` (Apple Silicon) and `mac-x64` (Intel) zips. See
[mac/README.md](mac/README.md) for installing and what works differently there.

## Updates
The app checks this repo's latest GitHub Release 20 seconds after it starts and every 6 hours.
When there's a newer version it downloads the zip (checked against GitHub's SHA-256), waits until
the screensaver isn't running, then closes, installs the new files over its own folder and
starts again (a "updated" notice appears by the tray). Turn it off with "Update automatically"
in Settings > general; "Check for updates" there (or in the tray menu) works either way. Every
step goes into Show log. Releases are tagged `vX.Y.Z` from `package.json`'s version, so bump the
version for an update to reach installed copies.

## Plugins
Extra modes can be added as plugins: `.js` files in the plugins folder (Settings > "Open plugins
folder", `%APPDATA%\ASCII Saver\plugins`). They show up in the mode list with a "plugin" tag.
Start from `plugin-template/example-plugin.js`; `plugin-template/README.md` explains the API.
The built-in modes in `src/scenes/` use the same format.

## Project layout
- `main.js` - main process: tray, settings storage, idle timer, fullscreen windows, ffmpeg conversion queue
- `preload.js` - bridge between pages and the main process
- `src/engine.js` - WebGL ASCII renderer, video playback and the scene registry
- `src/scenes/*.js` - the built-in modes (Mystify, rain, plasma, starfield, fire, pipes), one file each
- `src/plugins.js` - loads plugins from the plugins folder; `plugin-template/` - example plugin and API docs
- `src/settings.*` - settings window; `src/saver.*` - fullscreen screensaver page
- `src/transition.js` - the Marathon-style box animation; `src/overlay.*` / `src/exit.*` - its live load-in and exit windows
- `src/nowplaying.js` - the ASCII now-playing widget (album art + track info)
- `helpers/winhelper.ps1` - PowerShell helper: fullscreen detection and Windows media info
- `helpers/update.ps1` - installs a downloaded update after the app closes, then restarts it
- `.github/workflows/release.yml` - builds the zip and the installer and publishes a GitHub Release on each push
- `installer/installer.nsi` - the installer (NSIS)
- `mac/` - the macOS build script, its Info.plist additions and Mac instructions
- `assets/` - icons; `test/` - screenshot harness, CPU benchmark, stand-in helper for non-Windows tests (not packaged)

## Build
    npm install
    npm start          # run from source
    npm run pack       # writes dist\ASCII Saver-win32-x64

On Linux/macOS, install the Windows ffmpeg first: `npm_config_platform=win32 npm_config_arch=x64 npm i ffmpeg-static`.
Settings, converted videos and plugins live in `%APPDATA%\ASCII Saver`.
