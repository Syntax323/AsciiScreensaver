// Pipes: built-in mode. Same format as a plugin (see plugin-template/).
(() => {
  const { registerScene, rand } = window.AsciiSaverAPI;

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

  registerScene({ id: 'pipes', name: 'Pipes', description: '3D pipes, like old Windows', create: () => new Pipes() });
})();
