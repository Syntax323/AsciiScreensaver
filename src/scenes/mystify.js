// Mystify: built-in mode. Same format as a plugin (see plugin-template/).
(() => {
  const { registerScene, DrawnScene, rand } = window.AsciiSaverAPI;

  /* Like the Mystify in Windows Vista to 11. Shapes whose four corners drift around the
   * screen leave a trail of smooth, closed curves behind them. Each curve blends between two
   * colors along its length, glows softly, and fades out on its own a moment after it's
   * drawn. A shape lives for a while, then stops drawing: its last lines fade away while a
   * new shape, in new colors and somewhere else, takes its place. */
  const LINE_LIFE = 2.6;      // seconds a line takes to fade away
  const EMIT = 0.13;          // seconds between lines
  const SHAPES = 2;           // shapes drawing at once

  class Mystify extends DrawnScene {
    get gain() { return 1.3; }
    init() {
      this.acc = 0; this.t = 0; this.emitAcc = 0;
      this.shapes = []; this.lines = [];
      for (let i = 0; i < SHAPES; i++) this.shapes.push(this._shape(i * rand(2.5, 4.5)));
    }
    /* a new shape; `aged` seconds into its life so the two don't end together */
    _shape(aged = 0) {
      const S = this.sw, H = this.sh, v = [];
      for (let i = 0; i < 4; i++) {
        const a = rand(0, Math.PI * 2), sp = rand(0.6, 1.25) * S / 600;
        v.push({ x: rand(0.1, 0.9) * S, y: rand(0.1, 0.9) * H, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, turn: rand(-0.004, 0.004) });
      }
      const h = rand(0, 360), dir = () => rand(0.25, 0.55) * (Math.random() < 0.5 ? -1 : 1);
      return { v, h1: h, h2: (h + rand(60, 160)) % 360, d1: dir(), d2: dir(), age: aged, life: rand(7, 13) };
    }
    _move(sh) {
      const S = this.sw, H = this.sh, m = 0.04 * Math.min(S, H);
      for (const v of sh.v) {
        // the corners travel in slow, changing arcs rather than dead-straight lines
        const c = Math.cos(v.turn), s = Math.sin(v.turn);
        [v.vx, v.vy] = [v.vx * c - v.vy * s, v.vx * s + v.vy * c];
        if (Math.random() < 0.004) v.turn = rand(-0.004, 0.004);
        v.x += v.vx; v.y += v.vy;
        if (v.x < m) { v.x = m; v.vx = Math.abs(v.vx); }
        if (v.x > S - m) { v.x = S - m; v.vx = -Math.abs(v.vx); }
        if (v.y < m) { v.y = m; v.vy = Math.abs(v.vy); }
        if (v.y > H - m) { v.y = H - m; v.vy = -Math.abs(v.vy); }
      }
      sh.h1 = (sh.h1 + sh.d1 + 360) % 360; sh.h2 = (sh.h2 + sh.d2 + 360) % 360;
    }
    /* closed smooth curve through the midpoints, with the corners as control points */
    _curve(c, pts) {
      const n = pts.length, mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const m0 = mid(pts[n - 1], pts[0]);
      c.beginPath();
      c.moveTo(m0[0], m0[1]);
      for (let i = 0; i < n; i++) { const p = pts[i], q = mid(p, pts[(i + 1) % n]); c.quadraticCurveTo(p[0], p[1], q[0], q[1]); }
      c.closePath();
    }
    update(dt) {
      dt = Math.min(dt, 0.1);
      this.t += dt;
      this.acc += dt;
      while (this.acc >= 1 / 60) { for (const sh of this.shapes) this._move(sh); this.acc -= 1 / 60; }

      // each shape draws a new line every EMIT seconds until its life is over, then a new shape replaces it
      this.emitAcc += dt;
      const emit = this.emitAcc >= EMIT;
      if (emit) this.emitAcc %= EMIT;
      for (let i = 0; i < this.shapes.length; i++) {
        const sh = this.shapes[i];
        sh.age += dt;
        if (sh.age > sh.life) { this.shapes[i] = this._shape(); continue; }
        if (emit) this.lines.push({ pts: sh.v.map(v => [v.x, v.y]), h1: sh.h1, h2: sh.h2, born: this.t });
      }
      this.lines = this.lines.filter(l => this.t - l.born < LINE_LIFE);

      const c = this.ctx;
      c.globalCompositeOperation = 'source-over';
      c.fillStyle = '#000';
      c.fillRect(0, 0, this.sw, this.sh);
      c.globalCompositeOperation = 'lighter';
      c.lineJoin = 'round'; c.lineCap = 'round';
      for (const l of this.lines) {
        const age = this.t - l.born;
        // bright when new, then the color drains away
        const f = Math.min(1, age / 0.12) * Math.pow(1 - age / LINE_LIFE, 1.6);
        if (f <= 0.01) continue;
        // the color runs from one hue to the other across the shape
        let ax = 0, ay = 0, bx = 0, by = 0, best = -1;
        for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) {
          const d = (l.pts[i][0] - l.pts[j][0]) ** 2 + (l.pts[i][1] - l.pts[j][1]) ** 2;
          if (d > best) { best = d; [ax, ay] = l.pts[i]; [bx, by] = l.pts[j]; }
        }
        const g = c.createLinearGradient(ax, ay, bx, by);
        g.addColorStop(0, `hsl(${l.h1},95%,62%)`);
        g.addColorStop(1, `hsl(${l.h2},95%,62%)`);
        this._curve(c, l.pts);
        c.strokeStyle = g;
        c.globalAlpha = f * 0.12; c.lineWidth = 6;      // soft glow
        c.stroke();
        c.globalAlpha = f * 0.85; c.lineWidth = 1.8;    // the line itself
        c.stroke();
      }
      c.globalAlpha = 1;
    }
  }

  registerScene({ id: 'mystify', name: 'Mystify', description: 'glowing curves, like modern Windows', create: () => new Mystify() });
})();
