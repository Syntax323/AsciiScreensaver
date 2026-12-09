// Plasma: built-in mode. Same format as a plugin (see plugin-template/).
(() => {
  const { registerScene, DirectScene, rand } = window.AsciiSaverAPI;

  class Plasma extends DirectScene {
    init() { this.t = rand(0, 100); }
    frame(dt) {
      this.t += dt * 0.6;
      const { cols, rows, grid, cellW, cellH } = this.r, t = this.t;
      const asp = cellH / cellW;
      for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
        const u = x / 18, v = y * asp / 18;
        let s = Math.sin(u + t) + Math.sin((v + t) * 0.7) + Math.sin((u + v + t) * 0.5)
              + Math.sin(Math.sqrt((u - 6 + Math.sin(t * 0.3) * 5) ** 2 + (v - 4 + Math.cos(t * 0.4) * 4) ** 2) + t);
        s = (s + 4) / 8;
        const i = (y * cols + x) * 4;
        const hue = s * 6.283 * 1.5 + t * 0.4;
        const b = 0.15 + 0.85 * (0.5 + 0.5 * Math.sin(s * 9.4 - t * 2));
        grid[i]     = 255 * b * (0.5 + 0.5 * Math.sin(hue));
        grid[i + 1] = 255 * b * (0.5 + 0.5 * Math.sin(hue + 2.094));
        grid[i + 2] = 255 * b * (0.5 + 0.5 * Math.sin(hue + 4.188));
        grid[i + 3] = 255;
      }
    }
  }

  registerScene({ id: 'plasma', name: 'Plasma', description: 'demoscene waves', create: () => new Plasma() });
})();
