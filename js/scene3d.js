// GARGENTIC - Procedural 3D Horror Geometry & Articulated Nightmare Garfield
// Right-handed Y-up: +X East, +Y Up (floor=0, ceiling=WALL_H=3.2), +Z South.
// Classic <script> module under window.GARG.Scene3D (works on http:// and file://).
window.GARG = window.GARG || {};
GARG.Scene3D = (function () {
  'use strict';

  var WALL_MAT_MAP = {
    1: 'wallpaper',
    2: 'wood_wall',
    3: 'tile_wall',
    4: 'hall_wall',
    5: 'concrete_wall',
    6: 'exit_door',
    7: 'window_night'
  };

  var FLOOR_MAT_MAP = {
    wood: 'floor_wood',
    tile: 'floor_tile',
    carpet: 'floor_carpet',
    concrete: 'floor_concrete',
    floor_wood: 'floor_wood',
    floor_tile: 'floor_tile',
    floor_carpet: 'floor_carpet',
    floor_concrete: 'floor_concrete'
  };

  var PORTRAIT_MAT_MAP = {
    gbody: 'portrait_garfield',
    odie: 'portrait_odie',
    posterImg: 'portrait_family',
    portrait_garfield: 'portrait_garfield',
    portrait_odie: 'portrait_odie',
    portrait_family: 'portrait_family',
    portrait_corrupted: 'portrait_corrupted'
  };

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  // =========================================================================
  // Minimal Column-Major Mat4 Utilities (WebGL right-handed)
  // Rotation-Y convention matches GARG.Level & GARG.AI:
  //   yaw = 0 faces +X, yaw = -PI/2 faces -Z (North), yaw = +PI/2 faces +Z.
  //   Local +X -> (cos(yaw), 0, sin(yaw)), Local +Z -> (-sin(yaw), 0, cos(yaw)).
  //   Det = cos^2 + sin^2 = +1 (strict right-handed, preserves CCW winding).
  // =========================================================================
  var Mat4 = {
    create: function () {
      var m = new Float32Array(16);
      m[0] = m[5] = m[10] = m[15] = 1;
      return m;
    },
    identity: function (out) {
      out[0] = 1; out[1] = 0; out[2] = 0; out[3] = 0;
      out[4] = 0; out[5] = 1; out[6] = 0; out[7] = 0;
      out[8] = 0; out[9] = 0; out[10] = 1; out[11] = 0;
      out[12] = 0; out[13] = 0; out[14] = 0; out[15] = 1;
      return out;
    },
    multiply: function (out, a, b) {
      var a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
      var a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
      var a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
      var a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];

      var b0 = b[0], b1 = b[1], b2 = b[2], b3 = b[3];
      out[0] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
      out[1] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
      out[2] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
      out[3] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

      b0 = b[4]; b1 = b[5]; b2 = b[6]; b3 = b[7];
      out[4] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
      out[5] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
      out[6] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
      out[7] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

      b0 = b[8]; b1 = b[9]; b2 = b[10]; b3 = b[11];
      out[8] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
      out[9] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
      out[10] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
      out[11] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

      b0 = b[12]; b1 = b[13]; b2 = b[14]; b3 = b[15];
      out[12] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
      out[13] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
      out[14] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
      out[15] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;
      return out;
    },
    translate: function (out, a, x, y, z) {
      var t = Mat4.create();
      t[12] = x; t[13] = y; t[14] = z;
      return Mat4.multiply(out, a, t);
    },
    // Yaw rotation matching world convention (+X -> (cos,0,sin), +Z -> (-sin,0,cos))
    rotateYaw: function (out, a, yaw) {
      var c = Math.cos(yaw), s = Math.sin(yaw);
      var r = Mat4.create();
      r[0] = c;  r[2] = s;
      r[8] = -s; r[10] = c;
      return Mat4.multiply(out, a, r);
    },
    // Pitch around local Z axis: tilts local +X toward +Y when angle > 0
    rotateZ: function (out, a, rad) {
      var c = Math.cos(rad), s = Math.sin(rad);
      var r = Mat4.create();
      r[0] = c;  r[1] = s;
      r[4] = -s; r[5] = c;
      return Mat4.multiply(out, a, r);
    },
    // Roll around local X axis: tilts local +Y toward +Z when angle > 0
    rotateX: function (out, a, rad) {
      var c = Math.cos(rad), s = Math.sin(rad);
      var r = Mat4.create();
      r[5] = c;  r[6] = s;
      r[9] = -s; r[10] = c;
      return Mat4.multiply(out, a, r);
    },
    scale: function (out, a, sx, sy, sz) {
      var s = Mat4.create();
      s[0] = sx; s[5] = sy; s[10] = sz;
      return Mat4.multiply(out, a, s);
    },
    fromBasis: function (out, fx, fy, fz, ux, uy, uz, rx, ry, rz, px, py, pz) {
      // Local +X = fwd, Local +Y = up, Local +Z = right
      out[0] = fx; out[1] = fy; out[2] = fz; out[3] = 0;
      out[4] = ux; out[5] = uy; out[6] = uz; out[7] = 0;
      out[8] = rx; out[9] = ry; out[10] = rz; out[11] = 0;
      out[12] = px; out[13] = py; out[14] = pz; out[15] = 1;
      return out;
    },
    clone: function (m) {
      return new Float32Array(m);
    }
  };

  // =========================================================================
  // MeshBuilder: Accumulates geometry with automatic CCW winding verification
  // =========================================================================
  function MeshBuilder() {
    this.pos = [];
    this.norm = [];
    this.uv = [];
    this.ao = [];
    this.indices = [];
  }

  MeshBuilder.prototype.addVertex = function (x, y, z, nx, ny, nz, u, v, ao) {
    var idx = (this.pos.length / 3) | 0;
    this.pos.push(x, y, z);
    this.norm.push(nx, ny, nz);
    this.uv.push(u, v);
    this.ao.push(ao !== undefined ? ao : 1.0);
    return idx;
  };

  // Push triangle verifying CCW winding against (nx, ny, nz)
  MeshBuilder.prototype.addTriChecked = function (i0, i1, i2, nx, ny, nz) {
    var p = this.pos;
    var x0 = p[i0 * 3], y0 = p[i0 * 3 + 1], z0 = p[i0 * 3 + 2];
    var e1x = p[i1 * 3] - x0, e1y = p[i1 * 3 + 1] - y0, e1z = p[i1 * 3 + 2] - z0;
    var e2x = p[i2 * 3] - x0, e2y = p[i2 * 3 + 1] - y0, e2z = p[i2 * 3 + 2] - z0;
    var cx = e1y * e2z - e1z * e2y;
    var cy = e1z * e2x - e1x * e2z;
    var cz = e1x * e2y - e1y * e2x;
    if (cx * nx + cy * ny + cz * nz >= 0) {
      this.indices.push(i0, i1, i2);
    } else {
      this.indices.push(i0, i2, i1);
    }
  };

  // Quad perimeter order: p0 (BL), p1 (BR), p2 (TR), p3 (TL)
  MeshBuilder.prototype.addQuad = function (
    p0, p1, p2, p3, nx, ny, nz,
    u0, v0, u1, v1, ao0, ao1, ao2, ao3
  ) {
    var a0 = ao0 !== undefined ? ao0 : 1.0;
    var a1 = ao1 !== undefined ? ao1 : a0;
    var a2 = ao2 !== undefined ? ao2 : a0;
    var a3 = ao3 !== undefined ? ao3 : a0;
    var i0 = this.addVertex(p0[0], p0[1], p0[2], nx, ny, nz, u0, v0, a0);
    var i1 = this.addVertex(p1[0], p1[1], p1[2], nx, ny, nz, u1, v0, a1);
    var i2 = this.addVertex(p2[0], p2[1], p2[2], nx, ny, nz, u1, v1, a2);
    var i3 = this.addVertex(p3[0], p3[1], p3[2], nx, ny, nz, u0, v1, a3);

    var e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
    var e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
    var cx = e1y * e2z - e1z * e2y;
    var cy = e1z * e2x - e1x * e2z;
    var cz = e1x * e2y - e1y * e2x;
    if (cx * nx + cy * ny + cz * nz >= 0) {
      this.indices.push(i0, i1, i2, i0, i2, i3);
    } else {
      this.indices.push(i0, i2, i1, i0, i3, i2);
    }
  };

  // Transform a local point by Yaw + Translation
  function xformPt(lx, ly, lz, cx, cy, cz, cosY, sinY) {
    return [
      cx + lx * cosY - lz * sinY,
      cy + ly,
      cz + lx * sinY + lz * cosY
    ];
  }

  function xformNorm(nx, ny, nz, cosY, sinY) {
    return [
      nx * cosY - nz * sinY,
      ny,
      nx * sinY + nz * cosY
    ];
  }

  // Axis-aligned or yaw-rotated solid box spanning local [-hx..hx, y0..y1, -hz..hz]
  // with subtle vertical AO gradient (darker at base, brighter at top).
  MeshBuilder.prototype.addBox = function (
    cx, cy, cz, sx, sy, sz, yaw, uvScale, aoBot, aoTop, skipBottom
  ) {
    var hx = sx * 0.5, hz = sz * 0.5;
    var y0 = 0, y1 = sy;
    var cosY = yaw ? Math.cos(yaw) : 1;
    var sinY = yaw ? Math.sin(yaw) : 0;
    var uvs = uvScale || 1.0;
    var ab = aoBot !== undefined ? aoBot : 0.72;
    var at = aoTop !== undefined ? aoTop : 1.0;

    function P(lx, ly, lz) { return xformPt(lx, ly, lz, cx, cy, cz, cosY, sinY); }
    function N(nx, ny, nz) { return xformNorm(nx, ny, nz, cosY, sinY); }

    // +X face (front)
    var n = N(1, 0, 0);
    this.addQuad(P(hx, y0, hz), P(hx, y0, -hz), P(hx, y1, -hz), P(hx, y1, hz),
      n[0], n[1], n[2], 0, 0, sz * uvs, sy * uvs, ab, ab, at, at);
    // -X face (back)
    n = N(-1, 0, 0);
    this.addQuad(P(-hx, y0, -hz), P(-hx, y0, hz), P(-hx, y1, hz), P(-hx, y1, -hz),
      n[0], n[1], n[2], 0, 0, sz * uvs, sy * uvs, ab, ab, at, at);
    // +Z face (right)
    n = N(0, 0, 1);
    this.addQuad(P(-hx, y0, hz), P(hx, y0, hz), P(hx, y1, hz), P(-hx, y1, hz),
      n[0], n[1], n[2], 0, 0, sx * uvs, sy * uvs, ab, ab, at, at);
    // -Z face (left)
    n = N(0, 0, -1);
    this.addQuad(P(hx, y0, -hz), P(-hx, y0, -hz), P(-hx, y1, -hz), P(hx, y1, -hz),
      n[0], n[1], n[2], 0, 0, sx * uvs, sy * uvs, ab, ab, at, at);
    // +Y face (top)
    this.addQuad(P(-hx, y1, hz), P(hx, y1, hz), P(hx, y1, -hz), P(-hx, y1, -hz),
      0, 1, 0, 0, 0, sx * uvs, sz * uvs, at, at, at, at);
    // -Y face (bottom)
    if (!skipBottom) {
      this.addQuad(P(-hx, y0, -hz), P(hx, y0, -hz), P(hx, y0, hz), P(-hx, y0, hz),
        0, -1, 0, 0, 0, sx * uvs, sz * uvs, ab * 0.75, ab * 0.75, ab * 0.75, ab * 0.75);
    }
  };

  // Convenience: box specified in local frame of a parent prop (px, py, pz, propYaw)
  MeshBuilder.prototype.addLocalBox = function (
    px, py, pz, propYaw, lx, ly, lz, sx, sy, sz, uvScale, aoBot, aoTop, skipBottom
  ) {
    var cosY = propYaw ? Math.cos(propYaw) : 1;
    var sinY = propYaw ? Math.sin(propYaw) : 0;
    var wx = px + lx * cosY - lz * sinY;
    var wy = py + ly;
    var wz = pz + lx * sinY + lz * cosY;
    this.addBox(wx, wy, wz, sx, sy, sz, propYaw, uvScale, aoBot, aoTop, skipBottom);
  };

  // Smooth ellipsoid / sphere centered at (cx, cy, cz) with radii (rx, ry, rz)
  // uvMode: 'sphere' (default) or 'frontEye' (+X pole mapped to center (0.5,0.5)!)
  MeshBuilder.prototype.addEllipsoid = function (
    cx, cy, cz, rx, ry, rz, segU, segV, aoBot, aoTop, uvMode, deformFn
  ) {
    var su = segU || 14;
    var sv = segV || 10;
    var ab = aoBot !== undefined ? aoBot : 0.78;
    var at = aoTop !== undefined ? aoTop : 1.0;
    var baseIdx = (this.pos.length / 3) | 0;
    var ringStride = su + 1;

    for (var j = 0; j <= sv; j++) {
      var tv = j / sv; // 0 = bottom (-Y), 1 = top (+Y)
      var phi = (tv - 0.5) * Math.PI;
      var cPhi = Math.cos(phi);
      var sPhi = Math.sin(phi);
      var ao = lerp(ab, at, tv);

      for (var i = 0; i <= su; i++) {
        var tu = i / su;
        var theta = tu * Math.PI * 2;
        var dx = cPhi * Math.cos(theta);
        var dy = sPhi;
        var dz = cPhi * Math.sin(theta);

        var px = dx * rx;
        var py = dy * ry;
        var pz = dz * rz;
        if (deformFn) {
          var d = deformFn(px, py, pz, dx, dy, dz);
          px = d[0]; py = d[1]; pz = d[2];
        }

        // Ellipsoid outward normal
        var nx = dx / (rx || 1);
        var ny = dy / (ry || 1);
        var nz = dz / (rz || 1);
        var nlen = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        nx /= nlen; ny /= nlen; nz /= nlen;

        var u, v;
        if (uvMode === 'frontEye') {
          // Project front +X hemisphere directly onto center of iris texture!
          var stretch = dx >= 0 ? 0.52 : 0.92;
          u = clamp(0.5 + dz * stretch, 0.02, 0.98);
          v = clamp(0.5 + dy * stretch, 0.02, 0.98);
        } else {
          u = tu * 2.0;
          v = tv;
        }
        this.addVertex(cx + px, cy + py, cz + pz, nx, ny, nz, u, v, ao);
      }
    }

    for (var r = 0; r < sv; r++) {
      for (var c = 0; c < su; c++) {
        var i0 = baseIdx + r * ringStride + c;
        var i1 = i0 + 1;
        var i2 = i0 + ringStride + 1;
        var i3 = i0 + ringStride;
        var nmx = this.norm[i0 * 3] + this.norm[i1 * 3] + this.norm[i2 * 3] + this.norm[i3 * 3];
        var nmy = this.norm[i0 * 3 + 1] + this.norm[i1 * 3 + 1] + this.norm[i2 * 3 + 1] + this.norm[i3 * 3 + 1];
        var nmz = this.norm[i0 * 3 + 2] + this.norm[i1 * 3 + 2] + this.norm[i2 * 3 + 2] + this.norm[i3 * 3 + 2];
        if (r > 0) this.addTriChecked(i0, i1, i2, nmx, nmy, nmz);
        if (r < sv - 1) this.addTriChecked(i0, i2, i3, nmx, nmy, nmz);
      }
    }
  };

  // Tapered cylinder / limb / cone along arbitrary segment pA -> pB (capped!)
  MeshBuilder.prototype.addTaperedCylinder = function (
    ax, ay, az, bx, by, bz, rA, rB, segs, aoA, aoB, capA, capB
  ) {
    var s = segs || 10;
    var dx = bx - ax, dy = by - ay, dz = bz - az;
    var len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (len < 1e-5) return;
    var ux = dx / len, uy = dy / len, uz = dz / len;

    // Build orthonormal basis (t1, t2) perpendicular to axis u
    var rx = Math.abs(uy) < 0.9 ? 0 : 1;
    var ry = Math.abs(uy) < 0.9 ? 1 : 0;
    var rz = 0;
    var t1x = uy * rz - uz * ry;
    var t1y = uz * rx - ux * rz;
    var t1z = ux * ry - uy * rx;
    var t1l = Math.sqrt(t1x * t1x + t1y * t1y + t1z * t1z) || 1;
    t1x /= t1l; t1y /= t1l; t1z /= t1l;
    var t2x = uy * t1z - uz * t1y;
    var t2y = uz * t1x - ux * t1z;
    var t2z = ux * t1y - uy * t1x;

    var slope = (rA - rB) / len;
    var a0 = aoA !== undefined ? aoA : 0.82;
    var a1 = aoB !== undefined ? aoB : 0.96;

    var baseIdx = (this.pos.length / 3) | 0;
    for (var i = 0; i <= s; i++) {
      var u = i / s;
      var ang = u * Math.PI * 2;
      var ca = Math.cos(ang), sa = Math.sin(ang);
      var radX = t1x * ca + t2x * sa;
      var radY = t1y * ca + t2y * sa;
      var radZ = t1z * ca + t2z * sa;

      var nx = radX + ux * slope;
      var ny = radY + uy * slope;
      var nz = radZ + uz * slope;
      var nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;

      this.addVertex(ax + radX * rA, ay + radY * rA, az + radZ * rA, nx, ny, nz, u * 1.5, 0, a0);
      this.addVertex(bx + radX * rB, by + radY * rB, bz + radZ * rB, nx, ny, nz, u * 1.5, len * 1.8, a1);
    }

    for (var k = 0; k < s; k++) {
      var i0 = baseIdx + k * 2;
      var i1 = i0 + 1;
      var i2 = i0 + 3;
      var i3 = i0 + 2;
      var nmx = this.norm[i0 * 3] + this.norm[i3 * 3];
      var nmy = this.norm[i0 * 3 + 1] + this.norm[i3 * 3 + 1];
      var nmz = this.norm[i0 * 3 + 2] + this.norm[i3 * 3 + 2];
      if (rA > 1e-4) this.addTriChecked(i0, i3, i1, nmx, nmy, nmz);
      if (rB > 1e-4) this.addTriChecked(i3, i2, i1, nmx, nmy, nmz);
    }

    // End caps
    if (capA !== false && rA > 1e-4) {
      var cA = this.addVertex(ax, ay, az, -ux, -uy, -uz, 0.5, 0.5, a0 * 0.9);
      var rStartA = (this.pos.length / 3) | 0;
      for (var m = 0; m <= s; m++) {
        var angA = (m / s) * Math.PI * 2;
        var caA = Math.cos(angA), saA = Math.sin(angA);
        var rxA = t1x * caA + t2x * saA;
        var ryA = t1y * caA + t2y * saA;
        var rzA = t1z * caA + t2z * saA;
        this.addVertex(ax + rxA * rA, ay + ryA * rA, az + rzA * rA, -ux, -uy, -uz, 0.5 + caA * 0.45, 0.5 + saA * 0.45, a0);
      }
      for (var m2 = 0; m2 < s; m2++) {
        this.addTriChecked(cA, rStartA + m2, rStartA + m2 + 1, -ux, -uy, -uz);
      }
    }
    if (capB !== false && rB > 1e-4) {
      var cB = this.addVertex(bx, by, bz, ux, uy, uz, 0.5, 0.5, a1);
      var rStartB = (this.pos.length / 3) | 0;
      for (var n = 0; n <= s; n++) {
        var angB = (n / s) * Math.PI * 2;
        var caB = Math.cos(angB), saB = Math.sin(angB);
        var rxB = t1x * caB + t2x * saB;
        var ryB = t1y * caB + t2y * saB;
        var rzB = t1z * caB + t2z * saB;
        this.addVertex(bx + rxB * rB, by + ryB * rB, bz + rzB * rB, ux, uy, uz, 0.5 + caB * 0.45, 0.5 + saB * 0.45, a1);
      }
      for (var n2 = 0; n2 < s; n2++) {
        this.addTriChecked(cB, rStartB + n2, rStartB + n2 + 1, ux, uy, uz);
      }
    }
  };

  MeshBuilder.prototype.toMeshData = function () {
    return {
      pos: new Float32Array(this.pos),
      norm: new Float32Array(this.norm),
      uv: new Float32Array(this.uv),
      ao: new Float32Array(this.ao),
      indices: new Uint32Array(this.indices)
    };
  };

  // Multi-material builder pool
  function MatPool() {
    this.map = {};
  }
  MatPool.prototype.get = function (matName) {
    if (!this.map[matName]) this.map[matName] = new MeshBuilder();
    return this.map[matName];
  };
  MatPool.prototype.finalize = function () {
    var out = {};
    for (var k in this.map) {
      if (this.map.hasOwnProperty(k) && this.map[k].indices.length > 0) {
        out[k] = this.map[k].toMeshData();
      }
    }
    return out;
  };

  // =========================================================================
  // PART 1 — buildStaticWorld(level)
  // =========================================================================
  function buildStaticWorld(level) {
    var pool = new MatPool();
    var W = (level && level.W) || 30;
    var H = (level && level.H) || 30;
    var WALL_H = (level && level.WALL_H) || 3.2;
    var grid = (level && level.grid) || [];

    function cellType(gx, gz) {
      if (gx < 0 || gz < 0 || gx >= W || gz >= H) return 4;
      return grid[gz][gx];
    }

    function isSolid(gx, gz) {
      return cellType(gx, gz) !== 0;
    }

    function cornerAO(vx, vz) {
      // Grid corner (vx, vz) touches 4 cells: (vx-1,vz-1), (vx,vz-1), (vx-1,vz), (vx,vz)
      var solidCount = 0;
      if (isSolid(vx - 1, vz - 1)) solidCount++;
      if (isSolid(vx, vz - 1)) solidCount++;
      if (isSolid(vx - 1, vz)) solidCount++;
      if (isSolid(vx, vz)) solidCount++;
      return clamp(1.0 - solidCount * 0.21, 0.36, 1.0);
    }

    function pickWallMatNearby(gx, gz) {
      var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      for (var i = 0; i < dirs.length; i++) {
        var t = cellType(gx + dirs[i][0], gz + dirs[i][1]);
        if (t >= 1 && t <= 5) return WALL_MAT_MAP[t];
      }
      return 'hall_wall';
    }

    // Helper: emit a vertically-banded wall segment with rich floor/ceiling/corner AO
    // Facing normal (nx, 0, nz), horizontal right along wall R = (nz, 0, -nx).
    // pLeft = (lx, lz), pRight = (rx, rz) where pRight - pLeft = +R * width
    function emitWallStrip(builder, lx, lz, rx, rz, nx, nz, yBot, yTop, u0, u1, vScale, leftAO, rightAO, fullV) {
      if (yTop <= yBot + 0.001) return;
      var bands = [];
      if (fullV) {
        bands.push([yBot, yTop, 0.0, 1.0]);
      } else {
        var cuts = [yBot];
        if (yBot < 0.42 && yTop > 0.42) cuts.push(0.42);
        if (yBot < WALL_H - 0.42 && yTop > WALL_H - 0.42) cuts.push(WALL_H - 0.42);
        cuts.push(yTop);
        for (var i = 0; i < cuts.length - 1; i++) {
          bands.push([cuts[i], cuts[i + 1], cuts[i] * vScale, cuts[i + 1] * vScale]);
        }
      }

      function vertAO(y) {
        var fAO = y < 0.42 ? lerp(0.35, 0.94, y / 0.42) : 1.0;
        var cAO = y > WALL_H - 0.42 ? lerp(0.94, 0.38, (y - (WALL_H - 0.42)) / 0.42) : 1.0;
        return Math.min(fAO, cAO);
      }

      for (var b = 0; b < bands.length; b++) {
        var ya = bands[b][0], yb = bands[b][1], va = bands[b][2], vb = bands[b][3];
        var vAOBot = vertAO(ya);
        var vAOTop = vertAO(yb);
        builder.addQuad(
          [lx, ya, lz], [rx, ya, rz], [rx, yb, rz], [lx, yb, lz],
          nx, 0, nz,
          u0, va, u1, vb,
          vAOBot * leftAO, vAOBot * rightAO, vAOTop * rightAO, vAOTop * leftAO
        );
      }
    }

    // Helper: emit baseboard + crown molding protruding slightly along wall normal
    function emitWallTrim(lx, lz, rx, rz, nx, nz, includeBase, includeCrown) {
      var trim = pool.get('wood_trim');
      var wdx = rx - lx, wdz = rz - lz;
      var wLen = Math.sqrt(wdx * wdx + wdz * wdz);
      var off = 0.026;
      var ox = nx * off, oz = nz * off;

      if (includeBase) {
        var bh = 0.14;
        // Front vertical face of baseboard
        trim.addQuad(
          [lx + ox, 0, lz + oz], [rx + ox, 0, rz + oz], [rx + ox, bh, rz + oz], [lx + ox, bh, lz + oz],
          nx, 0, nz, 0, 0, wLen, 0.25, 0.42, 0.42, 0.82, 0.82
        );
        // Top bevel lip catching flashlight specular!
        trim.addQuad(
          [lx + ox, bh, lz + oz], [rx + ox, bh, rz + oz], [rx, bh + 0.015, rz], [lx, bh + 0.015, lz],
          nx * 0.45, 0.89, nz * 0.45, 0, 0, wLen, 0.1, 0.85, 0.85, 0.72, 0.72
        );
      }
      if (includeCrown) {
        var ch = 0.12;
        var y0 = WALL_H - ch;
        var coff = 0.032;
        var cx = nx * coff, cz = nz * coff;
        // Front vertical face of crown molding
        trim.addQuad(
          [lx + cx, y0, lz + cz], [rx + cx, y0, rz + cz], [rx + cx, WALL_H, rz + cz], [lx + cx, WALL_H, lz + cz],
          nx, 0, nz, 0, 0, wLen, 0.22, 0.78, 0.78, 0.44, 0.44
        );
        // Underside bevel lip
        trim.addQuad(
          [lx, y0 - 0.014, lz], [rx, y0 - 0.014, rz], [rx + cx, y0, rz + cz], [lx + cx, y0, lz + cz],
          nx * 0.4, -0.92, nz * 0.4, 0, 0, wLen, 0.1, 0.65, 0.65, 0.82, 0.82
        );
      }
    }

    // Helper: recessed architectural stormy night window (type 7)
    function emitWindowFace(gx, gz, lx, lz, rx, rz, nx, nz, leftAO, rightAO) {
      var surroundMat = pickWallMatNearby(gx, gz);
      var wallB = pool.get(surroundMat);
      var trim = pool.get('wood_trim');
      var winB = pool.get('window_night');
      var sillY = 0.86;
      var headY = 2.48;
      var recess = 0.12; // pushed back into solid cell (-nx, -nz)
      var rdx = -nx * recess, rdz = -nz * recess;
      var tx = rx - lx, tz = rz - lz; // unit tangent along wall

      // Wall below sill and above window header
      emitWallStrip(wallB, lx, lz, rx, rz, nx, nz, 0, sillY, 0, 0.5, 0.5, leftAO, rightAO, false);
      emitWallStrip(wallB, lx, lz, rx, rz, nx, nz, headY, WALL_H, 0, 0.5, 0.5, leftAO, rightAO, false);
      emitWallTrim(lx, lz, rx, rz, nx, nz, true, true);

      // Left & right narrow wall piers (0.08m each side)
      var m = 0.08;
      var ilx = lx + tx * m, ilz = lz + tz * m;
      var irx = rx - tx * m, irz = rz - tz * m;
      emitWallStrip(wallB, lx, lz, ilx, ilz, nx, nz, sillY, headY, 0, 0.04, 0.5, leftAO, 0.9, false);
      emitWallStrip(wallB, irx, irz, rx, rz, nx, nz, sillY, headY, 0.46, 0.5, 0.5, 0.9, rightAO, false);

      // Recessed night glass pane
      winB.addQuad(
        [ilx + rdx, sillY, ilz + rdz],
        [irx + rdx, sillY, irz + rdz],
        [irx + rdx, headY, irz + rdz],
        [ilx + rdx, headY, ilz + rdz],
        nx, 0, nz, 0, 0, 1, 1, 0.92, 0.92, 1.0, 1.0
      );

      // Recessed window reveal jambs (top, bottom, left, right) in dark wood_trim
      // Sill ledge protruding slightly into room (+0.04m)
      var sillOut = 0.045;
      var sox = nx * sillOut, soz = nz * sillOut;
      var sillThick = 0.045;
      // Sill top
      trim.addQuad(
        [lx + sox, sillY, lz + soz], [rx + sox, sillY, rz + soz],
        [rx + rdx, sillY, rz + rdz], [lx + rdx, sillY, lz + rdz],
        0, 1, 0, 0, 0, 1, 0.25, 0.92, 0.92, 0.65, 0.65
      );
      // Sill front edge
      trim.addQuad(
        [lx + sox, sillY - sillThick, lz + soz], [rx + sox, sillY - sillThick, rz + soz],
        [rx + sox, sillY, rz + soz], [lx + sox, sillY, lz + soz],
        nx, 0, nz, 0, 0, 1, 0.1, 0.72, 0.72, 0.92, 0.92
      );
      // Top reveal underside
      trim.addQuad(
        [ilx + rdx, headY, ilz + rdz], [irx + rdx, headY, irz + rdz],
        [irx, headY, irz], [ilx, headY, ilz],
        0, -1, 0, 0, 0, 1, 0.2, 0.55, 0.55, 0.8, 0.8
      );
      // Left reveal facing +tangent
      trim.addQuad(
        [ilx + rdx, sillY, ilz + rdz], [ilx, sillY, ilz],
        [ilx, headY, ilz], [ilx + rdx, headY, ilz + rdz],
        tx, 0, tz, 0, 0, 0.2, 1.5, 0.65, 0.85, 0.85, 0.65
      );
      // Right reveal facing -tangent
      trim.addQuad(
        [irx, sillY, irz], [irx + rdx, sillY, irz + rdz],
        [irx + rdx, headY, irz + rdz], [irx, headY, irz],
        -tx, 0, -tz, 0, 0, 0.2, 1.5, 0.85, 0.65, 0.65, 0.85
      );
      // Outer wooden window casing header & side trim
      var fOut = 0.024;
      var fox = nx * fOut, foz = nz * fOut;
      trim.addQuad(
        [lx + fox, headY, lz + foz], [rx + fox, headY, rz + foz],
        [rx + fox, headY + 0.075, rz + foz], [lx + fox, headY + 0.075, lz + foz],
        nx, 0, nz, 0, 0, 1, 0.15, 0.8, 0.8, 0.88, 0.88
      );
      // Central wooden muntin crossbars just proud of glass
      var mx = (ilx + irx) * 0.5, mz = (ilz + irz) * 0.5;
      var my = (sillY + headY) * 0.5;
      var gxOff = -nx * (recess - 0.018), gzOff = -nz * (recess - 0.018);
      var barW = 0.022;
      // Vertical mullion
      trim.addQuad(
        [mx - tx * barW + gxOff, sillY, mz - tz * barW + gzOff],
        [mx + tx * barW + gxOff, sillY, mz + tz * barW + gzOff],
        [mx + tx * barW + gxOff, headY, mz + tz * barW + gzOff],
        [mx - tx * barW + gxOff, headY, mz - tz * barW + gzOff],
        nx, 0, nz, 0, 0, 0.1, 1.5, 0.72, 0.72, 0.78, 0.78
      );
      // Horizontal muntin
      trim.addQuad(
        [ilx + gxOff, my - barW, ilz + gzOff],
        [irx + gxOff, my - barW, irz + gzOff],
        [irx + gxOff, my + barW, irz + gzOff],
        [ilx + gxOff, my + barW, ilz + gzOff],
        nx, 0, nz, 0, 0, 1.0, 0.1, 0.75, 0.75, 0.78, 0.78
      );
    }

    // Helper: heavy framed Front Exit Door face (type 6)
    function emitExitDoorFace(gx, gz, lx, lz, rx, rz, nx, nz, leftAO, rightAO) {
      var surroundMat = pickWallMatNearby(gx, gz);
      var wallB = pool.get(surroundMat);
      var exitB = pool.get('exit_door');
      var trim = pool.get('wood_trim');
      var doorH = 2.52;
      var recess = 0.065;
      var rdx = -nx * recess, rdz = -nz * recess;
      var tx = rx - lx, tz = rz - lz;

      // Solid header lintel wall above front door
      emitWallStrip(wallB, lx, lz, rx, rz, nx, nz, doorH, WALL_H, 0, 0.5, 0.5, leftAO, rightAO, false);
      emitWallTrim(lx, lz, rx, rz, nx, nz, false, true);

      // Recessed heavy oak exit door slab
      exitB.addQuad(
        [lx + rdx, 0, lz + rdz], [rx + rdx, 0, rz + rdz],
        [rx + rdx, doorH, rz + rdz], [lx + rdx, doorH, lz + rdz],
        nx, 0, nz, 0, 0, 1, 1, 0.45, 0.45, 0.92, 0.92
      );

      // Thick protruding dark oak doorframe posts & lintel molding
      var fOut = 0.045;
      var fox = nx * fOut, foz = nz * fOut;
      var postW = 0.075;
      // Left post
      trim.addQuad(
        [lx + fox, 0, lz + foz], [lx + tx * postW + fox, 0, lz + tz * postW + foz],
        [lx + tx * postW + fox, doorH + 0.08, lz + tz * postW + foz], [lx + fox, doorH + 0.08, lz + foz],
        nx, 0, nz, 0, 0, 0.15, 2.5, 0.5, 0.72, 0.85, 0.72
      );
      // Right post
      trim.addQuad(
        [rx - tx * postW + fox, 0, rz - tz * postW + foz], [rx + fox, 0, rz + foz],
        [rx + fox, doorH + 0.08, rz + foz], [rx - tx * postW + fox, doorH + 0.08, rz - tz * postW + foz],
        nx, 0, nz, 0, 0, 0.15, 2.5, 0.72, 0.5, 0.72, 0.85
      );
      // Top frame lintel
      trim.addQuad(
        [lx + fox, doorH, lz + foz], [rx + fox, doorH, rz + foz],
        [rx + fox, doorH + 0.10, rz + foz], [lx + fox, doorH + 0.10, lz + foz],
        nx, 0, nz, 0, 0, 1.0, 0.18, 0.8, 0.8, 0.92, 0.92
      );
      // Reveal sides inside recess
      trim.addQuad(
        [lx + tx * postW + rdx, 0, lz + tz * postW + rdz], [lx + tx * postW + fox, 0, lz + tz * postW + foz],
        [lx + tx * postW + fox, doorH, lz + tz * postW + foz], [lx + tx * postW + rdx, doorH, lz + tz * postW + rdz],
        tx, 0, tz, 0, 0, 0.2, 2.5, 0.5, 0.7, 0.8, 0.6
      );
      trim.addQuad(
        [rx - tx * postW + fox, 0, rz - tz * postW + foz], [rx - tx * postW + rdx, 0, rz - tz * postW + rdz],
        [rx - tx * postW + rdx, doorH, rz - tz * postW + rdz], [rx - tx * postW + fox, doorH, rz - tz * postW + foz],
        -tx, 0, -tz, 0, 0, 0.2, 2.5, 0.7, 0.5, 0.6, 0.8
      );
    }

    // -----------------------------------------------------------------------
    // 1. Grid Walls, Floors, Ceilings
    // -----------------------------------------------------------------------
    for (var gz = 0; gz < H; gz++) {
      for (var gx = 0; gx < W; gx++) {
        var t = grid[gz][gx];

        if (t === 0) {
          // Walkable cell: emit floor + ceiling with per-corner baked AO
          var fRaw = (level && typeof level.getFloorMat === 'function')
            ? level.getFloorMat(gx + 0.5, gz + 0.5)
            : 'wood';
          var floorMat = FLOOR_MAT_MAP[fRaw] || 'floor_wood';
          var fb = pool.get(floorMat);
          var cb = pool.get('ceiling');

          var aoNW = cornerAO(gx, gz);
          var aoNE = cornerAO(gx + 1, gz);
          var aoSE = cornerAO(gx + 1, gz + 1);
          var aoSW = cornerAO(gx, gz + 1);

          var u0 = gx * 0.5, u1 = (gx + 1) * 0.5;
          var v0 = gz * 0.5, v1 = (gz + 1) * 0.5;

          // Floor facing +Y
          fb.addQuad(
            [gx, 0, gz + 1], [gx + 1, 0, gz + 1], [gx + 1, 0, gz], [gx, 0, gz],
            0, 1, 0, u0, v0, u1, v1, aoSW, aoSE, aoNE, aoNW
          );
          // Ceiling facing -Y
          cb.addQuad(
            [gx, WALL_H, gz], [gx + 1, WALL_H, gz], [gx + 1, WALL_H, gz + 1], [gx, WALL_H, gz + 1],
            0, -1, 0, u0, v0, u1, v1, aoNW, aoNE, aoSE, aoSW
          );
          continue;
        }

        // Solid wall cell: check 4 cardinal neighbors facing open cells
        var faces = [
          // South-facing (+Z) into (gx, gz+1)
          { nx: 0, nz: 1, ox: gx, oz: gz + 1, lx: gx, lz: gz + 1, rx: gx + 1, rz: gz + 1,
            clx: gx - 1, clz: gz + 1, crx: gx + 1, crz: gz + 1, uBase: gx * 0.5 },
          // North-facing (-Z) into (gx, gz-1)
          { nx: 0, nz: -1, ox: gx, oz: gz - 1, lx: gx + 1, lz: gz, rx: gx, rz: gz,
            clx: gx + 1, clz: gz - 1, crx: gx - 1, crz: gz - 1, uBase: (W - gx - 1) * 0.5 },
          // East-facing (+X) into (gx+1, gz)
          { nx: 1, nz: 0, ox: gx + 1, oz: gz, lx: gx + 1, lz: gz + 1, rx: gx + 1, rz: gz,
            clx: gx + 1, clz: gz + 1, crx: gx + 1, crz: gz - 1, uBase: (H - gz - 1) * 0.5 },
          // West-facing (-X) into (gx-1, gz)
          { nx: -1, nz: 0, ox: gx - 1, oz: gz, lx: gx, lz: gz, rx: gx, rz: gz + 1,
            clx: gx - 1, clz: gz - 1, crx: gx - 1, crz: gz + 1, uBase: gz * 0.5 }
        ];

        for (var fi = 0; fi < 4; fi++) {
          var f = faces[fi];
          if (f.ox < 0 || f.ox >= W || f.oz < 0 || f.oz >= H) continue;
          if (grid[f.oz][f.ox] !== 0) continue;

          var lAO = isSolid(f.clx, f.clz) ? 0.56 : 1.0;
          var rAO = isSolid(f.crx, f.crz) ? 0.56 : 1.0;

          if (t === 7) {
            emitWindowFace(gx, gz, f.lx, f.lz, f.rx, f.rz, f.nx, f.nz, lAO, rAO);
          } else if (t === 6) {
            emitExitDoorFace(gx, gz, f.lx, f.lz, f.rx, f.rz, f.nx, f.nz, lAO, rAO);
          } else {
            var matName = WALL_MAT_MAP[t] || 'hall_wall';
            // Map v = 0..1 floor-to-ceiling on paneling/wallpaper/plaster/concrete so
            // wainscoting, damp floor rot, and eye-level etchings align naturally without tiling vertically!
            // Keep tile_wall at 0.5/m so ceramic wall tiles remain crisply square.
            var wallVScale = (t === 3) ? 0.5 : (1.0 / WALL_H);
            emitWallStrip(
              pool.get(matName),
              f.lx, f.lz, f.rx, f.rz, f.nx, f.nz,
              0, WALL_H, f.uBase, f.uBase + 0.5, wallVScale, lAO, rAO, false
            );
            emitWallTrim(f.lx, f.lz, f.rx, f.rz, f.nx, f.nz, true, true);
          }
        }
      }
    }

    // -----------------------------------------------------------------------
    // 2. Interior Doorframes & Solid Lintels/Headers (from level.doors)
    // -----------------------------------------------------------------------
    var doors = (level && level.doors) || [];
    var trimB = pool.get('wood_trim');
    for (var di = 0; di < doors.length; di++) {
      var d = doors[di];
      var dw = d.width || 1.0;
      var dh = d.height || 2.35;
      var lintelH = Math.max(0.1, WALL_H - dh);
      var lintelMat = pickWallMatNearby(d.gx, d.gz);
      var lintelB = pool.get(lintelMat);
      var wallDepth = 1.0; // flush with flanking 1.0m walls
      var jambW = 0.042;

      if (d.axis === 'x') {
        // Spans West-East at x = d.x, z = d.z
        lintelB.addBox(d.x, dh, d.z, dw - 0.004, lintelH, wallDepth, 0, 0.5, 0.72, 0.45, false);
        // Wooden doorway jambs & header casing proud by 0.035m on both sides
        trimB.addBox(d.x - dw * 0.5 + jambW * 0.5 + 0.002, 0, d.z, jambW, dh + 0.04, wallDepth + 0.07, 0, 0.8, 0.52, 0.82, true);
        trimB.addBox(d.x + dw * 0.5 - jambW * 0.5 - 0.002, 0, d.z, jambW, dh + 0.04, wallDepth + 0.07, 0, 0.8, 0.52, 0.82, true);
        trimB.addBox(d.x, dh - 0.015, d.z, dw + 0.06, 0.09, wallDepth + 0.085, 0, 0.8, 0.72, 0.88, false);
      } else {
        // Spans North-South at x = d.x, z = d.z
        lintelB.addBox(d.x, dh, d.z, wallDepth, lintelH, dw - 0.004, 0, 0.5, 0.72, 0.45, false);
        trimB.addBox(d.x, 0, d.z - dw * 0.5 + jambW * 0.5 + 0.002, wallDepth + 0.07, dh + 0.04, jambW, 0, 0.8, 0.52, 0.82, true);
        trimB.addBox(d.x, 0, d.z + dw * 0.5 - jambW * 0.5 - 0.002, wallDepth + 0.07, dh + 0.04, jambW, 0, 0.8, 0.52, 0.82, true);
        trimB.addBox(d.x, dh - 0.015, d.z, wallDepth + 0.085, 0.09, dw + 0.06, 0, 0.8, 0.72, 0.88, false);
      }
    }

    // -----------------------------------------------------------------------
    // 3. Ceiling Light Fixture Housings (from level.rooms)
    // -----------------------------------------------------------------------
    var rooms = (level && level.rooms) || [];
    var ironB = pool.get('dark_iron');
    var metalB = pool.get('appliance_metal');
    for (var ri = 0; ri < rooms.length; ri++) {
      var cl = rooms[ri].ceilingLight;
      if (!cl) continue;
      // Canopy flush with ceiling
      ironB.addTaperedCylinder(cl.x, WALL_H - 0.03, cl.z, cl.x, WALL_H, cl.z, 0.14, 0.17, 10, 0.55, 0.45, true, false);
      // Downrod stem
      ironB.addTaperedCylinder(cl.x, WALL_H - 0.16, cl.z, cl.x, WALL_H - 0.02, cl.z, 0.022, 0.022, 8, 0.65, 0.55, false, false);
      // Industrial horror cone lampshade
      metalB.addTaperedCylinder(cl.x, WALL_H - 0.25, cl.z, cl.x, WALL_H - 0.13, cl.z, 0.26, 0.08, 12, 0.85, 0.7, false, true);
    }

    // -----------------------------------------------------------------------
    // 4. Multi-Part 3D Furniture & Props (from level.props)
    // -----------------------------------------------------------------------
    var props = (level && level.props) || [];
    for (var pi = 0; pi < props.length; pi++) {
      buildPropGeometry(pool, props[pi], isSolid);
    }

    // -----------------------------------------------------------------------
    // 5. Retro CRT Television (level.crtTv)
    // -----------------------------------------------------------------------
    if (level && level.crtTv) {
      buildCrtTv(pool, level.crtTv);
    }

    // -----------------------------------------------------------------------
    // 6. Wall-Mounted Breaker Cabinets (level.breakers)
    // -----------------------------------------------------------------------
    var breakers = (level && level.breakers) || [];
    for (var bi = 0; bi < breakers.length; bi++) {
      buildBreakerBox(pool, breakers[bi], WALL_H);
    }

    // -----------------------------------------------------------------------
    // 7. Framed Wall Portraits (level.portraits)
    // -----------------------------------------------------------------------
    var portraits = (level && level.portraits) || [];
    for (var pti = 0; pti < portraits.length; pti++) {
      buildPortrait(pool, portraits[pti]);
    }

    return pool.finalize();
  }

  // Determine which local direction faces open space when prop.yaw === 0
  // Returns local yaw adjustment (0, PI/2, PI, -PI/2) and effective (sx, sz)
  function inferWallFacingYaw(prop, isSolid) {
    if (prop.yaw) return { yaw: prop.yaw, sx: prop.sx, sz: prop.sz };
    var gx = Math.floor(prop.x), gz = Math.floor(prop.z);
    // Check solid walls adjacent to the prop footprint
    var sNorth = isSolid(gx, Math.floor(prop.z - prop.sz * 0.5 - 0.35));
    var sSouth = isSolid(gx, Math.floor(prop.z + prop.sz * 0.5 + 0.35));
    var sWest  = isSolid(Math.floor(prop.x - prop.sx * 0.5 - 0.35), gz);
    var sEast  = isSolid(Math.floor(prop.x + prop.sx * 0.5 + 0.35), gz);

    // If clearly wider along X than Z, prefer facing North or South into room
    if (prop.sx >= prop.sz * 1.15) {
      if (sNorth && !sSouth) return { yaw: Math.PI * 0.5, sx: prop.sz, sz: prop.sx }; // faces +Z (South)
      if (sSouth && !sNorth) return { yaw: -Math.PI * 0.5, sx: prop.sz, sz: prop.sx }; // faces -Z (North)
    }
    // If clearly wider along Z than X, prefer facing East or West into room
    if (prop.sz >= prop.sx * 1.15) {
      if (sEast && !sWest) return { yaw: Math.PI, sx: prop.sx, sz: prop.sz }; // faces -X (West)
      if (sWest && !sEast) return { yaw: 0, sx: prop.sx, sz: prop.sz }; // faces +X (East)
    }
    // Square-ish appliances (oven, fridge, washer): face away from solid wall
    if (sNorth && !sSouth && !sWest) return { yaw: Math.PI * 0.5, sx: prop.sz, sz: prop.sx };
    if (sSouth && !sNorth) return { yaw: -Math.PI * 0.5, sx: prop.sz, sz: prop.sx };
    if (sEast && !sWest) return { yaw: Math.PI, sx: prop.sx, sz: prop.sz };
    return { yaw: 0, sx: prop.sx, sz: prop.sz };
  }

  function buildPropGeometry(pool, prop, isSolid) {
    var x = prop.x, y = prop.y || 0, z = prop.z;
    var baseMat = prop.mat || 'furniture_wood';
    var mainB = pool.get(baseMat);
    var woodB = pool.get('furniture_wood');
    var trimB = pool.get('wood_trim');
    var fabB = pool.get('furniture_fabric');
    var metB = pool.get('appliance_metal');
    var porB = pool.get('porcelain');
    var ironB = pool.get('dark_iron');
    var glassB = pool.get('dark_glass');

    var orient = inferWallFacingYaw(prop, isSolid);
    var yaw = orient.yaw;
    var sx = orient.sx, sy = prop.sy, sz = orient.sz;
    var type = prop.type;

    if (type === 'table') {
      var topH = Math.min(0.08, sy * 0.14);
      var apronH = Math.min(0.09, sy * 0.14);
      var legW = Math.min(0.08, Math.min(sx, sz) * 0.14);
      // Tabletop
      mainB.addLocalBox(x, y, z, yaw, 0, sy - topH, 0, sx, topH, sz, 0.85, 0.85, 1.0, false);
      // Under-apron
      trimB.addLocalBox(x, y, z, yaw, 0, sy - topH - apronH, 0, sx - legW * 1.4, apronH, sz - legW * 1.4, 0.8, 0.65, 0.8, false);
      // 4 legs
      var lx = sx * 0.5 - legW * 0.8, lz = sz * 0.5 - legW * 0.8;
      var legH = sy - topH;
      mainB.addLocalBox(x, y, z, yaw, -lx, 0, -lz, legW, legH, legW, 0.9, 0.45, 0.8, true);
      mainB.addLocalBox(x, y, z, yaw,  lx, 0, -lz, legW, legH, legW, 0.9, 0.45, 0.8, true);
      mainB.addLocalBox(x, y, z, yaw, -lx, 0,  lz, legW, legH, legW, 0.9, 0.45, 0.8, true);
      mainB.addLocalBox(x, y, z, yaw,  lx, 0,  lz, legW, legH, legW, 0.9, 0.45, 0.8, true);

    } else if (type === 'counter') {
      var kickH = 0.09;
      var topThick = 0.07;
      var bodyH = sy - kickH - topThick;
      // Toe-kick base recessed
      trimB.addLocalBox(x, y, z, yaw, -0.02, 0, 0, sx - 0.08, kickH, sz - 0.06, 0.9, 0.38, 0.55, true);
      // Cabinet body
      mainB.addLocalBox(x, y, z, yaw, 0, kickH, 0, sx - 0.04, bodyH, sz - 0.04, 0.85, 0.62, 0.9, false);
      // Overhanging countertop slab
      var counterTopB = baseMat === 'porcelain' ? porB : trimB;
      counterTopB.addLocalBox(x, y, z, yaw, 0.01, sy - topThick, 0, sx + 0.03, topThick, sz + 0.03, 0.85, 0.85, 1.0, false);
      // Front drawer/door trim panels + metal pulls
      var doorsCount = Math.max(2, Math.round(sz / 0.65));
      var segW = (sz - 0.14) / doorsCount;
      for (var ci = 0; ci < doorsCount; ci++) {
        var czOff = -sz * 0.5 + 0.07 + (ci + 0.5) * segW;
        trimB.addLocalBox(x, y, z, yaw, sx * 0.5 - 0.01, kickH + 0.06, czOff, 0.025, bodyH - 0.12, segW - 0.06, 1.0, 0.65, 0.88, false);
        metB.addLocalBox(x, y, z, yaw, sx * 0.5 + 0.012, kickH + bodyH * 0.68, czOff, 0.02, 0.10, 0.024, 1.0, 0.8, 1.0, false);
      }

    } else if (type === 'fridge') {
      // Main tall chilled metal chassis
      metB.addLocalBox(x, y, z, yaw, -0.02, 0.04, 0, sx - 0.06, sy - 0.04, sz - 0.02, 0.7, 0.52, 0.96, false);
      // Dark feet/kickplate
      ironB.addLocalBox(x, y, z, yaw, 0, 0, 0, sx - 0.08, 0.05, sz - 0.08, 1.0, 0.35, 0.55, true);
      // Upper freezer door & lower fridge door (proud of chassis)
      var splitY = sy * 0.68;
      metB.addLocalBox(x, y, z, yaw, sx * 0.5 - 0.03, splitY + 0.015, 0, 0.06, sy - splitY - 0.03, sz - 0.03, 0.7, 0.82, 0.98, false);
      metB.addLocalBox(x, y, z, yaw, sx * 0.5 - 0.03, 0.06, 0, 0.06, splitY - 0.075, sz - 0.03, 0.7, 0.62, 0.9, false);
      // Chrome vertical handles
      ironB.addLocalBox(x, y, z, yaw, sx * 0.5 + 0.025, splitY + 0.08, -sz * 0.34, 0.032, 0.24, 0.032, 1.0, 0.8, 0.95, false);
      ironB.addLocalBox(x, y, z, yaw, sx * 0.5 + 0.025, splitY - 0.38, -sz * 0.34, 0.032, 0.32, 0.032, 1.0, 0.8, 0.95, false);

    } else if (type === 'couch') {
      var seatH = sy * 0.44;
      var armW = Math.min(0.22, sz * 0.14);
      var backD = Math.min(0.24, sx * 0.28);
      // Wooden plinth + 4 feet
      trimB.addLocalBox(x, y, z, yaw, 0, 0.06, 0, sx - 0.06, 0.10, sz - 0.06, 0.9, 0.48, 0.72, false);
      var fx = sx * 0.4, fz = sz * 0.44;
      trimB.addLocalBox(x, y, z, yaw, -fx, 0, -fz, 0.07, 0.08, 0.07, 1, 0.4, 0.6, true);
      trimB.addLocalBox(x, y, z, yaw,  fx, 0, -fz, 0.07, 0.08, 0.07, 1, 0.4, 0.6, true);
      trimB.addLocalBox(x, y, z, yaw, -fx, 0,  fz, 0.07, 0.08, 0.07, 1, 0.4, 0.6, true);
      trimB.addLocalBox(x, y, z, yaw,  fx, 0,  fz, 0.07, 0.08, 0.07, 1, 0.4, 0.6, true);
      // Backrest (at local -X)
      fabB.addLocalBox(x, y, z, yaw, -sx * 0.5 + backD * 0.5, 0.14, 0, backD, sy - 0.14, sz - 0.04, 0.85, 0.65, 0.96, false);
      // 3 distinct plush seat cushions
      var innerLen = sz - armW * 2 - 0.04;
      var nCush = Math.max(2, Math.round(innerLen / 0.72));
      var cLen = innerLen / nCush;
      for (var k = 0; k < nCush; k++) {
        var czC = -innerLen * 0.5 + (k + 0.5) * cLen;
        fabB.addLocalBox(x, y, z, yaw, backD * 0.35, 0.15, czC, sx - backD * 0.85, seatH - 0.15, cLen - 0.03, 0.9, 0.72, 0.98, false);
        // Back pillow cushion
        fabB.addLocalBox(x, y, z, yaw, -sx * 0.5 + backD + 0.07, seatH, czC, 0.16, sy - seatH - 0.04, cLen - 0.04, 0.9, 0.75, 0.98, false);
      }
      // Left & right armrests
      fabB.addLocalBox(x, y, z, yaw, 0.02, 0.14, -sz * 0.5 + armW * 0.5, sx - 0.04, sy * 0.62 - 0.14, armW, 0.9, 0.65, 0.95, false);
      fabB.addLocalBox(x, y, z, yaw, 0.02, 0.14,  sz * 0.5 - armW * 0.5, sx - 0.04, sy * 0.62 - 0.14, armW, 0.9, 0.65, 0.95, false);

    } else if (type === 'bed') {
      // Headboard sits at local -X (against the wall!), bed extends +X into room
      var frameH = sy * 0.36;
      var headH = sy + 0.56;
      // 4 sturdy corner posts
      trimB.addLocalBox(x, y, z, yaw, -sx * 0.5 + 0.05, 0, -sz * 0.5 + 0.05, 0.09, headH, 0.09, 0.8, 0.45, 0.88, true);
      trimB.addLocalBox(x, y, z, yaw, -sx * 0.5 + 0.05, 0,  sz * 0.5 - 0.05, 0.09, headH, 0.09, 0.8, 0.45, 0.88, true);
      trimB.addLocalBox(x, y, z, yaw,  sx * 0.5 - 0.05, 0, -sz * 0.5 + 0.05, 0.08, sy + 0.14, 0.08, 0.8, 0.45, 0.85, true);
      trimB.addLocalBox(x, y, z, yaw,  sx * 0.5 - 0.05, 0,  sz * 0.5 - 0.05, 0.08, sy + 0.14, 0.08, 0.8, 0.45, 0.85, true);
      // Tall headboard & footboard panels
      woodB.addLocalBox(x, y, z, yaw, -sx * 0.5 + 0.05, 0.18, 0, 0.07, headH - 0.22, sz - 0.12, 0.8, 0.65, 0.94, false);
      woodB.addLocalBox(x, y, z, yaw,  sx * 0.5 - 0.05, 0.16, 0, 0.06, sy - 0.04, sz - 0.12, 0.8, 0.6, 0.9, false);
      // Bed frame box
      woodB.addLocalBox(x, y, z, yaw, 0, 0.14, 0, sx - 0.08, frameH, sz - 0.06, 0.8, 0.52, 0.82, false);
      // Mattress
      porB.addLocalBox(x, y, z, yaw, 0.02, 0.14 + frameH, 0, sx - 0.18, sy - (0.14 + frameH), sz - 0.12, 0.85, 0.78, 0.96, false);
      // Draped dark horror blanket over lower 65% of mattress
      fabB.addLocalBox(x, y, z, yaw, sx * 0.16, 0.14 + frameH + 0.02, 0, sx * 0.62, sy - (0.14 + frameH) + 0.02, sz - 0.08, 0.9, 0.75, 0.98, false);
      // Twin pillows near headboard
      porB.addLocalBox(x, y, z, yaw, -sx * 0.5 + 0.34, sy, -sz * 0.23, 0.36, 0.12, sz * 0.38, 1.0, 0.84, 1.0, false);
      porB.addLocalBox(x, y, z, yaw, -sx * 0.5 + 0.34, sy,  sz * 0.23, 0.36, 0.12, sz * 0.38, 1.0, 0.84, 1.0, false);

    } else if (type === 'wardrobe') {
      // Plinth base
      trimB.addLocalBox(x, y, z, yaw, 0, 0, 0, sx, 0.10, sz, 0.9, 0.4, 0.65, true);
      // Main tall cabinet carcass
      mainB.addLocalBox(x, y, z, yaw, -0.01, 0.10, 0, sx - 0.04, sy - 0.20, sz - 0.04, 0.75, 0.55, 0.94, false);
      // Crown cornice cap
      trimB.addLocalBox(x, y, z, yaw, 0.02, sy - 0.10, 0, sx + 0.06, 0.10, sz + 0.07, 0.85, 0.75, 0.98, false);
      // Double recessed doors on +X front
      var halfD = (sz - 0.10) * 0.5;
      trimB.addLocalBox(x, y, z, yaw, sx * 0.5 - 0.015, 0.14, -halfD * 0.5 - 0.01, 0.03, sy - 0.28, halfD - 0.03, 0.8, 0.68, 0.9, false);
      trimB.addLocalBox(x, y, z, yaw, sx * 0.5 - 0.015, 0.14,  halfD * 0.5 + 0.01, 0.03, sy - 0.28, halfD - 0.03, 0.8, 0.68, 0.9, false);
      // Brass/metal door handles
      metB.addLocalBox(x, y, z, yaw, sx * 0.5 + 0.02, sy * 0.5, -0.055, 0.028, 0.14, 0.024, 1.0, 0.82, 1.0, false);
      metB.addLocalBox(x, y, z, yaw, sx * 0.5 + 0.02, sy * 0.5,  0.055, 0.028, 0.14, 0.024, 1.0, 0.82, 1.0, false);

    } else if (type === 'tub') {
      // Hollowed ceramic bathtub built from floor + 4 thick rimmed walls + chrome faucet
      var wallT = 0.12;
      var floorH = 0.14;
      // Basin floor
      porB.addLocalBox(x, y, z, yaw, 0, 0, 0, sx - 0.06, floorH, sz - 0.06, 0.9, 0.45, 0.65, true);
      // 4 perimeter tub walls
      porB.addLocalBox(x, y, z, yaw, -sx * 0.5 + wallT * 0.5, 0, 0, wallT, sy, sz, 0.9, 0.48, 0.96, true);
      porB.addLocalBox(x, y, z, yaw,  sx * 0.5 - wallT * 0.5, 0, 0, wallT, sy, sz, 0.9, 0.48, 0.96, true);
      porB.addLocalBox(x, y, z, yaw, 0, 0, -sz * 0.5 + wallT * 0.5, sx - wallT * 2, sy, wallT, 0.9, 0.48, 0.96, true);
      porB.addLocalBox(x, y, z, yaw, 0, 0,  sz * 0.5 - wallT * 0.5, sx - wallT * 2, sy, wallT, 0.9, 0.48, 0.96, true);
      // Rounded lip trim around rim
      porB.addLocalBox(x, y, z, yaw, 0, sy - 0.04, -sz * 0.5 + wallT * 0.5, sx + 0.04, 0.05, wallT + 0.04, 0.9, 0.85, 1.0, false);
      porB.addLocalBox(x, y, z, yaw, 0, sy - 0.04,  sz * 0.5 - wallT * 0.5, sx + 0.04, 0.05, wallT + 0.04, 0.9, 0.85, 1.0, false);
      // Faucet spout & twin knobs at one end
      metB.addLocalBox(x, y, z, yaw, 0, sy, -sz * 0.5 + 0.06, 0.05, 0.14, 0.05, 1, 0.8, 1.0, false);
      metB.addLocalBox(x, y, z, yaw, 0, sy + 0.10, -sz * 0.5 + 0.14, 0.04, 0.04, 0.18, 1, 0.8, 1.0, false);
      metB.addLocalBox(x, y, z, yaw, -0.14, sy, -sz * 0.5 + 0.06, 0.05, 0.07, 0.05, 1, 0.8, 1.0, false);
      metB.addLocalBox(x, y, z, yaw,  0.14, sy, -sz * 0.5 + 0.06, 0.05, 0.07, 0.05, 1, 0.8, 1.0, false);

    } else if (type === 'washer') {
      // Main appliance cube
      metB.addLocalBox(x, y, z, yaw, 0, 0, 0, sx, sy - 0.08, sz, 0.8, 0.52, 0.94, true);
      // Top raised back control console
      metB.addLocalBox(x, y, z, yaw, -sx * 0.34, sy - 0.08, 0, sx * 0.30, 0.14, sz, 0.8, 0.82, 0.98, false);
      // Control knobs on front of console
      ironB.addLocalBox(x, y, z, yaw, -sx * 0.18, sy - 0.02, -sz * 0.22, 0.04, 0.05, 0.06, 1, 0.8, 1, false);
      ironB.addLocalBox(x, y, z, yaw, -sx * 0.18, sy - 0.02,  sz * 0.16, 0.04, 0.05, 0.12, 1, 0.8, 1, false);
      // Circular front drum bezel + dark porthole glass on +X face
      var cosY = Math.cos(yaw), sinY = Math.sin(yaw);
      var drumY = y + (sy - 0.08) * 0.5;
      var pA = xformPt(sx * 0.5 - 0.01, drumY - y, 0, x, y, z, cosY, sinY);
      var pB = xformPt(sx * 0.5 + 0.055, drumY - y, 0, x, y, z, cosY, sinY);
      var drumR = Math.min(sy, sz) * 0.30;
      ironB.addTaperedCylinder(pA[0], pA[1], pA[2], pB[0], pB[1], pB[2], drumR, drumR * 0.94, 14, 0.72, 0.9, false, true);
      var pG0 = xformPt(sx * 0.5 + 0.04, drumY - y, 0, x, y, z, cosY, sinY);
      var pG1 = xformPt(sx * 0.5 + 0.065, drumY - y, 0, x, y, z, cosY, sinY);
      glassB.addTaperedCylinder(pG0[0], pG0[1], pG0[2], pG1[0], pG1[1], pG1[2], drumR * 0.76, drumR * 0.72, 14, 0.8, 0.95, false, true);

    } else if (type === 'tv_stand') {
      var legH = 0.10;
      // 4 short legs
      var tx = sx * 0.42, tz = sz * 0.44;
      trimB.addLocalBox(x, y, z, yaw, -tx, 0, -tz, 0.06, legH, 0.06, 1, 0.4, 0.65, true);
      trimB.addLocalBox(x, y, z, yaw,  tx, 0, -tz, 0.06, legH, 0.06, 1, 0.4, 0.65, true);
      trimB.addLocalBox(x, y, z, yaw, -tx, 0,  tz, 0.06, legH, 0.06, 1, 0.4, 0.65, true);
      trimB.addLocalBox(x, y, z, yaw,  tx, 0,  tz, 0.06, legH, 0.06, 1, 0.4, 0.65, true);
      // Bottom, middle, and top shelves
      woodB.addLocalBox(x, y, z, yaw, 0, legH, 0, sx, 0.055, sz, 0.85, 0.6, 0.8, false);
      woodB.addLocalBox(x, y, z, yaw, 0, legH + (sy - legH) * 0.48, 0, sx - 0.04, 0.045, sz - 0.08, 0.85, 0.65, 0.85, false);
      woodB.addLocalBox(x, y, z, yaw, 0, sy - 0.06, 0, sx + 0.02, 0.06, sz + 0.02, 0.85, 0.85, 1.0, false);
      // Side walls + back panel
      woodB.addLocalBox(x, y, z, yaw, 0, legH, -sz * 0.5 + 0.03, sx, sy - legH - 0.05, 0.05, 0.85, 0.6, 0.9, false);
      woodB.addLocalBox(x, y, z, yaw, 0, legH,  sz * 0.5 - 0.03, sx, sy - legH - 0.05, 0.05, 0.85, 0.6, 0.9, false);
      trimB.addLocalBox(x, y, z, yaw, -sx * 0.5 + 0.025, legH, 0, 0.04, sy - legH - 0.05, sz - 0.06, 0.85, 0.45, 0.72, false);

    } else if (type === 'oven') {
      // Stove body
      metB.addLocalBox(x, y, z, yaw, 0, 0, 0, sx, sy - 0.04, sz, 0.8, 0.5, 0.92, true);
      // Rear control backsplash panel (-X edge)
      metB.addLocalBox(x, y, z, yaw, -sx * 0.44, sy - 0.04, 0, sx * 0.12, 0.24, sz, 0.8, 0.78, 0.96, false);
      // Dark iron cooktop plate
      ironB.addLocalBox(x, y, z, yaw, 0.04, sy - 0.04, 0, sx * 0.84, 0.035, sz - 0.04, 0.9, 0.72, 0.92, false);
      // 4 spiral burner rings on top
      var cosO = Math.cos(yaw), sinO = Math.sin(yaw);
      var bOffsets = [[-0.14, -0.18], [-0.14, 0.18], [0.18, -0.18], [0.18, 0.18]];
      for (var bi = 0; bi < 4; bi++) {
        var bp = xformPt(bOffsets[bi][0], sy - 0.005, bOffsets[bi][1], x, y, z, cosO, sinO);
        ironB.addTaperedCylinder(bp[0], bp[1], bp[2], bp[0], bp[1] + 0.022, bp[2], 0.115, 0.105, 10, 0.75, 0.95, false, true);
      }
      // Dark glass oven door window + chrome horizontal bar handle on +X face
      glassB.addLocalBox(x, y, z, yaw, sx * 0.5 + 0.005, sy * 0.26, 0, 0.025, sy * 0.42, sz * 0.68, 1.0, 0.75, 0.95, false);
      metB.addLocalBox(x, y, z, yaw, sx * 0.5 + 0.035, sy * 0.74, 0, 0.03, 0.032, sz * 0.74, 1.0, 0.85, 1.0, false);

    } else if (type === 'sink') {
      // Vanity cabinet + porcelain basin rim + faucet (+ bathroom wall mirror!)
      var basinTop = sy - 0.07;
      woodB.addLocalBox(x, y, z, yaw, -0.02, 0, 0, sx - 0.06, basinTop, sz - 0.06, 0.85, 0.48, 0.84, true);
      // Porcelain top border (4 segments around recessed dark sink bowl)
      var bw = Math.min(0.14, sx * 0.2);
      porB.addLocalBox(x, y, z, yaw, -sx * 0.5 + bw * 0.5, basinTop, 0, bw, 0.08, sz, 0.9, 0.85, 1.0, false);
      porB.addLocalBox(x, y, z, yaw,  sx * 0.5 - bw * 0.5, basinTop, 0, bw, 0.08, sz, 0.9, 0.85, 1.0, false);
      porB.addLocalBox(x, y, z, yaw, 0, basinTop, -sz * 0.5 + bw * 0.5, sx - bw * 2, 0.08, bw, 0.9, 0.85, 1.0, false);
      porB.addLocalBox(x, y, z, yaw, 0, basinTop,  sz * 0.5 - bw * 0.5, sx - bw * 2, 0.08, bw, 0.9, 0.85, 1.0, false);
      // Inner recessed basin floor
      porB.addLocalBox(x, y, z, yaw, 0, basinTop - 0.08, 0, sx - bw * 2, 0.05, sz - bw * 2, 0.9, 0.55, 0.7, false);
      // Faucet gooseneck & handles
      metB.addLocalBox(x, y, z, yaw, -sx * 0.5 + 0.08, sy, 0, 0.045, 0.16, 0.045, 1, 0.8, 1, false);
      metB.addLocalBox(x, y, z, yaw, -sx * 0.5 + 0.16, sy + 0.13, 0, 0.16, 0.038, 0.04, 1, 0.8, 1, false);
      metB.addLocalBox(x, y, z, yaw, -sx * 0.5 + 0.08, sy, -0.14, 0.045, 0.06, 0.045, 1, 0.8, 1, false);
      metB.addLocalBox(x, y, z, yaw, -sx * 0.5 + 0.08, sy,  0.14, 0.045, 0.06, 0.045, 1, 0.8, 1, false);
      // Wall mirror above bathroom sink only (keeps kitchen window clear!)
      if (prop.room === 'bathroom') {
        var mirH = 0.88, mirW = Math.min(sz * 0.82, 1.15);
        trimB.addLocalBox(x, y, z, yaw, -sx * 0.5 + 0.03, sy + 0.28, 0, 0.045, mirH, mirW, 0.9, 0.75, 0.95, false);
        glassB.addLocalBox(x, y, z, yaw, -sx * 0.5 + 0.048, sy + 0.34, 0, 0.02, mirH - 0.12, mirW - 0.12, 1.0, 0.85, 1.0, false);
      }

    } else if (type === 'shelf') {
      var sideT = 0.045;
      // Left & right side uprights
      mainB.addLocalBox(x, y, z, yaw, 0, 0, -sz * 0.5 + sideT * 0.5, sx, sy, sideT, 0.85, 0.45, 0.92, true);
      mainB.addLocalBox(x, y, z, yaw, 0, 0,  sz * 0.5 - sideT * 0.5, sx, sy, sideT, 0.85, 0.45, 0.92, true);
      // Back panel
      trimB.addLocalBox(x, y, z, yaw, -sx * 0.5 + 0.02, 0, 0, 0.035, sy, sz - sideT * 2, 0.85, 0.42, 0.75, true);
      // 5 horizontal shelves (bottom + 3 middle + top)
      var numShelves = 5;
      for (var si = 0; si < numShelves; si++) {
        var shY = (si / (numShelves - 1)) * (sy - 0.045);
        mainB.addLocalBox(x, y, z, yaw, 0.01, shY, 0, sx - 0.02, 0.042, sz - sideT * 2, 0.85, 0.65, 0.92, false);
        // Scattered dark books/boxes on middle shelves for rich lived-in silhouette
        if (si > 0 && si < numShelves - 1 && sz > 0.8) {
          var bOff = ((si % 2 === 0) ? -1 : 1) * sz * 0.22;
          trimB.addLocalBox(x, y, z, yaw, 0.02, shY + 0.042, bOff, sx * 0.55, 0.22, 0.18, 1.0, 0.65, 0.88, false);
          fabB.addLocalBox(x, y, z, yaw, 0.04, shY + 0.042, bOff * -0.7, sx * 0.48, 0.17, 0.24, 1.0, 0.65, 0.88, false);
        }
      }

    } else if (type === 'chair') {
      var seatY = sy * 0.48;
      var legC = 0.042;
      var cxL = sx * 0.42, czL = sz * 0.42;
      // 4 legs (back two continue up as backrest posts!)
      mainB.addLocalBox(x, y, z, yaw,  cxL, 0, -czL, legC, seatY, legC, 1, 0.45, 0.82, true);
      mainB.addLocalBox(x, y, z, yaw,  cxL, 0,  czL, legC, seatY, legC, 1, 0.45, 0.82, true);
      mainB.addLocalBox(x, y, z, yaw, -cxL, 0, -czL, legC, sy, legC, 1, 0.45, 0.92, true);
      mainB.addLocalBox(x, y, z, yaw, -cxL, 0,  czL, legC, sy, legC, 1, 0.45, 0.92, true);
      // Seat cushion/plank
      mainB.addLocalBox(x, y, z, yaw, 0, seatY, 0, sx, 0.055, sz, 0.9, 0.72, 0.96, false);
      // 3 horizontal backrest slats
      for (var sr = 0; sr < 3; sr++) {
        var slatY = seatY + 0.12 + sr * ((sy - seatY - 0.18) / 2);
        mainB.addLocalBox(x, y, z, yaw, -cxL, slatY, 0, 0.032, 0.065, sz - legC * 1.5, 0.9, 0.72, 0.95, false);
      }

    } else {
      // Safe fallback for any unrecognized prop type
      mainB.addLocalBox(x, y, z, yaw, 0, 0, 0, sx, sy, sz, 0.85, 0.55, 0.95, true);
    }
  }

  function buildCrtTv(pool, tv) {
    var x = tv.x, y = tv.y || 0.72, z = tv.z, yaw = tv.yaw || 0;
    var ironB = pool.get('dark_iron');
    var trimB = pool.get('wood_trim');
    var metB = pool.get('appliance_metal');
    var crtB = pool.get('crt_static');

    var d = 0.44, h = 0.48, w = 0.58;
    // Retro wood-grain outer cabinet casing
    trimB.addLocalBox(x, y, z, yaw, -0.02, 0, 0, d * 0.75, h, w, 1.0, 0.6, 0.92, false);
    // Tapered rear cathode tube hump (-X rear)
    ironB.addLocalBox(x, y, z, yaw, -d * 0.44, h * 0.14, 0, d * 0.28, h * 0.72, w * 0.74, 1.0, 0.55, 0.85, false);
    // Dark plastic front bezel & control dial strip (+X front)
    ironB.addLocalBox(x, y, z, yaw, d * 0.36, 0.02, 0, 0.05, h - 0.04, w - 0.03, 1.0, 0.65, 0.92, false);
    // Rotary UHF/VHF dials on right strip proud of front bezel
    metB.addLocalBox(x, y, z, yaw, d * 0.36 + 0.036, h * 0.68, w * 0.37, 0.03, 0.05, 0.05, 1, 0.8, 1, false);
    metB.addLocalBox(x, y, z, yaw, d * 0.36 + 0.036, h * 0.52, w * 0.37, 0.03, 0.05, 0.05, 1, 0.8, 1, false);

    // Glowing front CRT screen quad proud of iron front bezel (bezel ends at d*0.36 + 0.025 = 0.1834)
    var cosY = Math.cos(yaw), sinY = Math.sin(yaw);
    var nx = cosY, nz = sinY;
    var sxOff = d * 0.36 + 0.025 + 0.005;
    var sY0 = 0.07, sY1 = h - 0.07;
    var sZ0 = -w * 0.43, sZ1 = w * 0.24;
    var p0 = xformPt(sxOff, sY0, sZ1, x, y, z, cosY, sinY);
    var p1 = xformPt(sxOff, sY0, sZ0, x, y, z, cosY, sinY);
    var p2 = xformPt(sxOff, sY1, sZ0, x, y, z, cosY, sinY);
    var p3 = xformPt(sxOff, sY1, sZ1, x, y, z, cosY, sinY);
    crtB.addQuad(p0, p1, p2, p3, nx, 0, nz, 0, 0, 1, 1, 1.0, 1.0, 1.0, 1.0);

    // Rabbit-ear V-antennas on top!
    var baseAnt = xformPt(0, h, 0, x, y, z, cosY, sinY);
    var tipL = xformPt(-0.08, h + 0.38, -0.24, x, y, z, cosY, sinY);
    var tipR = xformPt(-0.08, h + 0.38,  0.24, x, y, z, cosY, sinY);
    metB.addTaperedCylinder(baseAnt[0], baseAnt[1], baseAnt[2], tipL[0], tipL[1], tipL[2], 0.008, 0.004, 6, 0.8, 1.0, true, true);
    metB.addTaperedCylinder(baseAnt[0], baseAnt[1], baseAnt[2], tipR[0], tipR[1], tipR[2], 0.008, 0.004, 6, 0.8, 1.0, true, true);
  }

  function buildBreakerBox(pool, br, WALL_H) {
    var nx = (typeof br.normalX === 'number') ? br.normalX : 0;
    var nz = (typeof br.normalZ === 'number') ? br.normalZ : (nx === 0 ? 1 : 0);
    var yaw = Math.atan2(nz, nx); // local +X aligns with outward wall normal!
    var cosY = Math.cos(yaw), sinY = Math.sin(yaw);
    var depth = 0.14, h = 0.64, w = 0.46;
    var cx = br.x + nx * (depth * 0.5);
    var cy = (br.y || 1.4) - h * 0.5;
    var cz = br.z + nz * (depth * 0.5);

    var ironB = pool.get('dark_iron');
    var brkB = pool.get('breaker');

    // Steel enclosure sides/top/bottom
    ironB.addBox(cx, cy, cz, depth, h, w, yaw, 1.0, 0.65, 0.9, false);

    // Textured breaker panel front face proud by 0.004m
    var fx = depth * 0.5 + 0.004;
    var hw = w * 0.48;
    var p0 = xformPt(fx, 0.02,  hw, cx, cy, cz, cosY, sinY);
    var p1 = xformPt(fx, 0.02, -hw, cx, cy, cz, cosY, sinY);
    var p2 = xformPt(fx, h - 0.02, -hw, cx, cy, cz, cosY, sinY);
    var p3 = xformPt(fx, h - 0.02,  hw, cx, cy, cz, cosY, sinY);
    brkB.addQuad(p0, p1, p2, p3, nx, 0, nz, 0, 0, 1, 1, 0.92, 0.92, 1.0, 1.0);

    // Industrial steel electrical conduit pipes running up to ceiling
    var pPipe1A = xformPt(-0.01, h, -0.10, cx, cy, cz, cosY, sinY);
    var pPipe2A = xformPt(-0.01, h,  0.10, cx, cy, cz, cosY, sinY);
    ironB.addTaperedCylinder(pPipe1A[0], pPipe1A[1], pPipe1A[2], pPipe1A[0], WALL_H, pPipe1A[2], 0.022, 0.022, 8, 0.72, 0.5, false, false);
    ironB.addTaperedCylinder(pPipe2A[0], pPipe2A[1], pPipe2A[2], pPipe2A[0], WALL_H, pPipe2A[2], 0.016, 0.016, 8, 0.72, 0.5, false, false);
  }

  function buildPortrait(pool, pt) {
    var nx = (typeof pt.normalX === 'number') ? pt.normalX : 0;
    var nz = (typeof pt.normalZ === 'number') ? pt.normalZ : (nx === 0 ? 1 : 0);
    var yaw = Math.atan2(nz, nx);
    var cosY = Math.cos(yaw), sinY = Math.sin(yaw);
    var trimB = pool.get('wood_trim');
    var matKey = PORTRAIT_MAT_MAP[pt.assetKey] || 'portrait_garfield';
    var picB = pool.get(matKey);

    var fw = 0.74, fh = 0.90, fd = 0.042, bar = 0.068;
    var cx = pt.x + nx * (fd * 0.5);
    var cy = (pt.y || 1.65) - fh * 0.5;
    var cz = pt.z + nz * (fd * 0.5);

    // 4 frame rails around portrait perimeter
    trimB.addLocalBox(cx, cy, cz, yaw, 0, 0, 0, fd, bar, fw, 1.0, 0.72, 0.92, false);
    trimB.addLocalBox(cx, cy, cz, yaw, 0, fh - bar, 0, fd, bar, fw, 1.0, 0.78, 0.96, false);
    trimB.addLocalBox(cx, cy, cz, yaw, 0, bar, -fw * 0.5 + bar * 0.5, fd, fh - bar * 2, bar, 1.0, 0.75, 0.92, false);
    trimB.addLocalBox(cx, cy, cz, yaw, 0, bar,  fw * 0.5 - bar * 0.5, fd, fh - bar * 2, bar, 1.0, 0.75, 0.92, false);

    // Inset painting canvas quad (non-mirrored U left-to-right along cross(Up, N) = local -Z!)
    var qx = 0.008;
    var hw = fw * 0.5 - bar + 0.005;
    var y0 = bar - 0.005, y1 = fh - bar + 0.005;
    var p0 = xformPt(qx, y0,  hw, cx, cy, cz, cosY, sinY);
    var p1 = xformPt(qx, y0, -hw, cx, cy, cz, cosY, sinY);
    var p2 = xformPt(qx, y1, -hw, cx, cy, cz, cosY, sinY);
    var p3 = xformPt(qx, y1,  hw, cx, cy, cz, cosY, sinY);
    picB.addQuad(p0, p1, p2, p3, nx, 0, nz, 0, 0, 1, 1, 0.92, 0.92, 1.0, 1.0);
  }

  // =========================================================================
  // PART 2 — buildDynamicMeshes()
  // =========================================================================
  function buildDoorPanelMesh() {
    // Hinged at local (0, 0, 0), spans +X width 1.0, height 2.35, thickness 0.07
    var pool = new MatPool();
    var wood = pool.get('door_wood');
    var met = pool.get('appliance_metal');
    var iron = pool.get('dark_iron');

    var x0 = 0.042, x1 = 0.958, h = 2.34, t = 0.07, ht = t * 0.5;
    // Exact zero-overlap door slab with full [0,1] UV on front/back faces
    wood.addQuad([x0, 0, ht], [x1, 0, ht], [x1, h, ht], [x0, h, ht],
      0, 0, 1, 0, 0, 1, 1, 0.52, 0.52, 0.96, 0.96);
    wood.addQuad([x1, 0, -ht], [x0, 0, -ht], [x0, h, -ht], [x1, h, -ht],
      0, 0, -1, 0, 0, 1, 1, 0.52, 0.52, 0.96, 0.96);
    // Latch edge (+X), hinge edge (-X), and top edge (+Y)
    wood.addQuad([x1, 0, -ht], [x1, 0, ht], [x1, h, ht], [x1, h, -ht],
      1, 0, 0, 0, 0, 0.08, 1, 0.55, 0.55, 0.95, 0.95);
    wood.addQuad([x0, 0, ht], [x0, 0, -ht], [x0, h, -ht], [x0, h, ht],
      -1, 0, 0, 0, 0, 0.08, 1, 0.55, 0.55, 0.95, 0.95);
    wood.addQuad([x0, h, ht], [x1, h, ht], [x1, h, -ht], [x0, h, -ht],
      0, 1, 0, 0, 0, 1, 0.08, 0.9, 0.9, 0.9, 0.9);

    // Brass/metal doorknobs + escutcheon plates on BOTH sides near latch edge (x = 0.84, y = 1.04)
    var kx = 0.84, ky = 1.04;
    met.addBox(kx, ky - 0.07, 0, 0.055, 0.14, t + 0.015, 0, 1, 0.8, 1.0, false);
    met.addTaperedCylinder(kx, ky, ht, kx, ky, ht + 0.045, 0.014, 0.014, 8, 0.8, 1.0, false, false);
    met.addEllipsoid(kx, ky, ht + 0.062, 0.032, 0.032, 0.024, 10, 8, 0.85, 1.0);
    met.addTaperedCylinder(kx, ky, -ht, kx, ky, -ht - 0.045, 0.014, 0.014, 8, 0.8, 1.0, false, false);
    met.addEllipsoid(kx, ky, -ht - 0.062, 0.032, 0.032, 0.024, 10, 8, 0.85, 1.0);

    // 3 dark iron hinge knuckles along x = 0.040
    var hingeYs = [0.32, 1.18, 2.02];
    for (var i = 0; i < 3; i++) {
      iron.addTaperedCylinder(0.04, hingeYs[i] - 0.055, 0, 0.04, hingeYs[i] + 0.055, 0, 0.018, 0.018, 8, 0.7, 0.9, true, true);
    }

    return pool.finalize();
  }

  function buildLasagnaMesh() {
    // Bottom at local y = 0 so it sits cleanly on tables/counters!
    var pool = new MatPool();
    var pan = pool.get('appliance_metal');
    var las = pool.get('lasagna');

    var w = 0.44, d = 0.31, h = 0.11;
    // Aluminum/ceramic baking pan base + outer flared walls + handles
    pan.addBox(0, 0, 0, w, 0.025, d, 0, 1.5, 0.55, 0.85, true);
    pan.addBox(0, 0.02, -d * 0.5 + 0.015, w, h - 0.02, 0.03, 0, 1.5, 0.7, 0.98, false);
    pan.addBox(0, 0.02,  d * 0.5 - 0.015, w, h - 0.02, 0.03, 0, 1.5, 0.7, 0.98, false);
    pan.addBox(-w * 0.5 + 0.015, 0.02, 0, 0.03, h - 0.02, d - 0.06, 0, 1.5, 0.7, 0.98, false);
    pan.addBox( w * 0.5 - 0.015, 0.02, 0, 0.03, h - 0.02, d - 0.06, 0, 1.5, 0.7, 0.98, false);
    // Flared pan rim lip & side handles
    pan.addBox(-w * 0.5 - 0.03, h - 0.02, 0, 0.06, 0.022, d * 0.58, 0, 1.5, 0.85, 1.0, false);
    pan.addBox( w * 0.5 + 0.03, h - 0.02, 0, 0.06, 0.022, d * 0.58, 0, 1.5, 0.85, 1.0, false);

    // Rich bubbling layered lasagna mound filling the pan (peaking softly in center)
    las.addBox(0, 0.025, 0, w - 0.055, h - 0.015, d - 0.055, 0, 2.4, 0.85, 1.0, true);
    las.addEllipsoid(0, h + 0.005, 0, (w - 0.07) * 0.48, 0.028, (d - 0.07) * 0.48, 12, 6, 0.92, 1.0);

    return pool.finalize();
  }

  function buildBatteryMesh() {
    // level.batteries have y = 0.10, so local y = -0.10 rests solidly on floor y = 0!
    var pool = new MatPool();
    var bat = pool.get('battery');
    var met = pool.get('appliance_metal');

    // Heavy vintage cylindrical D-cell / flashlight battery resting upright on floor
    bat.addTaperedCylinder(0, -0.095, 0, 0, 0.085, 0, 0.055, 0.055, 14, 0.65, 0.98, true, true);
    // Metallic bottom negative cap & top positive terminal rim + nub
    met.addTaperedCylinder(0, -0.10, 0, 0, -0.088, 0, 0.057, 0.057, 14, 0.55, 0.85, true, true);
    met.addTaperedCylinder(0, 0.082, 0, 0, 0.096, 0, 0.056, 0.052, 14, 0.88, 1.0, false, true);
    met.addTaperedCylinder(0, 0.096, 0, 0, 0.122, 0, 0.024, 0.022, 12, 0.92, 1.0, false, true);

    return pool.finalize();
  }

  function buildOdieMesh() {
    // Unsettling sculpted stone/porcelain Odie figurine on a pedestal facing local +X!
    var pool = new MatPool();
    var st = pool.get('odie_stone');
    var dark = pool.get('dark_iron');

    // Octagonal stone pedestal (y: 0 -> 0.58)
    st.addTaperedCylinder(0, 0, 0, 0, 0.08, 0, 0.34, 0.31, 8, 0.42, 0.68, true, true);
    st.addTaperedCylinder(0, 0.08, 0, 0, 0.52, 0, 0.24, 0.21, 8, 0.65, 0.86, false, false);
    st.addTaperedCylinder(0, 0.52, 0, 0, 0.59, 0, 0.28, 0.30, 8, 0.82, 0.96, true, true);

    // Seated hound body (y: 0.59 -> 1.08)
    st.addEllipsoid(-0.02, 0.78, 0, 0.16, 0.22, 0.15, 12, 10, 0.68, 0.96);
    // Front straight seated legs + paws
    st.addTaperedCylinder(0.08, 0.60, -0.075, 0.06, 0.86, -0.07, 0.045, 0.038, 8, 0.6, 0.9, true, true);
    st.addTaperedCylinder(0.08, 0.60,  0.075, 0.06, 0.86,  0.07, 0.045, 0.038, 8, 0.6, 0.9, true, true);
    st.addEllipsoid(0.11, 0.62, -0.075, 0.065, 0.035, 0.045, 8, 6, 0.55, 0.85);
    st.addEllipsoid(0.11, 0.62,  0.075, 0.065, 0.035, 0.045, 8, 6, 0.55, 0.85);
    // Curled stone tail in back
    st.addTaperedCylinder(-0.15, 0.65, 0, -0.24, 0.82, 0.04, 0.032, 0.014, 8, 0.65, 0.9, true, true);

    // Thin neck & slightly cocked oversized cartoon-uncanny dog head
    st.addTaperedCylinder(0.01, 0.95, 0, 0.04, 1.12, 0, 0.065, 0.058, 10, 0.72, 0.92, false, false);
    st.addEllipsoid(0.04, 1.22, 0, 0.145, 0.165, 0.125, 14, 10, 0.8, 1.0);
    // Elongated hound snout protruding toward +X + big sculpted nose tip
    st.addEllipsoid(0.18, 1.17, 0, 0.13, 0.078, 0.082, 12, 8, 0.78, 0.98);
    dark.addEllipsoid(0.30, 1.20, 0, 0.038, 0.032, 0.042, 10, 8, 0.7, 0.95);
    // Hanging stone tongue (eerie frozen pant)
    st.addEllipsoid(0.21, 1.07, 0.01, 0.055, 0.085, 0.035, 10, 8, 0.72, 0.92);

    // Iconic long droopy floppy ears hanging past his jaw on +/-Z
    st.addEllipsoid(-0.02, 1.09, -0.145, 0.07, 0.185, 0.038, 10, 8, 0.65, 0.94);
    st.addEllipsoid(-0.02, 1.09,  0.145, 0.07, 0.185, 0.038, 10, 8, 0.65, 0.94);

    // Uncanny wide staring sunken pitch-black eye sockets facing +X!
    dark.addEllipsoid(0.145, 1.28, -0.052, 0.042, 0.062, 0.040, 10, 8, 0.4, 0.7);
    dark.addEllipsoid(0.145, 1.28,  0.052, 0.042, 0.062, 0.040, 10, 8, 0.4, 0.7);

    return pool.finalize();
  }

  function buildExitSealMesh() {
    // Ornate hexagonal ritual seal emblem mounted flat in XY plane facing +Z!
    var pool = new MatPool();
    var iron = pool.get('dark_iron');
    var seal = pool.get('lasagna');
    // Outer forged iron hex bezel
    iron.addTaperedCylinder(0, 0, -0.015, 0, 0, 0.022, 0.115, 0.105, 6, 0.65, 0.95, false, true);
    // Inner glowing ritual lasagna medallion
    seal.addTaperedCylinder(0, 0, 0.012, 0, 0, 0.034, 0.082, 0.072, 6, 0.92, 1.0, false, true);
    return pool.finalize();
  }

  function buildExitChainsMesh() {
    // Heavy crisscrossed forged iron chains + central padlock spanning exit door width 0.9m, height 2.4m (facing +Z)
    var pool = new MatPool();
    var iron = pool.get('dark_iron');

    function addChainLine(x0, y0, x1, y1, zOff) {
      var segs = 11;
      for (var i = 0; i < segs; i++) {
        var t0 = i / segs, t1 = (i + 1) / segs;
        var ax = lerp(x0, x1, t0), ay = lerp(y0, y1, t0);
        var bx = lerp(x0, x1, t1), by = lerp(y0, y1, t1);
        var sag = Math.sin(t0 * Math.PI) * 0.035;
        var sag2 = Math.sin(t1 * Math.PI) * 0.035;
        var r = (i % 2 === 0) ? 0.022 : 0.017;
        iron.addTaperedCylinder(ax, ay - sag, zOff, bx, by - sag2, zOff, r, r, 7, 0.65, 0.92, true, true);
      }
    }

    addChainLine(-0.44, 0.55,  0.44, 2.05, 0.01);
    addChainLine( 0.44, 0.55, -0.44, 2.05, 0.03);
    addChainLine(-0.45, 1.32,  0.45, 1.32, 0.045);

    // Heavy central iron padlock housing
    iron.addBox(0, 1.18, 0.06, 0.16, 0.21, 0.07, 0, 1.0, 0.62, 0.95, false);
    // Padlock shackle arch
    iron.addTaperedCylinder(-0.045, 1.39, 0.06, -0.045, 1.48, 0.06, 0.016, 0.016, 6, 0.8, 0.95, true, true);
    iron.addTaperedCylinder( 0.045, 1.39, 0.06,  0.045, 1.48, 0.06, 0.016, 0.016, 6, 0.8, 0.95, true, true);
    iron.addTaperedCylinder(-0.045, 1.48, 0.06,  0.045, 1.48, 0.06, 0.016, 0.016, 6, 0.85, 0.95, true, true);

    return pool.finalize();
  }

  function buildLightBulbMesh() {
    var b = new MeshBuilder();
    b.addEllipsoid(0, 0, 0, 0.062, 0.072, 0.062, 10, 8, 1.0, 1.0);
    return b.toMeshData();
  }

  function buildPortraitCorruptedMesh() {
    // Centered quad facing local +X (matches portrait local frame where +X = outward wall normal!)
    var b = new MeshBuilder();
    var hw = 0.308, hh = 0.388;
    b.addQuad(
      [0, -hh,  hw], [0, -hh, -hw], [0, hh, -hw], [0, hh, hw],
      1, 0, 0, 0, 0, 1, 1, 0.95, 0.95, 1.0, 1.0
    );
    return b.toMeshData();
  }

  // =========================================================================
  // Articulated 3D Nightmare Garfield ("Gorefield" / "I'm Sorry Jon") Parts
  // Local space of each part: +X = forward, +Y = up, +Z = right.
  // =========================================================================
  function buildGarfieldParts() {
    var parts = {};

    // 1. TORSO: gaunt predatory feline ribcage, swollen lower gut, spine ridges!
    (function () {
      var b = new MeshBuilder();
      // Lower shadowy swollen Garfield gut
      b.addEllipsoid(-0.02, 0.06, 0, 0.24, 0.25, 0.24, 14, 10, 0.52, 0.85);
      // Hollowed gaunt mid-waist
      b.addTaperedCylinder(-0.02, 0.20, 0, 0.04, 0.56, 0, 0.17, 0.23, 12, 0.62, 0.9, false, false);
      // Broad hunched feline chest / shoulder mantle
      b.addEllipsoid(0.06, 0.56, 0, 0.23, 0.21, 0.29, 14, 10, 0.72, 1.0);
      // Rib protrusions along gaunt sides for unsettling emaciated horror silhouette
      for (var r = 0; r < 4; r++) {
        var ry = 0.28 + r * 0.075;
        b.addEllipsoid(0.04, ry, -0.17 - r * 0.012, 0.14, 0.028, 0.05, 8, 6, 0.6, 0.92);
        b.addEllipsoid(0.04, ry,  0.17 + r * 0.012, 0.14, 0.028, 0.05, 8, 6, 0.6, 0.92);
      }
      // Jagged dorsal vertebrae spines along his hunched back (-X)
      for (var s = 0; s < 5; s++) {
        var sy = 0.16 + s * 0.11;
        b.addTaperedCylinder(-0.14, sy, 0, -0.26, sy + 0.04, 0, 0.036, 0.008, 6, 0.58, 0.92, true, true);
      }
      parts.torso = b.toMeshData();
    })();

    // 2. NECK: sinewy forward-craned feline neck
    (function () {
      var b = new MeshBuilder();
      b.addTaperedCylinder(0, 0, 0, 0.11, 0.24, 0, 0.115, 0.095, 10, 0.68, 0.92, true, true);
      // Sinew tendons flanking throat
      b.addTaperedCylinder(0.04, 0.01, -0.06, 0.12, 0.21, -0.05, 0.032, 0.025, 6, 0.65, 0.9, true, true);
      b.addTaperedCylinder(0.04, 0.01,  0.06, 0.12, 0.21,  0.05, 0.032, 0.025, 6, 0.65, 0.9, true, true);
      parts.neck = b.toMeshData();
    })();

    // 3. HEAD: iconic oversized uncanny Garfield cranium with bulbous cheek jowls,
    //    heavy brow ridge, cat nose bridge, sunken dark eye hollows!
    (function () {
      var b = new MeshBuilder();
      // Main cranium (wide feline dome, slightly flattened top)
      b.addEllipsoid(0.0, 0.05, 0, 0.22, 0.225, 0.255, 16, 12, 0.72, 1.0, 'sphere', function (px, py, pz, dx, dy, dz) {
        // Carve subtle concave hollows where the two giant eyes sit!
        if (dx > 0.35 && dy > -0.1 && dy < 0.65) {
          var dL = Math.hypot(dz + 0.35, dy - 0.24);
          var dR = Math.hypot(dz - 0.35, dy - 0.24);
          var m = Math.min(dL, dR);
          if (m < 0.34) {
            var dent = (1.0 - m / 0.34) * 0.055;
            px -= dent;
          }
        }
        return [px, py, pz];
      });
      // Signature oversized bulbous Garfield whisker-jowl muzzle pads!
      b.addEllipsoid(0.195, -0.055, -0.095, 0.115, 0.088, 0.112, 12, 10, 0.75, 0.98);
      b.addEllipsoid(0.195, -0.055,  0.095, 0.115, 0.088, 0.112, 12, 10, 0.75, 0.98);
      // Cheekbone ruffs flaring out the sides like Garfield's spiky side-fur!
      b.addTaperedCylinder(0.04, -0.03, -0.21, -0.03, -0.06, -0.34, 0.068, 0.012, 7, 0.65, 0.95, true, true);
      b.addTaperedCylinder(0.04, -0.03,  0.21, -0.03, -0.06,  0.34, 0.068, 0.012, 7, 0.65, 0.95, true, true);
      b.addTaperedCylinder(0.05,  0.04, -0.21, -0.02,  0.03, -0.32, 0.055, 0.010, 7, 0.68, 0.95, true, true);
      b.addTaperedCylinder(0.05,  0.04,  0.21, -0.02,  0.03,  0.32, 0.055, 0.010, 7, 0.68, 0.95, true, true);
      // Prominent feline nose bridge & cat nose button
      b.addEllipsoid(0.245, 0.008, 0, 0.062, 0.044, 0.055, 10, 8, 0.72, 0.98);
      // Furrowed angry brow ridge overhanging sockets
      b.addEllipsoid(0.175, 0.155, -0.085, 0.075, 0.035, 0.095, 10, 6, 0.68, 0.96);
      b.addEllipsoid(0.175, 0.155,  0.085, 0.075, 0.035, 0.095, 10, 6, 0.68, 0.96);
      // Upper roof of gaping mouth interior
      b.addEllipsoid(0.11, -0.08, 0, 0.12, 0.045, 0.13, 10, 6, 0.25, 0.35);
      parts.head = b.toMeshData();
    })();

    // 3b. SUNKEN DARK EYE SOCKETS & GAPING DARK MOUTH CAVITY
    (function () {
      var b = new MeshBuilder();
      b.addEllipsoid(0.148, 0.072, -0.086, 0.068, 0.086, 0.084, 12, 8, 0.15, 0.22);
      b.addEllipsoid(0.148, 0.072,  0.086, 0.068, 0.086, 0.084, 12, 8, 0.15, 0.22);
      // Dark blackened cat nose tip
      b.addEllipsoid(0.292, 0.006, 0, 0.032, 0.026, 0.038, 10, 8, 0.2, 0.35);
      // Void-dark gaping mouth interior / gullet behind upper & lower needle teeth
      b.addEllipsoid(0.055, -0.145, 0, 0.145, 0.135, 0.148, 12, 8, 0.08, 0.12);
      parts.eyeSockets = b.toMeshData();
    })();

    // 4. EARS (left & right): tall notched/tattered triangular feline ears
    function buildEar(side) {
      var b = new MeshBuilder();
      // Main tall triangular ear cone slightly swept back
      b.addTaperedCylinder(0, 0, 0, -0.035, 0.25, side * 0.055, 0.092, 0.016, 7, 0.68, 0.98, true, true);
      // Secondary tattered notched ridge
      b.addTaperedCylinder(0.02, 0.03, side * 0.02, -0.01, 0.18, side * 0.08, 0.052, 0.014, 6, 0.62, 0.94, true, true);
      return b.toMeshData();
    }
    parts.earL = buildEar(-1);
    parts.earR = buildEar(1);

    // 5. EYELIDS: heavy iconic Garfield half-domed drooping lids pivoted at eye center!
    function buildEyelid() {
      var b = new MeshBuilder();
      // Slightly larger upper shell hugging eyeball (radius ~0.076)
      b.addEllipsoid(0.012, 0.036, 0, 0.076, 0.046, 0.082, 12, 8, 0.7, 0.96);
      return b.toMeshData();
    }
    parts.eyelidL = buildEyelid();
    parts.eyelidR = buildEyelid();

    // 6. EYES: glowing predator eyeballs with front-projected slit-pupil iris UVs!
    function buildEye() {
      var b = new MeshBuilder();
      b.addEllipsoid(0, 0, 0, 0.068, 0.074, 0.068, 14, 10, 1.0, 1.0, 'frontEye');
      return b.toMeshData();
    }
    parts.eyeL = buildEye();
    parts.eyeR = buildEye();

    // 7. UPPER TEETH: jagged needle fangs & long razor canines hanging under upper jowls
    (function () {
      var b = new MeshBuilder();
      var count = 10;
      for (var i = 0; i < count; i++) {
        var frac = (i / (count - 1)) * 2 - 1; // -1..1
        var ang = frac * 1.18;
        var tx = 0.095 + Math.cos(ang) * 0.145;
        var tz = Math.sin(ang) * 0.148;
        var isCanine = (i === 1 || i === count - 2);
        var len = isCanine ? 0.092 : (0.048 + (i % 2) * 0.022);
        var rad = isCanine ? 0.016 : 0.011;
        b.addTaperedCylinder(tx, -0.095, tz, tx + 0.012, -0.095 - len, tz * 0.96, rad, 0.002, 6, 0.85, 1.0, true, true);
      }
      parts.upperTeeth = b.toMeshData();
    })();

    // 8. JAW & LOWER TEETH: hinged at (0,0,0) = jaw joint behind mouth; extends +X!
    (function () {
      var b = new MeshBuilder();
      // Mandible bone & furred lower chin extending forward from hinge
      b.addTaperedCylinder(0, 0, -0.105, 0.19, -0.045, -0.075, 0.048, 0.042, 8, 0.65, 0.9, true, true);
      b.addTaperedCylinder(0, 0,  0.105, 0.19, -0.045,  0.075, 0.048, 0.042, 8, 0.65, 0.9, true, true);
      // Rounded lower chin connecting both rami
      b.addEllipsoid(0.20, -0.055, 0, 0.095, 0.052, 0.135, 12, 8, 0.65, 0.95);
      // Dark underside throat / tongue floor
      b.addEllipsoid(0.10, -0.035, 0, 0.11, 0.032, 0.10, 10, 6, 0.3, 0.45);
      parts.jaw = b.toMeshData();

      var tb = new MeshBuilder();
      var count = 10;
      for (var i = 0; i < count; i++) {
        var frac = (i / (count - 1)) * 2 - 1;
        var ang = frac * 1.12;
        var tx = 0.09 + Math.cos(ang) * 0.142;
        var tz = Math.sin(ang) * 0.136;
        var isCanine = (i === 1 || i === count - 2);
        var len = isCanine ? 0.095 : (0.056 + ((i + 1) % 2) * 0.024);
        var rad = isCanine ? 0.016 : 0.011;
        tb.addTaperedCylinder(tx, -0.025, tz, tx + 0.012, -0.025 + len, tz * 0.95, rad, 0.002, 6, 0.85, 1.0, true, true);
      }
      parts.lowerTeeth = tb.toMeshData();
    })();

    // 9. SPINDLY ELONGATED ARMS & RAZOR-CLAWED PAWS (hinged at top origin (0,0,0), hanging down -Y!)
    function buildUpperArm() {
      var b = new MeshBuilder();
      b.addEllipsoid(0, 0, 0, 0.088, 0.088, 0.085, 10, 8, 0.72, 0.96);
      b.addTaperedCylinder(0, 0, 0, 0.02, -0.46, 0, 0.072, 0.048, 10, 0.78, 0.9, true, true);
      return b.toMeshData();
    }
    function buildLowerArm() {
      var b = new MeshBuilder();
      b.addEllipsoid(0, 0, 0, 0.056, 0.056, 0.056, 8, 6, 0.75, 0.94);
      b.addTaperedCylinder(0, 0, 0, 0.05, -0.48, 0, 0.052, 0.036, 10, 0.8, 0.95, true, true);
      return b.toMeshData();
    }
    function buildPaw(side) {
      var b = new MeshBuilder();
      // Gnarled elongated palm
      b.addEllipsoid(0.05, -0.06, 0, 0.075, 0.095, 0.085, 10, 8, 0.75, 0.96);
      // 4 bony splayed finger roots
      for (var f = 0; f < 4; f++) {
        var fz = (f - 1.5) * 0.042;
        var fx = 0.07 + (1 - Math.abs(f - 1.5) * 0.25) * 0.03;
        b.addTaperedCylinder(0.04, -0.10, fz * 0.7, fx, -0.20, fz * 1.15, 0.022, 0.015, 6, 0.78, 0.96, true, true);
      }
      // Opposable thumb spur
      b.addTaperedCylinder(0.03, -0.07, -side * 0.05, 0.08, -0.14, -side * 0.11, 0.022, 0.014, 6, 0.78, 0.96, true, true);
      return b.toMeshData();
    }
    function buildClaws(side) {
      var b = new MeshBuilder();
      // 4 long curved wicked bone/iron talons extending from fingers!
      for (var f = 0; f < 4; f++) {
        var fz = (f - 1.5) * 0.042;
        var fx = 0.07 + (1 - Math.abs(f - 1.5) * 0.25) * 0.03;
        var mz = fz * 1.15;
        // Curved 2-segment talon hooking forward & inward
        b.addTaperedCylinder(fx, -0.19, mz, fx + 0.055, -0.27, mz * 1.25, 0.014, 0.008, 6, 0.85, 1.0, true, false);
        b.addTaperedCylinder(fx + 0.055, -0.27, mz * 1.25, fx + 0.125, -0.31, mz * 1.1, 0.008, 0.0015, 6, 0.9, 1.0, false, true);
      }
      // Thumb claw
      b.addTaperedCylinder(0.08, -0.14, -side * 0.11, 0.14, -0.21, -side * 0.13, 0.013, 0.002, 6, 0.85, 1.0, true, true);
      return b.toMeshData();
    }
    parts.armUL = buildUpperArm();
    parts.armUR = buildUpperArm();
    parts.armLL = buildLowerArm();
    parts.armLR = buildLowerArm();
    parts.pawL = buildPaw(-1);
    parts.pawR = buildPaw(1);
    parts.clawsL = buildClaws(-1);
    parts.clawsR = buildClaws(1);

    // 10. DIGITIGRADE HIND LEGS (hinged at hip / knee)
    function buildUpperLeg() {
      var b = new MeshBuilder();
      b.addEllipsoid(0, -0.02, 0, 0.125, 0.13, 0.11, 10, 8, 0.65, 0.92);
      b.addTaperedCylinder(0, 0, 0, 0.09, -0.44, 0, 0.115, 0.068, 10, 0.68, 0.88, true, true);
      return b.toMeshData();
    }
    function buildLowerLeg() {
      var b = new MeshBuilder();
      // Angled shin down to ankle + wide feline foot planted flat!
      b.addTaperedCylinder(0, 0, 0, -0.08, -0.42, 0, 0.068, 0.048, 10, 0.72, 0.85, true, true);
      b.addEllipsoid(0.02, -0.44, 0, 0.145, 0.055, 0.095, 10, 8, 0.45, 0.78);
      return b.toMeshData();
    }
    parts.legUL = buildUpperLeg();
    parts.legUR = buildUpperLeg();
    parts.legLL = buildLowerLeg();
    parts.legLR = buildLowerLeg();

    // 11. SINUOUS 3-SEGMENT STRIPED TAIL (hinged at base (0,0,0), extending -X!)
    function buildTailSeg(len, r0, r1) {
      var b = new MeshBuilder();
      b.addTaperedCylinder(0, 0, 0, -len, 0.03, 0, r0, r1, 9, 0.7, 0.94, true, true);
      return b.toMeshData();
    }
    parts.tail0 = buildTailSeg(0.36, 0.062, 0.054);
    parts.tail1 = buildTailSeg(0.38, 0.054, 0.042);
    parts.tail2 = buildTailSeg(0.36, 0.042, 0.018);

    return parts;
  }

  function buildIngredientPastaMesh() {
    // Stacked golden ridged lasagna sheets in a rustic sleeve (bottom at local y=0)
    var pool = new MatPool();
    var pasta = pool.get('ing_pasta');
    var wood = pool.get('furniture_wood');
    var pan = pool.get('appliance_metal');
    // Shallow rustic sleeve/tray base
    wood.addBox(0, 0, 0, 0.34, 0.018, 0.22, 0, 1.4, 0.55, 0.85, true);
    // 4 slightly fanned golden pasta sheets
    pasta.addBox(-0.008, 0.018, 0.002, 0.30, 0.014, 0.175, 0, 1.5, 0.72, 0.98, false);
    pasta.addBox(0.012, 0.032, -0.005, 0.30, 0.014, 0.175, 0, 1.5, 0.78, 0.98, false);
    pasta.addBox(-0.004, 0.046, 0.006, 0.30, 0.014, 0.175, 0, 1.5, 0.84, 1.0, false);
    pasta.addBox(0.008, 0.060, -0.002, 0.295, 0.015, 0.172, 0, 1.5, 0.90, 1.0, false);
    // Thin foil wrapper band around middle
    pan.addBox(0, 0.016, 0, 0.055, 0.064, 0.192, 0, 1.2, 0.75, 0.98, false);
    return pool.finalize();
  }

  function buildIngredientTomatoMesh() {
    // 3 plump glossy crimson tomatoes with stems in a shallow porcelain bowl (bottom at local y=0)
    var pool = new MatPool();
    var tom = pool.get('ing_tomato');
    var por = pool.get('porcelain');
    var dark = pool.get('dark_iron');
    // Shallow porcelain bowl
    por.addTaperedCylinder(0, 0, 0, 0, 0.048, 0, 0.11, 0.165, 14, 0.55, 0.92, true, true);
    // 3 glossy tomatoes nestled in the bowl
    tom.addEllipsoid(-0.055, 0.095, -0.032, 0.070, 0.060, 0.068, 12, 9, 0.78, 1.0);
    tom.addEllipsoid( 0.060, 0.094, -0.025, 0.068, 0.058, 0.068, 12, 9, 0.78, 1.0);
    tom.addEllipsoid( 0.002, 0.100,  0.058, 0.072, 0.062, 0.070, 12, 9, 0.80, 1.0);
    // Small dark stems on top of each tomato
    dark.addTaperedCylinder(-0.055, 0.148, -0.032, -0.062, 0.178, -0.032, 0.009, 0.005, 6, 0.7, 0.95, false, true);
    dark.addTaperedCylinder( 0.060, 0.145, -0.025,  0.064, 0.176, -0.022, 0.009, 0.005, 6, 0.7, 0.95, false, true);
    dark.addTaperedCylinder( 0.002, 0.155,  0.058,  0.000, 0.186,  0.062, 0.009, 0.005, 6, 0.7, 0.95, false, true);
    return pool.finalize();
  }

  function buildIngredientCheeseMesh() {
    // Creamy mozzarella/ricotta block + side wedge on a small wooden cutting board (bottom at local y=0)
    var pool = new MatPool();
    var ch = pool.get('ing_cheese');
    var wood = pool.get('furniture_wood');
    // Wooden cutting board
    wood.addBox(0, 0, 0, 0.32, 0.022, 0.24, 0, 1.4, 0.55, 0.88, true);
    wood.addBox(0.18, 0.003, 0, 0.08, 0.016, 0.07, 0, 1.0, 0.6, 0.88, false);
    // Main ricotta/mozzarella cheese block + smaller cut slice
    ch.addBox(-0.045, 0.022, -0.01, 0.16, 0.095, 0.15, 0, 1.6, 0.76, 1.0, true);
    ch.addEllipsoid(0.085, 0.058, 0.032, 0.062, 0.038, 0.052, 10, 7, 0.80, 1.0);
    return pool.finalize();
  }

  function buildIngredientMeatMesh() {
    // Aluminum butcher tray holding spiced beef slab bound with dark twine (bottom at local y=0)
    var pool = new MatPool();
    var meat = pool.get('ing_meat');
    var pan = pool.get('appliance_metal');
    // Shallow foil/butcher tray
    pan.addBox(0, 0, 0, 0.33, 0.020, 0.24, 0, 1.5, 0.55, 0.88, true);
    pan.addBox(0, 0.020, -0.112, 0.33, 0.022, 0.016, 0, 1.5, 0.7, 0.96, false);
    pan.addBox(0, 0.020,  0.112, 0.33, 0.022, 0.016, 0, 1.5, 0.7, 0.96, false);
    // Spiced beef loaf / mound
    meat.addBox(0, 0.020, 0, 0.27, 0.078, 0.175, 0, 1.8, 0.72, 0.98, true);
    meat.addEllipsoid(0, 0.096, 0, 0.130, 0.036, 0.084, 12, 7, 0.86, 1.0);
    return pool.finalize();
  }

  function buildOvenWindowGlowMesh() {
    // Thin glowing quad positioned in XY plane facing +Z (oven baking window glow)
    var b = new MeshBuilder();
    var hw = 0.285, hh = 0.19;
    b.addQuad([-hw, -hh, 0], [hw, -hh, 0], [hw, hh, 0], [-hw, hh, 0],
      0, 0, 1, 0, 0, 1, 1, 1.0, 1.0, 1.0, 1.0);
    return b.toMeshData();
  }

  function buildDynamicMeshes() {
    return {
      doorPanel: buildDoorPanelMesh(),
      lasagna: buildLasagnaMesh(),
      ing_pasta: buildIngredientPastaMesh(),
      ing_tomato: buildIngredientTomatoMesh(),
      ing_cheese: buildIngredientCheeseMesh(),
      ing_meat: buildIngredientMeatMesh(),
      ovenWindowGlow: buildOvenWindowGlowMesh(),
      battery: buildBatteryMesh(),
      odie: buildOdieMesh(),
      exitSeal: buildExitSealMesh(),
      exitChains: buildExitChainsMesh(),
      lightBulb: buildLightBulbMesh(),
      portraitCorrupted: buildPortraitCorruptedMesh(),
      garfieldParts: buildGarfieldParts()
    };
  }

  // =========================================================================
  // PART 3 — computeGarfieldTransforms(gState, time)
  // =========================================================================
  function computeGarfieldTransforms(gState, time) {
    var st = gState || {};
    var t = time || 0;
    var jumpscareT = st.jumpscareT || 0;
    var state = st.state || 'STALK';
    var speed = st.speed || 0;
    var alert = clamp(st.alert || 0, 0, 1);
    var threat = clamp(st.threat || 0, 0, 1);
    var jawOpen = clamp(st.jawOpen || 0, 0, 1);
    var eyeFlare = clamp(st.eyeFlare || 0, 0, 1);
    var isHunt = (state === 'HUNT' || state === 'ENRAGED');
    var isEnraged = (state === 'ENRAGED');
    var isDormant = (state === 'DORMANT');

    var draws = [];
    function pushPart(partName, mat, matrix, emissiveBoost, tint) {
      draws.push({
        partName: partName,
        mat: mat,
        matrix: Mat4.clone(matrix),
        emissiveBoost: emissiveBoost || 0,
        tint: tint || null
      });
    }

    // -----------------------------------------------------------------------
    // JUMPSCARE MODE: Lunge Nightmare Garfield straight into the camera lens!
    // -----------------------------------------------------------------------
    if (jumpscareT > 0 && st.cam) {
      var cam = st.cam;
      var cyaw = cam.yaw || 0;
      var cpitch = cam.pitch || 0;
      var cFx = Math.cos(cpitch) * Math.cos(cyaw);
      var cFy = Math.sin(cpitch);
      var cFz = Math.cos(cpitch) * Math.sin(cyaw);

      var cRx = -Math.sin(cyaw);
      var cRy = 0;
      var cRz = Math.cos(cyaw);

      // Camera true up = cross(right, fwd)
      var cUx = cRy * cFz - cRz * cFy;
      var cUy = cRz * cFx - cRx * cFz;
      var cUz = cRx * cFy - cRy * cFx;

      // Explosive initial lunge (0.98m -> 0.64m) framing eyes, nose, BOTH rows of fangs, dark maw & slashing claws!
      var lunge = 1.0 - Math.pow(1.0 - clamp(jumpscareT * 3.4, 0, 1), 3.0);
      var dist = lerp(0.98, 0.64, lunge) + Math.sin(t * 54.0) * 0.022;
      var jitR = Math.sin(t * 71.0) * 0.020 * (1.0 - jumpscareT * 0.2);
      var jitU = Math.cos(t * 62.0) * 0.016;

      // Head center lifted (+0.085m) so eyes + jowls + upper & lower needle teeth all fill viewport!
      var hx = cam.x + cFx * dist + cRx * jitR + cUx * (0.085 + jitU);
      var hy = cam.y + cFy * dist + cRy * jitR + cUy * (0.085 + jitU);
      var hz = cam.z + cFz * dist + cRz * jitR + cUz * (0.085 + jitU);

      // Garfield faces STRAIGHT back into the camera:
      // local +X = -cF, local +Y = +cU, local +Z = -cR (right-handed det +1!)
      var headRoot = Mat4.create();
      Mat4.fromBasis(headRoot,
        -cFx, -cFy, -cFz,
         cUx,  cUy,  cUz,
        -cRx, -cRy, -cRz,
         hx,   hy,   hz
      );
      // Violent twitching head snap
      Mat4.rotateX(headRoot, headRoot, Math.sin(t * 46.0) * 0.13);
      Mat4.rotateYaw(headRoot, headRoot, Math.cos(t * 39.0) * 0.09);

      var m = Mat4.create();
      var furTint = [0.76, 0.60, 0.50];

      // Looming hunched torso & neck pushed back (-0.38) so dark mouth cavity dominates behind fangs!
      Mat4.translate(m, headRoot, -0.38, -0.86, 0);
      Mat4.rotateZ(m, m, -0.30);
      pushPart('torso', 'garfield_fur', m, 0.04, furTint);

      Mat4.translate(m, headRoot, -0.22, -0.28, 0);
      pushPart('neck', 'garfield_fur', m, 0.03, furTint);

      // Head, cavernous dark sockets + dark throat cavity & ears
      pushPart('head', 'garfield_face', headRoot, 0.08, furTint);
      pushPart('eyeSockets', 'dark_iron', headRoot, 0.0, [0.07, 0.02, 0.02]);

      Mat4.translate(m, headRoot, -0.03, 0.21, -0.14);
      Mat4.rotateX(m, m, -0.28 + Math.sin(t * 40) * 0.08);
      pushPart('earL', 'garfield_fur', m, 0.04, furTint);

      Mat4.translate(m, headRoot, -0.03, 0.21, 0.14);
      Mat4.rotateX(m, m, 0.28 - Math.sin(t * 40) * 0.08);
      pushPart('earR', 'garfield_fur', m, 0.04, furTint);

      // Blazing incandescent crimson-orange predator eyes!
      var eyeGlow = 4.2 + Math.sin(t * 52.0) * 0.8;
      Mat4.translate(m, headRoot, 0.185, 0.072, -0.085);
      pushPart('eyeL', 'emissive_eye', m, eyeGlow);
      Mat4.translate(m, headRoot, 0.185, 0.072, 0.085);
      pushPart('eyeR', 'emissive_eye', m, eyeGlow);

      // Eyelids peeled wide back in manic frenzy!
      Mat4.translate(m, headRoot, 0.185, 0.072, -0.085);
      Mat4.rotateZ(m, m, 0.65);
      pushPart('eyelidL', 'garfield_fur', m, 0.04, furTint);
      Mat4.translate(m, headRoot, 0.185, 0.072, 0.085);
      Mat4.rotateZ(m, m, 0.65);
      pushPart('eyelidR', 'garfield_fur', m, 0.04, furTint);

      // Upper fangs & snapping lower jaw (0.50..0.60 rad so BOTH upper & lower teeth clearly frame the dark maw!)
      pushPart('upperTeeth', 'teeth_bone', headRoot, 0.55);

      var jsJaw = 0.54 + Math.sin(t * 36.0) * 0.08;
      var jawM = Mat4.create();
      Mat4.translate(jawM, headRoot, 0.025, -0.095, 0);
      Mat4.rotateZ(jawM, jawM, -jsJaw);
      pushPart('jaw', 'garfield_fur', jawM, 0.05, furTint);
      pushPart('lowerTeeth', 'teeth_bone', jawM, 0.55);

      // Connected forearms + open slashing clawed paws lunging UP & INWARD from lower-left & lower-right!
      for (var side = -1; side <= 1; side += 2) {
        var reachX = 0.08 + lunge * 0.11 + Math.sin(t * 42 + side) * 0.02;
        var wristY = -0.30 + lunge * 0.07;
        var wristZ = side * (0.43 - lunge * 0.05);

        // Forearm connecting lower body outward/upward to wrist
        var armM = Mat4.create();
        Mat4.translate(armM, headRoot, reachX - 0.10, wristY - 0.02, wristZ + side * 0.05);
        Mat4.rotateX(armM, armM, side * 0.52);
        Mat4.rotateZ(armM, armM, -0.45);
        pushPart(side < 0 ? 'armLL' : 'armLR', 'garfield_fur', armM, 0.04, furTint);

        // Splayed palm & 4 long curved bone talons slashing UP, INWARD & FORWARD toward camera!
        var pawM = Mat4.create();
        Mat4.translate(pawM, headRoot, reachX, wristY, wristZ);
        Mat4.rotateX(pawM, pawM, side * 2.38);
        Mat4.rotateYaw(pawM, pawM, side * -0.42);
        Mat4.rotateZ(pawM, pawM, -0.18 + Math.sin(t * 48 + side) * 0.08);
        pushPart(side < 0 ? 'pawL' : 'pawR', 'garfield_fur', pawM, 0.05, furTint);
        pushPart(side < 0 ? 'clawsL' : 'clawsR', 'teeth_bone', pawM, 0.58);
      }
      return draws;
    }

    // -----------------------------------------------------------------------
    // NORMAL STALKING / HUNTING / ENRAGED ARTICULATED ANIMATION
    // -----------------------------------------------------------------------
    var moveFactor = clamp(speed / 3.4, 0, 1.3);
    var cadence = isHunt ? 9.5 : 5.4;
    var phase = t * cadence * (0.35 + moveFactor * 0.75);
    var stride = Math.sin(phase);
    var strideCos = Math.cos(phase);
    var breathe = Math.sin(t * (isHunt ? 5.2 : 2.1));

    // Creepy sudden irregular head-twitch spasms (iconic psychological horror!)
    var twitchWave = Math.pow(Math.max(0, Math.sin(t * 2.13) * Math.sin(t * 5.71 + 1.1)), 6.0);
    var twitchDir = Math.sin(t * 17.3);
    var twitchRoll = twitchWave * twitchDir * (isHunt ? 0.55 : 0.36);
    var twitchYaw  = twitchWave * Math.cos(t * 13.7) * 0.28;

    // Height & hunch posture: crouches low while dormant/stalking, rears looming when enraged!
    var hunch = isDormant ? 0.42 : (isEnraged ? 0.18 : (isHunt ? 0.32 : 0.28));
    var hipY = (isDormant ? 0.72 : (isEnraged ? 0.94 : 0.86)) + Math.abs(stride) * 0.045 * moveFactor + breathe * 0.015;
    var rootYaw = st.yaw || 0;

    // Root world transform at hip center
    var root = Mat4.create();
    Mat4.translate(root, root, st.x || 0, (st.y || 0) + hipY, st.z || 0);
    Mat4.rotateYaw(root, root, rootYaw);
    // Subtle predator sway side-to-side while walking
    Mat4.rotateX(root, root, strideCos * 0.045 * moveFactor);

    var furTint = isEnraged ? [0.76, 0.56, 0.46] : [0.78, 0.64, 0.54];

    // Torso (tilts forward around Z by -hunch: +X forward leans down toward floor)
    var torsoM = Mat4.create();
    Mat4.rotateZ(torsoM, root, -hunch - breathe * 0.025);
    pushPart('torso', 'garfield_fur', torsoM, 0, furTint);

    // Neck mounted at top-front of hunched torso
    var neckM = Mat4.create();
    Mat4.translate(neckM, torsoM, 0.12, 0.67, 0);
    Mat4.rotateZ(neckM, neckM, hunch * 0.65);
    pushPart('neck', 'garfield_fur', neckM, 0, furTint);

    // Head: counters torso hunch to stare straight ahead + tracks player slightly when alert!
    var lookYaw = 0, lookPitch = 0;
    if (st.cam && alert > 0.2) {
      var dx = st.cam.x - (st.x || 0);
      var dz = st.cam.z - (st.z || 0);
      var dy = st.cam.y - ((st.y || 0) + hipY + 0.88);
      var distXZ = Math.sqrt(dx * dx + dz * dz) || 1;
      var toPlayerYaw = Math.atan2(dz, dx) - rootYaw;
      while (toPlayerYaw > Math.PI) toPlayerYaw -= Math.PI * 2;
      while (toPlayerYaw < -Math.PI) toPlayerYaw += Math.PI * 2;
      lookYaw = clamp(toPlayerYaw, -0.75, 0.75) * clamp(alert, 0, 1);
      lookPitch = clamp(Math.atan2(dy, distXZ), -0.35, 0.35) * clamp(alert, 0, 1);
    }

    var headM = Mat4.create();
    Mat4.translate(headM, neckM, 0.12, 0.24, 0);
    Mat4.rotateYaw(headM, headM, lookYaw + twitchYaw);
    Mat4.rotateZ(headM, headM, hunch * 0.35 + lookPitch);
    Mat4.rotateX(headM, headM, twitchRoll + Math.sin(t * 1.4) * 0.04);
    pushPart('head', 'garfield_face', headM, 0, furTint);
    pushPart('eyeSockets', 'dark_iron', headM, 0, [0.12, 0.07, 0.07]);

    // Ears twitching slightly
    var earTwitch = Math.pow(Math.max(0, Math.sin(t * 3.7 + 0.4)), 10.0) * 0.25;
    var tmp = Mat4.create();
    Mat4.translate(tmp, headM, -0.03, 0.21, -0.14);
    Mat4.rotateX(tmp, tmp, -0.22 - earTwitch);
    pushPart('earL', 'garfield_fur', tmp, 0, furTint);

    Mat4.translate(tmp, headM, -0.03, 0.21, 0.14);
    Mat4.rotateX(tmp, tmp, 0.22 + earTwitch * 0.5);
    pushPart('earR', 'garfield_fur', tmp, 0, furTint);

    // Burning emissive eyes (always glow eerily in the dark, flare blinding crimson-amber in HUNT/ENRAGED!)
    var eBoost = 1.65 + eyeFlare * 2.5 + threat * 0.9 + (isEnraged ? 0.65 * Math.sin(t * 16) : 0);
    Mat4.translate(tmp, headM, 0.185, 0.072, -0.085);
    pushPart('eyeL', 'emissive_eye', tmp, eBoost);
    Mat4.translate(tmp, headM, 0.185, 0.072, 0.085);
    pushPart('eyeR', 'emissive_eye', tmp, eBoost);

    // Drooping heavy Garfield eyelids retracting upward as eyeFlare rises
    var lidAngle = lerp(-0.14, 0.54, eyeFlare);
    Mat4.translate(tmp, headM, 0.185, 0.072, -0.085);
    Mat4.rotateZ(tmp, tmp, lidAngle);
    pushPart('eyelidL', 'garfield_fur', tmp, 0, furTint);
    Mat4.translate(tmp, headM, 0.185, 0.072, 0.085);
    Mat4.rotateZ(tmp, tmp, lidAngle);
    pushPart('eyelidR', 'garfield_fur', tmp, 0, furTint);

    // Upper teeth & hinged lower jaw with trembling snarl
    pushPart('upperTeeth', 'teeth_bone', headM, 0.12);

    var jawAng = 0.08 + jawOpen * 0.65 + (isEnraged ? 0.16 + Math.sin(t * 18.0) * 0.08 : 0.04 * Math.max(0, breathe));
    var jawM = Mat4.create();
    Mat4.translate(jawM, headM, 0.02, -0.105, 0);
    Mat4.rotateZ(jawM, jawM, -jawAng);
    pushPart('jaw', 'garfield_fur', jawM, 0, furTint);
    pushPart('lowerTeeth', 'teeth_bone', jawM, 0.12);

    // Elongated clawed forelimbs (elbows flare OUTWARD — note rotateX(+rad) swings -Y arm toward -Z!)
    for (var side = -1; side <= 1; side += 2) {
      var swing = stride * side * 0.42 * moveFactor;
      var reachFwd = isHunt ? (0.86 + Math.sin(t * 7.5 + side) * 0.16) : (0.34 + swing);
      var splayOut = -side * (isHunt ? 0.36 : 0.24);

      var shM = Mat4.create();
      Mat4.translate(shM, torsoM, 0.06, 0.60, side * 0.33);
      Mat4.rotateZ(shM, shM, reachFwd);
      Mat4.rotateX(shM, shM, splayOut);
      pushPart(side < 0 ? 'armUL' : 'armUR', 'garfield_fur', shM, 0, furTint);

      var elM = Mat4.create();
      Mat4.translate(elM, shM, 0.02, -0.45, 0);
      var elbowBend = isHunt ? (0.82 + Math.cos(t * 8.0 + side) * 0.18) : (0.62 + Math.max(0, swing) * 0.28);
      Mat4.rotateZ(elM, elM, elbowBend);
      Mat4.rotateX(elM, elM, side * 0.16);
      pushPart(side < 0 ? 'armLL' : 'armLR', 'garfield_fur', elM, 0, furTint);

      var pawM = Mat4.create();
      Mat4.translate(pawM, elM, 0.05, -0.46, 0);
      Mat4.rotateZ(pawM, pawM, isHunt ? 0.38 : 0.22);
      Mat4.rotateYaw(pawM, pawM, side * -0.26);
      pushPart(side < 0 ? 'pawL' : 'pawR', 'garfield_fur', pawM, 0, furTint);
      pushPart(side < 0 ? 'clawsL' : 'clawsR', 'teeth_bone', pawM, isEnraged ? 0.32 : 0.14);
    }

    // Digitigrade stalking hind legs
    for (var lside = -1; lside <= 1; lside += 2) {
      var legSwing = -stride * lside * 0.48 * moveFactor;
      var kneeBend = -0.35 - Math.max(0, -stride * lside) * 0.42 * moveFactor;

      var hipM = Mat4.create();
      Mat4.translate(hipM, root, -0.02, -0.02, lside * 0.19);
      Mat4.rotateZ(hipM, hipM, 0.18 + legSwing);
      pushPart(lside < 0 ? 'legUL' : 'legUR', 'garfield_fur', hipM, 0, furTint);

      var shinM = Mat4.create();
      Mat4.translate(shinM, hipM, 0.09, -0.43, 0);
      Mat4.rotateZ(shinM, shinM, kneeBend);
      pushPart(lside < 0 ? 'legLL' : 'legLR', 'garfield_fur', shinM, 0, furTint);
    }

    // Sinuous 3-segment whipping striped tail
    var tailFreq = isHunt ? 6.5 : 2.3;
    var tailAmp = isHunt ? 0.42 : 0.26;
    var t0 = Mat4.create();
    Mat4.translate(t0, torsoM, -0.20, 0.05, 0);
    Mat4.rotateYaw(t0, t0, Math.sin(t * tailFreq) * tailAmp);
    Mat4.rotateZ(t0, t0, 0.22 + Math.cos(t * tailFreq * 0.7) * 0.12);
    pushPart('tail0', 'garfield_fur', t0, 0, furTint);

    var t1 = Mat4.create();
    Mat4.translate(t1, t0, -0.35, 0.03, 0);
    Mat4.rotateYaw(t1, t1, Math.sin(t * tailFreq - 0.9) * tailAmp * 1.15);
    Mat4.rotateZ(t1, t1, 0.18);
    pushPart('tail1', 'garfield_fur', t1, 0, furTint);

    var t2 = Mat4.create();
    Mat4.translate(t2, t1, -0.37, 0.03, 0);
    Mat4.rotateYaw(t2, t2, Math.sin(t * tailFreq - 1.8) * tailAmp * 1.3);
    Mat4.rotateZ(t2, t2, 0.24);
    pushPart('tail2', 'garfield_fur', t2, 0, furTint);

    return draws;
  }

  return {
    Mat4: Mat4,
    MeshBuilder: MeshBuilder,
    buildStaticWorld: buildStaticWorld,
    buildDynamicMeshes: buildDynamicMeshes,
    computeGarfieldTransforms: computeGarfieldTransforms
  };
})();
