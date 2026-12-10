/*
 * ASCII Saver engine
 *  - AsciiRenderer: WebGL renderer that turns a small RGBA "grid" (one texel per
 *    character cell) into glyphs from a pre-rendered font atlas.
 *  - Scenes: procedural generators + video, each filling that grid every frame.
 *  - AsciiSaver: ties a canvas, settings, renderer and scene together.
 *
 * Grid alpha channel: 255 = choose glyph from the brightness ramp,
 *                     0..254 = use that atlas glyph index directly.
 */
(function (global) {
  'use strict';

  const CHARSETS = {
    classic:  ' .:-=+*#%@',
    detailed: ' .\'`^",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$',
    blocks:   ' ░▒▓█',
    binary:   ' .:01',
  };
  const EXTRA_GLYPHS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ<>/\\|=+*:$#@&%?!{}[]^~';

  const TINTS = {
    color: null,
    bw:    [1, 1, 1],
    green: [0.35, 1, 0.45],
    amber: [1, 0.72, 0.2],
  };

  // ------------------------------------------------------------------ renderer
  const VS = `attribute vec2 p; void main(){ gl_Position = vec4(p,0.,1.); }`;

  /* Pass 1 (only for video / drawn scenes): average the source image under each
   * character cell, once per cell, into a cols x rows texture. */
  const FS_CELLS = `
precision mediump float;
uniform sampler2D uSrc;
uniform vec4 uSrcRect;   // where the source sits on screen, in px: x, y, w, h
uniform vec2 uGridSize, uCell;
vec3 srcAt(vec2 px) {
  vec2 uv = (px - uSrcRect.xy) / uSrcRect.zw;
  if (uv.x < 0. || uv.y < 0. || uv.x > 1. || uv.y > 1.) return vec3(0.);
  return texture2D(uSrc, uv).rgb;
}
void main(){
  vec2 cell = vec2(floor(gl_FragCoord.x), uGridSize.y - 1. - floor(gl_FragCoord.y));
  vec2 c = (cell + 0.5) * uCell, q = uCell * 0.25;
  gl_FragColor = vec4((srcAt(c + vec2(-q.x, -q.y)) + srcAt(c + vec2(q.x, -q.y))
                     + srcAt(c + vec2(-q.x,  q.y)) + srcAt(c + vec2(q.x,  q.y))) * 0.25, 1.);
}`;

  /* Pass 2: per screen pixel, one lookup of the cell's color and one of the glyph. */
  const FS = `
precision mediump float;
uniform sampler2D uGrid, uAtlas;
uniform float uFlip;     // 1 when uGrid is the pass-1 texture (stored bottom-up)
uniform vec2 uGridSize, uCell, uRes;
uniform float uRampLen, uGlyphCount, uMono, uGain, uContrast, uExact;
uniform vec3 uTint, uBg;   // uBg: the color behind the characters (black unless the scene sets one)
void main(){
  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 cell = floor(p / uCell);
  if (cell.x >= uGridSize.x || cell.y >= uGridSize.y) { gl_FragColor = vec4(uBg, 1.); return; }
  vec2 guv = (cell + 0.5) / uGridSize;
  if (uFlip > 0.5) guv.y = 1. - guv.y;
  vec4 g = texture2D(uGrid, guv);
  vec3 rgb = g.rgb;
  float lum = dot(rgb, vec3(0.299, 0.587, 0.114)) * uGain;
  lum = clamp((lum - 0.5) * uContrast + 0.5, 0., 1.);
  float idx = g.a > 0.998 ? floor(lum * (uRampLen - 1.) + 0.5) : floor(g.a * 255. + 0.5);
  vec2 local = (p - cell * uCell) / uCell;
  float a = texture2D(uAtlas, vec2((idx + local.x) / uGlyphCount, local.y)).a;
  vec3 col;
  if (uMono > 0.5) {
    col = uTint * (0.3 + 0.7 * lum);
  } else if (uExact > 0.5) {
    col = rgb;                                   // the scene's colors as they are
  } else {
    float m = max(max(rgb.r, rgb.g), rgb.b);
    col = mix(rgb, rgb / max(m, 0.001), 0.6) * (0.35 + 0.65 * lum);
  }
  gl_FragColor = vec4(mix(uBg, col, a), 1.);
}`;

  /* Intro: the paused first frame drawn at two character sizes at once. An expanding
   * ripple made of dot characters (':' at the front, fading '.' rings behind it) sweeps
   * across on the new grid; inside the front the new (finer) size shows, outside the old.
   * Each size has its own crisp glyph row in the intro atlas: the ramp, then the dots. */
  const INTRO_DOTS = ':.';
  const FS_INTRO = `
precision highp float;
uniform sampler2D uSrc, uAtlas;
uniform vec4 uSrcRect;
uniform vec2 uRes, uAtlasSize, uCenter;
uniform vec3 uLvlA, uLvlB;      // cell w, cell h, atlas row y
uniform float uHasA, uRadius, uSpacing;
uniform sampler2D uField;       // signed distance to the bright characters, 16-bit packed in r,g
uniform vec4 uFieldInfo;        // min, range, px per sample, has field
uniform vec2 uFieldSize;
uniform float uRampLen, uMono, uGain, uContrast;
uniform vec3 uTint;
vec3 srcAt(vec2 px) {
  vec2 uv = (px - uSrcRect.xy) / uSrcRect.zw;
  if (uv.x < 0. || uv.y < 0. || uv.x > 1. || uv.y > 1.) return vec3(0.);
  return texture2D(uSrc, uv).rgb;
}
// < 0 inside the characters, > 0 out over the black space (falls back to distance from uCenter)
float sdAt(vec2 px) {
  if (uFieldInfo.w < 0.5) return length(px - uCenter);
  vec2 uv = clamp((floor(px / uFieldInfo.z) + 0.5) / uFieldSize, 0., 1.);
  vec4 e = texture2D(uField, uv);
  return uFieldInfo.x + (e.r * 255. * 256. + e.g * 255.) / 65535. * uFieldInfo.y;
}
vec3 cellColor(vec2 c, vec2 cs) {
  vec2 o = cs * 0.25;
  return (srcAt(c + vec2(-o.x, -o.y)) + srcAt(c + vec2(o.x, -o.y))
        + srcAt(c + vec2(-o.x,  o.y)) + srcAt(c + vec2(o.x,  o.y))) * 0.25;
}
vec3 shade(vec3 rgb, float lum) {
  if (uMono > 0.5) return uTint * (0.3 + 0.7 * lum);
  float m = max(max(rgb.r, rgb.g), rgb.b);
  return mix(rgb, rgb / max(m, 0.001), 0.6) * (0.35 + 0.65 * lum);
}
float glyph(float idx, vec2 local, vec3 L) {
  return texture2D(uAtlas, vec2((idx + local.x) * L.x, L.z + local.y * L.y) / uAtlasSize).a;
}
void main(){
  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);

  // ripple rings, laid out on the new grid: front ring k=0 (':'), then k=1,2 ('.') fading
  vec2 csB = uLvlB.xy;
  vec2 cellB = floor(p / csB);
  vec2 cB = (cellB + 0.5) * csB;
  float dB = sdAt(cB);
  float thick = 0.5 * max(csB.x, csB.y);
  for (int k = 0; k < 3; k++) {
    float r = uRadius - float(k) * uSpacing;
    if ((uFieldInfo.w > 0.5 || r > 0.) && abs(dB - r) < thick) {
      vec3 rgb = cellColor(cB, csB);
      float fade = 1. - float(k) * 0.3;
      vec3 col = uMono > 0.5 ? uTint : mix(shade(rgb, 1.), vec3(1.), 0.55);
      float a = glyph(uRampLen + (k == 0 ? 0. : 1.), (p - cellB * csB) / csB, uLvlB);
      gl_FragColor = vec4(min(col * fade * a, vec3(1.)), 1.);
      return;
    }
  }

  bool useB = sdAt(p) < uRadius;
  if (!useB && uHasA < 0.5) { gl_FragColor = vec4(0., 0., 0., 1.); return; }
  vec3 L = useB ? uLvlB : uLvlA;
  vec2 cs = L.xy;
  vec2 cell = floor(p / cs);
  vec3 rgb = cellColor((cell + 0.5) * cs, cs);
  float lum = dot(rgb, vec3(0.299, 0.587, 0.114)) * uGain;
  lum = clamp((lum - 0.5) * uContrast + 0.5, 0., 1.);
  float idx = floor(lum * (uRampLen - 1.) + 0.5);
  float a = glyph(idx, (p - cell * cs) / cs, L);
  gl_FragColor = vec4(shade(rgb, lum) * a, 1.);
}`;

  class AsciiRenderer {
    constructor(canvas, opts) {
      this.canvas = canvas;
      // desynchronized = Chromium's low-latency canvas path, which can skip a compositor copy
      const gl = canvas.getContext('webgl', { antialias: false, alpha: false, preserveDrawingBuffer: false,
        desynchronized: !!(opts && opts.lowLatency) });
      if (!gl) throw new Error('WebGL unavailable');
      this.gl = gl;
      const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o);
        if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
      const vs = sh(gl.VERTEX_SHADER, VS);
      const link = (fsSrc, names) => {
        const prog = gl.createProgram();
        gl.attachShader(prog, vs);
        gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fsSrc));
        gl.bindAttribLocation(prog, 0, 'p');
        gl.linkProgram(prog);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
        const u = {};
        for (const n of names) u[n] = gl.getUniformLocation(prog, n);
        return { prog, u };
      };
      this._link = link;
      this.main = link(FS, ['uGrid', 'uAtlas', 'uFlip', 'uGridSize', 'uCell', 'uRes', 'uRampLen', 'uGlyphCount', 'uMono', 'uTint', 'uGain', 'uContrast', 'uExact', 'uBg']);
      this.cells = link(FS_CELLS, ['uSrc', 'uSrcRect', 'uGridSize', 'uCell']);
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      const mkTex = (filter) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter || gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter || gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); return t; };
      this.gridTex = mkTex();
      this.atlasTex = mkTex();
      this.srcTex = mkTex(gl.LINEAR);
      this.cellTex = mkTex();
      this.fbo = gl.createFramebuffer();
      gl.useProgram(this.main.prog);
      gl.uniform1i(this.main.u.uGrid, 0);
      gl.uniform1i(this.main.u.uAtlas, 1);
      gl.useProgram(this.cells.prog);
      gl.uniform1i(this.cells.u.uSrc, 2);
      this.lastKey = null;
    }

    configure(fontPx, charset) {
      this._cfg = [fontPx, charset];
      const ramp = CHARSETS[charset] || CHARSETS.classic;
      const glyphs = Array.from(ramp + EXTRA_GLYPHS);
      this.rampLen = Array.from(ramp).length;
      this.extraStart = this.rampLen;
      this.extraLen = Array.from(EXTRA_GLYPHS).length;
      // a scene's own shapes (registerScene glyphs) come after the extra characters
      const custom = (this._custom || []).slice(0, Math.max(0, 250 - glyphs.length));
      this.customStart = glyphs.length;
      this.customLen = custom.length;
      const font = `bold ${fontPx}px Consolas, "Cascadia Mono", "DejaVu Sans Mono", "Courier New", monospace`;
      const m = document.createElement('canvas').getContext('2d');
      m.font = font;
      this.cellW = Math.max(3, Math.round(m.measureText('M').width));
      this.cellH = Math.max(5, Math.round(fontPx * 1.18));
      if (this._square) this.cellW = this.cellH;          // a scene with its own shapes asked for square cells
      const atlas = document.createElement('canvas');
      atlas.width = this.cellW * (glyphs.length + custom.length);
      atlas.height = this.cellH;
      const a = atlas.getContext('2d');
      a.font = font;
      a.fillStyle = '#fff';
      a.textAlign = 'center';
      a.textBaseline = 'middle';
      glyphs.forEach((g, i) => a.fillText(g, i * this.cellW + this.cellW / 2, this.cellH / 2 + 1));
      custom.forEach((draw, i) => {
        a.save();
        a.beginPath(); a.rect((glyphs.length + i) * this.cellW, 0, this.cellW, this.cellH); a.clip();
        a.translate((glyphs.length + i) * this.cellW, 0);
        a.fillStyle = '#fff'; a.strokeStyle = '#fff';
        try { draw(a, this.cellW, this.cellH); } catch (e) { console.error('ASCII Saver: a custom glyph failed to draw:', e && e.message); }
        a.restore();
      });
      this.glyphCount = glyphs.length + custom.length;
      const gl = this.gl;
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
      this.resize();
    }

    /* A scene's own glyph shapes (or null): rebuilds the glyph atlas when they change. */
    setCustomGlyphs(list, square) {
      const next = list && list.length ? list : null;
      if (next === (this._custom || null) && !!square === !!this._square) return;
      this._custom = next;
      this._square = !!square;
      if (this._cfg) this.configure(...this._cfg);
    }

    /* Build the intro atlas: one row of ramp glyphs per font size (largest first).
     * Returns [{px, cw, ch, row}]; cell sizes match configure() for the same px. */
    prepareIntro(pxList, charset) {
      const gl = this.gl;
      if (!this.intro) {
        this.intro = this._link(FS_INTRO, ['uSrc', 'uAtlas', 'uSrcRect', 'uRes', 'uAtlasSize', 'uCenter', 'uLvlA', 'uLvlB',
          'uHasA', 'uRadius', 'uSpacing', 'uRampLen', 'uMono', 'uGain', 'uContrast', 'uTint', 'uField', 'uFieldInfo', 'uFieldSize']);
        gl.useProgram(this.intro.prog);
        gl.uniform1i(this.intro.u.uSrc, 2);
        gl.uniform1i(this.intro.u.uAtlas, 4);
        gl.uniform1i(this.intro.u.uField, 5);
        this.fieldTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this.fieldTex);
        for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
          [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
        this.introAtlasTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this.introAtlasTex);
        for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
          [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      }
      const ramp = Array.from(CHARSETS[charset] || CHARSETS.classic);
      const glyphs = ramp.concat(Array.from(INTRO_DOTS));   // ripple dots follow the ramp
      const m = document.createElement('canvas').getContext('2d');
      const fontOf = (px) => `bold ${px}px Consolas, "Cascadia Mono", "DejaVu Sans Mono", "Courier New", monospace`;
      let y = 0;
      const levels = pxList.map((px) => {
        m.font = fontOf(px);
        const L = { px, cw: Math.max(3, Math.round(m.measureText('M').width)), ch: Math.max(5, Math.round(px * 1.18)), row: y };
        y += L.ch;
        return L;
      });
      const atlas = document.createElement('canvas');
      atlas.width = Math.max(...levels.map((L) => L.cw * glyphs.length));
      atlas.height = y;
      const a = atlas.getContext('2d');
      a.fillStyle = '#fff'; a.textAlign = 'center'; a.textBaseline = 'middle';
      for (const L of levels) {
        a.font = fontOf(L.px);
        glyphs.forEach((g, i) => a.fillText(g, i * L.cw + L.cw / 2, L.row + L.ch / 2 + 1));
      }
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, this.introAtlasTex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
      this.introAtlasSize = [atlas.width, atlas.height];
      this.introRampLen = ramp.length;
      this.lastIntroKey = null;
      this.introField = null;
      return levels;
    }

    /* bytes: RGBA, signed distance packed 16-bit in r,g; info: [min, range, pxPerSample] */
    setIntroField(bytes, w, h, info) {
      const gl = this.gl;
      if (!bytes) { this.introField = null; return; }
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, this.fieldTex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      this.introField = { w, h, info };
      this.lastIntroKey = null;
    }

    uploadSource(src) {
      const gl = this.gl;
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.srcTex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    }

    /* o: { srcRect, A (level or null = empty), B, center, radius, band, amp, colorMode, gain, contrast } */
    drawIntro(o) {
      const key = [o.radius.toFixed(1), o.A ? o.A.px : 0, o.B.px, o.colorMode, o.contrast, this.canvas.width, this.canvas.height].join('|');
      if (key === this.lastIntroKey) return false;      // holding still: keep the last frame
      this.lastIntroKey = key;
      this.drew = true;
      this.lastKey = null;
      const gl = this.gl, u = this.intro.u;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.useProgram(this.intro.prog);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.srcTex);
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, this.introAtlasTex);
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, this.fieldTex);
      const fld = this.introField;
      gl.uniform4f(u.uFieldInfo, fld ? fld.info[0] : 0, fld ? fld.info[1] : 1, fld ? fld.info[2] : 1, fld ? 1 : 0);
      gl.uniform2f(u.uFieldSize, fld ? fld.w : 1, fld ? fld.h : 1);
      const A = o.A || o.B;
      gl.uniform4fv(u.uSrcRect, o.srcRect);
      gl.uniform2f(u.uRes, this.canvas.width, this.canvas.height);
      gl.uniform2f(u.uAtlasSize, this.introAtlasSize[0], this.introAtlasSize[1]);
      gl.uniform2f(u.uCenter, o.center[0], o.center[1]);
      gl.uniform3f(u.uLvlA, A.cw, A.ch, A.row);
      gl.uniform3f(u.uLvlB, o.B.cw, o.B.ch, o.B.row);
      gl.uniform1f(u.uHasA, o.A ? 1 : 0);
      gl.uniform1f(u.uRadius, o.radius);
      gl.uniform1f(u.uSpacing, o.spacing);
      gl.uniform1f(u.uRampLen, this.introRampLen);
      const tint = TINTS[o.colorMode];
      gl.uniform1f(u.uMono, tint ? 1 : 0);
      gl.uniform3fv(u.uTint, tint || [1, 1, 1]);
      gl.uniform1f(u.uGain, o.gain || 1);
      gl.uniform1f(u.uContrast, o.contrast || 1);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return true;
    }

    resize() {
      const c = this.canvas, gl = this.gl;
      this.cols = Math.ceil(c.width / this.cellW);
      this.rows = Math.ceil(c.height / this.cellH);
      this.grid = new Uint8Array(this.cols * this.rows * 4);
      // pass-1 target: one texel per character cell
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.cellTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.cols, this.rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.cellTex, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.lastKey = null;   // force the next draw
    }

    /* opts.source: a canvas or video sampled on the GPU (no CPU readback);
     * without it the CPU-filled grid is uploaded instead.
     * Returns false when nothing changed and the frame was skipped: the screen
     * simply keeps showing the previous frame, costing no GPU work. */
    draw(opts) {
      const gl = this.gl;
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      const bg = opts.background || null;
      const key = [opts.colorMode, opts.gain, opts.contrast, opts.exact ? 1 : 0, bg ? bg.join(',') : '', opts.source ? opts.srcRect.join(',') : 'grid',
        this.cols, this.rows, this.cellW, this.glyphCount, this.canvas.width, this.canvas.height].join('|');
      if (opts.source && !opts.upload && key === this.lastKey) return false;
      this.lastKey = key;
      this.drew = true;

      let gridTex = this.gridTex, flip = 0;
      if (opts.source) {
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, this.srcTex);
        if (opts.upload) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, opts.source);
        // pass 1: cols x rows cell colors
        const c = this.cells;
        gl.useProgram(c.prog);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
        gl.viewport(0, 0, this.cols, this.rows);
        gl.uniform4fv(c.u.uSrcRect, opts.srcRect);
        gl.uniform2f(c.u.uGridSize, this.cols, this.rows);
        gl.uniform2f(c.u.uCell, this.cellW, this.cellH);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gridTex = this.cellTex; flip = 1;
      } else {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.gridTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.cols, this.rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.grid);
      }
      // pass 2: glyphs on screen
      const u = this.main.u;
      gl.useProgram(this.main.prog);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, gridTex);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
      gl.uniform1f(u.uFlip, flip);
      gl.uniform2f(u.uGridSize, this.cols, this.rows);
      gl.uniform2f(u.uCell, this.cellW, this.cellH);
      gl.uniform2f(u.uRes, this.canvas.width, this.canvas.height);
      gl.uniform1f(u.uRampLen, this.rampLen);
      gl.uniform1f(u.uGlyphCount, this.glyphCount);
      const tint = TINTS[opts.colorMode];
      gl.uniform1f(u.uMono, tint ? 1 : 0);
      gl.uniform3fv(u.uTint, tint || [1, 1, 1]);
      gl.uniform1f(u.uGain, opts.gain || 1);
      gl.uniform1f(u.uContrast, opts.contrast || 1);
      gl.uniform1f(u.uExact, opts.exact ? 1 : 0);
      // background: 0-255 RGB; in black & white it becomes the matching shade of the tint
      let b = bg ? bg.map((v) => Math.max(0, Math.min(255, Number(v) || 0)) / 255) : [0, 0, 0];
      if (tint) { const l = b[0] * 0.299 + b[1] * 0.587 + b[2] * 0.114; b = tint.map((t) => t * l); }
      gl.uniform3fv(u.uBg, b);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return true;
    }
  }

  // ------------------------------------------------------------------ helpers
  const rand = (a, b) => a + (b - a) * Math.random();

  /* Scenes that draw with Canvas2D at a modest resolution (~3 px per character
   * cell). The canvas goes straight to the GPU, which averages each cell. */
  class DrawnScene {
    setup(r) {
      this.r = r;
      this.k = 3 / r.cellW;
      this.sw = Math.max(16, Math.round(r.canvas.width * this.k));
      this.sh = Math.max(16, Math.round(r.canvas.height * this.k));
      this.src = document.createElement('canvas');
      this.src.width = this.sw; this.src.height = this.sh;
      this.ctx = this.src.getContext('2d', { willReadFrequently: true });
      this.init();
    }
    init() {}
    get source() { return this.src; }
    srcRect() { return [0, 0, this.r.canvas.width, this.r.canvas.height]; }
    takeUpload() { return true; }
    frame(dt) { this.update(dt); }
  }

  // ------------------------------------------------------------------ Video
  /* Plays the pre-converted clip (already scaled down to roughly character-cell
   * resolution on import), so decoding is cheap. Each new frame goes straight
   * to the GPU; glyphs and colors are picked in the shader. */
  class VideoScene {
    constructor(url, fit, paused, loop, rate) {
      this.url = url; this.fit = fit || 'cover'; this.startPaused = !!paused; this.loop = loop !== false;
      this.rate = Math.max(0.1, Number(rate) || 1);
    }
    setRate(r) { this.rate = Math.max(0.1, Number(r) || 1); if (this.video) { this.video.defaultPlaybackRate = this.rate; this.video.playbackRate = this.rate; } }
    get finished() { const v = this.video; return !!(v && (v.ended || v.error)); }
    get gain() { return 1; }
    setup(r) {
      this.r = r;
      r.grid.fill(0);
      const v = document.createElement('video');
      v.muted = true; v.loop = this.loop; v.playsInline = true; v.autoplay = !this.startPaused;
      v.defaultPlaybackRate = this.rate; v.playbackRate = this.rate;
      v.preload = 'auto';
      v.src = this.url;
      if (!this.startPaused) v.play().catch(() => {});
      this.video = v;
      this.fresh = false;
      const onFrame = () => { this.fresh = true; if (this.video === v) v.requestVideoFrameCallback(onFrame); };
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(onFrame);
      else this.fresh = true;
    }
    /* Once a frame has been shown, keep using the video texture even while the
     * video briefly has no frame ready (e.g. seeking back to the start on loop):
     * the GPU still holds the last frame, so it stays on screen instead of black. */
    get source() {
      const v = this.video;
      if (!v) return null;
      if (v.readyState >= 2 && v.videoWidth) { this.hasFrame = true; this.vw = v.videoWidth; this.vh = v.videoHeight; }
      return this.hasFrame ? v : null;
    }
    takeUpload() {
      const v = this.video;
      if (!v || v.readyState < 2) return false;          // nothing new to upload: keep the last frame
      const f = this.fresh || !v.requestVideoFrameCallback; this.fresh = false; return f;
    }
    srcRect() {
      const W = this.r.canvas.width, H = this.r.canvas.height;
      const vr = this.vw / this.vh, sr = W / H;
      let w, h;
      if ((this.fit === 'cover') === (vr > sr)) { h = H; w = H * vr; } else { w = W; h = W / vr; }
      return [(W - w) / 2, (H - h) / 2, w, h];
    }
    frame() {}
    play() { if (this.video) this.video.play().catch(() => {}); }
    destroy() { const v = this.video; this.video = null; if (v) { v.pause(); v.removeAttribute('src'); v.load(); } }
  }

  // ------------------------------------------------------------------ direct scenes
  class DirectScene {
    setup(r) { this.r = r; this.init(); }
    init() {}
    get gain() { return 1; }
  }

  // ------------------------------------------------------------------ scene registry
  /* Every procedural mode registers itself here: the built-in ones (src/scenes/*.js) and
   * plugins from the plugins folder, through window.AsciiSaverAPI.registerScene. */
  const SCENES = new Map();
  const RESERVED = new Set(['video', 'shuffle']);
  function registerScene(def) {
    const from = API._loading;                       // set while a plugin file is being loaded
    const where = from ? `plugin ${from.name}` : 'built-in scene';
    try {
      if (!def || typeof def !== 'object') throw new Error('registerScene needs { id, name, create }');
      const id = String(def.id || '').trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(id)) throw new Error(`invalid id "${def.id}" (letters, digits, - and _ only)`);
      if (RESERVED.has(id)) throw new Error(`the id "${id}" is reserved`);
      if (SCENES.has(id)) throw new Error(`a mode with the id "${id}" already exists`);
      if (typeof def.create !== 'function') throw new Error('create must be a function returning a scene');
      let glyphs = null;
      if (def.glyphs !== undefined) {
        if (!Array.isArray(def.glyphs) || !def.glyphs.every((g) => typeof g === 'function')) throw new Error('glyphs must be a list of drawing functions');
        if (def.glyphs.length > 64) throw new Error('at most 64 glyphs');
        glyphs = def.glyphs.slice();
      }
      // a starting look for the mode (only look settings), used the first time it's picked
      let look = null;
      if (def.look !== undefined) {
        if (!def.look || typeof def.look !== 'object') throw new Error('look must be an object of look settings');
        look = {};
        for (const [k, v] of Object.entries(def.look)) if (LOOK_KEYS.includes(k)) look[k] = v;
      }
      const options = def.options !== undefined ? checkOptions(def.options) : [];
      SCENES.set(id, { id, name: String(def.name || id).slice(0, 40), description: String(def.description || '').slice(0, 60),
        create: def.create, plugin: from ? from.name : null, inShuffle: def.shuffle !== false, glyphs,
        squareCells: !!(glyphs && def.squareCells), look, options });
      return true;
    } catch (e) {
      console.error(`ASCII Saver: ${where}: ${e.message}`);
      if (from) (API.errors = API.errors || []).push(`${from.name}: ${e.message}`);
      return false;
    }
  }
  /* Options a mode shows in Settings (its own "mode settings" section):
   * { key, label, type: 'slider' | 'color' | 'toggle' | 'choice', default, min, max, step, choices } */
  function checkOptions(list) {
    if (!Array.isArray(list)) throw new Error('options must be a list');
    if (list.length > 24) throw new Error('at most 24 options');
    const seen = new Set();
    return list.map((o, i) => {
      if (!o || typeof o !== 'object') throw new Error(`option ${i + 1} is not an object`);
      const key = String(o.key || '');
      if (!/^[a-zA-Z][a-zA-Z0-9_]{0,30}$/.test(key)) throw new Error(`option ${i + 1}: invalid key "${o.key}"`);
      if (seen.has(key)) throw new Error(`option "${key}" is listed twice`);
      seen.add(key);
      const out = { key, label: String(o.label || key).slice(0, 40), type: o.type };
      if (o.type === 'slider') {
        out.min = Number(o.min); out.max = Number(o.max); out.step = Number(o.step) || (out.max - out.min) / 100;
        if (!isFinite(out.min) || !isFinite(out.max) || out.max <= out.min) throw new Error(`option "${key}": slider needs min < max`);
        out.default = Math.min(out.max, Math.max(out.min, Number(o.default ?? out.min)));
      } else if (o.type === 'color') {
        out.default = /^#[0-9a-f]{6}$/i.test(o.default || '') ? o.default.toLowerCase() : '#ffffff';
      } else if (o.type === 'toggle') {
        out.default = !!o.default;
      } else if (o.type === 'choice') {
        if (!Array.isArray(o.choices) || !o.choices.length) throw new Error(`option "${key}": choice needs choices`);
        out.choices = o.choices.slice(0, 12).map((c) => (Array.isArray(c) ? [String(c[0]), String(c[1] ?? c[0])] : [String(c), String(c)]));
        out.default = out.choices.some((c) => c[0] === String(o.default)) ? String(o.default) : out.choices[0][0];
      } else throw new Error(`option "${key}": unknown type "${o.type}" (slider, color, toggle or choice)`);
      return out;
    });
  }
  /* a mode's option values: its defaults, overridden by what's saved in settings.pluginOptions[id] */
  function optionValues(def, saved) {
    const mine = (saved && saved[def.id]) || {}, out = {};
    for (const o of def.options || []) {
      let v = mine[o.key];
      if (o.type === 'slider') { v = Number(v); if (!isFinite(v)) v = o.default; v = Math.min(o.max, Math.max(o.min, v)); }
      else if (o.type === 'color') v = /^#[0-9a-f]{6}$/i.test(v || '') ? v.toLowerCase() : o.default;
      else if (o.type === 'toggle') v = typeof v === 'boolean' ? v : o.default;
      else v = o.choices.some((c) => c[0] === v) ? v : o.default;
      out[o.key] = v;
    }
    return out;
  }
  const hexToRgb = (h) => [1, 3, 5].map((i) => parseInt(String(h).slice(i, i + 2), 16) || 0);

  const API = {
    version: 3,                                     // 2: registerScene glyphs; 3: options, background, exactColor
    optionValues: (id, saved) => { const d = SCENES.get(id); return d ? optionValues(d, saved) : {}; },
    hexToRgb,
    registerScene,
    DrawnScene, DirectScene, rand,
    scenes: () => [...SCENES.values()],
    _loading: null,
    errors: [],
  };
  global.AsciiSaverAPI = API;

  // ------------------------------------------------------------------ intro timeline
  /* Ripple from nothing to the coarsest size, then step by step to the final size,
   * holding briefly between steps; null once it's time to play. */
  class IntroRipple {
    constructor(n) {
      const RIPPLE = 1.1;
      this.t = 0;
      this.segs = [];
      let t = 0;
      for (let i = 0; i < n; i++) {
        this.segs.push({ from: i - 1, to: i, start: t, dur: RIPPLE,
          center: [0.5 + (Math.random() - 0.5) * 0.35, 0.5 + (Math.random() - 0.5) * 0.35] });
        t += RIPPLE + (i === 0 ? 1.0 : i === n - 1 ? 0.5 : 0.6);
      }
      this.total = t;
    }
    at(t) {
      if (t >= this.total) return null;
      let s = this.segs[0];
      for (const x of this.segs) if (x.start <= t) s = x;
      const k = Math.min(1, (t - s.start) / s.dur);
      return { from: s.from, to: s.to, center: s.center, p: 0.5 - 0.5 * Math.cos(Math.PI * k) };
    }
  }

  // ------------------------------------------------------------------ per-video / per-mode looks
  /* Look settings live in settings.profiles, keyed 'video:<file>' or 'mode:<name>'.
   * Anything a profile doesn't set falls back to the top-level settings. */
  const LOOK_KEYS = ['colorMode', 'charset', 'fontSize', 'contrast', 'videoFit', 'fps', 'intro', 'introVideo', 'rippleSpeed', 'startTransition', 'videoSpeed', 'startSpeed'];
  const AsciiLook = {
    KEYS: LOOK_KEYS,
    key(s, mode) {
      const m = mode || s.mode;
      return m === 'video' ? (s.activeVideo ? 'video:' + s.activeVideo : 'mode:mystify') : 'mode:' + m;
    },
    resolve(s, key) {
      const p = (s.profiles || {})[key] || {}, out = {};
      for (const k of LOOK_KEYS) out[k] = p[k] !== undefined ? p[k] : s[k];
      return out;
    },
  };

  // ------------------------------------------------------------------ AsciiSaver
  class AsciiSaver {
    /* settings: { mode, colorMode, charset, fontSize, contrast, videoUrl, videoFit, shuffleMinutes } */
    constructor(canvas, settings) {
      this.canvas = canvas;
      this.skipRippleIn = !!(settings && settings.skipRippleIn);   // box load-in: start already at coarse characters
      this.r = new AsciiRenderer(canvas, { lowLatency: settings && settings.lowLatencyCanvas });
      this.settings = {};
      this.running = false;
      this._loop = this._loop.bind(this);
      this.apply(settings);
    }
    apply(s) {
      const old = this.settings;
      this.settings = Object.assign({}, s);
      const sizeChanged = this._syncSize();
      if (!this.scene || sizeChanged || old.mode !== s.mode || old.videoUrl !== s.videoUrl || old.activeVideo !== s.activeVideo) {
        this._newScene(sizeChanged);
        return;
      }
      // a plugin mode's own settings changed: hand them to the running scene
      if (this.scene && this.scene.options && JSON.stringify(old.pluginOptions || {}) !== JSON.stringify(s.pluginOptions || {})) {
        const def = SCENES.get(this.currentMode);
        if (def) {
          this.scene.options = optionValues(def, s.pluginOptions);
          if (this.scene.optionsChanged) try { this.scene.optionsChanged(); } catch (e) { console.error(e); }
        }
      }
      // same scene: pick up look changes (in shuffle, the mode on screen keeps its own look)
      const prevFit = this.look.videoFit, prevIntro = this.look.intro, prevStart = this.look.introVideo;
      if (this.scene && this.scene.setRate) this.scene.setRate(this._rate(true));   // speed changes apply live
      const reconfigured = this._applyLook(false);
      if (reconfigured || prevStart !== this.look.introVideo
        || (this.currentMode === 'video' && (prevFit !== this.look.videoFit || prevIntro !== this.look.intro))) this._buildScene();
    }
    /* Resolve the look for the mode on screen; returns true if the glyph grid had to be rebuilt. */
    _applyLook(force) {
      const look = AsciiLook.resolve(this.settings, AsciiLook.key(this.settings, this.currentMode));
      const old = this.look || {};
      this.look = look;
      if (force || old.fontSize !== look.fontSize || old.charset !== look.charset) {
        this.r.configure(Math.max(4, Math.round(look.fontSize * this._scale())), look.charset);
        return true;
      }
      return false;
    }
    /* Backing-store scale: device pixels x renderScale (0.5 = half resolution,
     * scaled back up with sharp "chunky" pixels). */
    _scale() { return (window.devicePixelRatio || 1) * (Number(this.settings.renderScale) || 1); }
    _syncSize() {
      const k = this._scale();
      this.canvas.style.imageRendering = k < (window.devicePixelRatio || 1) ? 'pixelated' : '';
      const w = Math.max(1, Math.round(this.canvas.clientWidth * k));
      const h = Math.max(1, Math.round(this.canvas.clientHeight * k));
      if (w === this.canvas.width && h === this.canvas.height) return false;
      this.canvas.width = w; this.canvas.height = h;
      return true;
    }
    _pickMode() {
      const m = this.settings.mode;
      if (m === 'shuffle') {
        const keys = [...SCENES.values()].filter(d => d.inShuffle).map(d => d.id).filter(k => k !== this.currentMode);
        return keys.length ? keys[Math.floor(Math.random() * keys.length)] : 'mystify';
      }
      if (m === 'video' && !this.settings.videoUrl) return 'mystify';
      return m;
    }
    _newScene(forceConfig) {
      this.currentMode = this._pickMode();
      this._applyLook(forceConfig || !this.look);
      this._buildScene();
      this.sceneStart = performance.now();
    }
    _startClipUrl() {
      const f = this.look.introVideo;
      const v = f && (this.settings.videos || []).find((x) => x.file === f && x.status === 'ready');
      return v ? v.url : null;
    }
    /* skipStart: the start animation already played (or isn't wanted) */
    _buildScene(skipStart) {
      if (this.scene && this.scene.destroy) this.scene.destroy();
      this.intro = null;
      const startUrl = skipStart ? null : this._startClipUrl();
      this.startClip = !!startUrl;
      if (startUrl) {                      // play the start animation once, then build the real scene
        this.scene = new VideoScene(startUrl, 'cover', false, false, this.look.startSpeed);
        this.scene.setup(this.r);
        return;
      }
      const isVideo = this.currentMode === 'video';
      const wantIntro = isVideo && this.look.intro !== 'off';
      if (isVideo) {
        this.r.setCustomGlyphs(null);
        this.scene = new VideoScene(this.settings.videoUrl, 'cover', wantIntro, true, this.look.videoSpeed);
        this.scene.setup(this.r);
      } else this.scene = this._makeProcedural(this.currentMode);
      this.intro = null;
      if (wantIntro) {
        // character sizes from coarse to the final one; the final matches configure() exactly
        const f = Math.max(4, Math.round(this.look.fontSize * this._scale()));
        const rampLen = Array.from(CHARSETS[this.look.charset] || CHARSETS.classic).length;
        const maxTex = this.r.gl.getParameter(this.r.gl.MAX_TEXTURE_SIZE) || 4096;
        let top = 4;
        while (top > 1.6 && f * top * 0.65 * (rampLen + 2) > maxTex) top *= 0.85;   // keep the atlas within GPU limits
        const mults = [top, 1 + (top - 1) * 0.5, 1 + (top - 1) * 0.2, 1];
        const pxs = [...new Set(mults.map((m) => Math.max(4, Math.round(f * m))))].sort((a, b) => b - a);
        this.introLevels = this.r.prepareIntro(pxs, this.look.charset);
        this.intro = new IntroRipple(this.introLevels.length);
        if (this.skipRippleIn) { this.intro.t = this.intro.segs[0].start + this.intro.segs[0].dur; this.skipRippleIn = false; }
      }
    }
    /* a procedural scene from the registry; a plugin that fails to start falls back to Mystify */
    _makeProcedural(id) {
      const def = SCENES.get(id) || SCENES.get('mystify') || SCENES.values().next().value;
      try {
        this.r.setCustomGlyphs(def.glyphs, def.squareCells);   // before setup: the scene can read customStart
        const sc = def.create();
        sc.options = optionValues(def, this.settings.pluginOptions);   // the mode's settings, before setup
        sc.setup(this.r);
        sc.__plugin = def.plugin;
        return sc;
      } catch (e) {
        console.error(`ASCII Saver: mode "${def.id}" failed to start: ${e && e.message}`);
        if (def.id === 'mystify') throw e;
        return this._makeProcedural('mystify');
      }
    }
    replayIntro() { this._buildScene(); }
    /* playback speed of what's on screen: the start animation's or the video's (1 otherwise) */
    _rate(resolveLook) {
      const look = resolveLook ? AsciiLook.resolve(this.settings, AsciiLook.key(this.settings, this.currentMode)) : this.look;
      if (!this.scene || !this.scene.setRate || !look) return 1;
      return Math.max(0.1, Number(this.startClip ? look.startSpeed : look.videoSpeed) || 1);
    }

    /* Keep a copy of the start animation's final frames (as drawn in ASCII), for the
     * fade / boxes hand-over to the main scene. */
    _snapClip() {
      const v = this.scene.video;
      if (!v || !v.duration || v.duration - v.currentTime > 0.4) return;
      if (!this.clipSnap || this.clipSnap.width !== this.canvas.width || this.clipSnap.height !== this.canvas.height) {
        this.clipSnap = document.createElement('canvas');
        this.clipSnap.width = this.canvas.width; this.clipSnap.height = this.canvas.height;
      }
      this.clipSnap.getContext('2d').drawImage(this.canvas, 0, 0);
      this.clipSnapped = true;
    }

    /* Start animation finished: hand over with a cut, a fade, or the boxes. */
    _endStartClip() {
      this.startClip = false;
      const how = this.look.startTransition || 'cut';
      const snap = this.clipSnapped ? this.clipSnap : null;
      this.clipSnap = null; this.clipSnapped = false;
      const speed = Number(this.settings.loadInSpeed) || 1;
      const parent = this.canvas.parentNode;
      if (how === 'boxes' && snap && global.BoxTransition) {
        this.skipRippleIn = true;
        this._buildScene(true);
        this.pause(true);
        const hook = (drew) => bt.saverFrame(drew);
        const bt = new global.BoxTransition(parent, { image: snap, mainCanvas: this.canvas, speed,
          onReveal: () => this.pause(false),
          onDone: () => { if (this.afterFrame === hook) this.afterFrame = null; } });
        this.afterFrame = hook;
        return;
      }
      this._buildScene(true);
      if (how === 'fade' && snap) {
        const ms = 900 / speed;
        Object.assign(snap.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', zIndex: 4,
          pointerEvents: 'none', transition: `opacity ${ms}ms ease` });
        parent.appendChild(snap);
        requestAnimationFrame(() => requestAnimationFrame(() => { snap.style.opacity = '0'; }));
        setTimeout(() => snap.remove(), ms + 150);
      }
    }

    /* Signed distance (px) from the bright characters of the paused first frame:
     * negative inside them, positive over the black space. The ripple starts deep
     * inside the characters and rolls outward. */
    _buildField(v) {
      const W = this.canvas.width, H = this.canvas.height, k = 8;
      const gw = Math.ceil(W / k), gh = Math.ceil(H / k), n = gw * gh;
      const c = document.createElement('canvas'); c.width = gw; c.height = gh;
      const x = c.getContext('2d', { willReadFrequently: true });
      x.fillStyle = '#000'; x.fillRect(0, 0, gw, gh);
      const r = this.scene.srcRect();
      x.drawImage(v, r[0] / k, r[1] / k, r[2] / k, r[3] / k);
      const d = x.getImageData(0, 0, gw, gh).data;
      const con = this.look.contrast || 1, gain = this.scene.gain || 1;
      const inside = new Uint8Array(n);
      let count = 0;
      for (let i = 0; i < n; i++) {
        let l = (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) / 255 * gain;
        l = Math.min(1, Math.max(0, (l - 0.5) * con + 0.5));
        if (l > 0.25) { inside[i] = 1; count++; }
      }
      if (!count || count === n) { this.r.setIntroField(null); this.field = null; return; }   // nothing to start from
      // two-pass chamfer distance transform, once towards the characters, once away from them
      const dist = (target) => {
        const D = new Float32Array(n), INF = 1e9, s2 = Math.SQRT2;
        for (let i = 0; i < n; i++) D[i] = inside[i] === target ? 0 : INF;
        for (let yy = 0; yy < gh; yy++) for (let xx = 0; xx < gw; xx++) {
          const i = yy * gw + xx; let m = D[i];
          if (xx > 0) m = Math.min(m, D[i - 1] + 1);
          if (yy > 0) { m = Math.min(m, D[i - gw] + 1); if (xx > 0) m = Math.min(m, D[i - gw - 1] + s2); if (xx < gw - 1) m = Math.min(m, D[i - gw + 1] + s2); }
          D[i] = m;
        }
        for (let yy = gh - 1; yy >= 0; yy--) for (let xx = gw - 1; xx >= 0; xx--) {
          const i = yy * gw + xx; let m = D[i];
          if (xx < gw - 1) m = Math.min(m, D[i + 1] + 1);
          if (yy < gh - 1) { m = Math.min(m, D[i + gw] + 1); if (xx < gw - 1) m = Math.min(m, D[i + gw + 1] + s2); if (xx > 0) m = Math.min(m, D[i + gw - 1] + s2); }
          D[i] = m;
        }
        return D;
      };
      const toChars = dist(1), toBlack = dist(0);
      const sd = new Float32Array(n);
      let mn = Infinity, mx = -Infinity;
      for (let i = 0; i < n; i++) {
        sd[i] = (inside[i] ? -toBlack[i] : toChars[i]) * k;
        if (sd[i] < mn) mn = sd[i]; if (sd[i] > mx) mx = sd[i];
      }
      const range = Math.max(1, mx - mn), bytes = new Uint8Array(n * 4);
      for (let i = 0; i < n; i++) {
        const q = Math.round((sd[i] - mn) / range * 65535);
        bytes[i * 4] = q >> 8; bytes[i * 4 + 1] = q & 255; bytes[i * 4 + 3] = 255;
      }
      this.r.setIntroField(bytes, gw, gh, [mn, range, k]);
      this.field = { min: mn, max: mx };
    }
    _drawIntro(dt) {
      const src = this.scene.source;
      if (!src) return true;                       // wait for the first frame before starting the clock
      if (!this.intro.uploaded) { this.r.uploadSource(src); this._buildField(src); this.intro.uploaded = true; dt = 0; }
      this.intro.t += dt * (Number(this.look.rippleSpeed) || 1);   // 0.5 slow ... 2 very fast
      const st = this.intro.at(this.intro.t);
      if (!st) { this.intro = null; this.scene.play(); return false; }
      const W = this.canvas.width, H = this.canvas.height;
      const cx = st.center[0] * W, cy = st.center[1] * H;
      const maxD = Math.max(Math.hypot(cx, cy), Math.hypot(W - cx, cy), Math.hypot(cx, H - cy), Math.hypot(W - cx, H - cy));
      const A = st.from >= 0 ? this.introLevels[st.from] : null, B = this.introLevels[st.to];
      const spacing = Math.max(B.ch * 2.5, Math.max(W, H) * 0.035);   // gap between the dot rings
      const radius = this.field
        ? this.field.min - spacing + st.p * (this.field.max - this.field.min + spacing * 3.5)
        : st.p * (maxD + spacing * 2.5);
      this.r.drawIntro({ srcRect: this.scene.srcRect(), A, B, center: [cx, cy], radius, spacing, colorMode: this.look.colorMode, gain: this.scene.gain, contrast: this.look.contrast || 1 });
      return true;
    }
    /* A copy of what's on screen (exit animation): forces one redraw and copies it straight
     * after drawing, while the WebGL buffer still holds it. Resolves to a canvas, or null. */
    snapshot(timeoutMs = 600) {
      return new Promise((ok) => {
        const prev = this.afterFrame;
        let done = false;
        const finish = (c) => { if (done) return; done = true; if (this.afterFrame === hook) this.afterFrame = prev; ok(c); };
        const hook = (drew) => {
          if (prev) prev(drew);
          if (!drew) return;
          const c = document.createElement('canvas');
          c.width = this.canvas.width; c.height = this.canvas.height;
          c.getContext('2d').drawImage(this.canvas, 0, 0);
          finish(c);
        };
        this.afterFrame = hook;
        this.r.lastKey = null; this.r.lastIntroKey = null;   // redraw even if nothing changed
        this.last = performance.now() - 1000 / ((this.look && this.look.fps) || 30);   // ...without waiting for the frame-rate cap
        setTimeout(() => finish(null), timeoutMs);
      });
    }
    start() { if (!this.running) { this.running = true; this.last = performance.now(); requestAnimationFrame(this._loop); } }
    stop() { this.running = false; if (this.scene && this.scene.destroy) this.scene.destroy(); }
    pause(p) {
      this.paused = p;
      if (this.scene && this.scene.video) { if (p) this.scene.video.pause(); else if (!this.intro) this.scene.video.play().catch(() => {}); }
    }
    _loop(now) {
      if (!this.running) return;
      requestAnimationFrame(this._loop);
      this.r.drew = false;
      this._frame(now);
      if (this.startClip && this.r.drew) this._snapClip();
      if (this.afterFrame) this.afterFrame(this.r.drew);   // e.g. the box transition reads this frame
    }
    _frame(now) {
      // Cap the frame rate (monitors may refresh at 144 Hz+; 30 fps is plenty for ASCII).
      // a slowed-down video changes frames less often: draw less often too (saves work);
      // sped up, drawing stays at the set rate and in-between frames are simply skipped
      const fps = ((this.look && this.look.fps) || 30) * (this.intro ? 1 : Math.min(1, this._rate()));
      if (this.paused || now - this.last < 1000 / fps - 3) return;
      const dt = Math.min(0.25, (now - this.last) / 1000);
      this.last = now;
      if (this._syncSize()) { this.r.resize(); this._buildScene(); }
      const s = this.settings;
      if (s.mode === 'shuffle' && now - this.sceneStart > (s.shuffleMinutes || 2) * 60000) this._newScene();
      if (this.startClip && this.scene.finished) this._endStartClip();
      try { this.scene.frame(dt); }
      catch (e) {                                         // a broken plugin: switch to Mystify instead of freezing
        console.error(`ASCII Saver: mode "${this.currentMode}" stopped: ${e && e.message}`);
        if (this.scene.destroy) try { this.scene.destroy(); } catch {}
        this.scene = this._makeProcedural('mystify');
        return;
      }
      if (this.intro && this._drawIntro(dt)) return;
      const source = this.scene.source || null;
      this.r.draw({
        colorMode: this.look.colorMode,
        gain: this.scene.gain,
        background: this.scene.background || null,       // a scene can set the color behind its characters
        exact: !!this.scene.exactColor,                  // ...and ask for its colors exactly as given
        contrast: this.currentMode === 'video' ? (this.look.contrast || 1) : 1,
        source,
        srcRect: source ? this.scene.srcRect() : null,
        upload: source ? this.scene.takeUpload() : false,
      });
    }
  }

  global.AsciiSaver = AsciiSaver;
  global.AsciiLook = AsciiLook;
  })(window);
