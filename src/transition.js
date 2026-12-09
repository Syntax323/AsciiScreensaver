/*
 * Box transition (load-in): a snapshot of the desktop is held, then broken into 12
 * boxes of patterned characters (the newest box in white), glitches, and the same
 * 12 boxes, now carrying the screensaver's colours, drop away one by one to reveal it.
 *
 * Drawn on its own WebGL canvas laid over the screensaver; removed when finished.
 */
(function (global) {
  'use strict';

  const BOXES = 12;
  const T_HOLD = 0.35, T_STEP = 0.055, T_GLITCH = 0.26, T_OUT_STEP = 0.05, T_WHITE = 0.06;
  const T_APPEAR = T_HOLD;                          // first box
  const T_GLITCH0 = T_APPEAR + BOXES * T_STEP + 0.05;
  const T_OUT0 = T_GLITCH0 + T_GLITCH;
  const T_END = T_OUT0 + BOXES * T_OUT_STEP + T_WHITE;
  const PATTERNS = ['●', '×', '■', '+', 'o', '▪'];

  const VS = `attribute vec2 p; void main(){ gl_Position = vec4(p,0.,1.); }`;
  const FS = `
precision highp float;
uniform sampler2D uImg, uGlyphs;
uniform vec2 uRes;
uniform vec4 uBox[${BOXES}];      // x, y, w, h (px)
uniform vec4 uState[${BOXES}];    // visible, white 0..1, tint (0 none, 1 green, 2 grey), x shift px
uniform vec2 uChunk[${BOXES}];    // pattern patch size per box, in cells
uniform float uCell, uSeed, uGlyphCount, uOut;
uniform vec2 uCorr;               // snapshot correction (HDR monitors): gamma, gain
uniform float uClear;             // outside the boxes: 0 the image, 1 see-through (live desktop), 2 black
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
vec3 img(vec2 px) {
  vec3 c = texture2D(uImg, clamp(px / uRes, 0., 1.)).rgb;
  return uOut > 0.5 ? c : clamp(pow(c, vec3(uCorr.x)) * uCorr.y, 0., 1.);
}
void main(){
  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  float hit = -1.; vec4 S = vec4(0.); vec2 ch = vec2(4., 3.);
  for (int i = 0; i < ${BOXES}; i++) {
    vec4 b = uBox[i], s = uState[i];
    vec2 q = p - vec2(s.w, 0.);
    if (s.x > 0.5 && q.x >= b.x && q.y >= b.y && q.x < b.x + b.z && q.y < b.y + b.w) { hit = float(i); S = s; ch = uChunk[i]; }
  }
  if (hit < 0.) {
    gl_FragColor = (uOut > 0.5 || uClear > 0.5 && uClear < 1.5) ? vec4(0.) : uClear > 1.5 ? vec4(0., 0., 0., 1.) : vec4(img(p), 1.);
    return;
  }
  vec2 q = p - vec2(S.w, 0.);
  vec2 cell = floor(q / uCell);
  float pat = floor(hash(floor(cell / ch) + hit * 7.13 + uSeed) * uGlyphCount);
  vec3 col = img((cell + 0.5) * uCell);
  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  vec2 local = fract(q / uCell);
  vec2 g = (local - 0.5) / mix(0.35 + 0.65 * lum, 0.95, S.y) + 0.5;   // brighter = bigger; the newest box: all big
  float a = (g.x < 0. || g.y < 0. || g.x > 1. || g.y > 1.) ? 0.
          : texture2D(uGlyphs, vec2((pat + g.x) / uGlyphCount, g.y)).a;
  float m = max(max(col.r, col.g), col.b);
  vec3 fg = mix(col, col / max(m, 0.001), 0.5) * (0.55 + 0.6 * lum);
  vec3 bg = col * 0.3;
  if (S.z > 0.5 && S.z < 1.5) { bg = vec3(0., 0.07, 0.); fg = vec3(0.35, 1., 0.35); }
  if (S.z > 1.5) { bg = vec3(0.06); fg = vec3(0.2 + 0.5 * lum); }
  bg = mix(bg, mix(col * 0.3, vec3(1.), 0.28), S.y);   // newest box: a soft white wash behind...
  fg = mix(fg, vec3(1.), S.y);               // ...bright white characters
  gl_FragColor = vec4(mix(bg, fg, a), 1.);
}`;

  function rand(a, b) { return a + (b - a) * Math.random(); }

  class BoxTransition {
    /* opts: { image (data URL of the desktop, may be null), saver (AsciiSaver or null),
     *         mainCanvas, onReveal (start the screensaver), onDone,
     *         keepImage (exit animation: the boxes keep the screensaver's picture as they drop away) } */
    constructor(parent, opts) {
      this.o = opts;
      const c = this.canvas = document.createElement('canvas');
      // laid exactly over the screensaver canvas (full screen, or the settings preview)
      Object.assign(c.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', zIndex: 5, pointerEvents: 'none' });
      parent.appendChild(c);
      const dpr = window.devicePixelRatio || 1;
      const host = opts.mainCanvas;
      c.width = Math.max(1, Math.round((host ? host.clientWidth : window.innerWidth) * dpr));
      c.height = Math.max(1, Math.round((host ? host.clientHeight : window.innerHeight) * dpr));
      this.speed = Number(opts.speed) || 1;
      const gl = this.gl = c.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false });
      const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o);
        if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
      const prog = this.prog = gl.createProgram();
      gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
      gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
      gl.bindAttribLocation(prog, 0, 'p');
      gl.linkProgram(prog);
      gl.useProgram(prog);
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      this.u = {};
      for (const n of ['uImg', 'uGlyphs', 'uRes', 'uBox', 'uState', 'uChunk', 'uCell', 'uSeed', 'uGlyphCount', 'uOut', 'uCorr', 'uClear'])
        this.u[n] = gl.getUniformLocation(prog, n);
      const tex = () => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
        for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
          [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
        return t; };
      this.imgTex = tex();
      this.glyphTex = tex();
      gl.uniform1i(this.u.uImg, 0);
      gl.uniform1i(this.u.uGlyphs, 1);

      this.cell = Math.max(10, Math.round(14 * dpr));
      this._glyphs();
      this._layout(opts.layout);
      gl.uniform2f(this.u.uRes, c.width, c.height);
      gl.uniform1f(this.u.uCell, this.cell);
      gl.uniform1f(this.u.uGlyphCount, PATTERNS.length);
      gl.viewport(0, 0, c.width, c.height);
      const corr = opts.correction || [1, 1];
      gl.uniform2f(this.u.uCorr, corr[0], corr[1]);

      this.live = opts.live || null;              // a <video> of the live desktop
      this.liveFresh = true;
      if (this.live) {
        this.liveSmall = document.createElement('canvas');
        this.liveSmall.width = Math.max(1, Math.round(c.width / this.cell));
        this.liveSmall.height = Math.max(1, Math.round(c.height / this.cell));
        this.liveCtx = this.liveSmall.getContext('2d', { alpha: false });
        this.liveCtx.imageSmoothingEnabled = true; this.liveCtx.imageSmoothingQuality = 'medium';
      }
      if (this.live && this.live.requestVideoFrameCallback) {   // upload only frames that are new
        const v = this.live, onFrame = () => { this.liveFresh = true; if (!this.done) v.requestVideoFrameCallback(onFrame); };
        v.requestVideoFrameCallback(onFrame);
      }
      this.ready = !opts.image && !this.live;
      if (opts.image && typeof opts.image !== 'string') { this._fit(opts.image); this.ready = true; }   // a canvas
      else if (opts.image) {
        const im = new Image();
        im.onload = () => { this._fit(im); this.ready = true; };
        im.onerror = () => { this.ready = true; };
        im.src = opts.image;
      }
      // live desktop: no hold (the real desktop is the hold); out-only: the hand-over half
      this.t = opts.startAt === 'out' ? T_OUT0 : this.live || opts.clearOutside ? T_APPEAR - 0.12 : 0;
      this.last = null;
      this.revealed = false;
      this.shotFromSaver = false;
      this.glitchAt = -1;
      this.frames = 0;
      this._tick = this._tick.bind(this);
      requestAnimationFrame(this._tick);
    }

    /* Upload at exactly the overlay's pixel size (resampled once, smoothly, if needed). */
    _fit(im) {
      const W = this.canvas.width, H = this.canvas.height;
      const w = im.naturalWidth || im.width, h = im.naturalHeight || im.height;
      if (w === W && h === H) return this._upload(im);
      const r = document.createElement('canvas'); r.width = W; r.height = H;
      const x = r.getContext('2d'); x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
      x.drawImage(im, 0, 0, W, H);
      this._upload(r);
    }

    _upload(src) {
      const gl = this.gl;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.imgTex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    }

    _glyphs() {
      const c = this.cell, a = document.createElement('canvas');
      a.width = c * PATTERNS.length; a.height = c;
      const x = a.getContext('2d');
      x.fillStyle = '#fff'; x.textAlign = 'center'; x.textBaseline = 'middle';
      x.font = `bold ${Math.round(c * 0.9)}px Consolas, "Segoe UI Symbol", "DejaVu Sans", sans-serif`;
      PATTERNS.forEach((g, i) => x.fillText(g, i * c + c / 2, c / 2 + 1));
      const gl = this.gl;
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.glyphTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, a);
    }

    /* 3 rows x 4 boxes of uneven sizes, edges snapped to the pattern grid.
     * A layout handed over from another window (same monitor) is reused as is. */
    _layout(given) {
      if (given && given.boxes && given.boxes.length === BOXES) {
        this.boxes = given.boxes; this.order = given.order; this.chunk = given.chunk; this.seed = given.seed;
        this._sendLayout();
        return;
      }
      const W = this.canvas.width, H = this.canvas.height, c = this.cell;
      const shape = this.o.shape;                  // proportions shared by every monitor (live load-in)
      let pick = 0;
      const weight = () => shape && shape.weights ? shape.weights[pick++ % shape.weights.length] : rand(0.55, 1.6);
      const split = (len, n) => {
        const w = Array.from({ length: n }, weight), sum = w.reduce((a, b) => a + b, 0);
        const cuts = [0];
        let acc = 0;
        for (let i = 0; i < n - 1; i++) { acc += w[i] / sum * len; cuts.push(Math.round(acc / c) * c); }
        cuts.push(len);
        return cuts;
      };
      const rows = split(H, 3), boxes = [];
      for (let r = 0; r < 3; r++) {
        const cols = split(W, 4);
        for (let k = 0; k < 4; k++) boxes.push([cols[k], rows[r], cols[k + 1] - cols[k], rows[r + 1] - rows[r]]);
      }
      this.boxes = boxes;
      this.order = boxes.map((_, i) => i);          // top-left first, left to right, row by row
      const chunk = [];
      for (let i = 0; i < BOXES; i++) chunk.push(3 + Math.floor(Math.random() * 6), 2 + Math.floor(Math.random() * 4));
      this.chunk = shape && shape.chunk ? shape.chunk : chunk;
      this.seed = shape && shape.seed !== undefined ? shape.seed : Math.random() * 100;
      this._sendLayout();
    }
    _sendLayout() {
      this.gl.uniform4fv(this.u.uBox, new Float32Array(this.boxes.flat()));
      this.gl.uniform2fv(this.u.uChunk, new Float32Array(this.chunk));
      this.gl.uniform1f(this.u.uSeed, this.seed);
    }
    get layout() { return { boxes: this.boxes, order: this.order, chunk: this.chunk, seed: this.seed }; }

    /* Called by the screensaver after each frame it draws: refresh the boxes' colours. */
    saverFrame(drew) {
      if (this.revealed && drew && this.o.mainCanvas) { this._upload(this.o.mainCanvas); this.shotFromSaver = true; }
    }

    _state(t) {
      const st = new Float32Array(BOXES * 4);
      const set = (i, vis, white, tint, shift) => { st.set([vis, white, tint, shift], i * 4); };
      if (t < T_GLITCH0) {
        const shown = Math.min(BOXES, Math.max(0, Math.floor((t - T_APPEAR) / T_STEP) + 1));
        for (let k = 0; k < shown; k++) set(this.order[k], 1, k === shown - 1 ? 1 : 0, 0, 0);
      } else if (t < T_OUT0) {
        const slot = Math.floor((t - T_GLITCH0) / 0.04);
        if (slot !== this.glitchAt) {               // re-roll the glitch every 40 ms
          this.glitchAt = slot;
          this.glitchState = this.order.map(() => {
            const r = Math.random();
            return [r < 0.25 ? 1 : r < 0.55 ? 2 : 0, Math.random() < 0.3 ? Math.round(rand(-3, 3)) * this.cell : 0, Math.random() < 0.08 ? 0.7 : 0];
          });
        }
        for (let i = 0; i < BOXES; i++) { const g = this.glitchState[i]; set(i, 1, g[2], g[0], g[1]); }
      } else {
        for (let k = 0; k < BOXES; k++) {
          const gone = T_OUT0 + k * T_OUT_STEP + T_WHITE;
          if (t >= gone) continue;
          set(this.order[k], 1, t >= gone - T_WHITE ? 1 : 0, 0, 0);
        }
      }
      return st;
    }

    _tick(now) {
      if (this.done) return;
      requestAnimationFrame(this._tick);
      if (this.live && !this.ready && this.live.readyState >= 2 && this.live.videoWidth) this.ready = true;
      if (!this.ready) return;                      // wait for the desktop snapshot / first live frame
      if (this.live && this.liveFresh) {
        this.liveFresh = !this.live.requestVideoFrameCallback;
        this.liveCtx.drawImage(this.live, 0, 0, this.liveSmall.width, this.liveSmall.height);
        this._upload(this.liveSmall);
      }
      if (this.last !== null && this.frames >= 2 && (!this.o.waitForGo || this.going)) this.t += Math.min(0.05, (now - this.last) / 1000) * this.speed;
      this.last = now;
      if (this.o.holdAtOut && this.t >= T_OUT0 - 0.001) this.t = T_OUT0 - 0.001;   // keep glitching until handed over
      const t = this.t;
      if (!this.covered && t >= T_GLITCH0) { this.covered = true; if (this.o.onCovered) this.o.onCovered(); }
      if (this.o.holdAtOut && !this.outSent && this.t >= T_OUT0 - 0.002) { this.outSent = true; if (this.o.onOut) this.o.onOut(this.layout); }
      if (!this.revealed && !this.o.holdAtOut && t >= T_OUT0) {          // start the screensaver under the boxes
        this.revealed = true;
        if (this.o.onReveal) this.o.onReveal();
        if (!this.o.mainCanvas && !this.o.keepImage) { this._upload(new ImageData(new Uint8ClampedArray([0, 0, 0, 255]), 1, 1)); }
      }
      if (t >= T_END) { this.finish(); return; }
      const gl = this.gl;
      gl.uniform4fv(this.u.uState, this._state(t));
      gl.uniform1f(this.u.uOut, this.revealed ? 1 : 0);
      // see-through around the boxes until they cover everything; black gaps after (glitch shifts)
      gl.uniform1f(this.u.uClear, this.o.clearOutside ? (this.covered ? 2 : 1) : 0);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.imgTex);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.glyphTex);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (++this.frames === 2 && this.o.onFirstFrame) this.o.onFirstFrame();
    }

    go() { this.going = true; }

    finish() {
      if (this.done) return;
      this.done = true;
      if (!this.revealed && this.o.onReveal) this.o.onReveal();
      const ext = this.gl.getExtension('WEBGL_lose_context');
      this.canvas.remove();
      if (ext) ext.loseContext();
      if (this.o.onDone) this.o.onDone();
    }
  }
  BoxTransition.DURATION = T_END;

  global.BoxTransition = BoxTransition;
})(window);
