// GARGENTIC - WebGL2 Real-Time 3D Psychological Horror Renderer
// 2-Pass Pipeline:
//   Pass 1: PBR-inspired normal-mapped 3D scene + dual-cone spot flashlight + 16 dynamic lights + 3D particles
//   Pass 2: Bright-pass bloom + ACES filmic tone map + horror color grade + VHS glitch/grain + heartbeat vignette
// Classic <script> module under window.GARG.Renderer (works on http:// and file://).
window.GARG = window.GARG || {};
GARG.Renderer = (function () {
  'use strict';

  var MAX_LIGHTS = 16;

  // =========================================================================
  // GLSL ES 3.00 SHADERS
  // =========================================================================
  var SCENE_VS = [
    '#version 300 es',
    'precision highp float;',
    'layout(location = 0) in vec3 aPos;',
    'layout(location = 1) in vec3 aNorm;',
    'layout(location = 2) in vec2 aUV;',
    'layout(location = 3) in float aAO;',
    '',
    'uniform mat4 uModel;',
    'uniform mat3 uNormalMat;',
    'uniform mat4 uViewProj;',
    'uniform vec2 uUVOffset;',
    '',
    'out vec3 vWorldPos;',
    'out vec3 vWorldNorm;',
    'out vec2 vUV;',
    'out float vAO;',
    '',
    'void main() {',
    '  vec4 wp = uModel * vec4(aPos, 1.0);',
    '  vWorldPos = wp.xyz;',
    '  vWorldNorm = normalize(uNormalMat * aNorm);',
    '  vUV = aUV + uUVOffset;',
    '  vAO = aAO;',
    '  gl_Position = uViewProj * wp;',
    '}'
  ].join('\n');

  var SCENE_FS = [
    '#version 300 es',
    'precision highp float;',
    '',
    'in vec3 vWorldPos;',
    'in vec3 vWorldNorm;',
    'in vec2 vUV;',
    'in float vAO;',
    '',
    'uniform sampler2D uAlbedo;',
    'uniform sampler2D uNormal;',
    'uniform sampler2D uRoughness;',
    'uniform sampler2D uEmissive;',
    '',
    'uniform vec3 uTint;',
    'uniform float uEmissiveBoost;',
    'uniform float uNormalScale;',
    'uniform vec3 uRimColor;',
    'uniform float uCrtMode;',
    'uniform float uTime;',
    '',
    'uniform vec3 uCamPos;',
    'uniform vec3 uAmbientColor;',
    'uniform vec3 uFogColor;',
    'uniform float uFogDensity;',
    '',
    'uniform float uFlashOn;',
    'uniform vec3 uFlashPos;',
    'uniform vec3 uFlashDir;',
    'uniform vec3 uFlashColor;',
    'uniform float uFlashIntensity;',
    '',
    'uniform int uNumLights;',
    'uniform vec3 uLightPos[16];',
    'uniform vec3 uLightColor[16];',
    'uniform float uLightRadius[16];',
    '',
    'out vec4 fragColor;',
    '',
    'float hash12(vec2 p) {',
    '  vec3 p3 = fract(vec3(p.xyx) * 0.1031);',
    '  p3 += dot(p3, p3.yzx + 33.33);',
    '  return fract((p3.x + p3.y) * p3.z);',
    '}',
    '',
    'void main() {',
    '  vec2 uv = vUV;',
    '  vec3 albedo = texture(uAlbedo, uv).rgb * uTint;',
    '  vec3 mapN = texture(uNormal, uv).rgb * 2.0 - 1.0;',
    '  float rough = clamp(texture(uRoughness, uv).r, 0.08, 0.98);',
    '  vec3 emissive = texture(uEmissive, uv).rgb * uEmissiveBoost;',
    '',
    '  // Live animated television static snow on CRT screen',
    '  if (uCrtMode > 0.5) {',
    '    float scan = 0.72 + 0.28 * sin(uv.y * 220.0 + uTime * 28.0);',
    '    float snow = hash12(floor(uv * vec2(140.0, 105.0)) + floor(uTime * 24.0) * 17.3);',
    '    float bar = smoothstep(0.08, 0.0, abs(fract(uv.y - uTime * 0.42) - 0.5));',
    '    vec3 crtCol = vec3(0.48, 0.80, 1.0) * (0.45 + snow * 0.95 + bar * 0.55) * scan;',
    '    albedo = mix(albedo, crtCol, 0.62);',
    '    emissive = crtCol * (1.85 + 0.35 * sin(uTime * 19.0));',
    '  }',
    '',
    '  // Cotangent-frame tangent-space normal mapping via dFdx/dFdy',
    '  vec3 N = normalize(vWorldNorm);',
    '  if (!gl_FrontFacing) N = -N;',
    '  vec3 dp1 = dFdx(vWorldPos);',
    '  vec3 dp2 = dFdy(vWorldPos);',
    '  vec2 duv1 = dFdx(uv);',
    '  vec2 duv2 = dFdy(uv);',
    '  vec3 dp2perp = cross(dp2, N);',
    '  vec3 dp1perp = cross(N, dp1);',
    '  vec3 T = dp2perp * duv1.x + dp1perp * duv2.x;',
    '  vec3 B = dp2perp * duv1.y + dp1perp * duv2.y;',
    '  float invmax = inversesqrt(max(dot(T, T), dot(B, B)) + 1e-8);',
    '  mat3 TBN = mat3(T * invmax, B * invmax, N);',
    '  vec3 norm = normalize(TBN * vec3(mapN.x * uNormalScale, mapN.y * uNormalScale, max(mapN.z, 0.22)));',
    '',
    '  vec3 V = normalize(uCamPos - vWorldPos);',
    '  float camDist = length(uCamPos - vWorldPos);',
    '  float ao = clamp(mix(0.24, 1.0, vAO), 0.18, 1.0);',
    '',
    '  // Roughness-driven PBR-inspired specular (dielectric F0 balanced so glossy dark pupils/tiles gleam without whiteout)',
    '  float shininess = mix(112.0, 6.0, rough * rough);',
    '  float specStrength = mix(0.34, 0.04, rough);',
    '',
    '  // Subtle directional hemisphere ambient + vertex AO contact shadows',
    '  float hemi = 0.72 + 0.28 * norm.y;',
    '  vec3 color = albedo * uAmbientColor * hemi * ao;',
    '',
    '  // Subtle dark-adapted near-eye silhouette sense (prevents frustrating #000000 brick walls)',
    '  if (camDist < 3.0) {',
    '    float nearFall = 1.0 - camDist / 3.0;',
    '    float nearNdl = max(dot(norm, V), 0.0);',
    '    color += albedo * vec3(0.055, 0.064, 0.085) * nearFall * nearFall * (0.4 + 0.6 * nearNdl) * ao;',
    '  }',
    '',
    '  // Dual-cone volumetric-feel handheld Spot Flashlight',
    '  if (uFlashOn > 0.5 && uFlashIntensity > 0.005) {',
    '    vec3 toFrag = vWorldPos - uFlashPos;',
    '    float fDist = length(toFrag);',
    '    if (fDist < 22.0) {',
    '      vec3 L = -toFrag / max(fDist, 0.001);',
    '      float theta = dot(-L, normalize(uFlashDir));',
    '      // Inner focused hotspot (~14 deg) + soft outer spill penumbra (~34 deg)',
    '      float inner = smoothstep(0.955, 0.992, theta);',
    '      float outer = smoothstep(0.815, 0.965, theta);',
    '      if (outer > 0.001) {',
    '        float ang = acos(clamp(theta, -1.0, 1.0));',
    '        float lensRing = 1.0 + 0.08 * sin(ang * 34.0) * outer * (1.0 - inner * 0.7);',
    '        float beam = (inner * 1.18 + outer * 0.56) * lensRing;',
    '        float edgeFade = clamp(1.0 - fDist / 22.0, 0.0, 1.0);',
    '        float atten = (edgeFade * edgeFade) / (1.0 + 0.14 * fDist + 0.048 * fDist * fDist);',
    '        float ndl = max(dot(norm, L), 0.0);',
    '        vec3 H = normalize(L + V);',
    '        float spec = pow(max(dot(norm, H), 0.0), shininess) * specStrength;',
    '        vec3 flashContrib = (albedo * ndl + vec3(spec) * 0.72) * uFlashColor * uFlashIntensity * beam * atten * 2.55;',
    '        color += flashContrib * mix(0.62, 1.0, ao);',
    '      }',
    '    }',
    '  }',
    '',
    '  // Up to 16 dynamic point lights (ceiling lamps, CRT, breakers, lasagnas, seals, lightning, Garfield)',
    '  for (int i = 0; i < 16; i++) {',
    '    if (i >= uNumLights) break;',
    '    vec3 lVec = uLightPos[i] - vWorldPos;',
    '    float d = length(lVec);',
    '    float rad = uLightRadius[i];',
    '    if (d < rad) {',
    '      vec3 L = lVec / max(d, 0.001);',
    '      float fall = 1.0 - d / rad;',
    '      float atten = (fall * fall) / (1.0 + 0.17 * d * d);',
    '      float ndl = max(dot(norm, L), 0.0);',
    '      vec3 H = normalize(L + V);',
    '      float spec = pow(max(dot(norm, H), 0.0), shininess) * specStrength;',
    '      color += (albedo * ndl + vec3(spec)) * uLightColor[i] * atten * mix(0.48, 1.0, ao);',
    '    }',
    '  }',
    '',
    '  // Optional predatory Fresnel silhouette rim (Nightmare Garfield)',
    '  float fresnel = pow(1.0 - max(dot(norm, V), 0.0), 3.0);',
    '  color += uRimColor * fresnel;',
    '',
    '  // Exponential horror distance fog',
    '  float fogFactor = 1.0 - exp(-pow(camDist * uFogDensity, 1.42));',
    '  fogFactor = clamp(fogFactor, 0.0, 0.985);',
    '  vec3 lit = mix(color, uFogColor, fogFactor);',
    '',
    '  // Emissive channel pierces darkness & mid-range fog (eyes, seals, CRT, bulbs)',
    '  lit += emissive * mix(1.0, 0.42, fogFactor);',
    '',
    '  fragColor = vec4(max(lit, vec3(0.0)), 1.0);',
    '}'
  ].join('\n');

  var PARTICLE_VS = [
    '#version 300 es',
    'precision highp float;',
    'layout(location = 0) in vec3 aPos;',
    'layout(location = 1) in vec4 aColor;',
    'layout(location = 2) in float aSize;',
    '',
    'uniform mat4 uViewProj;',
    'uniform float uProjScale;',
    '',
    'out vec4 vColor;',
    '',
    'void main() {',
    '  vec4 clip = uViewProj * vec4(aPos, 1.0);',
    '  gl_Position = clip;',
    '  vColor = aColor;',
    '  float depth = max(clip.w, 0.12);',
    '  gl_PointSize = clamp((aSize * uProjScale) / depth, 1.5, 42.0);',
    '}'
  ].join('\n');

  var PARTICLE_FS = [
    '#version 300 es',
    'precision highp float;',
    'in vec4 vColor;',
    'out vec4 fragColor;',
    '',
    'void main() {',
    '  vec2 d = gl_PointCoord - vec2(0.5);',
    '  float r = length(d);',
    '  if (r > 0.5) discard;',
    '  float soft = pow(1.0 - r * 2.0, 1.8);',
    '  fragColor = vec4(vColor.rgb * soft, vColor.a * soft);',
    '}'
  ].join('\n');

  var POST_VS = [
    '#version 300 es',
    'precision highp float;',
    'out vec2 vUV;',
    'void main() {',
    '  vec2 p = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);',
    '  vUV = p * 0.5 + 0.5;',
    '  gl_Position = vec4(p, 0.0, 1.0);',
    '}'
  ].join('\n');

  var POST_FS = [
    '#version 300 es',
    'precision highp float;',
    'in vec2 vUV;',
    'uniform sampler2D uSceneTex;',
    'uniform vec2 uTexelSize;',
    'uniform float uTime;',
    'uniform float uThreat;',
    'uniform float uHeartbeat;',
    'uniform float uJumpscare;',
    'uniform float uVhsEnabled;',
    'uniform float uGrainStrength;',
    'uniform float uLightning;',
    'uniform vec3 uFlashColor;',
    'uniform float uFlashAmt;',
    '',
    'out vec4 fragColor;',
    '',
    'float hash12(vec2 p) {',
    '  vec3 p3 = fract(vec3(p.xyx) * 0.1031);',
    '  p3 += dot(p3, p3.yzx + 33.33);',
    '  return fract((p3.x + p3.y) * p3.z);',
    '}',
    '',
    'vec3 acesToneMap(vec3 x) {',
    '  const float a = 2.51;',
    '  const float b = 0.03;',
    '  const float c = 2.43;',
    '  const float d = 0.59;',
    '  const float e = 0.14;',
    '  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);',
    '}',
    '',
    'vec3 brightExtract(vec3 c) {',
    '  float lum = dot(c, vec3(0.299, 0.587, 0.114));',
    '  float knee = smoothstep(0.62, 1.45, lum);',
    '  return c * knee;',
    '}',
    '',
    'void main() {',
    '  vec2 uv = vUV;',
    '  float terror = clamp(uThreat + uJumpscare * 1.4, 0.0, 1.6);',
    '',
    '  // VHS horizontal tracking tear & micro-jitter when terror / jumpscare spikes',
    '  if (uVhsEnabled > 0.5 && terror > 0.22) {',
    '    float band = floor(uv.y * 48.0);',
    '    float glitchNoise = hash12(vec2(band, floor(uTime * 18.0)));',
    '    float tearMask = step(0.93 - min(terror * 0.12, 0.18), glitchNoise);',
    '    float shift = (hash12(vec2(band * 1.7, uTime)) - 0.5) * 0.022 * terror * tearMask;',
    '    uv.x = clamp(uv.x + shift, 0.001, 0.999);',
    '  }',
    '',
    '  // Radial chromatic aberration scaling with threat & jumpscare',
    '  vec2 fromCenter = uv - vec2(0.5);',
    '  float distC = length(fromCenter);',
    '  float caAmt = (0.0011 + terror * 0.0048 + uJumpscare * 0.0085) * distC;',
    '  vec2 caOff = fromCenter * caAmt;',
    '  float r = texture(uSceneTex, clamp(uv + caOff, 0.001, 0.999)).r;',
    '  float g = texture(uSceneTex, uv).g;',
    '  float b = texture(uSceneTex, clamp(uv - caOff, 0.001, 0.999)).b;',
    '  vec3 col = vec3(r, g, b);',
    '',
    '  // Cheap 9-tap radial bright-pass bloom around glowing eyes, seals, sparks, CRT',
    '  vec3 bloom = brightExtract(col) * 0.22;',
    '  vec2 rad1 = uTexelSize * 2.4;',
    '  vec2 rad2 = uTexelSize * 5.2;',
    '  bloom += brightExtract(texture(uSceneTex, uv + vec2( rad1.x, 0.0)).rgb) * 0.11;',
    '  bloom += brightExtract(texture(uSceneTex, uv + vec2(-rad1.x, 0.0)).rgb) * 0.11;',
    '  bloom += brightExtract(texture(uSceneTex, uv + vec2(0.0,  rad1.y)).rgb) * 0.11;',
    '  bloom += brightExtract(texture(uSceneTex, uv + vec2(0.0, -rad1.y)).rgb) * 0.11;',
    '  bloom += brightExtract(texture(uSceneTex, uv + vec2( rad2.x,  rad2.y)).rgb) * 0.085;',
    '  bloom += brightExtract(texture(uSceneTex, uv + vec2(-rad2.x,  rad2.y)).rgb) * 0.085;',
    '  bloom += brightExtract(texture(uSceneTex, uv + vec2( rad2.x, -rad2.y)).rgb) * 0.085;',
    '  bloom += brightExtract(texture(uSceneTex, uv + vec2(-rad2.x, -rad2.y)).rgb) * 0.085;',
    '  col += bloom * 0.65;',
    '',
    '  // Exposure lift on storm lightning bolt',
    '  col *= (1.0 + uLightning * 0.55);',
    '',
    '  // ACES filmic tone mapping + moody psychological horror color grade',
    '  col = acesToneMap(col * 1.16);',
    '  // Slight desaturation & cool shadow / sickly warm highlight split-tone',
    '  float luma = dot(col, vec3(0.299, 0.587, 0.114));',
    '  col = mix(vec3(luma), col, 0.88 + uJumpscare * 0.2);',
    '  vec3 shadowTint = vec3(0.90, 0.96, 1.06);',
    '  vec3 hiTint = vec3(1.05, 0.99, 0.90);',
    '  col *= mix(shadowTint, hiTint, smoothstep(0.08, 0.72, luma));',
    '  // Heightened horror contrast curve',
    '  col = pow(clamp(col, 0.0, 1.0), vec3(1.06));',
    '',
    '  // Subtle analog scanlines & fine organic film grain (respects vhsEnabled)',
    '  if (uVhsEnabled > 0.5) {',
    '    float scanline = 1.0 - 0.045 * sin(gl_FragCoord.y * 1.55);',
    '    col *= scanline;',
    '  }',
    '  if (uGrainStrength > 0.005) {',
    '    float grain = (hash12(gl_FragCoord.xy + fract(uTime * 19.37) * 512.0) - 0.5);',
    '    col += grain * (0.045 + terror * 0.032) * uGrainStrength;',
    '  }',
    '',
    '  // Optical dark vignette + arterial crimson heartbeat pulse',
    '  float vig = smoothstep(0.95, 0.28, distC);',
    '  col *= mix(0.26, 1.0, vig);',
    '',
    '  float pulseEdge = smoothstep(0.32, 0.92, distC);',
    '  float heartTint = clamp(uHeartbeat * 0.55 + uThreat * 0.35 + uJumpscare * 0.8, 0.0, 1.15);',
    '  col = mix(col, col * vec3(1.25, 0.45, 0.42) + vec3(0.26, 0.015, 0.015), pulseEdge * heartTint * 0.65);',
    '',
    '  // Damage / jumpscare / lightning flash overlay',
    '  if (uFlashAmt > 0.001) {',
    '    col = mix(col, uFlashColor, clamp(uFlashAmt * 0.72, 0.0, 0.85));',
    '  }',
    '',
    '  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);',
    '}'
  ].join('\n');

  // =========================================================================
  // Internal Renderer State
  // =========================================================================
  var gl = null;
  var canvasEl = null;
  var levelRef = null;
  var scene3dRef = null;
  var width = 1280;
  var height = 720;

  var sceneProg = null, sceneLoc = null;
  var partProg = null, partLoc = null;
  var postProg = null, postLoc = null;
  var emptyVao = null;

  // Offscreen Pass 1 FBO
  var fbo = null;
  var fboColorTex = null;
  var fboDepthRb = null;
  var useFloatFbo = false;

  // GPU Texture Library & Meshes
  var gpuMats = {};
  var defaultTex = {};
  var staticMeshes = {};
  var dynMeshes = {};
  var garfieldGpu = {};
  var rigGpu = {};
  var rigMeshesUploaded = false;
  var rigTexturesUploaded = false;

  // Cached window positions for storm lightning bursts
  var windowLights = [];

  // Options & Camera FX
  var options = { vhsEnabled: true, grainStrength: 1.0, fov: 70 };
  var shakeIntensity = 0, shakeTimer = 0, shakeDur = 1;
  var flashR = 1, flashG = 1, flashB = 1, flashInt = 0, flashTimer = 0, flashDur = 1;

  // Reusable Matrix & Light Buffers (zero per-frame GC!)
  var viewMat = new Float32Array(16);
  var projMat = new Float32Array(16);
  var viewProjMat = new Float32Array(16);
  var identMat = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
  var identNorm = new Float32Array([1,0,0, 0,1,0, 0,0,1]);
  var tmpMat = new Float32Array(16);
  var tmpNorm = new Float32Array(9);

  var lightPosArr = new Float32Array(MAX_LIGHTS * 3);
  var lightColArr = new Float32Array(MAX_LIGHTS * 3);
  var lightRadArr = new Float32Array(MAX_LIGHTS);
  var lightCount = 0;

  // =========================================================================
  // 3D Particle System (Dust motes + Breaker sparks + Lasagna wisps)
  // =========================================================================
  var MAX_DUST = 180;
  var MAX_SPARKS = 140;
  var MAX_WISPS = 42;
  var MAX_PARTICLES = MAX_DUST + MAX_SPARKS + MAX_WISPS;

  var dust = [];
  var sparks = [];
  var wisps = [];
  var partPosBuf = null, partColBuf = null, partSizeBuf = null, partVao = null;
  var partPosData = new Float32Array(MAX_PARTICLES * 3);
  var partColData = new Float32Array(MAX_PARTICLES * 4);
  var partSizeData = new Float32Array(MAX_PARTICLES);
  var ambientSparkTimer = 0;

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  // =========================================================================
  // Matrix Math (Right-handed WebGL column-major)
  // =========================================================================
  function buildPerspective(out, fovDeg, aspect, near, far) {
    var rad = clamp(fovDeg || 70, 35, 110) * Math.PI / 180;
    var f = 1.0 / Math.tan(rad * 0.5);
    var nf = 1.0 / (near - far);
    out[0] = f / (aspect || 1.777); out[1] = 0; out[2] = 0; out[3] = 0;
    out[4] = 0; out[5] = f; out[6] = 0; out[7] = 0;
    out[8] = 0; out[9] = 0; out[10] = (far + near) * nf; out[11] = -1;
    out[12] = 0; out[13] = 0; out[14] = 2 * far * near * nf; out[15] = 0;
    return out;
  }

  function buildViewMatrix(out, camX, camY, camZ, yaw, pitch, roll) {
    var cp = Math.cos(pitch), sp = Math.sin(pitch);
    var cy = Math.cos(yaw), sy = Math.sin(yaw);

    // Forward look direction: yaw=0 -> +X, yaw=-PI/2 -> -Z, pitch>0 -> +Y
    var fx = cp * cy, fy = sp, fz = cp * sy;
    // Right vector: cross(fwd, (0,1,0)) normalized -> (-sin(yaw), 0, cos(yaw))
    var rx = -sy, ry = 0, rz = cy;
    // True up: cross(right, fwd)
    var ux = ry * fz - rz * fy;
    var uy = rz * fx - rx * fz;
    var uz = rx * fy - ry * fx;

    // Optional camera roll around forward axis
    if (roll) {
      var cr = Math.cos(roll), sr = Math.sin(roll);
      var nrx = rx * cr + ux * sr, nry = ry * cr + uy * sr, nrz = rz * cr + uz * sr;
      var nux = -rx * sr + ux * cr, nuy = -ry * sr + uy * cr, nuz = -rz * sr + uz * cr;
      rx = nrx; ry = nry; rz = nrz;
      ux = nux; uy = nuy; uz = nuz;
    }

    // Back = -fwd (+Z_view in OpenGL camera space)
    var bx = -fx, by = -fy, bz = -fz;

    out[0] = rx; out[1] = ux; out[2] = bx; out[3] = 0;
    out[4] = ry; out[5] = uy; out[6] = by; out[7] = 0;
    out[8] = rz; out[9] = uz; out[10] = bz; out[11] = 0;
    out[12] = -(rx * camX + ry * camY + rz * camZ);
    out[13] = -(ux * camX + uy * camY + uz * camZ);
    out[14] = -(bx * camX + by * camY + bz * camZ);
    out[15] = 1;
    return out;
  }

  function mat4Mul(out, a, b) {
    var a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
    var a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
    var a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
    var a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];
    for (var col = 0; col < 4; col++) {
      var i = col * 4;
      var b0 = b[i], b1 = b[i + 1], b2 = b[i + 2], b3 = b[i + 3];
      out[i]     = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
      out[i + 1] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
      out[i + 2] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
      out[i + 3] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;
    }
    return out;
  }

  function makeTransform(out, x, y, z, yaw, sx, sy, sz) {
    var c = yaw ? Math.cos(yaw) : 1;
    var s = yaw ? Math.sin(yaw) : 0;
    var xs = sx !== undefined ? sx : 1;
    var ys = sy !== undefined ? sy : 1;
    var zs = sz !== undefined ? sz : 1;
    out[0] = c * xs;  out[1] = 0;  out[2] = s * xs;  out[3] = 0;
    out[4] = 0;       out[5] = ys; out[6] = 0;       out[7] = 0;
    out[8] = -s * zs; out[9] = 0;  out[10] = c * zs; out[11] = 0;
    out[12] = x;      out[13] = y; out[14] = z;      out[15] = 1;
    return out;
  }

  // Exact 3x3 inverse-transpose of upper-left 3x3 of column-major mat4
  function computeNormalMat3(out, m) {
    var a00 = m[0], a01 = m[1], a02 = m[2];
    var a10 = m[4], a11 = m[5], a12 = m[6];
    var a20 = m[8], a21 = m[9], a22 = m[10];

    var b01 = a22 * a11 - a12 * a21;
    var b11 = -a22 * a10 + a12 * a20;
    var b21 = a21 * a10 - a11 * a20;

    var det = a00 * b01 + a01 * b11 + a02 * b21;
    if (Math.abs(det) < 1e-8) {
      out[0] = 1; out[1] = 0; out[2] = 0;
      out[3] = 0; out[4] = 1; out[5] = 0;
      out[6] = 0; out[7] = 0; out[8] = 1;
      return out;
    }
    var invDet = 1.0 / det;
    out[0] = b01 * invDet;
    out[1] = b11 * invDet;
    out[2] = b21 * invDet;
    out[3] = (-a22 * a01 + a02 * a21) * invDet;
    out[4] = (a22 * a00 - a02 * a20) * invDet;
    out[5] = (-a21 * a00 + a01 * a20) * invDet;
    out[6] = (a12 * a01 - a02 * a11) * invDet;
    out[7] = (-a12 * a00 + a02 * a10) * invDet;
    out[8] = (a11 * a00 - a01 * a10) * invDet;
    return out;
  }

  // =========================================================================
  // Shader Compilation & Texture Upload Helpers
  // =========================================================================
  function compileShader(type, src) {
    var sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      var log = gl.getShaderInfoLog(sh) || 'unknown shader error';
      gl.deleteShader(sh);
      throw new Error('Shader compile failed: ' + log);
    }
    return sh;
  }

  function linkProgram(vsSrc, fsSrc) {
    var vs = compileShader(gl.VERTEX_SHADER, vsSrc);
    var fs = compileShader(gl.FRAGMENT_SHADER, fsSrc);
    var prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      var log = gl.getProgramInfoLog(prog) || 'unknown link error';
      gl.deleteProgram(prog);
      throw new Error('Program link failed: ' + log);
    }
    return prog;
  }

  function makeSolidTex(r, g, b, a) {
    var tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([r, g, b, a]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    return tex;
  }

  var anisoExt = null;
  var maxAniso = 1;

  function uploadCanvasTex(source) {
    if (!source) return null;
    var tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    if (anisoExt && maxAniso > 1) {
      gl.texParameterf(gl.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, maxAniso);
    }
    return tex;
  }

  // Generate crisp procedural horror accent textures for synthetic materials
  function makeCanvas2D(w, h) {
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }

  function registerSyntheticMaterials() {
    // 1. emissive_eye: piercing glowing amber-crimson cat eye with vertical slit pupil!
    if (!gpuMats.emissive_eye) {
      var sz = 128;
      var ac = makeCanvas2D(sz, sz), actx = ac.getContext('2d');
      var ec = makeCanvas2D(sz, sz), ectx = ec.getContext('2d');

      // Dark blood-veined sclera base
      actx.fillStyle = '#1b0705';
      actx.fillRect(0, 0, sz, sz);
      var grad = actx.createRadialGradient(sz / 2, sz / 2, 4, sz / 2, sz / 2, sz * 0.44);
      grad.addColorStop(0.0, '#fff2a0');
      grad.addColorStop(0.28, '#ff9a1f');
      grad.addColorStop(0.62, '#d8360b');
      grad.addColorStop(0.86, '#5c0c06');
      grad.addColorStop(1.0, '#160403');
      actx.fillStyle = grad;
      actx.beginPath();
      actx.arc(sz / 2, sz / 2, sz * 0.46, 0, Math.PI * 2);
      actx.fill();

      // Radial demonic iris striations
      actx.strokeStyle = 'rgba(90, 12, 0, 0.42)';
      actx.lineWidth = 1.5;
      for (var i = 0; i < 28; i++) {
        var ang = (i / 28) * Math.PI * 2;
        actx.beginPath();
        actx.moveTo(sz / 2 + Math.cos(ang) * 12, sz / 2 + Math.sin(ang) * 12);
        actx.lineTo(sz / 2 + Math.cos(ang) * 52, sz / 2 + Math.sin(ang) * 52);
        actx.stroke();
      }
      // Razor-thin vertical feline slit pupil!
      actx.fillStyle = '#050101';
      actx.beginPath();
      actx.ellipse(sz / 2, sz / 2, sz * 0.055, sz * 0.34, 0, 0, Math.PI * 2);
      actx.fill();

      // Emissive map (blazing amber iris with dark slit pupil)
      ectx.drawImage(ac, 0, 0);
      gpuMats.emissive_eye = {
        albedo: uploadCanvasTex(ac),
        normal: defaultTex.normal,
        roughness: makeSolidTex(40, 40, 40, 255),
        emissive: uploadCanvasTex(ec)
      };
    }

    // 2. teeth_bone: yellowed stained ivory fangs/claws
    if (!gpuMats.teeth_bone) {
      var tc = makeCanvas2D(64, 64), tctx = tc.getContext('2d');
      var tg = tctx.createLinearGradient(0, 0, 0, 64);
      tg.addColorStop(0.0, '#6a4638');
      tg.addColorStop(0.25, '#c7b88d');
      tg.addColorStop(0.7, '#e6ddc2');
      tg.addColorStop(1.0, '#f3eedc');
      tctx.fillStyle = tg;
      tctx.fillRect(0, 0, 64, 64);
      gpuMats.teeth_bone = {
        albedo: uploadCanvasTex(tc),
        normal: defaultTex.normal,
        roughness: makeSolidTex(75, 75, 75, 255),
        emissive: makeSolidTex(28, 22, 16, 255)
      };
    }

    // 3. dark_iron: dark pitted forged iron for chains, hinges, lamp canopies, burners
    if (!gpuMats.dark_iron) {
      var ic = makeCanvas2D(64, 64), ictx = ic.getContext('2d');
      ictx.fillStyle = '#202124';
      ictx.fillRect(0, 0, 64, 64);
      for (var n = 0; n < 240; n++) {
        var rx = (n * 37) % 64, ry = (n * 53) % 64;
        ictx.fillStyle = (n % 5 === 0) ? 'rgba(92,46,28,0.45)' : 'rgba(55,60,68,0.35)';
        ictx.fillRect(rx, ry, 3, 2);
      }
      gpuMats.dark_iron = {
        albedo: uploadCanvasTex(ic),
        normal: defaultTex.normal,
        roughness: makeSolidTex(95, 95, 95, 255),
        emissive: defaultTex.emissive
      };
    }

    // 4. dark_glass: glossy moody specular glass (mirrors, oven window, washer drum)
    if (!gpuMats.dark_glass) {
      var gc = makeCanvas2D(64, 64), gctx = gc.getContext('2d');
      var gg = gctx.createLinearGradient(0, 0, 64, 64);
      gg.addColorStop(0, '#0a0f14');
      gg.addColorStop(0.5, '#17212a');
      gg.addColorStop(1, '#080c10');
      gctx.fillStyle = gg;
      gctx.fillRect(0, 0, 64, 64);
      gpuMats.dark_glass = {
        albedo: uploadCanvasTex(gc),
        normal: defaultTex.normal,
        roughness: makeSolidTex(24, 24, 24, 255),
        emissive: defaultTex.emissive
      };
    }

    // 5. light_bulb: warm frosted overhead bulb driven by live uEmissiveBoost
    if (!gpuMats.light_bulb) {
      gpuMats.light_bulb = {
        albedo: makeSolidTex(235, 224, 198, 255),
        normal: defaultTex.normal,
        roughness: makeSolidTex(60, 60, 60, 255),
        emissive: makeSolidTex(255, 222, 158, 255)
      };
    }

    // 6. wood_trim: rich dark espresso walnut baseboards, crown molding, doorframes, portrait frames
    if (!gpuMats.wood_trim) {
      var wc = makeCanvas2D(128, 128), wctx = wc.getContext('2d');
      wctx.fillStyle = '#24160e';
      wctx.fillRect(0, 0, 128, 128);
      for (var y = 0; y < 128; y += 2) {
        var shade = 26 + ((Math.sin(y * 0.45) * 8 + Math.cos(y * 1.1) * 5) | 0);
        wctx.fillStyle = 'rgb(' + (shade + 14) + ',' + (shade + 2) + ',' + Math.max(6, shade - 10) + ')';
        wctx.fillRect(0, y, 128, 2);
      }
      gpuMats.wood_trim = {
        albedo: uploadCanvasTex(wc),
        normal: (gpuMats.wood_wall && gpuMats.wood_wall.normal) || defaultTex.normal,
        roughness: makeSolidTex(112, 112, 112, 255),
        emissive: defaultTex.emissive
      };
    }
  }

  // =========================================================================
  // GPU Mesh Upload Helpers
  // =========================================================================
  function uploadMeshData(mesh) {
    if (!mesh || !mesh.pos || !mesh.indices || mesh.indices.length === 0) return null;
    var vao = gl.createVertexArray();
    gl.bindVertexArray(vao);

    var posBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.pos, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

    var normBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, normBuf);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.norm, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);

    var uvBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.uv, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0);

    var aoBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, aoBuf);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.ao, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 0, 0);

    var idxBuf = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);

    gl.bindVertexArray(null);
    return { vao: vao, count: mesh.indices.length, indexType: gl.UNSIGNED_INT };
  }

  function ensureGarfieldRigUploaded() {
    var rig = window.GARG && window.GARG.GarfieldRig;
    if (!rig || !gl) return false;

    // 1. Allocate dynamic VBOs/VAOs once for all rigged submeshes
    if (!rigMeshesUploaded && typeof rig.getSubmeshSpecs === 'function') {
      var specs = rig.getSubmeshSpecs() || [];
      rigGpu = {};
      for (var i = 0; i < specs.length; i++) {
        var sp = specs[i];
        if (!sp || !sp.indices || !sp.uv || !sp.ao) continue;
        var vao = gl.createVertexArray();
        gl.bindVertexArray(vao);

        var maxFloats = (sp.maxVerts || (sp.ao.length)) * 3;
        var posBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
        gl.bufferData(gl.ARRAY_BUFFER, maxFloats * 4, gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

        var normBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, normBuf);
        gl.bufferData(gl.ARRAY_BUFFER, maxFloats * 4, gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);

        var uvBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
        gl.bufferData(gl.ARRAY_BUFFER, sp.uv, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(2);
        gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0);

        var aoBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, aoBuf);
        gl.bufferData(gl.ARRAY_BUFFER, sp.ao, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(3);
        gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 0, 0);

        var idxBuf = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, sp.indices, gl.STATIC_DRAW);

        gl.bindVertexArray(null);
        var idxType = (sp.indices instanceof Uint16Array) ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT;
        rigGpu[sp.id] = {
          vao: vao,
          posBuf: posBuf,
          normBuf: normBuf,
          count: sp.indices.length,
          indexType: idxType
        };
      }
      rigMeshesUploaded = true;
    }

    // 2. Upload horror-graded PBR textures for GarfieldRig once decoded & ready
    if (!rigTexturesUploaded && typeof rig.isReady === 'function' && rig.isReady()) {
      var rTex = rig.textures || {};
      var rigKeys = ['garfield_model_torso', 'garfield_model_head', 'garfield_model_eye'];
      for (var k = 0; k < rigKeys.length; k++) {
        var mk = rigKeys[k];
        var sm = rTex[mk];
        if (!sm) continue;
        gpuMats[mk] = {
          albedo: uploadCanvasTex(sm.albedo) || defaultTex.albedo,
          normal: uploadCanvasTex(sm.normal) || defaultTex.normal,
          roughness: uploadCanvasTex(sm.roughness) || defaultTex.roughness,
          emissive: uploadCanvasTex(sm.emissive) || defaultTex.emissive
        };
      }
      rigTexturesUploaded = true;
    }

    return rigMeshesUploaded && rigTexturesUploaded;
  }

  function uploadMeshGroup(group) {
    if (!group) return null;
    if (group.pos instanceof Float32Array) {
      return uploadMeshData(group);
    }
    var out = {};
    for (var k in group) {
      if (group.hasOwnProperty(k)) {
        var gm = uploadMeshData(group[k]);
        if (gm) out[k] = gm;
      }
    }
    return out;
  }

  // =========================================================================
  // Offscreen Pass 1 Framebuffer Setup
  // =========================================================================
  function rebuildFBO() {
    if (!gl) return;
    if (fbo) gl.deleteFramebuffer(fbo);
    if (fboColorTex) gl.deleteTexture(fboColorTex);
    if (fboDepthRb) gl.deleteRenderbuffer(fboDepthRb);

    fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);

    fboColorTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, fboColorTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    if (useFloatFbo) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, fboColorTex, 0);

    fboDepthRb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, fboDepthRb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, width, height);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, fboDepthRb);

    var status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (status !== gl.FRAMEBUFFER_COMPLETE && useFloatFbo) {
      // Safe fallback to RGBA8 on drivers without half-float FBO support
      useFloatFbo = false;
      gl.bindTexture(gl.TEXTURE_2D, fboColorTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('Offscreen framebuffer incomplete (status=' + status + ')');
    }
  }

  // =========================================================================
  // Particle Initialization & Per-Frame Update
  // =========================================================================
  function initParticles() {
    dust.length = 0;
    sparks.length = 0;
    wisps.length = 0;

    for (var i = 0; i < MAX_DUST; i++) {
      dust.push({
        x: (Math.random() - 0.5) * 11,
        y: 0.25 + Math.random() * 2.75,
        z: (Math.random() - 0.5) * 11,
        vx: (Math.random() - 0.5) * 0.14,
        vy: 0.02 + Math.random() * 0.06,
        vz: (Math.random() - 0.5) * 0.14,
        seed: Math.random() * 6.283,
        size: 0.018 + Math.random() * 0.024
      });
    }

    partVao = gl.createVertexArray();
    gl.bindVertexArray(partVao);

    partPosBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, partPosBuf);
    gl.bufferData(gl.ARRAY_BUFFER, partPosData.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

    partColBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, partColBuf);
    gl.bufferData(gl.ARRAY_BUFFER, partColData.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);

    partSizeBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, partSizeBuf);
    gl.bufferData(gl.ARRAY_BUFFER, partSizeData.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 0, 0);

    gl.bindVertexArray(null);
  }

  function spawnSparks(x, y, z, count) {
    var n = Math.min(count || 12, 48);
    for (var i = 0; i < n; i++) {
      if (sparks.length >= MAX_SPARKS) sparks.shift();
      var ang = Math.random() * Math.PI * 2;
      var spd = 0.9 + Math.random() * 2.8;
      var hot = Math.random() > 0.35;
      sparks.push({
        x: x + (Math.random() - 0.5) * 0.12,
        y: y + (Math.random() - 0.5) * 0.16,
        z: z + (Math.random() - 0.5) * 0.12,
        vx: Math.cos(ang) * spd,
        vy: 0.7 + Math.random() * 2.4,
        vz: Math.sin(ang) * spd,
        life: 0.40 + Math.random() * 0.58,
        maxLife: 0.98,
        r: hot ? 0.72 : 1.0,
        g: hot ? 0.92 : 0.78,
        b: hot ? 1.0 : 0.30,
        size: 0.048 + Math.random() * 0.042
      });
    }
  }

  function updateAndDrawParticles(dt, time, camX, camY, camZ, flash, powerOn, level, oven) {
    var pCount = 0;

    function pushP(x, y, z, r, g, b, a, size) {
      if (pCount >= MAX_PARTICLES) return;
      var i3 = pCount * 3, i4 = pCount * 4;
      partPosData[i3] = x; partPosData[i3 + 1] = y; partPosData[i3 + 2] = z;
      partColData[i4] = r; partColData[i4 + 1] = g; partColData[i4 + 2] = b; partColData[i4 + 3] = a;
      partSizeData[pCount] = size;
      pCount++;
    }

    // 1. Drifting atmospheric dust motes illuminated inside the flashlight cone!
    var fOn = flash && flash.on && (flash.intensity || 0) > 0.02;
    var fpx = fOn ? flash.x : 0, fpy = fOn ? flash.y : 0, fpz = fOn ? flash.z : 0;
    var fdx = fOn ? flash.dirX : 0, fdy = fOn ? flash.dirY : 0, fdz = fOn ? flash.dirZ : 1;
    var fInt = fOn ? (flash.intensity || 1.0) : 0;

    for (var i = 0; i < dust.length; i++) {
      var m = dust[i];
      m.x += (m.vx + Math.sin(time * 0.7 + m.seed) * 0.04) * dt;
      m.y += (m.vy + Math.cos(time * 0.5 + m.seed) * 0.02) * dt;
      m.z += (m.vz + Math.cos(time * 0.6 + m.seed) * 0.04) * dt;

      // Wrap smoothly inside an 11m box around player
      var dx = m.x - camX, dz = m.z - camZ;
      if (dx > 5.5) m.x -= 11.0; else if (dx < -5.5) m.x += 11.0;
      if (dz > 5.5) m.z -= 11.0; else if (dz < -5.5) m.z += 11.0;
      if (m.y > 3.05) m.y = 0.2; else if (m.y < 0.15) m.y = 2.95;

      var alpha = powerOn ? 0.06 : 0.015;
      var cr = 0.72, cg = 0.76, cb = 0.84;

      if (fOn) {
        var tx = m.x - fpx, ty = m.y - fpy, tz = m.z - fpz;
        var dist = Math.sqrt(tx * tx + ty * ty + tz * tz);
        if (dist > 0.25 && dist < 11.0) {
          var cone = (tx * fdx + ty * fdy + tz * fdz) / dist;
          if (cone > 0.85) {
            var coneMask = clamp((cone - 0.85) / 0.14, 0, 1);
            var distMask = (1.0 - dist / 11.0);
            alpha += coneMask * distMask * fInt * 0.44;
            cr = 1.0; cg = 0.91; cb = 0.74;
          }
        }
      }
      if (alpha > 0.022) {
        pushP(m.x, m.y, m.z, cr, cg, cb, Math.min(alpha, 0.65), m.size);
      }
    }

    // 2. Ambient sparks dribbling from tripped breakers during blackouts
    if (!powerOn && level && level.breakers && level.breakers.length > 0) {
      ambientSparkTimer -= dt;
      if (ambientSparkTimer <= 0) {
        ambientSparkTimer = 0.42 + Math.random() * 0.65;
        var br = level.breakers[(Math.random() * level.breakers.length) | 0];
        var bnx = (typeof br.normalX === 'number') ? br.normalX : 0;
        var bnz = (typeof br.normalZ === 'number') ? br.normalZ : (bnx === 0 ? 1 : 0);
        spawnSparks(br.x + bnx * 0.18, br.y, br.z + bnz * 0.18, 7);
      }
    }

    // Update & emit active electrical sparks
    for (var s = sparks.length - 1; s >= 0; s--) {
      var sp = sparks[s];
      sp.life -= dt;
      if (sp.life <= 0) {
        sparks.splice(s, 1);
        continue;
      }
      sp.vy -= 7.2 * dt;
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.z += sp.vz * dt;
      if (sp.y < 0.02) {
        sp.y = 0.02;
        sp.vy *= -0.35;
        sp.vx *= 0.6;
        sp.vz *= 0.6;
      }
      var fade = clamp(sp.life / 0.45, 0, 1);
      pushP(sp.x, sp.y, sp.z, sp.r * 2.2, sp.g * 2.2, sp.b * 2.2, fade, sp.size);
    }

    // 3. Eerie rising warm oven wisps over uncollected ingredients & active/done kitchen oven
    if (level && level.ingredients) {
      for (var li = 0; li < level.ingredients.length; li++) {
        var ing = level.ingredients[li];
        if (ing.state !== 'world') continue;
        for (var w = 0; w < 3; w++) {
          var phase = (time * 0.50 + li * 0.37 + w * 0.33) % 1.0;
          var wy = ing.y + 0.14 + phase * 0.38;
          var wx = ing.x + Math.sin(time * 2.0 + w * 2.1 + li) * 0.08;
          var wz = ing.z + Math.cos(time * 1.8 + w * 2.3 + li) * 0.08;
          var wa = Math.sin(phase * Math.PI) * 0.30;
          var wr = ing.type === 'tomato' ? 1.25 : (ing.type === 'cheese' ? 1.15 : 1.2);
          var wg = ing.type === 'tomato' ? 0.32 : (ing.type === 'cheese' ? 1.02 : 0.72);
          var wb = ing.type === 'tomato' ? 0.22 : (ing.type === 'cheese' ? 0.55 : 0.24);
          pushP(wx, wy, wz, wr, wg, wb, wa, 0.032 + phase * 0.018);
        }
      }
    }
    if (oven && level && level.oven && (oven.state === 'DONE' || (oven.state === 'BAKING' && powerOn))) {
      var ov = level.oven;
      var wispCount = oven.state === 'DONE' ? 12 : 7;
      for (var ow = 0; ow < wispCount; ow++) {
        var oPhase = (time * (oven.state === 'DONE' ? 0.65 : 0.50) + ow * (1 / wispCount)) % 1.0;
        var owy = ov.y + 0.12 + oPhase * (oven.state === 'DONE' ? 0.92 : 0.62);
        var owx = ov.x + Math.sin(time * 2.3 + ow * 1.7) * 0.18;
        var owz = ov.z + Math.cos(time * 2.0 + ow * 1.9) * 0.16;
        var owa = Math.sin(oPhase * Math.PI) * (oven.state === 'DONE' ? 0.56 : 0.38);
        pushP(owx, owy, owz, 1.35, 0.76, 0.26, owa, 0.048 + oPhase * 0.036);
      }
    }

    if (pCount === 0) return;

    gl.useProgram(partProg);
    gl.uniformMatrix4fv(partLoc.uViewProj, false, viewProjMat);
    gl.uniform1f(partLoc.uProjScale, height * 0.55);

    gl.bindVertexArray(partVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, partPosBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, partPosData.subarray(0, pCount * 3));
    gl.bindBuffer(gl.ARRAY_BUFFER, partColBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, partColData.subarray(0, pCount * 4));
    gl.bindBuffer(gl.ARRAY_BUFFER, partSizeBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, partSizeData.subarray(0, pCount));

    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.drawArrays(gl.POINTS, 0, pCount);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.bindVertexArray(null);
  }

  // =========================================================================
  // Dynamic 16-Light Selection Each Frame
  // =========================================================================
  function pushLight(x, y, z, r, g, b, radius) {
    if (lightCount >= MAX_LIGHTS) return;
    var i3 = lightCount * 3;
    lightPosArr[i3] = x; lightPosArr[i3 + 1] = y; lightPosArr[i3 + 2] = z;
    lightColArr[i3] = r; lightColArr[i3 + 1] = g; lightColArr[i3 + 2] = b;
    lightRadArr[lightCount] = radius;
    lightCount++;
  }

  function computeRoomLightFlicker(cl, time, powerLevel, powerFlicker, garfield) {
    if (powerLevel <= 0.01) return 0;
    var seed = cl.flickerSeed || 1.0;
    var base = (cl.baseIntensity || 1.0) * powerLevel * powerFlicker;
    // Organic subtle haunted bulb buzz + occasional sharp flicker dip
    var wave = 0.92 + 0.08 * Math.sin(time * (3.7 + seed * 0.4) + seed * 3.1);
    var dip = (Math.sin(time * (13.3 + seed) + seed * 7.0) > 0.965) ? 0.42 : 1.0;
    // Supernatural horror tell: ceiling bulbs flicker violently when Garfield stalks underneath!
    if (garfield) {
      var dx = garfield.x - cl.x, dz = garfield.z - cl.z;
      var gd = Math.sqrt(dx * dx + dz * dz);
      if (gd < 5.0 && garfield.state !== 'DORMANT') {
        var prox = 1.0 - gd / 5.0;
        var strobe = (Math.sin(time * (28.0 + seed * 3.0)) > 0.15) ? 1.0 : (0.12 + 0.3 * (1.0 - prox));
        dip *= (1.0 - prox * 0.75) + prox * 0.75 * strobe;
      }
    }
    return base * wave * dip;
  }

  // =========================================================================
  // Draw Helper for Bound Scene Shader
  // =========================================================================
  function bindMaterial(matName) {
    var m = gpuMats[matName] || gpuMats.hall_wall || defaultTex.mat;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, m.albedo || defaultTex.albedo);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, m.normal || defaultTex.normal);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, m.roughness || defaultTex.roughness);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, m.emissive || defaultTex.emissive);
    gl.uniform1f(sceneLoc.uCrtMode, matName === 'crt_static' ? 1.0 : 0.0);
  }

  function drawGpuMesh(gpuMesh, matName, modelMat, normalMat, emissiveBoost, tint, rimR, rimG, rimB) {
    if (!gpuMesh) return;
    bindMaterial(matName);
    gl.uniformMatrix4fv(sceneLoc.uModel, false, modelMat);
    gl.uniformMatrix3fv(sceneLoc.uNormalMat, false, normalMat);
    gl.uniform1f(sceneLoc.uEmissiveBoost, emissiveBoost !== undefined ? emissiveBoost : 1.0);
    if (tint) {
      gl.uniform3f(sceneLoc.uTint, tint[0], tint[1], tint[2]);
    } else {
      gl.uniform3f(sceneLoc.uTint, 1.0, 1.0, 1.0);
    }
    gl.uniform3f(sceneLoc.uRimColor, rimR || 0, rimG || 0, rimB || 0);
    gl.bindVertexArray(gpuMesh.vao);
    gl.drawElements(gl.TRIANGLES, gpuMesh.count, gpuMesh.indexType || gl.UNSIGNED_INT, 0);
  }

  function drawMeshGroup(group, modelMat, normalMat, emissiveBoost, tint) {
    if (!group) return;
    for (var k in group) {
      if (group.hasOwnProperty(k)) {
        drawGpuMesh(group[k], k, modelMat, normalMat, emissiveBoost, tint, 0, 0, 0);
      }
    }
  }

  // =========================================================================
  // PUBLIC API
  // =========================================================================
  function init(canvas, level, textures, scene3d) {
    try {
      canvasEl = canvas;
      levelRef = level;
      scene3dRef = scene3d || GARG.Scene3D;

      if (!canvasEl) return { ok: false, error: 'Missing WebGL canvas element.' };
      if (!scene3dRef) return { ok: false, error: 'Scene3D module not loaded.' };

      gl = canvasEl.getContext('webgl2', {
        antialias: false,
        alpha: false,
        depth: true,
        stencil: false,
        powerPreference: 'high-performance',
        preserveDrawingBuffer: true
      });
      if (!gl) {
        return { ok: false, error: 'WebGL2 context could not be created in this browser.' };
      }

      anisoExt = gl.getExtension('EXT_texture_filter_anisotropic') ||
                 gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
      if (anisoExt) {
        maxAniso = Math.min(8, gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 4);
      }
      useFloatFbo = !!gl.getExtension('EXT_color_buffer_float');

      // Compile & link all 3 WebGL2 programs
      sceneProg = linkProgram(SCENE_VS, SCENE_FS);
      sceneLoc = {
        uModel: gl.getUniformLocation(sceneProg, 'uModel'),
        uNormalMat: gl.getUniformLocation(sceneProg, 'uNormalMat'),
        uViewProj: gl.getUniformLocation(sceneProg, 'uViewProj'),
        uUVOffset: gl.getUniformLocation(sceneProg, 'uUVOffset'),
        uAlbedo: gl.getUniformLocation(sceneProg, 'uAlbedo'),
        uNormal: gl.getUniformLocation(sceneProg, 'uNormal'),
        uRoughness: gl.getUniformLocation(sceneProg, 'uRoughness'),
        uEmissive: gl.getUniformLocation(sceneProg, 'uEmissive'),
        uTint: gl.getUniformLocation(sceneProg, 'uTint'),
        uEmissiveBoost: gl.getUniformLocation(sceneProg, 'uEmissiveBoost'),
        uNormalScale: gl.getUniformLocation(sceneProg, 'uNormalScale'),
        uRimColor: gl.getUniformLocation(sceneProg, 'uRimColor'),
        uCrtMode: gl.getUniformLocation(sceneProg, 'uCrtMode'),
        uTime: gl.getUniformLocation(sceneProg, 'uTime'),
        uCamPos: gl.getUniformLocation(sceneProg, 'uCamPos'),
        uAmbientColor: gl.getUniformLocation(sceneProg, 'uAmbientColor'),
        uFogColor: gl.getUniformLocation(sceneProg, 'uFogColor'),
        uFogDensity: gl.getUniformLocation(sceneProg, 'uFogDensity'),
        uFlashOn: gl.getUniformLocation(sceneProg, 'uFlashOn'),
        uFlashPos: gl.getUniformLocation(sceneProg, 'uFlashPos'),
        uFlashDir: gl.getUniformLocation(sceneProg, 'uFlashDir'),
        uFlashColor: gl.getUniformLocation(sceneProg, 'uFlashColor'),
        uFlashIntensity: gl.getUniformLocation(sceneProg, 'uFlashIntensity'),
        uNumLights: gl.getUniformLocation(sceneProg, 'uNumLights'),
        uLightPos: gl.getUniformLocation(sceneProg, 'uLightPos'),
        uLightColor: gl.getUniformLocation(sceneProg, 'uLightColor'),
        uLightRadius: gl.getUniformLocation(sceneProg, 'uLightRadius')
      };

      partProg = linkProgram(PARTICLE_VS, PARTICLE_FS);
      partLoc = {
        uViewProj: gl.getUniformLocation(partProg, 'uViewProj'),
        uProjScale: gl.getUniformLocation(partProg, 'uProjScale')
      };

      postProg = linkProgram(POST_VS, POST_FS);
      postLoc = {
        uSceneTex: gl.getUniformLocation(postProg, 'uSceneTex'),
        uTexelSize: gl.getUniformLocation(postProg, 'uTexelSize'),
        uTime: gl.getUniformLocation(postProg, 'uTime'),
        uThreat: gl.getUniformLocation(postProg, 'uThreat'),
        uHeartbeat: gl.getUniformLocation(postProg, 'uHeartbeat'),
        uJumpscare: gl.getUniformLocation(postProg, 'uJumpscare'),
        uVhsEnabled: gl.getUniformLocation(postProg, 'uVhsEnabled'),
        uGrainStrength: gl.getUniformLocation(postProg, 'uGrainStrength'),
        uLightning: gl.getUniformLocation(postProg, 'uLightning'),
        uFlashColor: gl.getUniformLocation(postProg, 'uFlashColor'),
        uFlashAmt: gl.getUniformLocation(postProg, 'uFlashAmt')
      };

      emptyVao = gl.createVertexArray();

      // Bind static sampler units once per program
      gl.useProgram(sceneProg);
      gl.uniform1i(sceneLoc.uAlbedo, 0);
      gl.uniform1i(sceneLoc.uNormal, 1);
      gl.uniform1i(sceneLoc.uRoughness, 2);
      gl.uniform1i(sceneLoc.uEmissive, 3);
      gl.uniform1f(sceneLoc.uNormalScale, 1.0);
      gl.uniform2f(sceneLoc.uUVOffset, 0, 0);

      gl.useProgram(postProg);
      gl.uniform1i(postLoc.uSceneTex, 0);

      // Default 1x1 fallback textures
      defaultTex.albedo = makeSolidTex(155, 150, 145, 255);
      defaultTex.normal = makeSolidTex(128, 128, 255, 255);
      defaultTex.roughness = makeSolidTex(195, 195, 195, 255);
      defaultTex.emissive = makeSolidTex(0, 0, 0, 255);
      defaultTex.mat = {
        albedo: defaultTex.albedo,
        normal: defaultTex.normal,
        roughness: defaultTex.roughness,
        emissive: defaultTex.emissive
      };

      // Upload all PBR materials from GARG.Textures.mats
      gpuMats = {};
      var srcMats = (textures && textures.mats) ? textures.mats : {};
      for (var mk in srcMats) {
        if (!srcMats.hasOwnProperty(mk)) continue;
        var sm = srcMats[mk];
        if (!sm) continue;
        gpuMats[mk] = {
          albedo: uploadCanvasTex(sm.albedo) || defaultTex.albedo,
          normal: uploadCanvasTex(sm.normal) || defaultTex.normal,
          roughness: uploadCanvasTex(sm.roughness) || defaultTex.roughness,
          emissive: uploadCanvasTex(sm.emissive) || defaultTex.emissive
        };
      }
      registerSyntheticMaterials();

      // Build & upload static world geometry
      staticMeshes = {};
      var worldGeo = scene3dRef.buildStaticWorld(level);
      for (var wk in worldGeo) {
        if (worldGeo.hasOwnProperty(wk)) {
          var gm = uploadMeshData(worldGeo[wk]);
          if (gm) staticMeshes[wk] = gm;
        }
      }

      // Build & upload dynamic reusable meshes + Nightmare Garfield parts
      var dynRaw = scene3dRef.buildDynamicMeshes();
      dynMeshes = {
        doorPanel: uploadMeshGroup(dynRaw.doorPanel),
        lasagna: uploadMeshGroup(dynRaw.lasagna),
        ing_pasta: uploadMeshGroup(dynRaw.ing_pasta),
        ing_tomato: uploadMeshGroup(dynRaw.ing_tomato),
        ing_cheese: uploadMeshGroup(dynRaw.ing_cheese),
        ing_meat: uploadMeshGroup(dynRaw.ing_meat),
        ovenWindowGlow: uploadMeshData(dynRaw.ovenWindowGlow),
        battery: uploadMeshGroup(dynRaw.battery),
        odie: uploadMeshGroup(dynRaw.odie),
        exitSeal: uploadMeshGroup(dynRaw.exitSeal),
        exitChains: uploadMeshGroup(dynRaw.exitChains),
        lightBulb: uploadMeshData(dynRaw.lightBulb),
        portraitCorrupted: uploadMeshData(dynRaw.portraitCorrupted)
      };

      garfieldGpu = {};
      var gp = dynRaw.garfieldParts || {};
      for (var pk in gp) {
        if (gp.hasOwnProperty(pk)) {
          var partMesh = uploadMeshData(gp[pk]);
          if (partMesh) garfieldGpu[pk] = partMesh;
        }
      }

      // Upload real rigged 3D Garfield dynamic submeshes & PBR textures if already ready
      rigMeshesUploaded = false;
      rigTexturesUploaded = false;
      ensureGarfieldRigUploaded();

      // Cache stormy night window positions facing open floor for storm lightning bursts
      windowLights = [];
      if (level && level.grid) {
        var W = level.W || 30, H = level.H || 30;
        var dirs = [[0, 1], [0, -1], [1, 0], [-1, 0]];
        for (var gz = 0; gz < H; gz++) {
          for (var gx = 0; gx < W; gx++) {
            if (level.grid[gz][gx] !== 7) continue;
            for (var d = 0; d < 4; d++) {
              var ox = gx + dirs[d][0], oz = gz + dirs[d][1];
              if (ox >= 0 && ox < W && oz >= 0 && oz < H && level.grid[oz][ox] === 0) {
                windowLights.push({ x: ox + 0.5, y: 1.75, z: oz + 0.5 });
                break;
              }
            }
          }
        }
      }

      initParticles();
      resize();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  }

  function resize() {
    if (!gl || !canvasEl) return;
    var cw = canvasEl.clientWidth || window.innerWidth || 1280;
    var ch = canvasEl.clientHeight || window.innerHeight || 720;
    var dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    var rw = Math.max(320, Math.round(cw * dpr));
    var rh = Math.max(180, Math.round(ch * dpr));

    // Cap internal render target cleanly at max 1280x720 while preserving aspect ratio
    var scale = Math.min(1.0, 1280 / rw, 720 / rh);
    rw = Math.max(320, Math.round(rw * scale));
    rh = Math.max(180, Math.round(rh * scale));

    if (rw !== width || rh !== height || !fbo) {
      width = rw;
      height = rh;
      canvasEl.width = width;
      canvasEl.height = height;
      rebuildFBO();
    }
  }

  function setOptions(opts) {
    if (!opts) return;
    if (typeof opts.vhsEnabled === 'boolean') options.vhsEnabled = opts.vhsEnabled;
    if (typeof opts.grainStrength === 'number') options.grainStrength = clamp(opts.grainStrength, 0, 2);
    if (typeof opts.fov === 'number') options.fov = clamp(opts.fov, 45, 105);
  }

  function triggerShake(intensity, duration) {
    shakeIntensity = Math.max(shakeIntensity, intensity || 0.5);
    shakeDur = Math.max(0.05, duration || 0.4);
    shakeTimer = Math.max(shakeTimer, shakeDur);
  }

  function triggerFlash(r, g, b, intensity, duration) {
    flashR = r; flashG = g; flashB = b;
    flashInt = Math.max(flashInt, intensity || 0.8);
    flashDur = Math.max(0.05, duration || 0.4);
    flashTimer = Math.max(flashTimer, flashDur);
  }

  function render(frameState) {
    if (!gl || !fbo || !frameState) return;
    var dt = clamp(frameState.dt || 0.016, 0, 0.08);
    var time = frameState.time || 0;
    var level = frameState.level || levelRef;
    var cam = frameState.cam || { x: 14.5, y: 1.62, z: 25, yaw: -Math.PI / 2, pitch: 0, roll: 0, fov: 70 };
    var flash = frameState.flashlight || { on: false };
    var power = frameState.power || { on: true, level: 1.0, flicker: 1.0 };
    var lightning = clamp(frameState.lightning || 0, 0, 1.5);
    var threat = clamp(frameState.threat || 0, 0, 1);
    var heartbeat = clamp(frameState.heartbeat || 0, 0, 1);
    var damageFlash = clamp(frameState.damageFlash || 0, 0, 1);
    var oven = frameState.oven || null;
    var progressFrac = clamp(
      frameState.progressFrac !== undefined ? frameState.progressFrac : ((frameState.lasagnaCount || 0) / 6),
      0, 1
    );
    var doorUnlocked = !!frameState.doorUnlocked;
    var jumpscareT = clamp(frameState.jumpscareT || 0, 0, 1);
    var garfield = frameState.garfield || null;
    var WALL_H = (level && level.WALL_H) || 3.2;

    // Update camera shake & flash timers
    var shakeX = 0, shakeY = 0, shakeRoll = 0;
    if (shakeTimer > 0) {
      shakeTimer = Math.max(0, shakeTimer - dt);
      var sFrac = (shakeTimer / shakeDur) * shakeIntensity;
      shakeX = Math.sin(time * 57.0) * 0.032 * sFrac;
      shakeY = Math.cos(time * 63.0) * 0.032 * sFrac;
      shakeRoll = Math.sin(time * 41.0) * 0.06 * sFrac;
      if (shakeTimer <= 0) shakeIntensity = 0;
    }

    var activeFlashAmt = damageFlash * 0.65;
    var activeFR = 0.72, activeFG = 0.04, activeFB = 0.04;
    if (flashTimer > 0) {
      flashTimer = Math.max(0, flashTimer - dt);
      var fAmt = (flashTimer / flashDur) * flashInt;
      if (fAmt > activeFlashAmt) {
        activeFlashAmt = fAmt;
        activeFR = flashR; activeFG = flashG; activeFB = flashB;
      }
      if (flashTimer <= 0) flashInt = 0;
    }

    // Build camera matrices (near=0.045 keeps close-up jumpscare claws/teeth unclipped!)
    var fov = cam.fov || options.fov || 70;
    var camX = cam.x + shakeX;
    var camY = cam.y + shakeY;
    var camZ = cam.z;
    buildPerspective(projMat, fov, width / height, 0.045, 58.0);
    buildViewMatrix(viewMat, camX, camY, camZ, cam.yaw || 0, cam.pitch || 0, (cam.roll || 0) + shakeRoll);
    mat4Mul(viewProjMat, projMat, viewMat);

    // -----------------------------------------------------------------------
    // Build Dynamic 16-Light Array
    // -----------------------------------------------------------------------
    lightCount = 0;
    var pLevel = clamp(power.level !== undefined ? power.level : (power.on ? 1 : 0), 0, 1);
    var pFlick = power.flicker !== undefined ? power.flicker : 1.0;

    // 1. Nearest room ceiling lights (up to 6 closest to camera)
    var roomBulbs = [];
    if (level && level.rooms) {
      var candRooms = [];
      for (var ri = 0; ri < level.rooms.length; ri++) {
        var cl = level.rooms[ri].ceilingLight;
        if (!cl) continue;
        var lum = computeRoomLightFlicker(cl, time, pLevel, pFlick, garfield);
        var rdx = cl.x - camX, rdz = cl.z - camZ;
        var d2 = rdx * rdx + rdz * rdz;
        roomBulbs.push({ cl: cl, lum: lum });
        if (lum > 0.02) {
          candRooms.push({ cl: cl, lum: lum, d2: d2 });
        }
      }
      candRooms.sort(function (a, b) { return a.d2 - b.d2; });
      for (var ci = 0; ci < candRooms.length && ci < 6; ci++) {
        var c = candRooms[ci];
        var col = c.cl.color || [1.0, 0.82, 0.56];
        var gain = c.lum * 1.75;
        pushLight(c.cl.x, WALL_H - 0.34, c.cl.z, col[0] * gain, col[1] * gain, col[2] * gain, 11.2);
      }
    }

    // 2. Living Room CRT TV flickering cold static cyan glow
    if (level && level.crtTv) {
      var tv = level.crtTv;
      var tvFlick = (0.76 + 0.24 * Math.sin(time * 23.0)) * (power.on ? 1.0 : 0.68);
      var tvFx = Math.cos(tv.yaw || 0), tvFz = Math.sin(tv.yaw || 0);
      pushLight(tv.x + tvFx * 0.42, (tv.y || 0.72) + 0.26, tv.z + tvFz * 0.42,
        0.48 * tvFlick, 0.92 * tvFlick, 1.35 * tvFlick, 7.2);
    }

    // 3. Breaker Box LED & Blackout Alarm / Spark Lights
    if (level && level.breakers) {
      for (var bi = 0; bi < level.breakers.length; bi++) {
        var br = level.breakers[bi];
        var bx = br.x + (br.normalX || 0) * 0.28;
        var bz = br.z + (br.normalZ || 0) * 0.28;
        if (power.on) {
          pushLight(bx, br.y, bz, 0.14, 0.65, 0.26, 2.2);
        } else {
          var alarm = 0.55 + 0.45 * Math.sin(time * 6.5 + bi * 2.0);
          var sparkPop = (Math.sin(time * 37.0 + bi * 5.0) > 0.92) ? 1.4 : 0.0;
          pushLight(bx, br.y, bz,
            1.15 * alarm + sparkPop * 0.6,
            0.14 * alarm + sparkPop * 0.85,
            0.08 * alarm + sparkPop * 1.1,
            3.8);
        }
      }
    }

    // 4. Nearest uncollected Ingredients (up to 3 within 11m: subtle warm glow!)
    if (level && level.ingredients) {
      var candIng = [];
      for (var li = 0; li < level.ingredients.length; li++) {
        var l = level.ingredients[li];
        if (l.state !== 'world') continue;
        var ldx = l.x - camX, ldz = l.z - camZ;
        var ld2 = ldx * ldx + ldz * ldz;
        if (ld2 < 121) candIng.push({ l: l, d2: ld2, i: li });
      }
      candIng.sort(function (a, b) { return a.d2 - b.d2; });
      for (var lj = 0; lj < candIng.length && lj < 3; lj++) {
        var lp = candIng[lj].l;
        var pulse = 0.88 + 0.14 * Math.sin(time * 3.0 + candIng[lj].i * 1.7);
        if (lp.type === 'tomato') {
          pushLight(lp.x, lp.y + 0.25, lp.z, 0.56 * pulse, 0.18 * pulse, 0.10 * pulse, 2.7);
        } else if (lp.type === 'cheese') {
          pushLight(lp.x, lp.y + 0.25, lp.z, 0.50 * pulse, 0.42 * pulse, 0.20 * pulse, 2.7);
        } else if (lp.type === 'meat') {
          pushLight(lp.x, lp.y + 0.25, lp.z, 0.52 * pulse, 0.22 * pulse, 0.14 * pulse, 2.7);
        } else {
          pushLight(lp.x, lp.y + 0.25, lp.z, 0.54 * pulse, 0.34 * pulse, 0.12 * pulse, 2.7);
        }
      }
    }

    // 5. Kitchen Oven baking / finished lasagna glow
    if (level && level.oven && oven) {
      var ovL = level.oven;
      if (oven.state === 'DONE') {
        var dPulse = 1.0 + 0.22 * Math.sin(time * 4.2);
        pushLight(ovL.x, ovL.y + 0.38, ovL.z + 0.42, 1.35 * dPulse, 0.72 * dPulse, 0.22 * dPulse, 6.2);
      } else if (oven.state === 'BAKING' && power.on) {
        var bPulse = 0.88 + 0.18 * Math.sin(time * 8.5) * Math.cos(time * 3.7);
        pushLight(ovL.x, ovL.y - 0.25, ovL.z + 0.65, 1.45 * bPulse, 0.58 * bPulse, 0.14 * bPulse, 5.8);
      } else if (oven.state === 'READY_TO_START') {
        var rPulse = 0.82 + 0.18 * Math.sin(time * 3.4);
        pushLight(ovL.x, ovL.y + 0.30, ovL.z + 0.45, 0.62 * rPulse, 0.34 * rPulse, 0.12 * rPulse, 3.6);
      }
    }

    // 6. Storm Lightning Window Bursts
    if (lightning > 0.03 && windowLights.length > 0) {
      var bestW = windowLights[0], bestWd = Infinity;
      for (var wi = 0; wi < windowLights.length; wi++) {
        var wl = windowLights[wi];
        var wd = (wl.x - camX) * (wl.x - camX) + (wl.z - camZ) * (wl.z - camZ);
        if (wd < bestWd) { bestWd = wd; bestW = wl; }
      }
      pushLight(bestW.x, bestW.y, bestW.z, 1.4 * lightning, 1.65 * lightning, 2.2 * lightning, 14.0);
    }

    // 7. Nightmare Garfield Hellish Presence Under-Glow (especially during HUNT/ENRAGED/Jumpscare!)
    if (jumpscareT > 0) {
      var cfX = Math.cos(cam.pitch || 0) * Math.cos(cam.yaw || 0);
      var cfY = Math.sin(cam.pitch || 0);
      var cfZ = Math.cos(cam.pitch || 0) * Math.sin(cam.yaw || 0);
      pushLight(camX + cfX * 0.22, camY + cfY * 0.22 - 0.12, camZ + cfZ * 0.22,
        2.1, 0.58, 0.22, 3.2);
    } else if (garfield && garfield.state !== 'DORMANT') {
      var gGlow = 0.22 + (garfield.eyeFlare || 0) * 0.45 + threat * 0.42;
      pushLight(garfield.x, 1.55, garfield.z, 1.05 * gGlow, 0.24 * gGlow, 0.07 * gGlow, 3.4);
    }

    // -----------------------------------------------------------------------
    // PASS 1 — Render 3D Horror World into Offscreen FBO
    // -----------------------------------------------------------------------
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, width, height);

    // Mood-adaptive fog & ambient colors
    var fogR = 0.014 + 0.018 * pLevel + threat * 0.022 + lightning * 0.06;
    var fogG = 0.017 + 0.021 * pLevel - threat * 0.005 + lightning * 0.075;
    var fogB = 0.026 + 0.028 * pLevel - threat * 0.006 + lightning * 0.11;
    var fogDensity = 0.125 - 0.040 * pLevel + threat * 0.018;

    var ambR = 0.011 + 0.042 * pLevel + lightning * 0.18;
    var ambG = 0.013 + 0.044 * pLevel + lightning * 0.21;
    var ambB = 0.019 + 0.056 * pLevel + lightning * 0.28;

    gl.clearColor(fogR, fogG, fogB, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.frontFace(gl.CCW);

    gl.useProgram(sceneProg);
    gl.uniformMatrix4fv(sceneLoc.uViewProj, false, viewProjMat);
    gl.uniform3f(sceneLoc.uCamPos, camX, camY, camZ);
    gl.uniform3f(sceneLoc.uAmbientColor, ambR, ambG, ambB);
    gl.uniform3f(sceneLoc.uFogColor, fogR, fogG, fogB);
    gl.uniform1f(sceneLoc.uFogDensity, fogDensity);
    gl.uniform1f(sceneLoc.uTime, time);

    // Flashlight uniforms (shifts warm tungsten -> dying amber as battery drains)
    var bat = clamp(flash.battery !== undefined ? flash.battery : 1.0, 0, 1);
    var fColR = 1.0;
    var fColG = 0.66 + 0.29 * clamp(bat * 2.2, 0, 1);
    var fColB = 0.34 + 0.50 * clamp(bat * 2.2, 0, 1);
    gl.uniform1f(sceneLoc.uFlashOn, flash.on ? 1.0 : 0.0);
    gl.uniform3f(sceneLoc.uFlashPos, flash.x || camX, flash.y || camY, flash.z || camZ);
    gl.uniform3f(sceneLoc.uFlashDir, flash.dirX || 0, flash.dirY || 0, flash.dirZ !== undefined ? flash.dirZ : -1);
    gl.uniform3f(sceneLoc.uFlashColor, fColR, fColG, fColB);
    gl.uniform1f(sceneLoc.uFlashIntensity, flash.intensity !== undefined ? flash.intensity : 1.0);

    // Upload dynamic point lights
    gl.uniform1i(sceneLoc.uNumLights, lightCount);
    if (lightCount > 0) {
      gl.uniform3fv(sceneLoc.uLightPos, lightPosArr);
      gl.uniform3fv(sceneLoc.uLightColor, lightColArr);
      gl.uniform1fv(sceneLoc.uLightRadius, lightRadArr);
    }

    // 1. Static House Geometry (walls, baseboards, crown, doorframes, floors, ceilings, props, CRT, breakers, portraits)
    for (var smKey in staticMeshes) {
      if (!staticMeshes.hasOwnProperty(smKey)) continue;
      var eBoost = 1.0;
      if (smKey === 'window_night') eBoost = 0.85 + lightning * 4.5;
      else if (smKey === 'breaker') eBoost = power.on ? 0.9 : (1.5 + 0.9 * Math.sin(time * 7.0));
      else if (smKey === 'exit_door') eBoost = 0.25;
      drawGpuMesh(staticMeshes[smKey], smKey, identMat, identNorm, eBoost, null, 0, 0, 0);
    }

    // 2. Interactive Hinged Interior Doors
    if (level && level.doors && dynMeshes.doorPanel) {
      for (var di = 0; di < level.doors.length; di++) {
        var d = level.doors[di];
        var baseAng = (d.axis === 'z') ? (Math.PI * 0.5) : 0.0;
        var swing = (d.openFrac || 0) * (d.openDir || 1) * 1.48;
        makeTransform(tmpMat, d.hingeX, 0, d.hingeZ, baseAng + swing, 1, 1, 1);
        computeNormalMat3(tmpNorm, tmpMat);
        drawMeshGroup(dynMeshes.doorPanel, tmpMat, tmpNorm, 1.0, null);
      }
    }

    // 3. World Ingredients + Kitchen Oven Pan & Baking Window Glow
    if (level && level.ingredients) {
      for (var li2 = 0; li2 < level.ingredients.length; li2++) {
        var ing2 = level.ingredients[li2];
        if (ing2.state !== 'world') continue;
        var ingMesh = dynMeshes['ing_' + ing2.type] || dynMeshes.lasagna;
        if (!ingMesh) continue;
        makeTransform(tmpMat, ing2.x, ing2.y, ing2.z, li2 * 0.85, 1, 1, 1);
        computeNormalMat3(tmpNorm, tmpMat);
        var ingEmiss = 0.38 + 0.10 * Math.sin(time * 3.0 + li2 * 1.4);
        drawMeshGroup(ingMesh, tmpMat, tmpNorm, ingEmiss, null);
      }
    }
    if (level && level.oven && oven) {
      var ovObj = level.oven;
      // Render lasagna pan on top of oven once at least 1 ingredient is deposited
      if ((oven.depositedTotal > 0 || oven.state === 'DONE') && dynMeshes.lasagna) {
        var panY = ovObj.y + 0.005;
        makeTransform(tmpMat, ovObj.x, panY, ovObj.z + 0.05, 0, 1, 1, 1);
        computeNormalMat3(tmpNorm, tmpMat);
        var panEm = oven.state === 'DONE'
          ? (0.72 + 0.18 * Math.sin(time * 3.6))
          : (oven.state === 'READY_TO_START' ? (0.35 + 0.08 * Math.sin(time * 3.2)) : 0.15);
        drawMeshGroup(dynMeshes.lasagna, tmpMat, tmpNorm, panEm, null);
      }
      // Glowing front oven glass window when actively baking with power ON
      if (oven.state === 'BAKING' && power.on && dynMeshes.ovenWindowGlow) {
        makeTransform(tmpMat, ovObj.x, 0.43, ovObj.z + 0.452, 0, 1, 1, 1);
        computeNormalMat3(tmpNorm, tmpMat);
        var ovEm = 1.65 + 0.35 * Math.sin(time * 7.2);
        drawGpuMesh(dynMeshes.ovenWindowGlow, 'lasagna', tmpMat, tmpNorm, ovEm, [1.3, 0.72, 0.24], 0, 0, 0);
      }
    }

    // 4. Uncollected Spare Batteries
    if (level && level.batteries && dynMeshes.battery) {
      for (var bti = 0; bti < level.batteries.length; bti++) {
        var bt = level.batteries[bti];
        if (bt.taken) continue;
        makeTransform(tmpMat, bt.x, bt.y, bt.z, bti * 1.1, 1, 1, 1);
        computeNormalMat3(tmpNorm, tmpMat);
        drawMeshGroup(dynMeshes.battery, tmpMat, tmpNorm, 0.45, null);
      }
    }

    // 5. Creepy Stone Odie Figurine (silently turns toward player when off-screen!)
    if (level && level.odie && dynMeshes.odie) {
      var od = level.odie;
      makeTransform(tmpMat, od.x, od.y || 0, od.z, od.yaw || 0, 1, 1, 1);
      computeNormalMat3(tmpNorm, tmpMat);
      drawMeshGroup(dynMeshes.odie, tmpMat, tmpNorm, 0.2, null);
    }

    // 6. Front Exit Door Chains (permanently sealed atmospheric barrier)
    if (level && level.exitDoor) {
      var exd = level.exitDoor;
      var ez = exd.z - 0.052;
      if (!doorUnlocked && dynMeshes.exitChains) {
        makeTransform(tmpMat, exd.x, 0, ez, 0, 1, 1, 1);
        computeNormalMat3(tmpNorm, tmpMat);
        drawMeshGroup(dynMeshes.exitChains, tmpMat, tmpNorm, 0.1, null);
      }
      if (dynMeshes.exitSeal) {
        for (var si = 0; si < 6; si++) {
          var sAng = (si / 6) * Math.PI * 2 - Math.PI * 0.5;
          var sx = exd.x + Math.cos(sAng) * 0.27;
          var sy = 1.56 + Math.sin(sAng) * 0.27;
          makeTransform(tmpMat, sx, sy, ez - 0.004, 0, 1, 1, 1);
          computeNormalMat3(tmpNorm, tmpMat);
          drawMeshGroup(dynMeshes.exitSeal, tmpMat, tmpNorm, 0.02, [0.28, 0.28, 0.32]);
        }
      }
    }

    // 7. Live Flickering Ceiling Light Bulbs
    if (dynMeshes.lightBulb) {
      for (var rbi = 0; rbi < roomBulbs.length; rbi++) {
        var rb = roomBulbs[rbi];
        makeTransform(tmpMat, rb.cl.x, WALL_H - 0.21, rb.cl.z, 0, 1, 1, 1);
        computeNormalMat3(tmpNorm, tmpMat);
        var bCol = rb.cl.color || [1.0, 0.85, 0.6];
        var bTint = rb.lum > 0.02 ? bCol : [0.25, 0.25, 0.28];
        drawGpuMesh(dynMeshes.lightBulb, 'light_bulb', tmpMat, tmpNorm, rb.lum * 2.8, bTint, 0, 0, 0);
      }
    }

    // 8. Corrupted Wall Portraits (scratched glowing eyes progressively from progressFrac >= 0.45!)
    if (level && level.portraits && dynMeshes.portraitCorrupted && progressFrac >= 0.45) {
      var corruptLimit = progressFrac >= 0.82 ? level.portraits.length : Math.max(1, Math.round(progressFrac * level.portraits.length));
      for (var pti = 0; pti < level.portraits.length; pti++) {
        var pt = level.portraits[pti];
        if (pti >= corruptLimit && !pt.corrupted) continue;
        var pnx = (typeof pt.normalX === 'number') ? pt.normalX : 0;
        var pnz = (typeof pt.normalZ === 'number') ? pt.normalZ : (pnx === 0 ? 1 : 0);
        var pyaw = Math.atan2(pnz, pnx);
        makeTransform(tmpMat, pt.x + pnx * 0.036, pt.y || 1.65, pt.z + pnz * 0.036, pyaw, 1, 1, 1);
        computeNormalMat3(tmpNorm, tmpMat);
        drawGpuMesh(dynMeshes.portraitCorrupted, 'portrait_corrupted', tmpMat, tmpNorm, 1.85, null, 0, 0, 0);
      }
    }

    // When jumpscare is active, render room-depth particles BEFORE clearing depth for close-up Garfield
    if (jumpscareT > 0) {
      updateAndDrawParticles(dt, time, camX, camY, camZ, flash, power.on, level, oven);
      gl.useProgram(sceneProg);
    }

    // 9. Skinned 3D Garfield (real rigged OBJ via GARG.GarfieldRig; procedural Scene3D fallback)
    if (garfield) {
      var gInput = {
        x: garfield.x,
        y: garfield.y || 0,
        z: garfield.z,
        yaw: garfield.yaw || 0,
        speed: garfield.speed || 0,
        state: garfield.state || 'STALK',
        alert: garfield.alert || 0,
        threat: threat,
        jawOpen: garfield.jawOpen || 0,
        eyeFlare: garfield.eyeFlare || 0,
        action: garfield.action || null,
        actionT: garfield.actionT || 0,
        jumpscareT: jumpscareT,
        cam: { x: camX, y: camY, z: camZ, yaw: cam.yaw || 0, pitch: cam.pitch || 0 }
      };

      // Clear depth right before jumpscare Garfield so walls/furniture NEVER slice through his lunge!
      if (jumpscareT > 0) {
        gl.clear(gl.DEPTH_BUFFER_BIT);
      }

      var rig = window.GARG && window.GARG.GarfieldRig;
      var useRealRig = !!(rig && typeof rig.isReady === 'function' && rig.isReady() && ensureGarfieldRigUploaded());
      var rimAmt = jumpscareT > 0 ? 0.52 : (0.09 + threat * 0.34);

      if (useRealRig) {
        var rigDraws = rig.skinFrame(gInput, time, dt) || [];
        var furHorrorTint = [0.76, 0.72, 0.68];
        var eyeHorrorTint = [0.72, 0.68, 0.66];
        for (var rdi = 0; rdi < rigDraws.length; rdi++) {
          var item = rigDraws[rdi];
          var rgm = item && rigGpu[item.id];
          if (!rgm || !item.pos || !item.norm || !item.modelMatrix) continue;
          gl.bindBuffer(gl.ARRAY_BUFFER, rgm.posBuf);
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, item.pos);
          gl.bindBuffer(gl.ARRAY_BUFFER, rgm.normBuf);
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, item.norm);
          computeNormalMat3(tmpNorm, item.modelMatrix);
          var isEyeMat = (item.mat === 'garfield_model_eye');
          var scaledEmiss = isEyeMat ? (item.emissiveBoost * 0.48) : item.emissiveBoost;
          drawGpuMesh(
            rgm, item.mat, item.modelMatrix, tmpNorm,
            scaledEmiss, isEyeMat ? eyeHorrorTint : furHorrorTint,
            rimAmt * 0.92, rimAmt * 0.16, rimAmt * 0.06
          );
        }
      } else if (scene3dRef && typeof scene3dRef.computeGarfieldTransforms === 'function') {
        var gDraws = scene3dRef.computeGarfieldTransforms(gInput, time);
        for (var gi = 0; gi < gDraws.length; gi++) {
          var gd = gDraws[gi];
          var gMesh = garfieldGpu[gd.partName];
          if (!gMesh) continue;
          computeNormalMat3(tmpNorm, gd.matrix);
          drawGpuMesh(
            gMesh, gd.mat, gd.matrix, tmpNorm,
            gd.emissiveBoost, gd.tint,
            rimAmt * 0.95, rimAmt * 0.16, rimAmt * 0.06
          );
        }
      }
    }

    // Pass 1.5: 3D Additive Particles (flashlight dust motes, breaker sparks, oven wisps)
    if (jumpscareT <= 0) {
      updateAndDrawParticles(dt, time, camX, camY, camZ, flash, power.on, level, oven);
    }

    // -----------------------------------------------------------------------
    // PASS 2 — Full-Screen Horror Post-Processing (Bloom, ACES, VHS, Vignette)
    // -----------------------------------------------------------------------
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);

    gl.useProgram(postProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, fboColorTex);

    gl.uniform2f(postLoc.uTexelSize, 1.0 / width, 1.0 / height);
    gl.uniform1f(postLoc.uTime, time);
    gl.uniform1f(postLoc.uThreat, threat);
    gl.uniform1f(postLoc.uHeartbeat, heartbeat);
    gl.uniform1f(postLoc.uJumpscare, jumpscareT);
    gl.uniform1f(postLoc.uVhsEnabled, options.vhsEnabled ? 1.0 : 0.0);
    gl.uniform1f(postLoc.uGrainStrength, options.grainStrength);
    gl.uniform1f(postLoc.uLightning, lightning);
    gl.uniform3f(postLoc.uFlashColor, activeFR, activeFG, activeFB);
    gl.uniform1f(postLoc.uFlashAmt, activeFlashAmt);

    gl.bindVertexArray(emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  return {
    init: init,
    resize: resize,
    setOptions: setOptions,
    triggerShake: triggerShake,
    triggerFlash: triggerFlash,
    spawnSparks: spawnSparks,
    render: render
  };
})();
