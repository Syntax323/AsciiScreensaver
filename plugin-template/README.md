# ASCII Saver plugins

A plugin adds a mode to ASCII Saver. It shows up in the mode list (with a "plugin" tag),
can be picked like any other mode, gets its own look settings, and is part of Shuffle.

## Installing a plugin

1. In Settings, press **Open plugins folder**. It's `%APPDATA%\ASCII Saver\plugins`.
2. Put the plugin there: either a single `.js` file, or a folder with a `plugin.js` inside.
3. Press **Reload plugins** in Settings.

To switch a plugin off without deleting it, start its name with `_` (like `_bubbles.js`).
If a plugin can't load, Settings shows why under the mode list. If a plugin breaks while it
runs, the screensaver switches to Mystify instead of freezing.

Plugins are ordinary JavaScript. Only install plugins from people you trust.

## Making one

Copy `_template.js.txt` from the plugins folder (it's also `plugin-template/example-plugin.js`
in the source), rename it to something like `myscene.js`, change the `id` and `name`, and edit
from there. After saving, press **Reload plugins**; the screensaver picks up changes the next
time it starts.

A plugin is a script that calls `window.AsciiSaverAPI.registerScene`:

```js
(() => {
  const { registerScene, DrawnScene, DirectScene, rand } = window.AsciiSaverAPI;
  class MyScene extends DrawnScene { /* ... */ }
  registerScene({
    id: 'my-scene',              // unique: lowercase letters, digits, - and _ (not "video" or "shuffle")
    name: 'My scene',            // shown in the mode list (max 40 characters)
    description: 'what it does', // the small line under the name (max 60 characters)
    create: () => new MyScene(), // called each time the mode starts
    shuffle: true,               // optional: false keeps it out of Shuffle
  });
})();
```

### Two ways to draw

**`DrawnScene`**: draw pictures with a normal 2D canvas. ASCII Saver averages each character
cell of your drawing and picks a glyph by brightness, keeping the color. Easiest for shapes,
lines and gradients.

| member | what it is |
| --- | --- |
| `init()` | yours: set up your state. Called when the mode starts and after a resize. |
| `update(dt)` | yours: draw a frame. `dt` is the seconds since the last one. |
| `get gain()` | yours, optional: brightness multiplier (default 1). |
| `this.ctx` | the 2D context to draw on (keep the background black) |
| `this.sw`, `this.sh` | the canvas size in pixels (about 3 pixels per character cell) |
| `this.r.cols`, `this.r.rows` | the size of the screen in characters |

**`DirectScene`**: set every character cell yourself, for effects that work per cell (fire,
plasma, rain).

| member | what it is |
| --- | --- |
| `init()` | yours: set up state. `this.r.cols` and `this.r.rows` are the grid size. |
| `frame(dt)` | yours: fill `this.r.grid` for this frame. |
| `get gain()` | yours, optional: brightness multiplier (default 1). |
| `this.r.grid` | `Uint8Array`, 4 bytes per cell, row by row: red, green, blue, glyph |

The 4th byte of a cell picks its glyph: `255` = choose by brightness (the usual), `0` = blank,
or `this.r.extraStart + n` for one of the extra characters (`n` from 0 to `this.r.extraLen - 1`:
digits, capital letters and symbols, used by Digital rain).

### Optional

- `destroy()`: called when your mode stops: release anything you created (like a WebGL context).
- Advanced: any object with `setup(r)`, `frame(dt)`, `get source()` (a canvas), `srcRect()`
  and `takeUpload()` works as a scene; `src/scenes/pipes.js` draws with its own WebGL canvas
  that way.

`rand(a, b)` is a random number between `a` and `b`.

The built-in modes in `src/scenes/` are written exactly like plugins, so they make good
examples: `starfield.js` and `mystify.js` use `DrawnScene`; `plasma.js`, `fire.js` and
`rain.js` use `DirectScene`.
