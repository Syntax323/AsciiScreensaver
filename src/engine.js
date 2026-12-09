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
uniform float uRampLen, uGlyphCount, uMono, uGain, uContrast;
uniform vec3 uTint;
void main(){
  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 cell = floor(p / uCell);
  if (cell.x >= uGridSize.x || cell.y >= uGridSize.y) { gl_FragColor = vec4(0.,0.,0.,1.); return; }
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
  } else {
    float m = max(max(rgb.r, rgb.g), rgb.b);
    col = mix(rgb, rgb / max(m, 0.001), 0.6) * (0.35 + 0.65 * lum);
  }
  gl_FragColor = vec4(col * a, 1.);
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
      this.main = link(FS, ['uGrid', 'uAtlas', 'uFlip', 'uGridSize', 'uCell', 'uRes', 'uRampLen', 'uGlyphCount', 'uMono', 'uTint', 'uGain', 'uContrast']);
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
      const ramp = CHARSETS[charset] || CHARSETS.classic;
      const glyphs = Array.from(ramp + EXTRA_GLYPHS);
      this.rampLen = Array.from(ramp).length;
      this.extraStart = this.rampLen;
      this.extraLen = Array.from(EXTRA_GLYPHS).length;
      const font = `bold ${fontPx}px Consolas, "Cascadia Mono", "DejaVu Sans Mono", "Courier New", monospace`;
      const m = document.createElement('canvas').getContext('2d');
      m.font = font;
      this.cellW = Math.max(3, Math.round(m.measureText('M').width));
      this.cellH = Math.max(5, Math.round(fontPx * 1.18));
      const atlas = document.createElement('canvas');
      atlas.width = this.cellW * glyphs.length;
      atlas.height = this.cellH;
      const a = atlas.getContext('2d');
      a.font = font;
      a.fillStyle = '#fff';
      a.textAlign = 'center';
      a.textBaseline = 'middle';
      glyphs.forEach((g, i) => a.fillText(g, i * this.cellW + this.cellW / 2, this.cellH / 2 + 1));
      this.glyphCount = glyphs.length;
      const gl = this.gl;
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
      this.resize();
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
      const key = [opts.colorMode, opts.gain, opts.contrast, opts.source ? opts.srcRect.join(',') : 'grid',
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

  // ------------------------------------------------------------------ Mystify
  /* Like the Windows Mystify: two four-point polygons bounce around; their past
   * positions linger as a fan of lines ("blades") whose colors fade out and
   * drift slowly through the spectrum. */
  class Mystify extends DrawnScene {
    get gain() { return 1.45; }
    init() {
      const S = this.sw, H = this.sh;
      this.step = 0; this.acc = 0;
      this.HIST = 240; this.ECHOES = 34; this.SPACING = 3;
      this.polys = [0, 1].map(() => {
        const v = [];
        for (let i = 0; i < 4; i++) {
          const a = rand(0, Math.PI * 2), sp = rand(0.7, 1.3) * S / 520;
          v.push({ x: rand(0, S), y: rand(0, H), vx: Math.cos(a) * sp, vy: Math.sin(a) * sp });
        }
        return { v, hue: rand(0, 360), target: rand(0, 360), hist: [] };
      });
    }
    tick() {
      const S = this.sw, H = this.sh;
      for (const p of this.polys) {
        for (const v of p.v) {
          v.x += v.vx; v.y += v.vy;
          if (v.x < 0) { v.x = 0; v.vx = Math.abs(v.vx); }
          if (v.x > S) { v.x = S; v.vx = -Math.abs(v.vx); }
          if (v.y < 0) { v.y = 0; v.vy = Math.abs(v.vy); }
          if (v.y > H) { v.y = H; v.vy = -Math.abs(v.vy); }
        }
        // drift toward a target color, pick a new one when close (classic behavior)
        let d = ((p.target - p.hue + 540) % 360) - 180;
        if (Math.abs(d) < 2) { p.target = rand(0, 360); d = 0; }
        p.hue = (p.hue + Math.sign(d) * 0.6 + 360) % 360;
        p.hist.push({ pts: p.v.map(v => [v.x, v.y]), hue: p.hue });
        if (p.hist.length > this.HIST) p.hist.shift();
      }
    }
    update(dt) {
      this.acc += Math.min(dt, 0.1);
      while (this.acc >= 1 / 60) { this.tick(); this.acc -= 1 / 60; }
      const c = this.ctx;
      c.globalCompositeOperation = 'source-over';
      c.fillStyle = '#000';
      c.fillRect(0, 0, this.sw, this.sh);
      c.globalCompositeOperation = 'lighter';
      c.lineJoin = 'round';
      c.lineWidth = 3.6;
      for (const p of this.polys) {
        const n = p.hist.length;
        for (let e = this.ECHOES - 1; e >= 0; e--) {
          const h = p.hist[n - 1 - e * this.SPACING];
          if (!h) continue;
          const f = 1 - e / this.ECHOES;
          c.strokeStyle = `hsla(${h.hue},100%,${e === 0 ? 70 : 55}%,${Math.pow(f, 1.4)})`;
          c.beginPath();
          c.moveTo(h.pts[0][0], h.pts[0][1]);
          for (let i = 1; i < 4; i++) c.lineTo(h.pts[i][0], h.pts[i][1]);
          c.closePath();
          c.stroke();
        }
      }
    }
  }

  // ------------------------------------------------------------------ Starfield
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

  // ------------------------------------------------------------------ Pipes
  /* The old Windows 3D Pipes: pipes grow through a 3D grid, turning at random with a ball
   * joint at each turn and never crossing themselves or each other. When one gets stuck a
   * new one starts in another color; once the space is fairly full everything fades and it
   * starts over. Drawn as real lit 3D geometry (WebGL2, depth-tested) on a small canvas,
   * about 3 pixels per character cell, which the ASCII renderer then turns into glyphs. */
  class Pipes {
    get gain() { return 1.6; }
    setup(r) {
      this.r = r;
      const k = 3 / r.cellW;
      this.sw = Math.max(64, Math.round(r.canvas.width * k));
      this.sh = Math.max(36, Math.round(r.canvas.height * k));
      this.src = document.createElement('canvas');
      this.src.width = this.sw; this.src.height = this.sh;
      const gl = this.gl = this.src.getContext('webgl2', { antialias: false, alpha: false, depth: true, preserveDrawingBuffer: true, powerPreference: 'low-power' });
      if (!gl) throw new Error('WebGL2 unavailable');
      this._initGL();
      this._newRound();
    }
    get source() { return this.src; }
    srcRect() { return [0, 0, this.r.canvas.width, this.r.canvas.height]; }
    takeUpload() { return true; }
    destroy() { const ext = this.gl && this.gl.getExtension('WEBGL_lose_context'); if (ext) ext.loseContext(); this.gl = null; }

    _initGL() {
      const gl = this.gl;
      const vs = `#version 300 es
        layout(location=0) in vec3 aPos;     // mesh: cylinder along +Z (unit radius, z 0..1) or unit sphere
        layout(location=1) in vec3 aNorm;
        layout(location=2) in vec3 iStart;   // per instance: start / center
        layout(location=3) in vec4 iDirLen;  // direction (axis) and length; length < 0 marks a sphere
        layout(location=4) in vec3 iCol;
        uniform mat4 uVP; uniform float uR, uBall;
        out vec3 vN, vCol, vW;
        void main() {
          vec3 w, n;
          if (iDirLen.w < 0.0) { w = iStart + aPos * uBall; n = aNorm; }
          else {
            vec3 d = iDirLen.xyz;
            vec3 t = abs(d.y) < 0.9 ? normalize(cross(d, vec3(0, 1, 0))) : normalize(cross(d, vec3(1, 0, 0)));
            vec3 b = cross(d, t);
            w = iStart + (t * aPos.x + b * aPos.y) * uR + d * aPos.z * iDirLen.w;
            n = t * aNorm.x + b * aNorm.y;
          }
          vN = n; vCol = iCol; vW = w;
          gl_Position = uVP * vec4(w, 1.0);
        }`;
      const fs = `#version 300 es
        precision mediump float;
        in vec3 vN, vCol, vW;
        uniform vec3 uEye, uL; uniform float uFade;
        out vec4 o;
        void main() {
          vec3 n = normalize(vN), v = normalize(uEye - vW);
          float dif = max(dot(n, uL), 0.0);
          float spec = pow(max(dot(n, normalize(uL + v)), 0.0), 28.0);
          vec3 c = vCol * (0.28 + 0.9 * dif) + vec3(0.8) * spec;
          o = vec4(c * uFade, 1.0);
        }`;
      const sh = (type, src) => { const x = gl.createShader(type); gl.shaderSource(x, src); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; };
      const pr = this.prog = gl.createProgram();
      gl.attachShader(pr, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, fs));
      gl.linkProgram(pr);
      if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr));
      this.u = {}; for (const n of ['uVP', 'uR', 'uBall', 'uEye', 'uL', 'uFade']) this.u[n] = gl.getUniformLocation(pr, n);

      // meshes: an open cylinder (10 sides) and a low-poly sphere, as plain triangles
      const cyl = [], SIDES = 10;
      for (let i = 0; i < SIDES; i++) {
        const a0 = i / SIDES * Math.PI * 2, a1 = (i + 1) / SIDES * Math.PI * 2;
        const p = (a, z) => { const c = Math.cos(a), s2 = Math.sin(a); cyl.push(c, s2, z, c, s2, 0); };
        p(a0, 0); p(a1, 0); p(a1, 1); p(a0, 0); p(a1, 1); p(a0, 1);
      }
      const sph = [], LAT = 7, LON = 12;
      const sp = (la, lo) => { const t = la / LAT * Math.PI, f = lo / LON * Math.PI * 2; const x = Math.sin(t) * Math.cos(f), y = Math.cos(t), z = Math.sin(t) * Math.sin(f); sph.push(x, y, z, x, y, z); };
      for (let la = 0; la < LAT; la++) for (let lo = 0; lo < LON; lo++) { sp(la, lo); sp(la + 1, lo); sp(la + 1, lo + 1); sp(la, lo); sp(la + 1, lo + 1); sp(la, lo + 1); }
      this.cylCount = cyl.length / 6; this.sphCount = sph.length / 6;

      this.CAP = 6000;                                  // instances per kind (far more than a round uses)
      this.cylData = new Float32Array(this.CAP * 10);
      this.sphData = new Float32Array(this.CAP * 10);
      const mk = (mesh) => {
        const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
        const mb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, mb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(mesh), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
        gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
        const ib = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, ib); gl.bufferData(gl.ARRAY_BUFFER, this.CAP * 40, gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 40, 0); gl.vertexAttribDivisor(2, 1);
        gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 40, 12); gl.vertexAttribDivisor(3, 1);
        gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 3, gl.FLOAT, false, 40, 28); gl.vertexAttribDivisor(4, 1);
        gl.bindVertexArray(null);
        return { vao, ib };
      };
      this.cylVao = mk(cyl); this.sphVao = mk(sph);
      gl.enable(gl.DEPTH_TEST);
    }

    _newRound() {
      // grid size from the screen's shape: about 8 nodes tall, pipes ~4 characters thick
      const rows = this.r.rows || 60, aspect = this.sw / this.sh;
      this.GY = Math.max(6, Math.min(11, Math.round(rows / 9)));
      this.GX = Math.max(6, Math.round(this.GY * aspect));
      this.GZ = this.GY;
      this.occ = new Uint8Array(this.GX * this.GY * this.GZ);
      this.nCyl = 0; this.nSph = 0; this.filled = 0;
      this.pipes = []; this.started = 0; this.dead = 0;
      this.fade = 0; this.fadeIn = 0; this.ending = 0; this.roundT = 0;
      this.maxPipes = 2;                                // pipes growing at once
      this.SPEED = 7;                                   // grid steps per second
      // a slightly different angle each round
      this.yaw = rand(-0.22, 0.22); this.pitch = rand(-0.16, 0.12);
      this.palette = [[0.95, 0.12, 0.1], [0.1, 0.85, 0.2], [0.15, 0.35, 1], [1, 0.85, 0.1], [0.1, 0.85, 0.95], [0.95, 0.2, 0.9], [0.95, 0.95, 0.95], [1, 0.5, 0.08]];
      this.lastCol = -1;
      this._camera();
      this._spawn();
    }
    _camera() {
      const W = this.sw, H = this.sh, fov = 50 * Math.PI / 180, f = 1 / Math.tan(fov / 2), a = W / H;
      const D = (this.GY / 2) / Math.tan(fov / 2) * 1.05 + this.GZ * 0.1;
      const cx = (this.GX - 1) / 2, cy = (this.GY - 1) / 2, cz = (this.GZ - 1) / 2;
      const eye = [cx + D * Math.sin(this.yaw) * Math.cos(this.pitch), cy + D * Math.sin(this.pitch), cz + D * Math.cos(this.yaw) * Math.cos(this.pitch)];
      this.eye = eye;
      // look-at view matrix
      const sub = (p, q) => [p[0] - q[0], p[1] - q[1], p[2] - q[2]], nrm = (v) => { const l = Math.hypot(...v); return v.map(x => x / l); };
      const cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]], dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
      const zA = nrm(sub(eye, [cx, cy, cz])), xA = nrm(cross([0, 1, 0], zA)), yA = cross(zA, xA);
      const V = [xA[0], yA[0], zA[0], 0, xA[1], yA[1], zA[1], 0, xA[2], yA[2], zA[2], 0, -dot(xA, eye), -dot(yA, eye), -dot(zA, eye), 1];
      const n = 0.3, fa = D * 3;
      const P = [f / a, 0, 0, 0, 0, f, 0, 0, 0, 0, (fa + n) / (n - fa), -1, 0, 0, 2 * fa * n / (n - fa), 0];
      const M = new Float32Array(16);
      for (let c = 0; c < 4; c++) for (let r2 = 0; r2 < 4; r2++) { let s2 = 0; for (let k = 0; k < 4; k++) s2 += P[k * 4 + r2] * V[c * 4 + k]; M[c * 4 + r2] = s2; }
      this.VP = M;
      const L = nrm([-0.45, 0.75, 0.6]); this.light = L;
    }
    _idx(x, y, z) { return (z * this.GY + y) * this.GX + x; }
    _free(x, y, z) { return x >= 0 && y >= 0 && z >= 0 && x < this.GX && y < this.GY && z < this.GZ && !this.occ[this._idx(x, y, z)]; }
    _take(x, y, z) { this.occ[this._idx(x, y, z)] = 1; this.filled++; }
    _addSphere(p, col) {
      if (this.nSph >= this.CAP) return;
      this.sphData.set([p[0], p[1], p[2], 0, 0, 0, -1, col[0], col[1], col[2]], this.nSph * 10); this.nSph++;
    }
    _addCyl(p, d, col) {
      if (this.nCyl >= this.CAP) return -1;
      this.cylData.set([p[0], p[1], p[2], d[0], d[1], d[2], 0, col[0], col[1], col[2]], this.nCyl * 10);
      return this.nCyl++;
    }
    _spawn() {
      // a free node at random (a few tries), a color different from the last one
      for (let tries = 0; tries < 60; tries++) {
        const x = Math.floor(rand(0, this.GX)), y = Math.floor(rand(0, this.GY)), z = Math.floor(rand(0, this.GZ));
        if (!this._free(x, y, z)) continue;
        let ci; do { ci = Math.floor(rand(0, this.palette.length)); } while (ci === this.lastCol);
        this.lastCol = ci;
        const col = this.palette[ci];
        this._take(x, y, z);
        const pipe = { p: [x, y, z], col, dir: null, seg: -1, prog: 0 };
        this._addSphere(pipe.p, col);
        this.pipes.push(pipe); this.started++;
        this._choose(pipe, true);
        return true;
      }
      return false;
    }
    /* pick the next direction (mostly straight on, sometimes a turn) and reserve the next node */
    _choose(pipe, first) {
      const D = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
      const open = D.filter(d => this._free(pipe.p[0] + d[0], pipe.p[1] + d[1], pipe.p[2] + d[2]));
      if (!open.length) { pipe.dead = true; return; }
      const straight = pipe.dir && open.find(d => d[0] === pipe.dir[0] && d[1] === pipe.dir[1] && d[2] === pipe.dir[2]);
      let d;
      if (straight && Math.random() > 0.28) d = straight;
      else { const turns = open.filter(x => x !== straight); d = turns.length ? turns[Math.floor(Math.random() * turns.length)] : straight; }
      const turned = !first && pipe.dir && d !== straight;
      if (turned) this._addSphere(pipe.p, pipe.col);    // ball joint at the turn
      if (!pipe.dir || d !== straight || pipe.seg < 0) {
        pipe.seg = this._addCyl(pipe.p, d, pipe.col);
        pipe.len = 0;
      }
      pipe.dir = d;
      this._take(pipe.p[0] + d[0], pipe.p[1] + d[1], pipe.p[2] + d[2]);
    }
    _grow(dt) {
      for (const pipe of this.pipes) {
        if (pipe.dead) continue;
        pipe.prog += dt * this.SPEED;
        while (pipe.prog >= 1 && !pipe.dead) {
          pipe.prog -= 1;
          pipe.len += 1;
          pipe.p = [pipe.p[0] + pipe.dir[0], pipe.p[1] + pipe.dir[1], pipe.p[2] + pipe.dir[2]];
          this._choose(pipe, false);
        }
        if (pipe.seg >= 0) this.cylData[pipe.seg * 10 + 6] = pipe.len + (pipe.dead ? 0 : pipe.prog);
      }
      const before = this.pipes.length;
      this.pipes = this.pipes.filter(p => !p.dead);
      this.dead += before - this.pipes.length;
    }
    frame(dt) {
      if (!this.gl) return;
      this.roundT += dt;
      const total = this.GX * this.GY * this.GZ;
      if (this.ending) {                                // fading out before the next round
        this.ending += dt;
        this.fade = Math.max(0, 1 - this.ending / 1.2);
        if (this.ending > 1.5) this._newRound();
      } else {
        this.fade = Math.min(1, this.fade + dt * 2.5);
        this._grow(dt);
        const full = this.filled > total * 0.42 || this.started >= 20 || this.roundT > 80;
        while (!full && this.pipes.length < this.maxPipes) { if (!this._spawn()) break; }
        if (!this.pipes.length || this.roundT > 100) this.ending = 1e-6;   // full (or nowhere left to start): next round
      }
      this._draw();
    }
    _draw() {
      const gl = this.gl;
      gl.viewport(0, 0, this.sw, this.sh);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.useProgram(this.prog);
      gl.uniformMatrix4fv(this.u.uVP, false, this.VP);
      gl.uniform1f(this.u.uR, 0.2); gl.uniform1f(this.u.uBall, 0.3);
      gl.uniform3fv(this.u.uEye, this.eye); gl.uniform3fv(this.u.uL, this.light);
      gl.uniform1f(this.u.uFade, this.fade);
      if (this.nCyl) {
        gl.bindVertexArray(this.cylVao.vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.cylVao.ib);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.cylData, 0, this.nCyl * 10);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, this.cylCount, this.nCyl);
      }
      if (this.nSph) {
        gl.bindVertexArray(this.sphVao.vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.sphVao.ib);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.sphData, 0, this.nSph * 10);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, this.sphCount, this.nSph);
      }
      gl.bindVertexArray(null);
    }
  }

  const PROCEDURAL = {
    mystify: () => new Mystify(),
    rain: () => new Rain(),
    plasma: () => new Plasma(),
    starfield: () => new Starfield(),
    fire: () => new Fire(),
    pipes: () => new Pipes(),
  };
  const MODE_NAMES = {
    video: 'Video', mystify: 'Mystify', rain: 'Digital rain', plasma: 'Plasma',
    starfield: 'Starfield', fire: 'Fire', pipes: 'Pipes', shuffle: 'Shuffle procedurals',
  };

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
        const keys = Object.keys(PROCEDURAL).filter(k => k !== this.currentMode);
        return keys[Math.floor(Math.random() * keys.length)];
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
      this.scene = isVideo
        ? new VideoScene(this.settings.videoUrl, 'cover', wantIntro, true, this.look.videoSpeed)
        : (PROCEDURAL[this.currentMode] || PROCEDURAL.mystify)();
      this.scene.setup(this.r);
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
      this.scene.frame(dt);
      if (this.intro && this._drawIntro(dt)) return;
      const source = this.scene.source || null;
      this.r.draw({
        colorMode: this.look.colorMode,
        gain: this.scene.gain,
        contrast: this.currentMode === 'video' ? (this.look.contrast || 1) : 1,
        source,
        srcRect: source ? this.scene.srcRect() : null,
        upload: source ? this.scene.takeUpload() : false,
      });
    }
  }

  global.AsciiSaver = AsciiSaver;
  global.AsciiLook = AsciiLook;
  global.ASCII_MODE_NAMES = MODE_NAMES;
})(window);
