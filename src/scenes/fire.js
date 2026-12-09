// Fire: built-in mode. Same format as a plugin (see plugin-template/).
(() => {
  const { registerScene, DirectScene, rand } = window.AsciiSaverAPI;

  class Fire extends DirectScene {
    init() {
      const { cols, rows } = this.r;
      this.heat = new Float32Array(cols * (rows + 2));
      this.acc = 0;
    }
    step() {
      const { cols, rows } = this.r, h = this.heat, R = rows + 2;
      for (let x = 0; x < cols; x++) h[(R - 1) * cols + x] = Math.random() < 0.6 ? rand(0.75, 1) : rand(0, 0.3);
      for (let y = 0; y < R - 1; y++) for (let x = 0; x < cols; x++) {
        const b = (y + 1) * cols, xl = Math.max(0, x - 1), xr = Math.min(cols - 1, x + 1);
        const b2 = Math.min(R - 1, y + 2) * cols;
        const avg = (h[b + xl] + h[b + x] + h[b + xr] + h[b2 + x]) / 4.0;
        const drift = Math.random() < 0.5 ? 0 : (Math.random() < 0.5 ? -1 : 1);
        const tx = Math.min(cols - 1, Math.max(0, x + drift));
        h[y * cols + tx] = Math.max(0, avg - rand(0.0, 0.055) * (24 / rows) * 0.95);
      }
    }
    frame(dt) {
      this.acc += Math.min(dt, 0.1);
      while (this.acc > 1 / 30) { this.step(); this.acc -= 1 / 30; }
      const { cols, rows, grid } = this.r, h = this.heat;
      for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
        const v = Math.min(1, h[(y + 2) * cols + x] * 1.25), i = (y * cols + x) * 4;
        grid[i]     = 255 * Math.min(1, v * 2.2);
        grid[i + 1] = 255 * Math.max(0, Math.min(1, v * 2.2 - 0.7));
        grid[i + 2] = 255 * Math.max(0, Math.min(1, v * 3 - 2.2));
        grid[i + 3] = 255;
      }
    }
  }

  registerScene({ id: 'fire', name: 'Fire', description: 'classic flame effect', create: () => new Fire() });
})();
