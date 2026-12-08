/*
 * Now-playing widget: album art + track info, drawn entirely as characters on a
 * canvas, shown bottom-left while music plays during the screensaver.
 */
(function (global) {
  'use strict';

  const RAMPS = {
    classic:  ' .:-=+*#%@',
    detailed: ' .\'`^",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$',
    blocks:   ' ░▒▓█',
    binary:   ' .:01',
  };
  const TINTS = { bw: [255, 255, 255], green: [90, 255, 115], amber: [255, 184, 51] };
  const ART_W = 24, ART_H = 12, TEXT_W = 32;
  const COLS = 1 + 1 + ART_W + 2 + TEXT_W + 1 + 1;   // frame, pad, art, gap, text, pad, frame
  const ROWS = ART_H + 2;
  const EQ = ' ▁▂▃▄▅▆▇';
  const FONT_PX = 14;

  class NowPlaying {
    constructor(parent, settings) {
      this.settings = (settings && settings.look) ? { ...settings.look } : (settings || {});
      this.canvas = document.createElement('canvas');
      Object.assign(this.canvas.style, {
        position: 'fixed', left: '28px', bottom: '28px', opacity: '0',
        transition: 'opacity 700ms ease', pointerEvents: 'none', zIndex: 10,
      });
      parent.appendChild(this.canvas);
      this.ctx = this.canvas.getContext('2d');
      this.track = null;
      this.artCells = null;
      this.eq = new Array(14).fill(0).map(() => Math.random());
      this.visible = false;
      this.hideTimer = null;
      this._measure();
      this.timer = setInterval(() => { if (this.visible) { this._stepEq(); this.draw(); } }, 140);
    }

    applySettings(s) {
      const old = this.settings;
      this.settings = s;
      if (old.charset !== s.charset || old.colorMode !== s.colorMode) { this._buildArt(); this.draw(); }
    }

    _measure() {
      const dpr = window.devicePixelRatio || 1;
      const font = `bold ${FONT_PX * dpr}px Consolas, "Cascadia Mono", "DejaVu Sans Mono", "Courier New", monospace`;
      this.ctx.font = font;
      this.cw = Math.round(this.ctx.measureText('M').width);
      this.ch = Math.round(FONT_PX * dpr * 1.18);
      this.canvas.width = COLS * this.cw;
      this.canvas.height = ROWS * this.ch;
      this.canvas.style.width = this.canvas.width / dpr + 'px';
      this.canvas.style.height = this.canvas.height / dpr + 'px';
      this.font = font;
    }

    /* media: { playing, kind, title, artist, album, key, art (base64|null) } */
    update(media) {
      const show = !!(media && media.playing && media.title && media.kind !== 'video');
      if (show) {
        if (!this.track || this.track.key !== media.key) {
          this.track = { ...media };
          this.artCells = null;
          if (media.art) this._loadArt(media.art); else this._buildArt();
        } else if (media.art && !this.track.art) {
          this.track.art = media.art;
          this._loadArt(media.art);
        }
        clearTimeout(this.hideTimer);
        this.hideTimer = null;
        this._setVisible(true);
      } else if (this.visible && !this.hideTimer) {
        // grace period so skipping tracks doesn't flash the widget away
        this.hideTimer = setTimeout(() => { this.hideTimer = null; this._setVisible(false); }, 4000);
      }
      this.draw();
    }

    _setVisible(v) { this.visible = v; this.canvas.style.opacity = v ? '1' : '0'; }

    _loadArt(b64) {
      const img = new Image();
      const key = this.track && this.track.key;
      img.onload = () => { if (this.track && this.track.key === key) { this.img = img; this._buildArt(); this.draw(); } };
      img.onerror = () => { this.img = null; this._buildArt(); this.draw(); };
      img.src = 'data:image/jpeg;base64,' + b64;   // the browser sniffs PNG/JPEG either way
    }

    /* Convert the cover to ART_W x ART_H cells: [{ch, color}] */
    _buildArt() {
      const ramp = Array.from(RAMPS[this.settings.charset] || RAMPS.classic);
      const tint = TINTS[this.settings.colorMode];
      const cells = [];
      let data = null;
      if (this.img && this.track && this.track.art) {
        const c = document.createElement('canvas');
        c.width = ART_W; c.height = ART_H;
        const x = c.getContext('2d', { willReadFrequently: true });
        x.imageSmoothingQuality = 'high';
        // cells are ~2x taller than wide, so ART_W x ART_H cells is roughly square: crop the cover square
        const s = Math.min(this.img.width, this.img.height);
        x.drawImage(this.img, (this.img.width - s) / 2, (this.img.height - s) / 2, s, s, 0, 0, ART_W, ART_H);
        data = x.getImageData(0, 0, ART_W, ART_H).data;
      }
      for (let y = 0; y < ART_H; y++) for (let xx = 0; xx < ART_W; xx++) {
        let r, g, b;
        if (data) {
          const i = (y * ART_W + xx) * 4; r = data[i]; g = data[i + 1]; b = data[i + 2];
        } else {
          // no cover: a little vinyl record
          const dx = (xx - ART_W / 2 + 0.5) / (ART_W / 2), dy = (y - ART_H / 2 + 0.5) / (ART_H / 2);
          const d = Math.sqrt(dx * dx + dy * dy);
          const v = d > 1 ? 0 : d < 0.18 ? 0.9 : d < 0.3 ? 0.15 : 0.35 + 0.25 * Math.sin(d * 40);
          r = g = b = v * 255;
          if (d < 0.18) { r = 230; g = 90; b = 120; }
        }
        let lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        lum = Math.min(1, Math.max(0, (lum - 0.5) * 1.15 + 0.5));
        const ch = ramp[Math.min(ramp.length - 1, Math.max(lum > 0.06 ? 1 : 0, Math.round(lum * (ramp.length - 1))))];
        let color;
        if (tint) {
          const k = 0.3 + 0.7 * lum;
          color = `rgb(${tint[0] * k | 0},${tint[1] * k | 0},${tint[2] * k | 0})`;
        } else {
          const m = Math.max(r, g, b, 1), k = 0.35 + 0.65 * lum;
          color = `rgb(${((r * 0.4 + r / m * 255 * 0.6) * k) | 0},${((g * 0.4 + g / m * 255 * 0.6) * k) | 0},${((b * 0.4 + b / m * 255 * 0.6) * k) | 0})`;
        }
        cells.push({ ch, color });
      }
      this.artCells = cells;
    }

    _stepEq() {
      this.eq = this.eq.map((v) => Math.max(0, Math.min(1, v * 0.55 + Math.random() * 0.6)));
    }

    _colors() {
      const t = TINTS[this.settings.colorMode];
      if (!t) return { frame: '#5f6b66', dim: '#8a9690', bright: '#ffffff', mid: '#cfd8d3', acc: '#39ff7a' };
      const c = (k) => `rgb(${t[0] * k | 0},${t[1] * k | 0},${t[2] * k | 0})`;
      return { frame: c(0.35), dim: c(0.55), bright: c(1), mid: c(0.8), acc: c(0.9) };
    }

    draw() {
      const x = this.ctx, cw = this.cw, ch = this.ch, col = this._colors();
      x.clearRect(0, 0, this.canvas.width, this.canvas.height);
      x.fillStyle = 'rgba(0,0,0,0.9)';
      x.fillRect(0, 0, this.canvas.width, this.canvas.height);
      x.font = this.font;
      x.textBaseline = 'middle';
      x.textAlign = 'center';
      const put = (c, r, s, color) => {
        x.fillStyle = color;
        let i = 0;
        for (const g of s) { x.fillText(g, (c + i + 0.5) * cw, (r + 0.5) * ch + 1); i++; }
      };
      // frame
      put(0, 0, '┌' + '─'.repeat(COLS - 2) + '┐', col.frame);
      for (let r = 1; r < ROWS - 1; r++) { put(0, r, '│', col.frame); put(COLS - 1, r, '│', col.frame); }
      put(0, ROWS - 1, '└' + '─'.repeat(COLS - 2) + '┘', col.frame);
      put(3, 0, ' NOW PLAYING ', col.dim);
      // art
      if (!this.artCells) this._buildArt();
      for (let r = 0; r < ART_H; r++) for (let c = 0; c < ART_W; c++) {
        const cell = this.artCells[r * ART_W + c];
        if (cell.ch !== ' ') put(2 + c, 1 + r, cell.ch, cell.color);
      }
      // text
      const t = this.track || { title: '', artist: '', album: '' };
      const tx = 2 + ART_W + 2;
      const wrap = (s, w, lines) => {
        const words = String(s || '').split(/\s+/).filter(Boolean), out = [];
        let cur = '';
        for (const wd of words) {
          if (Array.from(cur ? cur + ' ' + wd : wd).length <= w) cur = cur ? cur + ' ' + wd : wd;
          else { if (cur) out.push(cur); cur = wd; }
        }
        if (cur) out.push(cur);
        const res = out.slice(0, lines).map((l) => Array.from(l).slice(0, w).join(''));
        if (out.length > lines) res[lines - 1] = Array.from(res[lines - 1]).slice(0, w - 1).join('') + '…';
        return res;
      };
      const clip = (s, w) => { const a = Array.from(String(s || '')); return a.length > w ? a.slice(0, w - 1).join('') + '…' : a.join(''); };
      wrap(t.title, TEXT_W, 3).forEach((l, i) => put(tx, 2 + i, l, col.bright));
      put(tx, 6, clip(t.artist, TEXT_W), col.mid);
      put(tx, 7, clip(t.album, TEXT_W), col.dim);
      // equalizer + status
      const eq = this.eq.map((v) => EQ[Math.round(v * (EQ.length - 1))]).join('');
      put(tx, 10, eq, col.acc);
      put(tx + this.eq.length + 2, 10, '▶ playing', col.dim);
      put(tx, 11, '─'.repeat(this.eq.length), col.frame);
    }
  }

  global.NowPlaying = NowPlaying;
})(window);
