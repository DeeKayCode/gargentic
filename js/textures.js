// GARGENTIC - Procedural PBR Horror Texture Generator (offscreen canvases).
// Every material provides { albedo, normal, roughness, emissive? } with
// tangent-space RGB normal maps derived via Sobel gradient from heightmaps.
// Deterministic seeded noise / tileable fBM. Works on http:// and file://.
window.GARG = window.GARG || {};
GARG.Textures = (function () {
  'use strict';

  var mats = {};
  var ready = false;

  // --- Deterministic PRNG (Mulberry32) ---
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hash2(ix, iy, seed) {
    var h = (ix * 374761393 + iy * 668265263 + seed * 1442695041) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  function smooth(t) {
    return t * t * (3 - 2 * t);
  }

  function clamp01(v) {
    return v < 0 ? 0 : (v > 1 ? 1 : v);
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function clamp255(v) {
    return v < 0 ? 0 : (v > 255 ? 255 : v | 0);
  }

  // Tileable value noise with integer period
  function tileNoise(x, y, px, py, seed) {
    var xi = Math.floor(x);
    var yi = Math.floor(y);
    var xf = smooth(x - xi);
    var yf = smooth(y - yi);
    var x0 = ((xi % px) + px) % px;
    var x1 = (x0 + 1) % px;
    var y0 = ((yi % py) + py) % py;
    var y1 = (y0 + 1) % py;
    var v00 = hash2(x0, y0, seed);
    var v10 = hash2(x1, y0, seed);
    var v01 = hash2(x0, y1, seed);
    var v11 = hash2(x1, y1, seed);
    return lerp(lerp(v00, v10, xf), lerp(v01, v11, xf), yf);
  }

  // Tileable fBM (normalized ~0..1)
  function fbm(u, v, baseFreq, octaves, seed) {
    var sum = 0;
    var amp = 0.5;
    var norm = 0;
    var freq = baseFreq;
    for (var o = 0; o < octaves; o++) {
      sum += tileNoise(u * freq, v * freq, freq, freq, seed + o * 17) * amp;
      norm += amp;
      amp *= 0.5;
      freq *= 2;
    }
    return sum / norm;
  }

  function makeCanvas(w, h) {
    var c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  // Build tangent-space normal map from Float32Array heightmap via Sobel operator
  function heightToNormalCanvas(height, w, h, strength) {
    var c = makeCanvas(w, h);
    var ctx = c.getContext('2d');
    var img = ctx.createImageData(w, h);
    var data = img.data;
    var idx = 0;
    for (var y = 0; y < h; y++) {
      var ym = (y - 1 + h) % h;
      var yp = (y + 1) % h;
      for (var x = 0; x < w; x++) {
        var xm = (x - 1 + w) % w;
        var xp = (x + 1) % w;
        var tl = height[ym * w + xm];
        var t  = height[ym * w + x];
        var tr = height[ym * w + xp];
        var l  = height[y  * w + xm];
        var r  = height[y  * w + xp];
        var bl = height[yp * w + xm];
        var b  = height[yp * w + x];
        var br = height[yp * w + xp];
        var gx = (tr + 2 * r + br) - (tl + 2 * l + bl);
        var gy = (bl + 2 * b + br) - (tl + 2 * t + tr);
        var nx = -gx * strength;
        var ny =  gy * strength; // OpenGL +Y up convention
        var nz = 1.0;
        var inv = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);
        data[idx++] = clamp255((nx * inv * 0.5 + 0.5) * 255);
        data[idx++] = clamp255((ny * inv * 0.5 + 0.5) * 255);
        data[idx++] = clamp255((nz * inv * 0.5 + 0.5) * 255);
        data[idx++] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }

  function makeMatFromBuffers(w, h, albedoData, height, roughData, normalStrength, emissiveData) {
    var ac = makeCanvas(w, h);
    var actx = ac.getContext('2d');
    var aimg = actx.createImageData(w, h);
    aimg.data.set(albedoData);
    actx.putImageData(aimg, 0, 0);

    var rc = makeCanvas(w, h);
    var rctx = rc.getContext('2d');
    var rimg = rctx.createImageData(w, h);
    rimg.data.set(roughData);
    rctx.putImageData(rimg, 0, 0);

    var nc = heightToNormalCanvas(height, w, h, normalStrength);

    var mat = { albedo: ac, normal: nc, roughness: rc };
    if (emissiveData) {
      var ec = makeCanvas(w, h);
      var ectx = ec.getContext('2d');
      var eimg = ectx.createImageData(w, h);
      eimg.data.set(emissiveData);
      ectx.putImageData(eimg, 0, 0);
      mat.emissive = ec;
    }
    return mat;
  }

  // Helper to stamp diagonal claw marks onto height & albedo buffers
  function drawClawMarks(w, h, albedo, height, rough, cx, cy, angle, len, count, depth, seed) {
    var rng = mulberry32(seed);
    var cos = Math.cos(angle), sin = Math.sin(angle);
    var px = -sin, py = cos;
    for (var s = 0; s < count; s++) {
      var off = (s - (count - 1) * 0.5) * (w * 0.028);
      var slen = len * (0.78 + rng() * 0.42);
      var steps = Math.max(20, Math.floor(slen * 1.4));
      for (var i = 0; i <= steps; i++) {
        var t = i / steps;
        var taper = Math.sin(t * Math.PI);
        var wobble = Math.sin(t * 14 + s * 2.1) * 1.5;
        var x = Math.round(cx + px * off + cos * (t - 0.5) * slen + px * wobble);
        var y = Math.round(cy + py * off + sin * (t - 0.5) * slen + py * wobble);
        var thick = Math.max(1, Math.round(taper * (w / 140)));
        for (var dy = -thick; dy <= thick; dy++) {
          for (var dx = -thick; dx <= thick; dx++) {
            var xx = x + dx, yy = y + dy;
            if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
            var fall = 1 - Math.sqrt(dx * dx + dy * dy) / (thick + 1);
            if (fall <= 0) continue;
            var m = fall * taper * depth;
            var k = yy * w + xx;
            var p4 = k * 4;
            height[k] -= m * 0.75;
            albedo[p4]     = clamp255(lerp(albedo[p4],     32, m));
            albedo[p4 + 1] = clamp255(lerp(albedo[p4 + 1], 16, m));
            albedo[p4 + 2] = clamp255(lerp(albedo[p4 + 2], 14, m));
            rough[p4] = rough[p4 + 1] = rough[p4 + 2] = clamp255(lerp(rough[p4], 235, m * 0.7));
          }
        }
      }
    }
  }

  // Generate height-based procedural texture concisely
  function buildPBR(w, h, normalStrength, hasEmissive, fn) {
    var len = w * h;
    var albedo = new Uint8ClampedArray(len * 4);
    var rough = new Uint8ClampedArray(len * 4);
    var height = new Float32Array(len);
    var emissive = hasEmissive ? new Uint8ClampedArray(len * 4) : null;
    for (var y = 0; y < h; y++) {
      var v = y / h;
      for (var x = 0; x < w; x++) {
        var u = x / w;
        var k = y * w + x;
        var p4 = k * 4;
        var o = fn(u, v, x, y);
        albedo[p4]     = clamp255(o.r);
        albedo[p4 + 1] = clamp255(o.g);
        albedo[p4 + 2] = clamp255(o.b);
        albedo[p4 + 3] = 255;
        height[k] = o.h;
        var rv = clamp255((o.rough !== undefined ? o.rough : 0.75) * 255);
        rough[p4] = rough[p4 + 1] = rough[p4 + 2] = rv;
        rough[p4 + 3] = 255;
        if (emissive && o.er !== undefined) {
          emissive[p4]     = clamp255(o.er);
          emissive[p4 + 1] = clamp255(o.eg);
          emissive[p4 + 2] = clamp255(o.eb);
          emissive[p4 + 3] = 255;
        } else if (emissive) {
          emissive[p4 + 3] = 255;
        }
      }
    }
    return { w: w, h: h, albedo: albedo, height: height, rough: rough, emissive: emissive, normalStrength: normalStrength };
  }

  function finalize(buf) {
    return makeMatFromBuffers(buf.w, buf.h, buf.albedo, buf.height, buf.rough, buf.normalStrength, buf.emissive);
  }

  // --- 1. WALLPAPER (peeling 1980s amber-ochre striped wallpaper, damp rot, claw gouges) ---
  function genWallpaper() {
    var S = 512;
    var buf = buildPBR(S, S, 2.8, false, function (u, v) {
      var n = fbm(u, v, 8, 4, 101);
      var fine = fbm(u, v, 32, 2, 131);
      var stripePhase = (u * 12) % 1;
      var stripe = stripePhase < 0.42 ? 1.0 : (stripePhase < 0.50 ? 0.65 : 0.0);
      var pin = Math.abs(stripePhase - 0.72) < 0.025 ? 1.0 : 0.0;
      // Base amber-ochre and dusty rust stripes
      var r = lerp(112, 146, stripe) + pin * 18;
      var g = lerp(88, 92, stripe) - pin * 6;
      var b = lerp(56, 50, stripe) - pin * 8;
      // Damp peeling mask
      var damp = clamp01((v - 0.56) * 2.2 + (n - 0.5) * 0.9);
      var peel = (n > 0.67 && v > 0.35 && v < 0.88) ? clamp01((n - 0.67) * 9.0) : 0.0;
      var h = 0.55 + stripe * 0.08 + fine * 0.08 - peel * 0.38;
      // Peel exposes dark plaster underneath
      r = lerp(r, 64 + fine * 18, peel);
      g = lerp(g, 56 + fine * 14, peel);
      b = lerp(b, 48 + fine * 12, peel);
      // Damp rot staining from floor
      r *= lerp(1.0, 0.42, damp * 0.82);
      g *= lerp(1.0, 0.38, damp * 0.82);
      b *= lerp(1.0, 0.32, damp * 0.82);
      // Vertical water drips
      var drip = tileNoise(u * 28, v * 3, 28, 3, 199);
      if (drip > 0.78 && v < 0.65) {
        var dm = (drip - 0.78) * 3.0;
        r *= 1 - dm * 0.35; g *= 1 - dm * 0.35; b *= 1 - dm * 0.32;
      }
      var grit = (fine - 0.5) * 22;
      return { r: r + grit, g: g + grit * 0.8, b: b + grit * 0.6, h: h, rough: lerp(0.84, 0.62, damp * 0.5) };
    });
    return finalize(buf);
  }

  // --- 2. WOOD_WALL (dark walnut vertical paneling + wainscoting molding) ---
  function genWoodWall() {
    var S = 512;
    var buf = buildPBR(S, S, 3.2, false, function (u, v) {
      var plankN = 8;
      var pf = u * plankN;
      var pi = Math.floor(pf);
      var px = pf - pi;
      var seam = (px < 0.04 || px > 0.96) ? 1.0 : 0.0;
      var pSeed = hash2(pi, 0, 307);
      var grain = fbm(u * 0.4 + pSeed * 3.0, v * 3.5, 8, 4, 311);
      var ring = Math.sin((px * 22 + grain * 6.0) * Math.PI) * 0.5 + 0.5;
      var base = 0.78 + pSeed * 0.34;
      var r = (66 + ring * 26) * base;
      var g = (41 + ring * 16) * base;
      var b = (26 + ring * 9) * base;
      // Wainscoting horizontal trim molding at v=0.68..0.73 and top rail at v=0.05
      var rail = (v > 0.68 && v < 0.73) ? 1.0 : ((v > 0.03 && v < 0.07) ? 0.75 : 0.0);
      var railShade = rail > 0 ? Math.sin(((v - 0.68) / 0.05) * Math.PI) : 0;
      if (v > 0.73) { r *= 0.80; g *= 0.78; b *= 0.75; }
      var h = 0.5 + ring * 0.09 - seam * 0.42 + rail * (0.28 + railShade * 0.14);
      if (seam > 0) { r *= 0.28; g *= 0.25; b *= 0.22; }
      if (rail > 0) { r = r * 1.15 + railShade * 14; g = g * 1.12 + railShade * 10; b = b * 1.08 + railShade * 6; }
      var grime = clamp01((v - 0.72) * 2.5) * 0.35;
      return {
        r: r * (1 - grime), g: g * (1 - grime), b: b * (1 - grime),
        h: h,
        rough: seam > 0 ? 0.92 : lerp(0.56, 0.76, ring)
      };
    });
    drawClawMarks(S, S, buf.albedo, buf.height, buf.rough, 180, 260, -0.45, 130, 3, 0.45, 319);
    return finalize(buf);
  }

  // --- 3. TILE_WALL (sickly off-white grimy ceramic tiles, dark grout, rust drips, cracks) ---
  function genTileWall() {
    var S = 512;
    var buf = buildPBR(S, S, 3.6, false, function (u, v) {
      var nx = 6, ny = 6;
      var fx = u * nx, fy = v * ny;
      var ix = Math.floor(fx), iy = Math.floor(fy);
      var tx = fx - ix, ty = fy - iy;
      var grout = (tx < 0.045 || tx > 0.955 || ty < 0.045 || ty > 0.955) ? 1.0 : 0.0;
      var edge = Math.min(tx, 1 - tx, ty, 1 - ty);
      var bevel = clamp01((edge - 0.045) / 0.055);
      var tSeed = hash2(ix, iy, 401);
      var n = fbm(u, v, 8, 4, 419);
      var rust = clamp01((fbm(u * 1.8, v * 0.65, 6, 3, 431) - 0.54) * 3.1);
      var stain = clamp01((v - 0.45) * 1.5 + (n - 0.5) * 0.7);
      // Sickly cold sage-cream ceramic
      var r = (144 + tSeed * 18) * (1 - stain * 0.25);
      var g = (150 + tSeed * 16) * (1 - stain * 0.22);
      var b = (138 + tSeed * 14) * (1 - stain * 0.30);
      // Rust streak blend
      r = lerp(r, 98, rust * 0.55);
      g = lerp(g, 52, rust * 0.55);
      b = lerp(b, 30, rust * 0.55);
      // Crack across selected tiles
      var crack = 0;
      if (tSeed > 0.78) {
        var cd = Math.abs((tx - 0.2) * 0.8 + (ty - 0.7) * 0.6 + (n - 0.5) * 0.12);
        if (cd < 0.014) crack = 1.0;
      }
      var h = grout > 0 ? 0.12 : (0.68 + bevel * 0.20 + (n - 0.5) * 0.05 - crack * 0.45);
      if (grout > 0 || crack > 0) {
        r = 38 + n * 18; g = 39 + n * 16; b = 34 + n * 12;
      }
      return { r: r, g: g, b: b, h: h, rough: (grout > 0 || crack > 0) ? 0.94 : lerp(0.24, 0.58, rust + stain * 0.4) };
    });
    return finalize(buf);
  }

  // --- 4. HALL_WALL (bruised dark plaster, damp cracks, claw gouges, faint scratched "MONDAY"/"SORRY JON") ---
  function genHallWall() {
    var S = 512;
    var buf = buildPBR(S, S, 3.0, false, function (u, v) {
      var n = fbm(u, v, 6, 5, 503);
      var m = fbm(u, v, 18, 3, 521);
      var crackField = Math.abs(fbm(u, v, 5, 4, 541) - 0.5);
      var crack = crackField < 0.013 ? clamp01(1 - crackField / 0.013) : 0;
      var damp = clamp01((v - 0.48) * 1.9 + (n - 0.5) * 0.8);
      // Bruised charcoal-umber plaster
      var r = 64 + n * 28 + (m - 0.5) * 18;
      var g = 55 + n * 22 + (m - 0.5) * 14;
      var b = 50 + n * 18 + (m - 0.5) * 12;
      // Subtle bruised violet-rust patches
      var bruise = clamp01((n - 0.55) * 3.0);
      r = lerp(r, 76, bruise * 0.35);
      g = lerp(g, 48, bruise * 0.30);
      b = lerp(b, 50, bruise * 0.30);
      r *= lerp(1.0, 0.48, damp * 0.72);
      g *= lerp(1.0, 0.45, damp * 0.72);
      b *= lerp(1.0, 0.44, damp * 0.72);
      var h = 0.55 + (n - 0.5) * 0.16 + (m - 0.5) * 0.08 - crack * 0.24;
      if (crack > 0) {
        var cm = lerp(1.0, 0.60, crack);
        r *= cm; g *= cm; b *= cm;
      }
      return { r: r, g: g, b: b, h: h, rough: lerp(0.88, 0.68, damp * 0.4) };
    });
    drawClawMarks(S, S, buf.albedo, buf.height, buf.rough, 260, 210, 0.52, 175, 4, 0.44, 577);

    // Subtle scratched eerie wall etching ("SORRY JON" / "MONDAY")
    var etch = makeCanvas(S, S);
    var ectx = etch.getContext('2d');
    ectx.fillStyle = 'rgba(0,0,0,0)';
    ectx.clearRect(0, 0, S, S);
    ectx.save();
    ectx.font = 'bold 26px serif';
    ectx.fillStyle = 'rgba(205, 190, 175, 0.18)';
    ectx.translate(82, 148);
    ectx.rotate(-0.08);
    ectx.fillText('SORRY JON', 0, 0);
    ectx.restore();
    ectx.save();
    ectx.font = 'italic 22px serif';
    ectx.fillStyle = 'rgba(180, 110, 95, 0.16)';
    ectx.translate(302, 344);
    ectx.rotate(0.06);
    ectx.fillText('MONDAY', 0, 0);
    ectx.restore();
    var ed = ectx.getImageData(0, 0, S, S).data;
    for (var i = 0; i < S * S; i++) {
      var a = ed[i * 4 + 3] / 255;
      if (a > 0.02) {
        buf.height[i] -= a * 0.25;
        var p4 = i * 4;
        buf.albedo[p4]     = clamp255(lerp(buf.albedo[p4],     ed[p4],     a * 0.9));
        buf.albedo[p4 + 1] = clamp255(lerp(buf.albedo[p4 + 1], ed[p4 + 1], a * 0.9));
        buf.albedo[p4 + 2] = clamp255(lerp(buf.albedo[p4 + 2], ed[p4 + 2], a * 0.9));
      }
    }
    return finalize(buf);
  }

  // --- 5. CONCRETE_WALL (damp cellar cinderblock with seepage & rust streaks) ---
  function genConcreteWall() {
    var S = 512;
    var buf = buildPBR(S, S, 3.6, false, function (u, v) {
      var rows = 8, cols = 4;
      var fy = v * rows;
      var ry = Math.floor(fy);
      var off = (ry % 2) * 0.5;
      var fx = (u * cols + off);
      var rx = Math.floor(fx);
      var bx = fx - rx, by = fy - ry;
      var mortar = (bx < 0.04 || bx > 0.96 || by < 0.06 || by > 0.94) ? 1.0 : 0.0;
      var bSeed = hash2(rx % cols, ry, 601);
      var n = fbm(u, v, 8, 5, 613);
      var grit = fbm(u, v, 32, 2, 631);
      var leak = clamp01((fbm(u * 2.2, v * 0.6, 5, 3, 643) - 0.52) * 2.8) * (0.3 + v * 0.7);
      var base = 66 + bSeed * 20 + (n - 0.5) * 24 + (grit - 0.5) * 16;
      var r = base * 0.96;
      var g = base * 1.0;
      var b = base * 0.98;
      // Rust/moss seepage
      r = lerp(r, 82, leak * 0.55);
      g = lerp(g, 64, leak * 0.45);
      b = lerp(b, 48, leak * 0.5);
      var h = mortar > 0 ? 0.16 : (0.62 + (grit - 0.5) * 0.24 + (n - 0.5) * 0.14);
      if (mortar > 0) { r *= 0.48; g *= 0.48; b *= 0.46; }
      return { r: r, g: g, b: b, h: h, rough: lerp(0.92, 0.52, leak * 0.65) };
    });
    return finalize(buf);
  }

  // --- 6. FLOOR_WOOD (dark creaking aged floorboards with seams & scuffs) ---
  function genFloorWood() {
    var S = 512;
    var buf = buildPBR(S, S, 3.0, false, function (u, v) {
      var planks = 10;
      var fy = v * planks;
      var pi = Math.floor(fy);
      var py = fy - pi;
      var jointOffset = hash2(pi, 7, 701);
      var px = (u + jointOffset) % 1;
      var seam = (py < 0.045 || py > 0.955 || px < 0.012 || px > 0.988) ? 1.0 : 0.0;
      var pTone = 0.76 + hash2(pi, Math.floor(u * 2 + jointOffset), 719) * 0.36;
      var grain = fbm(u * 2.5, v * 0.5 + pTone * 4, 8, 4, 727);
      var ring = Math.sin((py * 18 + grain * 5.0) * Math.PI) * 0.5 + 0.5;
      var scuff = clamp01((fbm(u, v, 10, 3, 739) - 0.64) * 3.0);
      var r = (74 + ring * 26) * pTone;
      var g = (48 + ring * 18) * pTone;
      var b = (30 + ring * 11) * pTone;
      r = lerp(r, 42, scuff * 0.45);
      g = lerp(g, 28, scuff * 0.45);
      b = lerp(b, 20, scuff * 0.45);
      var h = seam > 0 ? 0.14 : (0.58 + ring * 0.1 + (grain - 0.5) * 0.08);
      if (seam > 0) { r *= 0.24; g *= 0.20; b *= 0.16; }
      return { r: r, g: g, b: b, h: h, rough: seam > 0 ? 0.95 : lerp(0.46, 0.78, scuff * 0.7 + ring * 0.3) };
    });
    return finalize(buf);
  }

  // --- 7. FLOOR_TILE (weathered black-and-cream checkerboard with specular contrast) ---
  function genFloorTile() {
    var S = 512;
    var buf = buildPBR(S, S, 3.2, false, function (u, v) {
      var nT = 8;
      var fx = u * nT, fy = v * nT;
      var ix = Math.floor(fx), iy = Math.floor(fy);
      var tx = fx - ix, ty = fy - iy;
      var grout = (tx < 0.035 || tx > 0.965 || ty < 0.035 || ty > 0.965) ? 1.0 : 0.0;
      var isLight = ((ix + iy) & 1) === 0;
      var n = fbm(u, v, 8, 4, 809);
      var dirt = clamp01((fbm(u, v, 14, 3, 821) - 0.48) * 2.1);
      var r = isLight ? 148 + (n - 0.5) * 22 : 34 + (n - 0.5) * 14;
      var g = isLight ? 142 + (n - 0.5) * 20 : 36 + (n - 0.5) * 14;
      var b = isLight ? 124 + (n - 0.5) * 18 : 38 + (n - 0.5) * 14;
      // Grime in corners and across light tiles
      r = lerp(r, 56, dirt * 0.48);
      g = lerp(g, 48, dirt * 0.48);
      b = lerp(b, 38, dirt * 0.48);
      var h = grout > 0 ? 0.14 : (0.72 + (n - 0.5) * 0.06);
      if (grout > 0) { r = 24; g = 24; b = 22; }
      return { r: r, g: g, b: b, h: h, rough: grout > 0 ? 0.95 : lerp(0.18, 0.58, dirt) };
    });
    return finalize(buf);
  }

  // --- 8. FLOOR_CARPET (moth-eaten dark burgundy/brown faded living room carpet) ---
  function genFloorCarpet() {
    var S = 512;
    var buf = buildPBR(S, S, 2.2, false, function (u, v) {
      var n = fbm(u, v, 8, 4, 907);
      var weave = (Math.sin(u * 256 * Math.PI) * Math.sin(v * 256 * Math.PI)) * 0.5 + 0.5;
      var worn = clamp01((fbm(u, v, 5, 3, 919) - 0.58) * 3.0);
      var r = 68 + (n - 0.5) * 20 + weave * 12;
      var g = 28 + (n - 0.5) * 12 + weave * 6;
      var b = 30 + (n - 0.5) * 12 + weave * 6;
      // Subtle moth-eaten darker brown worn patches
      r = lerp(r, 42, worn * 0.55);
      g = lerp(g, 36, worn * 0.5);
      b = lerp(b, 30, worn * 0.5);
      return { r: r, g: g, b: b, h: 0.45 + weave * 0.25 + (n - 0.5) * 0.15, rough: 0.95 };
    });
    return finalize(buf);
  }

  // --- 9. FLOOR_CONCRETE (cracked damp basement slab) ---
  function genFloorConcrete() {
    var S = 512;
    var buf = buildPBR(S, S, 2.8, false, function (u, v) {
      var n = fbm(u, v, 6, 5, 1009);
      var grit = fbm(u, v, 28, 2, 1019);
      var crackD = Math.abs(fbm(u, v, 4, 4, 1031) - 0.5);
      var crack = crackD < 0.015 ? (1 - crackD / 0.015) : 0;
      var puddle = clamp01((fbm(u, v, 3, 3, 1049) - 0.62) * 3.8);
      var base = 62 + (n - 0.5) * 28 + (grit - 0.5) * 18;
      var r = base * 0.94, g = base * 0.98, b = base * 1.0;
      r *= lerp(1, 0.55, puddle); g *= lerp(1, 0.58, puddle); b *= lerp(1, 0.62, puddle);
      if (crack > 0) { r *= 0.28; g *= 0.28; b *= 0.28; }
      return { r: r, g: g, b: b, h: 0.55 + (grit - 0.5) * 0.22 - crack * 0.5 - puddle * 0.08, rough: lerp(0.88, 0.14, puddle) };
    });
    return finalize(buf);
  }

  // --- 10. CEILING (stained acoustic plaster with water rings & cracks) ---
  function genCeiling() {
    var S = 512;
    var buf = buildPBR(S, S, 2.2, false, function (u, v) {
      var n = fbm(u, v, 8, 4, 1103);
      var fine = fbm(u, v, 36, 2, 1117);
      // Water ring stain
      var dx = u - 0.52, dy = v - 0.46;
      var dist = Math.sqrt(dx * dx + dy * dy);
      var ring = Math.exp(-Math.pow((dist - 0.24) / 0.045, 2)) * 0.6 + (dist < 0.24 ? 0.25 : 0);
      var base = 78 + (n - 0.5) * 22 + (fine - 0.5) * 18;
      var r = lerp(base, 54, ring * 0.65);
      var g = lerp(base * 0.97, 45, ring * 0.65);
      var b = lerp(base * 0.90, 34, ring * 0.65);
      return { r: r, g: g, b: b, h: 0.5 + fine * 0.22 - ring * 0.1, rough: 0.94 };
    });
    return finalize(buf);
  }

  // --- 11. DOOR_WOOD (heavy recessed paneled wooden door with scratch marks) ---
  function genDoorWood() {
    var S = 512;
    var buf = buildPBR(S, S, 3.8, false, function (u, v) {
      var grain = fbm(u * 1.2, v * 4.5, 8, 4, 1201);
      var ring = Math.sin((u * 26 + grain * 5.0) * Math.PI) * 0.5 + 0.5;
      var r = 68 + ring * 26;
      var g = 42 + ring * 16;
      var b = 26 + ring * 10;
      // 4 classic recessed panels
      var inPanel = false;
      var px = (u > 0.14 && u < 0.44) || (u > 0.56 && u < 0.86);
      var pyTop = v > 0.10 && v < 0.44;
      var pyBot = v > 0.54 && v < 0.88;
      var h = 0.65 + ring * 0.08;
      if (px && (pyTop || pyBot)) {
        inPanel = true;
        var du = u < 0.5 ? Math.min(u - 0.14, 0.44 - u) : Math.min(u - 0.56, 0.86 - u);
        var dv = pyTop ? Math.min(v - 0.10, 0.44 - v) : Math.min(v - 0.54, 0.88 - v);
        var dmin = Math.min(du, dv);
        if (dmin < 0.032) {
          h = 0.35 + (dmin / 0.032) * 0.12;
          r *= 0.68; g *= 0.65; b *= 0.62;
        } else {
          h = 0.52 + ring * 0.06;
          r *= 0.88; g *= 0.88; b *= 0.86;
        }
      }
      var grime = clamp01((v - 0.72) * 2.2) * 0.38;
      return { r: r * (1 - grime), g: g * (1 - grime), b: b * (1 - grime), h: h, rough: inPanel ? 0.64 : 0.56 };
    });
    drawClawMarks(S, S, buf.albedo, buf.height, buf.rough, 395, 275, 0.8, 120, 3, 0.62, 1217);
    return finalize(buf);
  }

  // --- 12. EXIT_DOOR (reinforced dark weathered oak + subtle dark iron horizontal straps; 3D chains/seals rendered separately) ---
  function genExitDoor() {
    var S = 512;
    var buf = buildPBR(S, S, 4.0, false, function (u, v) {
      var grain = fbm(u * 1.4, v * 5.0, 8, 4, 1301);
      var plank = Math.floor(u * 6);
      var pseam = ((u * 6) % 1) < 0.035 ? 1 : 0;
      var ring = Math.sin((u * 30 + grain * 4.5) * Math.PI) * 0.5 + 0.5;
      var r = (48 + ring * 18) * (0.86 + hash2(plank, 1, 1307) * 0.26);
      var g = (30 + ring * 12) * (0.86 + hash2(plank, 1, 1307) * 0.26);
      var b = (22 + ring * 9) * (0.86 + hash2(plank, 1, 1307) * 0.26);
      var h = pseam ? 0.22 : (0.62 + ring * 0.08);
      if (pseam) { r *= 0.35; g *= 0.35; b *= 0.35; }
      var rough = 0.66;

      // Subtle weathered dark iron horizontal brace straps + rivets
      var bar = (v > 0.19 && v < 0.25) || (v > 0.74 && v < 0.80);
      if (bar) {
        var wear = (fbm(u * 2.5, v * 6.0, 8, 3, 1327) - 0.5) * 18;
        var rivetX = (u * 6) % 1;
        var rivet = (Math.abs(rivetX - 0.5) < 0.08 && (Math.abs(v - 0.22) < 0.012 || Math.abs(v - 0.77) < 0.012));
        r = 34 + wear + (rivet ? 16 : 0);
        g = 35 + wear + (rivet ? 15 : 0);
        b = 38 + wear + (rivet ? 14 : 0);
        h = rivet ? 0.94 : 0.82;
        rough = rivet ? 0.36 : 0.48;
      }
      var grime = clamp01((v - 0.78) * 2.4) * 0.35;
      return { r: r * (1 - grime), g: g * (1 - grime), b: b * (1 - grime), h: h, rough: rough };
    });
    return finalize(buf);
  }

  // --- 13. WINDOW_NIGHT (rain-streaked muntin glass, stormy sky + moonlit trees + subtle emissive) ---
  function genWindowNight() {
    var S = 512;
    var buf = buildPBR(S, S, 3.0, true, function (u, v) {
      // Wooden window frame & cross muntin bars
      var frame = (u < 0.08 || u > 0.92 || v < 0.08 || v > 0.92) ? 1 : 0;
      var muntin = (Math.abs(u - 0.5) < 0.025 || Math.abs(v - 0.46) < 0.025) ? 1 : 0;
      if (frame || muntin) {
        var wn = fbm(u, v, 10, 3, 1409);
        return {
          r: 44 + wn * 18, g: 34 + wn * 14, b: 28 + wn * 10,
          h: frame ? 0.88 : 0.78, rough: 0.72, er: 0, eg: 0, eb: 0
        };
      }
      // Stormy midnight sky gradient + moon glow
      var cloud = fbm(u * 1.4, v * 1.6, 5, 4, 1427);
      var moonDist = Math.hypot(u - 0.66, v - 0.28);
      var moon = clamp01(1 - moonDist / 0.14);
      var halo = Math.exp(-moonDist * 4.5) * 0.45;
      var r = lerp(12, 42, cloud * 0.6) + moon * 140 + halo * 45;
      var g = lerp(18, 56, cloud * 0.6) + moon * 155 + halo * 58;
      var b = lerp(34, 88, cloud * 0.6) + moon * 175 + halo * 82;
      // Dead tree silhouette branches from bottom
      var treeEdge = 0.74 - Math.sin(u * 19.0) * 0.09 - fbm(u * 2, 0.2, 8, 3, 1451) * 0.12;
      if (v > treeEdge) {
        r *= 0.18; g *= 0.20; b *= 0.24;
      }
      // Rain streaks sliding down glass
      var rain = tileNoise(u * 48, v * 8, 48, 8, 1471);
      var streak = rain > 0.83 ? (rain - 0.83) * 4.5 : 0;
      r += streak * 55; g += streak * 68; b += streak * 85;
      return {
        r: r, g: g, b: b,
        h: 0.25 + streak * 0.18,
        rough: 0.10 + (1 - streak) * 0.06,
        er: r * 0.55, eg: g * 0.62, eb: b * 0.72
      };
    });
    return finalize(buf);
  }

  // --- 14. FURNITURE_WOOD ---
  function genFurnitureWood() {
    var S = 256;
    var buf = buildPBR(S, S, 2.5, false, function (u, v) {
      var n = fbm(u * 1.5, v * 4.0, 6, 4, 1511);
      var ring = Math.sin((u * 16 + n * 5.0) * Math.PI) * 0.5 + 0.5;
      return { r: 78 + ring * 28, g: 48 + ring * 18, b: 28 + ring * 10, h: 0.5 + ring * 0.1, rough: lerp(0.42, 0.66, ring) };
    });
    return finalize(buf);
  }

  // --- 15. FURNITURE_FABRIC (worn dark velvet/tweed upholstery) ---
  function genFurnitureFabric() {
    var S = 256;
    var buf = buildPBR(S, S, 2.0, false, function (u, v) {
      var n = fbm(u, v, 8, 3, 1601);
      var wv = (Math.sin(u * 96 * Math.PI) * Math.cos(v * 96 * Math.PI)) * 0.5 + 0.5;
      return { r: 78 + n * 24 + wv * 10, g: 52 + n * 16 + wv * 6, b: 46 + n * 14 + wv * 6, h: 0.45 + wv * 0.25, rough: 0.94 };
    });
    return finalize(buf);
  }

  // --- 16. APPLIANCE_METAL (brushed aged steel with rust spots) ---
  function genApplianceMetal() {
    var S = 256;
    var buf = buildPBR(S, S, 2.2, false, function (u, v) {
      var brush = fbm(u * 2.0, v * 16.0, 8, 3, 1709);
      var rust = clamp01((fbm(u, v, 6, 3, 1721) - 0.66) * 3.5);
      var base = 112 + (brush - 0.5) * 28;
      var r = lerp(base * 0.96, 108, rust * 0.72);
      var g = lerp(base * 0.99, 62, rust * 0.72);
      var b = lerp(base * 1.03, 38, rust * 0.72);
      return { r: r, g: g, b: b, h: 0.58 + brush * 0.1 - rust * 0.15, rough: lerp(0.28, 0.85, rust) };
    });
    return finalize(buf);
  }

  // --- 17. PORCELAIN (aged stained enamel) ---
  function genPorcelain() {
    var S = 256;
    var buf = buildPBR(S, S, 1.8, false, function (u, v) {
      var n = fbm(u, v, 6, 3, 1801);
      var stain = clamp01((n - 0.58) * 2.2);
      return {
        r: lerp(182, 134, stain * 0.6),
        g: lerp(180, 128, stain * 0.6),
        b: lerp(172, 108, stain * 0.6),
        h: 0.65 - stain * 0.06,
        rough: lerp(0.14, 0.45, stain)
      };
    });
    return finalize(buf);
  }

  // --- 18. BREAKER (rusty steel breaker panel, hazard stripes, switches, emissive LEDs) ---
  function genBreaker() {
    var S = 256;
    var buf = buildPBR(S, S, 3.2, true, function (u, v) {
      var n = fbm(u, v, 8, 3, 1901);
      var border = (u < 0.07 || u > 0.93 || v < 0.07 || v > 0.93);
      var r = 74 + n * 24, g = 78 + n * 22, b = 76 + n * 20;
      var h = border ? 0.85 : 0.60;
      var rough = 0.42;
      var er = 0, eg = 0, eb = 0;

      // Hazard warning stripe strip
      if (v > 0.78 && v < 0.90 && u > 0.12 && u < 0.88) {
        var diag = ((u * 14 + v * 6) % 1) < 0.5;
        r = diag ? 196 : 24;
        g = diag ? 148 : 22;
        b = diag ? 22 : 20;
        rough = 0.6;
      }
      // Copper/dark switches in middle
      if (u > 0.25 && u < 0.75 && v > 0.30 && v < 0.68) {
        var rowS = Math.floor((v - 0.30) / 0.12);
        var sw = ((v - 0.30) % 0.12) < 0.07;
        if (sw) {
          r = rowS === 1 ? 128 : 42;
          g = rowS === 1 ? 78 : 44;
          b = rowS === 1 ? 42 : 48;
          h = 0.88;
        }
      }
      // Red fault indicator LED emissive at top-left; green lens unlit dark glass so tripped breaker never looks "OK"
      var dRed = Math.hypot(u - 0.32, v - 0.18);
      var dGrn = Math.hypot(u - 0.68, v - 0.18);
      if (dRed < 0.055) {
        var gr = clamp01(1 - dRed / 0.055);
        er = 255 * gr; eg = 38 * gr; eb = 22 * gr;
        r = 255; g = 60; b = 40;
      } else if (dGrn < 0.055) {
        var gg = clamp01(1 - dGrn / 0.055);
        er = 0; eg = 0; eb = 0;
        r = 16; g = 42 + gg * 16; b = 22;
        rough = 0.22;
      }
      return { r: r, g: g, b: b, h: h, rough: rough, er: er, eg: eg, eb: eb };
    });
    return finalize(buf);
  }

  // --- 19. GARFIELD_FUR (nightmare matted burnt-orange fur + jagged black tiger stripes) ---
  function genGarfieldFur() {
    var S = 256;
    var buf = buildPBR(S, S, 4.2, false, function (u, v) {
      var fiber = fbm(u * 6.0, v * 1.4, 16, 4, 2003);
      var clump = fbm(u * 2.5, v * 2.5, 8, 3, 2017);
      // Jagged horizontal tiger stripes
      var warp = (clump - 0.5) * 0.24 + (fiber - 0.5) * 0.08;
      var stripeWave = Math.sin((v * 5.0 + warp) * Math.PI * 2);
      var stripe = clamp01((stripeWave - 0.32) * 3.8);
      // Matted burnt-orange & soot grime
      var r = lerp(176 + fiber * 38, 22, stripe);
      var g = lerp(74 + fiber * 22,  14, stripe);
      var b = lerp(18 + fiber * 10,  12, stripe);
      var grime = clamp01((0.52 - clump) * 2.2);
      r *= lerp(1.0, 0.55, grime);
      g *= lerp(1.0, 0.45, grime);
      b *= lerp(1.0, 0.45, grime);
      return {
        r: r, g: g, b: b,
        h: 0.35 + fiber * 0.52 - stripe * 0.14,
        rough: lerp(0.84, 0.96, stripe)
      };
    });
    drawClawMarks(S, S, buf.albedo, buf.height, buf.rough, 128, 128, 0.4, 140, 2, 0.48, 2039);
    return finalize(buf);
  }

  // --- 20. GARFIELD_FACE (haunting scarred feline muzzle / heavy eyelids fur) ---
  function genGarfieldFace() {
    var S = 256;
    var buf = buildPBR(S, S, 4.0, false, function (u, v) {
      var fiber = fbm(u * 4.5, v * 3.0, 12, 3, 2111);
      var dx = u - 0.5;
      var muzzle = Math.exp(-(dx * dx) / 0.065) * Math.exp(-Math.pow((v - 0.62) / 0.22, 2));
      var brow = Math.exp(-Math.pow((v - 0.26) / 0.08, 2));
      var stripe = Math.abs(Math.sin((u * 9.0 + (fiber - 0.5) * 0.8) * Math.PI)) > 0.72 ? brow * 0.85 : 0;
      var r = lerp(182 + fiber * 28, 224, muzzle * 0.72);
      var g = lerp(82 + fiber * 18,  158, muzzle * 0.72);
      var b = lerp(24 + fiber * 10,  104, muzzle * 0.72);
      r = lerp(r, 18, stripe);
      g = lerp(g, 12, stripe);
      b = lerp(b, 10, stripe);
      // Dark eye sockets shadow
      var eL = Math.hypot(u - 0.34, v - 0.38);
      var eR = Math.hypot(u - 0.66, v - 0.38);
      var eyeDark = clamp01(1 - Math.min(eL, eR) / 0.14);
      r *= lerp(1.0, 0.24, eyeDark);
      g *= lerp(1.0, 0.18, eyeDark);
      b *= lerp(1.0, 0.18, eyeDark);
      return { r: r, g: g, b: b, h: 0.45 + fiber * 0.38 + muzzle * 0.18 - eyeDark * 0.32, rough: 0.86 };
    });
    return finalize(buf);
  }

  // --- 21. ODIE_STONE (cracked pale weathered plaster/stone statue) ---
  function genOdieStone() {
    var S = 256;
    var buf = buildPBR(S, S, 3.0, false, function (u, v) {
      var n = fbm(u, v, 8, 4, 2203);
      var crackD = Math.abs(fbm(u, v, 5, 3, 2213) - 0.5);
      var crack = crackD < 0.022 ? (1 - crackD / 0.022) : 0;
      var base = 152 + (n - 0.5) * 44;
      var r = base * 1.02, g = base * 0.99, b = base * 0.90;
      if (crack > 0) { r *= 0.34; g *= 0.34; b *= 0.32; }
      return { r: r, g: g, b: b, h: 0.6 + (n - 0.5) * 0.22 - crack * 0.52, rough: 0.86 };
    });
    return finalize(buf);
  }

  // --- 22. LASAGNA (bubbling layered golden-brown blistered cheese, crimson sauce + warm glow) ---
  function genLasagna() {
    var S = 256;
    var buf = buildPBR(S, S, 3.2, true, function (u, v) {
      var bubble = fbm(u, v, 10, 4, 2309);
      var blister = clamp01((bubble - 0.62) * 3.8);
      var sauce = clamp01((fbm(u, v, 6, 3, 2333) - 0.54) * 3.2);
      // Golden mozzarella base
      var r = 226 + (bubble - 0.5) * 30;
      var g = 162 + (bubble - 0.5) * 38;
      var b = 46 + (bubble - 0.5) * 20;
      // Rich crimson tomato sauce pools
      r = lerp(r, 174, sauce * 0.72);
      g = lerp(g, 32, sauce * 0.72);
      b = lerp(b, 18, sauce * 0.72);
      // Blistered dark brown cheese crusts
      r = lerp(r, 98, blister * 0.68);
      g = lerp(g, 42, blister * 0.68);
      b = lerp(b, 12, blister * 0.68);
      // Warm eerie oven glow emissive
      var er = 95 + sauce * 45;
      var eg = 46 + (1 - blister) * 24;
      var eb = 10;
      return { r: r, g: g, b: b, h: 0.4 + bubble * 0.45, rough: lerp(0.32, 0.65, blister), er: er, eg: eg, eb: eb };
    });
    return finalize(buf);
  }

  // --- 22b. ING_PASTA (golden-amber ridged dried lasagna sheets) ---
  function genIngPasta() {
    var S = 256;
    var buf = buildPBR(S, S, 3.8, true, function (u, v) {
      var grain = fbm(u, v, 12, 3, 2617);
      var ridge = Math.sin((u * 26 + Math.sin(v * Math.PI * 4) * 0.16) * Math.PI * 2) * 0.5 + 0.5;
      var edgeWave = Math.min(u, 1 - u);
      var edgeBoost = edgeWave < 0.14 ? 0.16 : 0;
      var r = 216 + (grain - 0.5) * 24 + (ridge - 0.5) * 22;
      var g = 176 + (grain - 0.5) * 22 + (ridge - 0.5) * 18;
      var b = 88 + (grain - 0.5) * 18;
      var h = 0.42 + ridge * 0.34 + grain * 0.16 + edgeBoost;
      return {
        r: r, g: g, b: b, h: h, rough: 0.72,
        er: 44 + ridge * 8, eg: 34 + ridge * 6, eb: 14
      };
    });
    return finalize(buf);
  }

  // --- 22c. ING_TOMATO (glossy deep crimson heirloom tomato / sauce) ---
  function genIngTomato() {
    var S = 256;
    var buf = buildPBR(S, S, 3.0, true, function (u, v) {
      var n = fbm(u, v, 8, 3, 2647);
      var speck = fbm(u, v, 18, 2, 2663);
      var leafZone = clamp01((0.18 - v) * 8.0) * (n > 0.35 ? 1 : 0);
      var r = 188 + (n - 0.5) * 42 + (speck - 0.5) * 14;
      var g = 34 + (n - 0.5) * 18;
      var b = 26 + (n - 0.5) * 16;
      if (leafZone > 0) {
        r = lerp(r, 56, leafZone * 0.85);
        g = lerp(g, 98, leafZone * 0.85);
        b = lerp(b, 38, leafZone * 0.85);
      }
      return {
        r: r, g: g, b: b, h: 0.5 + (n - 0.5) * 0.25, rough: lerp(0.24, 0.58, leafZone),
        er: 46 * (1 - leafZone), eg: 10 * (1 - leafZone), eb: 6 * (1 - leafZone)
      };
    });
    return finalize(buf);
  }

  // --- 22d. ING_CHEESE (creamy ivory mozzarella/ricotta with dairy pitting) ---
  function genIngCheese() {
    var S = 256;
    var buf = buildPBR(S, S, 3.2, true, function (u, v) {
      var n = fbm(u, v, 10, 4, 2689);
      var poreNoise = fbm(u, v, 16, 2, 2707);
      var pore = clamp01((0.30 - poreNoise) * 6.0);
      var rind = clamp01((Math.abs(u - 0.5) - 0.38) * 6.0);
      var r = 232 - pore * 38 - rind * 24 + (n - 0.5) * 18;
      var g = 212 - pore * 42 - rind * 34 + (n - 0.5) * 18;
      var b = 152 - pore * 36 - rind * 46 + (n - 0.5) * 16;
      return {
        r: r, g: g, b: b, h: 0.62 - pore * 0.35 + (n - 0.5) * 0.14, rough: lerp(0.56, 0.84, pore),
        er: 40, eg: 35, eb: 22
      };
    });
    return finalize(buf);
  }

  // --- 22e. ING_MEAT (dark rustic butcher-wrapped spiced beef with twine & crimson glaze) ---
  function genIngMeat() {
    var S = 256;
    var buf = buildPBR(S, S, 3.4, true, function (u, v) {
      var n = fbm(u, v, 11, 4, 2729);
      var marble = clamp01((fbm(u, v, 14, 3, 2749) - 0.62) * 3.8);
      var spice = fbm(u, v, 24, 2, 2767) > 0.72 ? 1 : 0;
      var twine = (Math.abs(u - 0.28) < 0.022 || Math.abs(u - 0.72) < 0.022) ? 1 : 0;
      var r = 126 + (n - 0.5) * 36;
      var g = 34 + (n - 0.5) * 18;
      var b = 30 + (n - 0.5) * 16;
      // Fat marbling streaks
      r = lerp(r, 206, marble * 0.78);
      g = lerp(g, 178, marble * 0.78);
      b = lerp(b, 162, marble * 0.78);
      // Dark cracked pepper/herb flecks
      if (spice) { r *= 0.42; g *= 0.42; b *= 0.38; }
      // Butcher twine bands
      if (twine) { r = 194; g = 172; b = 132; }
      return {
        r: r, g: g, b: b, h: 0.48 + (n - 0.5) * 0.28 + twine * 0.25, rough: twine ? 0.9 : lerp(0.30, 0.52, marble),
        er: twine ? 18 : 34, eg: twine ? 15 : 11, eb: twine ? 10 : 8
      };
    });
    return finalize(buf);
  }

  // --- 23. BATTERY (weathered yellow/black/copper flashlight cell) ---
  function genBattery() {
    var S = 256;
    var buf = buildPBR(S, S, 2.2, false, function (u, v) {
      var wear = fbm(u, v, 10, 3, 2411);
      var r = 34, g = 32, b = 30, rough = 0.42, h = 0.55;
      if (v < 0.28) {
        // Copper positive top band
        r = 188 + wear * 28; g = 122 + wear * 22; b = 52 + wear * 16; rough = 0.26; h = 0.68;
      } else if (v > 0.28 && v < 0.46) {
        // Industrial yellow warning band
        r = 212 + wear * 16; g = 166 + wear * 16; b = 26; rough = 0.36; h = 0.60;
      } else if (v > 0.88) {
        r = 152; g = 156; b = 160; rough = 0.28; h = 0.66;
      }
      r -= (wear - 0.5) * 26; g -= (wear - 0.5) * 22; b -= (wear - 0.5) * 18;
      return { r: r, g: g, b: b, h: h, rough: rough };
    });
    return finalize(buf);
  }

  // --- 24. CRT_STATIC (high-contrast monochrome blue-white TV snow + scanlines + strong emissive) ---
  function genCrtStatic() {
    var S = 256;
    var rng = mulberry32(2503);
    var buf = buildPBR(S, S, 1.2, true, function (u, v) {
      var scan = (Math.sin(v * 256 * Math.PI) * 0.5 + 0.5) * 0.35 + 0.65;
      var band = Math.exp(-Math.pow(((v - 0.38) / 0.14), 2)) * 0.45;
      var snow = rng();
      var vig = 1 - Math.pow(Math.hypot(u - 0.5, v - 0.5) * 1.45, 2.4);
      vig = clamp01(vig);
      var lum = clamp01((snow * 0.78 + 0.12 + band) * scan * (0.4 + 0.6 * vig));
      var r = lum * 175;
      var g = lum * 218;
      var b = lum * 255;
      return { r: r, g: g, b: b, h: 0.5, rough: 0.08, er: r * 1.15, eg: g * 1.18, eb: b * 1.25 };
    });
    return finalize(buf);
  }

  // Helper to draw a cropped image cover-fitted inside a target rect
  function drawCroppedCover(ctx, img, cropFracH, dx, dy, dw, dh) {
    var sw = img.naturalWidth;
    var sh = Math.round(img.naturalHeight * (cropFracH || 1.0));
    var sAr = sw / sh;
    var dAr = dw / dh;
    var rw = dw, rh = dh;
    if (sAr > dAr) { rw = dh * sAr; } else { rh = dw / sAr; }
    ctx.save();
    ctx.beginPath();
    ctx.rect(dx, dy, dw, dh);
    ctx.clip();
    ctx.drawImage(img, 0, 0, sw, sh, dx + (dw - rw) * 0.5, dy + (dh - rh) * 0.5, rw, rh);
    ctx.restore();
  }

  // Helper to draw a transparent PNG proportionally contained (zero edge clipping) inside a target rect
  function drawCroppedContain(ctx, img, cropFracH, dx, dy, dw, dh) {
    var sw = img.naturalWidth;
    var sh = Math.round(img.naturalHeight * (cropFracH || 1.0));
    var scale = Math.min(dw / sw, dh / sh);
    var rw = sw * scale;
    var rh = sh * scale;
    ctx.drawImage(img, 0, 0, sw, sh, dx + (dw - rw) * 0.5, dy + (dh - rh), rw, rh);
  }

  // --- Portraits (ornate wood frame + dark-graded AssetData or procedural fallback) ---
  function drawPortraitBase(w, h, drawSpec, label, fallbackColor, corrupted) {
    var c = makeCanvas(w, h);
    var ctx = c.getContext('2d');
    var e = corrupted ? makeCanvas(w, h) : null;
    var ectx = e ? e.getContext('2d') : null;
    if (ectx) { ectx.fillStyle = '#000'; ectx.fillRect(0, 0, w, h); }

    // Ornate dark wood frame background
    ctx.fillStyle = '#23160f';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#5a3a22';
    ctx.lineWidth = 10;
    ctx.strokeRect(8, 8, w - 16, h - 16);
    ctx.strokeStyle = '#140c08';
    ctx.lineWidth = 4;
    ctx.strokeRect(18, 18, w - 36, h - 36);

    // Interior dark sepia backdrop
    var pad = 22;
    var iw = w - pad * 2, ih = h - pad * 2;
    var grad = ctx.createRadialGradient(w * 0.5, h * 0.45, 10, w * 0.5, h * 0.5, w * 0.52);
    grad.addColorStop(0, corrupted ? '#3b1c1c' : fallbackColor);
    grad.addColorStop(1, '#120d0a');
    ctx.fillStyle = grad;
    ctx.fillRect(pad, pad, iw, ih);

    var drewAny = false;
    var eyes = [[w * 0.42, h * 0.39], [w * 0.58, h * 0.39]];

    if (drawSpec && drawSpec.mode === 'family') {
      var gImg = drawSpec.garfield;
      var oImg = drawSpec.odie;
      if ((gImg && gImg.complete && gImg.naturalWidth > 0) || (oImg && oImg.complete && oImg.naturalWidth > 0)) {
        drewAny = true;
        ctx.save();
        ctx.beginPath();
        ctx.rect(pad, pad, iw, ih);
        ctx.clip();
        ctx.globalAlpha = 0.94;
        if (gImg && gImg.complete && gImg.naturalWidth > 0) {
          drawCroppedContain(ctx, gImg, 0.62, pad - 6, pad + 26, Math.round(iw * 0.64), ih - 24);
        }
        if (oImg && oImg.complete && oImg.naturalWidth > 0) {
          drawCroppedContain(ctx, oImg, 0.72, pad + Math.round(iw * 0.42), pad + 32, Math.round(iw * 0.60), ih - 30);
        }
        ctx.restore();
      }
    } else if (drawSpec && drawSpec.img && drawSpec.img.complete && drawSpec.img.naturalWidth > 0) {
      drewAny = true;
      ctx.save();
      ctx.beginPath();
      ctx.rect(pad, pad, iw, ih);
      ctx.clip();
      ctx.globalAlpha = 0.94;
      if (drawSpec.contain) {
        drawCroppedContain(ctx, drawSpec.img, drawSpec.cropFracH || 1.0, pad + 6, pad + 14, iw - 12, ih - 12);
      } else {
        drawCroppedCover(ctx, drawSpec.img, drawSpec.cropFracH || 1.0, pad, pad, iw, ih);
      }
      ctx.restore();
      if (drawSpec.eyes) eyes = drawSpec.eyes;
    }

    if (!drewAny) {
      // Clean procedural eerie silhouette fallback
      ctx.fillStyle = '#1b1411';
      ctx.beginPath();
      ctx.arc(w * 0.5, h * 0.42, 34, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(w * 0.5, h * 0.72, 48, 34, 0, Math.PI, Math.PI * 2);
      ctx.fill();
      if (label === 'garfield') {
        ctx.beginPath();
        ctx.moveTo(w * 0.38, h * 0.30); ctx.lineTo(w * 0.40, h * 0.19); ctx.lineTo(w * 0.48, h * 0.27);
        ctx.moveTo(w * 0.62, h * 0.30); ctx.lineTo(w * 0.60, h * 0.19); ctx.lineTo(w * 0.52, h * 0.27);
        ctx.fill();
      }
      ctx.fillStyle = 'rgba(200,175,140,0.45)';
      ctx.font = 'bold 12px serif';
      ctx.textAlign = 'center';
      ctx.fillText(label.toUpperCase(), w * 0.5, h - 30);
    }

    // Dark-grade / desaturated sepia horror vignette
    var img = ctx.getImageData(pad, pad, iw, ih);
    var d = img.data;
    for (var py = 0; py < ih; py++) {
      for (var px = 0; px < iw; px++) {
        var i = (py * iw + px) * 4;
        var lum = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
        var vx = (px / iw - 0.5) * 2;
        var vy = (py / ih - 0.5) * 2;
        var vig = clamp01(1 - (vx * vx + vy * vy) * 0.58);
        var sepR = lum * (corrupted ? 1.18 : 1.04) * vig;
        var sepG = lum * (corrupted ? 0.64 : 0.88) * vig;
        var sepB = lum * (corrupted ? 0.56 : 0.68) * vig;
        d[i]     = clamp255(lerp(d[i] * 0.55 * vig, sepR, 0.72));
        d[i + 1] = clamp255(lerp(d[i + 1] * 0.55 * vig, sepG, 0.72));
        d[i + 2] = clamp255(lerp(d[i + 2] * 0.55 * vig, sepB, 0.72));
      }
    }
    ctx.putImageData(img, pad, pad);

    if (corrupted) {
      // Violent dark slash scratches angled right across Garfield's face/eyes
      var cxE = (eyes[0][0] + eyes[1][0]) * 0.5;
      var cyE = (eyes[0][1] + eyes[1][1]) * 0.5;
      ctx.strokeStyle = 'rgba(18, 6, 6, 0.92)';
      ctx.lineWidth = 3.5;
      for (var s = 0; s < 4; s++) {
        ctx.beginPath();
        ctx.moveTo(cxE - 52 + s * 16, cyE - 28);
        ctx.lineTo(cxE + 28 + s * 14, cyE + 38);
        ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(135, 18, 18, 0.70)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cxE - 40, cyE - 22); ctx.lineTo(cxE + 40, cyE + 34);
      ctx.stroke();

      // Subtle glowing red eye pinpoints aligned directly on the eyes
      for (var ei = 0; ei < eyes.length; ei++) {
        var ex = eyes[ei][0], ey = eyes[ei][1];
        var eg = ctx.createRadialGradient(ex, ey, 1, ex, ey, 9);
        eg.addColorStop(0, 'rgba(255, 65, 40, 1)');
        eg.addColorStop(1, 'rgba(180, 0, 0, 0)');
        ctx.fillStyle = eg;
        ctx.beginPath(); ctx.arc(ex, ey, 9, 0, Math.PI * 2); ctx.fill();
        if (ectx) {
          var eeg = ectx.createRadialGradient(ex, ey, 1, ex, ey, 12);
          eeg.addColorStop(0, 'rgba(255, 55, 30, 1)');
          eeg.addColorStop(1, 'rgba(0, 0, 0, 0)');
          ectx.fillStyle = eeg;
          ectx.beginPath(); ectx.arc(ex, ey, 12, 0, Math.PI * 2); ectx.fill();
        }
      }
    }

    // Matching normal/roughness maps (raised wood frame, recessed matte canvas)
    var height = new Float32Array(w * h);
    var rc = makeCanvas(w, h);
    var rctx = rc.getContext('2d');
    var rimg = rctx.createImageData(w, h);
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var inFrame = x < pad || x >= w - pad || y < pad || y >= h - pad;
        height[y * w + x] = inFrame ? 0.90 : 0.45;
        var rv = inFrame ? 132 : 212;
        var k4 = (y * w + x) * 4;
        rimg.data[k4] = rimg.data[k4 + 1] = rimg.data[k4 + 2] = rv;
        rimg.data[k4 + 3] = 255;
      }
    }
    rctx.putImageData(rimg, 0, 0);
    var nc = heightToNormalCanvas(height, w, h, 3.2);
    var mat = { albedo: c, normal: nc, roughness: rc };
    if (e) mat.emissive = e;
    return mat;
  }

  function buildProceduralCore() {
    mats.wallpaper       = genWallpaper();
    mats.wood_wall       = genWoodWall();
    mats.tile_wall       = genTileWall();
    mats.hall_wall       = genHallWall();
    mats.concrete_wall   = genConcreteWall();
    mats.floor_wood      = genFloorWood();
    mats.floor_tile      = genFloorTile();
    mats.floor_carpet    = genFloorCarpet();
    mats.floor_concrete  = genFloorConcrete();
    mats.ceiling         = genCeiling();
    mats.door_wood       = genDoorWood();
    mats.exit_door       = genExitDoor();
    mats.window_night    = genWindowNight();
    mats.furniture_wood  = genFurnitureWood();
    mats.furniture_fabric= genFurnitureFabric();
    mats.appliance_metal = genApplianceMetal();
    mats.porcelain       = genPorcelain();
    mats.breaker         = genBreaker();
    mats.garfield_fur    = genGarfieldFur();
    mats.garfield_face   = genGarfieldFace();
    mats.odie_stone      = genOdieStone();
    mats.lasagna         = genLasagna();
    mats.ing_pasta       = genIngPasta();
    mats.ing_tomato      = genIngTomato();
    mats.ing_cheese      = genIngCheese();
    mats.ing_meat        = genIngMeat();
    mats.battery         = genBattery();
    mats.crt_static      = genCrtStatic();
  }

  function buildPortraits(loadedImgs) {
    // posterImg (396x670) is single classic Garfield; crop upper body/head (0.62) for clean bust portrait
    // (gbody is a multi-frame chef spritesheet — do not use in portrait frames!)
    var garfieldEyes = [[157, 108], [183, 104]];
    mats.portrait_garfield  = drawPortraitBase(256, 256, { img: loadedImgs.posterImg, cropFracH: 0.62 }, 'garfield', '#4d3726', false);
    mats.portrait_odie      = drawPortraitBase(256, 256, { img: loadedImgs.odie, cropFracH: 0.92, contain: true }, 'odie', '#463b2b', false);
    mats.portrait_family    = drawPortraitBase(256, 256, { mode: 'family', garfield: loadedImgs.posterImg, odie: loadedImgs.odie }, 'family', '#3d3124', false);
    mats.portrait_corrupted = drawPortraitBase(256, 256, { img: loadedImgs.posterImg, cropFracH: 0.62, eyes: garfieldEyes }, 'garfield', '#3b1c1c', true);
  }

  function init(callback) {
    buildProceduralCore();

    var assetData = (window.GARG && window.GARG.AssetData) ? window.GARG.AssetData : null;
    var keys = ['odie', 'posterImg'];
    var loadedImgs = {};
    var done = false;

    function finish() {
      if (done) return;
      done = true;
      buildPortraits(loadedImgs);
      ready = true;
      if (typeof callback === 'function') callback();
    }

    if (!assetData || typeof Image === 'undefined') {
      finish();
      return;
    }

    var remaining = 0;
    for (var i = 0; i < keys.length; i++) {
      if (assetData[keys[i]]) remaining++;
    }
    if (remaining === 0) {
      finish();
      return;
    }

    // Safety fallback so init always resolves even if a data URI fails to decode
    var timer = setTimeout(finish, 1500);

    keys.forEach(function (k) {
      var src = assetData[k];
      if (!src) return;
      var img = new Image();
      img.onload = function () {
        loadedImgs[k] = img;
        remaining--;
        if (remaining <= 0) { clearTimeout(timer); finish(); }
      };
      img.onerror = function () {
        remaining--;
        if (remaining <= 0) { clearTimeout(timer); finish(); }
      };
      img.src = src;
    });
  }

  return {
    mats: mats,
    init: init,
    isReady: function () { return ready; }
  };
})();
