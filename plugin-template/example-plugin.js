/*
 * ASCII Saver plugin template: "Bubbles"
 *
 * To use it: copy this file into the plugins folder (Settings > Open plugins folder),
 * name it something like bubbles.js, and press "Reload plugins" in Settings. The mode shows
 * up in the mode list with a "plugin" tag. See README for the whole API.
 *
 * A plugin is a plain script. It runs in the screensaver window (and in the settings
 * preview) and adds a mode with window.AsciiSaverAPI.registerScene(...).
 */
(() => {
  const { registerScene, DrawnScene, rand } = window.AsciiSaverAPI;

  /* A DrawnScene draws with an ordinary 2D canvas (this.ctx, this.sw x this.sh pixels,
   * about 3 pixels per character). ASCII Saver turns each character cell into a glyph:
   * brighter areas get denser characters, and the color is kept. Keep the background black. */
  class Bubbles extends DrawnScene {
    // brightness multiplier for this mode (1 = as drawn)
    get gain() { return 2.2; }

    // called once when the mode starts (and again if the window is resized)
    init() {
      this.bubbles = Array.from({ length: 14 }, () => this.newBubble(true));
    }

    newBubble(anywhere) {
      const r = rand(0.04, 0.12) * this.sh;
      return {
        x: rand(r, this.sw - r),
        y: anywhere ? rand(0, this.sh) : this.sh + r,
        r,
        speed: rand(0.05, 0.16) * this.sh,          // pixels per second
        wobble: rand(0, Math.PI * 2),
        hue: rand(160, 260),
      };
    }

    // called every frame; dt = seconds since the last frame
    update(dt) {
      const c = this.ctx;
      c.fillStyle = '#000';
      c.fillRect(0, 0, this.sw, this.sh);
      c.globalCompositeOperation = 'lighter';
      for (let i = 0; i < this.bubbles.length; i++) {
        const b = this.bubbles[i];
        b.y -= b.speed * dt;
        b.wobble += dt * 1.5;
        if (b.y < -b.r) { this.bubbles[i] = this.newBubble(false); continue; }
        const x = b.x + Math.sin(b.wobble) * b.r * 0.4;
        const g = c.createRadialGradient(x - b.r * 0.3, b.y - b.r * 0.3, b.r * 0.1, x, b.y, b.r);
        g.addColorStop(0, `hsla(${b.hue},90%,80%,0.9)`);
        g.addColorStop(0.7, `hsla(${b.hue},90%,45%,0.25)`);
        g.addColorStop(1, `hsla(${b.hue},90%,60%,0.7)`);
        c.fillStyle = g;
        c.beginPath();
        c.arc(x, b.y, b.r, 0, Math.PI * 2);
        c.fill();
      }
      c.globalCompositeOperation = 'source-over';
    }
  }

  registerScene({
    id: 'bubbles',                    // unique: letters, digits, - and _
    name: 'Bubbles',                  // shown in the mode list
    description: 'an example plugin', // the small line under the name
    create: () => new Bubbles(),      // a new scene each time the mode starts
    // shuffle: false,                // leave it out of Shuffle
  });
})();
