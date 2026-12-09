# ASCII Saver

A Windows tray app that shows an ASCII screensaver on every monitor after a set idle time.
Modes: your own videos (pre-converted to ASCII-ready clips on import), Mystify, Digital rain,
Plasma, Starfield, Fire, Pipes (the old Windows 3D Pipes), and Shuffle.

## Run it
Download the latest zip from the GitHub Releases page (built automatically on every push to `main`),
extract it and run `ASCII Saver.exe`. It lives in the system tray; click the tray icon for settings.

## Project layout
- `main.js` - main process: tray, settings storage, idle timer, fullscreen windows, ffmpeg conversion queue
- `preload.js` - bridge between pages and the main process
- `src/engine.js` - WebGL ASCII renderer and all scenes (Mystify, rain, plasma, starfield, fire, pipes, video)
- `src/settings.*` - settings window; `src/saver.*` - fullscreen screensaver page
- `src/transition.js` - the Marathon-style box animation; `src/overlay.*` / `src/exit.*` - its live load-in and exit windows
- `src/nowplaying.js` - the ASCII now-playing widget (album art + track info)
- `helpers/winhelper.ps1` - PowerShell helper: fullscreen detection and Windows media info
- `.github/workflows/release.yml` - builds the zip and publishes a GitHub Release on each push
- `assets/` - icons; `test/` - screenshot harness, CPU benchmark, stand-in helper for non-Windows tests (not packaged)

## Build
    npm install
    npm start          # run from source
    npm run pack       # writes dist\ASCII Saver-win32-x64

On Linux/macOS, install the Windows ffmpeg first: `npm_config_platform=win32 npm_config_arch=x64 npm i ffmpeg-static`.
Settings and converted videos live in `%APPDATA%\ascii-saver`.
