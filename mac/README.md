# ASCII Saver on macOS

There are two Mac downloads on the GitHub Releases page; pick the one for your Mac's chip
( > About This Mac):

- **Apple Silicon** (M1, M2, M3, M4 and later): `ASCII-Saver-mac-arm64-vX.Y.Z.zip`
- **Intel**: `ASCII-Saver-mac-x64-vX.Y.Z.zip`

## Installing

1. Unzip it and drag **ASCII Saver** into **Applications**.
2. Open it. The app isn't signed with a paid Apple Developer ID, so macOS stops it the first
   time ("Apple could not verify..."). Open **System Settings > Privacy & Security**, scroll
   down and press **Open Anyway** next to ASCII Saver, then confirm.
   If macOS says the app "is damaged", run this once in Terminal instead:
   `xattr -dr com.apple.quarantine "/Applications/ASCII Saver.app"`
3. It runs in the menu bar (top right), not the Dock. Click its icon for Settings.

## What's different from Windows

Works the same: idle timer, all modes, videos, plugins, the load-in and exit animations,
multiple monitors, start at login.

Not on macOS (they use Windows features), hidden in Settings there:
- not starting over fullscreen videos or games
- hiding open windows while it runs
- the "what's playing" widget
- the HDR screenshot settings

The **Boxes** load-in shows your desktop inside the boxes only if ASCII Saver may record the
screen (System Settings > Privacy & Security > Screen Recording). Without that it starts from
black; it never asks on its own.

**Updates** aren't installed automatically on Mac. When a new version is out, Settings (and the
menu-bar menu) says so, and its button opens the download page.

## Building it yourself

On a Mac with Node.js: `npm ci`, then `mac/build.sh arm64` or `mac/build.sh x64`.
