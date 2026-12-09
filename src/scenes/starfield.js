// Starfield: built-in mode. Same format as a plugin (see plugin-template/).
(() => {
  const { registerScene, DrawnScene, rand } = window.AsciiSaverAPI;

  class Starfield extends DrawnScene {
    get gain() { return 3.2; }
    init() {
      this.stars = Array.from({ length: 800 }, () => this.spawn(true));
    }
    spawn(any) {
      return { x: rand(-1, 1), y: rand(-1, 1), z: any ? rand(0.05, 1) : 1, hue: rand(180, 260) + (Math.random() < 0.15 ? 150 : 0) };
    }
    update(dt) {
      const c = this.ctx, W = this.sw, H = this.sh, cx = W / 2, cy = H / 2, f = Math.max(W, H) * 0.5;
      c.globalCompositeOperation = 'source-over';
      c.fillStyle = 'rgba(0,0,0,0.55)';
      c.fillRect(0, 0, W, H);
      c.globalCompositeOperation = 'lighter';
      c.lineCap = 'round';
      for (let i = 0; i < this.stars.length; i++) {
        const s = this.stars[i];
        const px = cx + s.x / s.z * f, py = cy + s.y / s.z * f;
        s.z -= dt * 0.35;
        if (s.z <= 0.02) { this.stars[i] = this.spawn(false); continue; }
        const nx = cx + s.x / s.z * f, ny = cy + s.y / s.z * f;
        if (nx < -20 || nx > W + 20 || ny < -20 || ny > H + 20) { this.stars[i] = this.spawn(false); continue; }
        const b = Math.min(1, (1 - s.z) * 1.3);
        c.strokeStyle = `hsla(${s.hue},80%,${55 + b * 35}%,${b})`;
        c.lineWidth = 1 + b * 3;
        c.beginPath(); c.moveTo(px, py); c.lineTo(nx, ny); c.stroke();
      }
    }
  }

  registerScene({ id: 'starfield', name: 'Starfield', description: 'warp speed', create: () => new Starfield() });
})();
