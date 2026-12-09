// Digital rain: built-in mode. Same format as a plugin (see plugin-template/).
(() => {
  const { registerScene, DirectScene, rand } = window.AsciiSaverAPI;

  class Rain extends DirectScene {
    init() {
      const { cols, rows } = this.r;
      this.bright = new Float32Array(cols * rows);
      this.glyph = new Uint8Array(cols * rows).map(() => Math.floor(Math.random() * 255));
      this.drops = Array.from({ length: cols }, () => this.drop(true));
    }
    drop(any) {
      return { y: any ? rand(-this.r.rows * 1.5, this.r.rows) : rand(-this.r.rows * 1.2, 0), speed: rand(8, 28), last: -1 };
    }
    frame(dt) {
      const { cols, rows, grid, extraStart, extraLen } = this.r;
      dt = Math.min(dt, 0.1);
      const decay = Math.pow(0.12, dt);
      for (let i = 0; i < this.bright.length; i++) {
        this.bright[i] *= decay;
        if (Math.random() < dt * 0.8) this.glyph[i] = Math.floor(Math.random() * 255);
      }
      for (let x = 0; x < cols; x++) {
        const d = this.drops[x];
        d.y += d.speed * dt;
        const yi = Math.floor(d.y);
        for (let y = Math.max(0, d.last + 1); y <= yi && y < rows; y++) {
          if (y < 0) continue;
          const k = y * cols + x;
          this.bright[k] = 1.6;
          this.glyph[k] = Math.floor(Math.random() * 255);
        }
        d.last = yi;
        if (d.y > rows + 25) this.drops[x] = this.drop(false);
      }
      for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
        const k = y * cols + x, i = k * 4, b = this.bright[k];
        if (b < 0.04) { grid[i] = grid[i + 1] = grid[i + 2] = 0; grid[i + 3] = 0; continue; }
        const head = b > 1.2;
        const v = Math.min(1, b);
        grid[i]     = head ? 210 : 30 * v;
        grid[i + 1] = head ? 255 : 255 * v;
        grid[i + 2] = head ? 210 : 70 * v;
        grid[i + 3] = extraStart + (this.glyph[k] % extraLen);
      }
    }
  }

  registerScene({ id: 'rain', name: 'Digital rain', description: 'falling characters', create: () => new Rain() });
})();
