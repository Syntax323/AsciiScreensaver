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

### Your own character shapes (ASCII Saver 1.17+)

A mode can bring its own shapes instead of letters. Give `registerScene` a `glyphs` list (up
to 64) of drawing functions. Each one draws a shape in white into one character cell of
`w` x `h` pixels with an ordinary 2D context; the app colors it per cell. While your mode runs,
shape `n` is used by setting a cell's 4th byte to `this.r.customStart + n` (`this.r.customLen`
is how many there are).

```js
registerScene({
  id: 'shapes', name: 'Shapes', create: () => new MyScene(),
  glyphs: [
    (ctx, w, h) => {},                                                                     // empty
    (ctx, w, h) => { ctx.beginPath(); ctx.arc(w / 2, h / 2, Math.min(w, h) * 0.2, 0, 7); ctx.fill(); },
  ],
  squareCells: true,                  // optional: square cells instead of character-shaped ones
  look: { fontSize: 30 },             // optional: the look the mode starts with the first time it's picked
});
```

Partly transparent pixels give partly lit shapes: filling the whole cell at low opacity under
the shape tints the background. `look` can hold any look setting (`fontSize`, `colorMode`,
`charset`, `contrast`, `fps`); after the first pick, the person's own settings for the mode
are used. For a mode that should also work on older versions, check `this.r.customLen` and
fall back to `255` (glyph by brightness) when it's missing.

### Settings for your mode (ASCII Saver 1.18+)

Give `registerScene` an `options` list and Settings shows a "// mode settings" section with
those controls while your mode is picked. The values are saved per mode, and your scene reads
them from `this.options` (they're set before `init()` and updated live while it runs; add an
`optionsChanged()` method if you need to react, otherwise just read `this.options` each frame).

```js
options: [
  { key: 'color', label: 'Color', type: 'color', default: '#ff2c6a' },
  { key: 'speed', label: 'Speed', type: 'slider', min: 0, max: 2, step: 0.01, default: 0.5 },
  { key: 'trails', label: 'Trails', type: 'toggle', default: true },
  { key: 'shape', label: 'Shape', type: 'choice', choices: [['dot', 'Dots'], ['ring', 'Rings']], default: 'dot' },
],
```

Up to 24 options. Colors are `#rrggbb` strings; `window.AsciiSaverAPI.hexToRgb('#ff2c6a')`
gives `[255, 44, 106]`. On older versions `this.options` is missing, so fall back to your defaults.

### Colors

Two optional getters on a scene change how its colors are shown:

- `get background()`: `[r, g, b]` (0-255) drawn behind the characters instead of black.
- `get exactColor()`: `true` shows each cell's color exactly as you set it. Normally the app
  brightens colors and dims dark cells; that's right for pictures, but not for a flat color
  someone picked in your settings.

In Black & white mode both follow the app's tint instead.

### Optional

- `destroy()`: called when your mode stops: release anything you created (like a WebGL context).
- Advanced: any object with `setup(r)`, `frame(dt)`, `get source()` (a canvas), `srcRect()`
  and `takeUpload()` works as a scene; `src/scenes/pipes.js` draws with its own WebGL canvas
  that way.

`rand(a, b)` is a random number between `a` and `b`.

The built-in modes in `src/scenes/` are written exactly like plugins, so they make good
examples: `starfield.js` and `mystify.js` use `DrawnScene`; `plasma.js`, `fire.js` and
`rain.js` use `DirectScene`.
