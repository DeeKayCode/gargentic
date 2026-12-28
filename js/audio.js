// GARGENTIC - audio.js
// 100% procedural WebAudio 3D Spatial Horror Audio Engine.
// Zero external files, lazy AudioContext, HRTF spatialization, dark hallway reverb.
window.GARG = window.GARG || {};

GARG.Audio = (function () {
  'use strict';

  // ---- Audio Graph State ----
  var ctx = null;
  var masterGain = null;
  var compressor = null;
  var pauseDuckGain = null;
  var ambienceBus = null;
  var sfxBus = null;
  var uiBus = null;
  var reverbNode = null;
  var reverbSend = null;
  var reverbWet = null;

  // Shared pre-generated buffers (never re-allocated per sound)
  var buffers = {
    white: null,
    pinkStereo: null,
    brown: null,
    crackle: null,
    reverbIR: null
  };
  var curves = {
    softClip: null,
    harshClip: null
  };

  // Continuous ambience nodes
  var amb = null;

  // User/runtime state
  var volume = 0.85;
  var muted = false;
  var paused = false;
  var audioUnavailable = false;

  // Tracked listener pose for unscripted spatialized house creaks
  var listenerPos = { x: 15, y: 1.65, z: 24, yaw: -Math.PI / 2, pitch: 0 };

  // Dynamic rhythm & cooldown state
  var heartBeatAccum = 0;
  var heartPulse = 0;
  var heartDubPending = false;
  var heartDubTimer = 0;
  var heartDubStrength = 0.65;

  var pantAccum = 0;
  var pantInhale = false;

  var creakTimer = 14 + Math.random() * 14;
  var lastSightingTime = -999;
  var lastRepairTickTime = -999;
  var lastAggravateTime = -999;
  var lastPowerOn = true;
  var humFlickerPhase = 0;
  var rngSeed = 0x5f3759df;

  // ---- Utilities ----
  function clamp(v, lo, hi) {
    if (typeof v !== 'number' || !isFinite(v)) return lo;
    return v < lo ? lo : v > hi ? hi : v;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function randRange(lo, hi) {
    return lo + Math.random() * (hi - lo);
  }

  // Deterministic PRNG for repeatable impulse responses & textures
  function nextRand() {
    rngSeed = (rngSeed * 1664525 + 1013904223) >>> 0;
    return rngSeed / 4294967296;
  }

  function now() {
    return ctx ? ctx.currentTime : 0;
  }

  function isLive() {
    return !!(ctx && masterGain && !audioUnavailable);
  }

  function canPlayWorld() {
    return isLive() && !muted;
  }

  function safeDisconnect(nodes) {
    if (!nodes) return;
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (!n) continue;
      try { n.disconnect(); } catch (e) {}
    }
  }

  // Attach automatic cleanup when a terminal source finishes playing
  function bindCleanup(source, nodes) {
    if (!source) return;
    try {
      source.onended = function () {
        safeDisconnect(nodes);
      };
    } catch (e) {
      // Fallback timer cleanup if onended is unsupported
      try {
        setTimeout(function () { safeDisconnect(nodes); }, 4000);
      } catch (e2) {}
    }
  }

  function safeSetParam(param, value, t) {
    if (!param) return;
    try {
      if (typeof param.setValueAtTime === 'function') {
        param.setValueAtTime(value, t);
      } else {
        param.value = value;
      }
    } catch (e) {}
  }

  function safeRamp(param, value, t, isExp) {
    if (!param) return;
    try {
      if (isExp && typeof param.exponentialRampToValueAtTime === 'function') {
        param.exponentialRampToValueAtTime(Math.max(0.0001, value), t);
      } else if (typeof param.linearRampToValueAtTime === 'function') {
        param.linearRampToValueAtTime(value, t);
      } else {
        param.value = value;
      }
    } catch (e) {}
  }

  function smoothTarget(param, target, timeConst) {
    if (!param || !ctx) return;
    var t = ctx.currentTime;
    try {
      if (typeof param.setTargetAtTime === 'function') {
        param.setTargetAtTime(target, t, timeConst);
      } else {
        param.value = target;
      }
    } catch (e) {}
  }

  function applyMasterGain(instant) {
    if (!masterGain || !ctx) return;
    var target = muted ? 0.0 : volume;
    if (instant) {
      try { masterGain.gain.cancelScheduledValues(ctx.currentTime); } catch (e) {}
      safeSetParam(masterGain.gain, target, ctx.currentTime);
    } else {
      smoothTarget(masterGain.gain, target, 0.03);
    }
  }

  function applyPauseDuck() {
    if (!pauseDuckGain || !ctx) return;
    smoothTarget(pauseDuckGain.gain, paused ? 0.12 : 1.0, 0.12);
    if (reverbWet) {
      smoothTarget(reverbWet.gain, paused ? 0.06 : 0.22, 0.16);
    }
  }

  // ---- WaveShaper Curves ----
  function makeSoftClipCurve(amount) {
    var samples = 1024;
    var curve = new Float32Array(samples);
    var k = amount || 3.2;
    for (var i = 0; i < samples; i++) {
      var x = (i * 2) / samples - 1;
      curve[i] = Math.tanh ? Math.tanh(x * k) : (x * k) / (1 + Math.abs(x * k));
    }
    return curve;
  }

  function makeHarshClipCurve(drive) {
    var samples = 1024;
    var curve = new Float32Array(samples);
    var k = drive || 28;
    for (var i = 0; i < samples; i++) {
      var x = (i * 2) / samples - 1;
      var y = ((3 + k) * x * 20 * (Math.PI / 180)) / (Math.PI + k * Math.abs(x));
      curve[i] = y < -1 ? -1 : y > 1 ? 1 : y;
    }
    return curve;
  }

  // ---- Pre-generated Noise & Impulse Response Buffers ----
  function buildBuffers() {
    var sr = ctx.sampleRate || 44100;

    // 1. White noise (2.0s mono)
    var wLen = Math.floor(sr * 2.0);
    var wBuf = ctx.createBuffer(1, wLen, sr);
    var wData = wBuf.getChannelData(0);
    for (var i = 0; i < wLen; i++) {
      wData[i] = Math.random() * 2 - 1;
    }
    buffers.white = wBuf;

    // 2. Stereo Pink noise (4.0s) via Paul Kellet's filter for silky rain & room tone
    var pLen = Math.floor(sr * 4.0);
    var pBuf = ctx.createBuffer(2, pLen, sr);
    for (var ch = 0; ch < 2; ch++) {
      var pData = pBuf.getChannelData(ch);
      var b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (var j = 0; j < pLen; j++) {
        var white = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        pData[j] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
        b6 = white * 0.115926;
      }
      // Subtle crossfade at loop seam so looping is click-free
      var fade = Math.min(2048, (pLen / 8) | 0);
      for (var f = 0; f < fade; f++) {
        var alpha = f / fade;
        pData[f] = pData[f] * alpha + pData[pLen - fade + f] * (1 - alpha);
      }
    }
    buffers.pinkStereo = pBuf;

    // 3. Brown noise (3.0s mono) for rolling thunder & deep impact rumble
    var bLen = Math.floor(sr * 3.0);
    var bBuf = ctx.createBuffer(1, bLen, sr);
    var bData = bBuf.getChannelData(0);
    var lastOut = 0;
    for (var k = 0; k < bLen; k++) {
      var wn = Math.random() * 2 - 1;
      bData[k] = (lastOut + 0.024 * wn) / 1.024;
      lastOut = bData[k];
      bData[k] *= 3.2;
      if (bData[k] > 1) bData[k] = 1;
      else if (bData[k] < -1) bData[k] = -1;
    }
    buffers.brown = bBuf;

    // 4. Crackle noise (1.0s mono) for electrical arcs, wood splinters, claw scrapes
    var cLen = Math.floor(sr * 1.0);
    var cBuf = ctx.createBuffer(1, cLen, sr);
    var cData = cBuf.getChannelData(0);
    for (var m = 0; m < cLen; m++) {
      var r = Math.random();
      if (r > 0.992) {
        cData[m] = (Math.random() * 2 - 1) * 1.0;
      } else if (r > 0.965) {
        cData[m] = (Math.random() * 2 - 1) * 0.45;
      } else {
        cData[m] = (Math.random() * 2 - 1) * 0.04;
      }
    }
    buffers.crackle = cBuf;

    // 5. Procedural 1.6s Dark Hallway Impulse Response (stereo, bandpassed exp decay)
    var irDur = 1.6;
    var irLen = Math.floor(sr * irDur);
    var irBuf = ctx.createBuffer(2, irLen, sr);
    rngSeed = 0x1337c0de;
    var earlyTimes = [0.011, 0.023, 0.037, 0.052, 0.071, 0.098, 0.132];
    for (var irc = 0; irc < 2; irc++) {
      var ir = irBuf.getChannelData(irc);
      var lpState = 0;
      var hpPrev = 0, hpState = 0;
      for (var n = 0; n < irLen; n++) {
        var tt = n / irLen;
        var raw = nextRand() * 2 - 1;
        // Exponential decay with slightly darker tail (highs damp over distance)
        var decay = Math.pow(1 - tt, 2.75) * Math.exp(-tt * 3.1);
        var sample = raw * decay;

        // One-pole lowpass darkening over time (~3800Hz down to ~950Hz)
        var damp = lerp(0.32, 0.09, tt);
        lpState += damp * (sample - lpState);

        // One-pole highpass (~140Hz) to keep reverb from muddying sub-bass
        hpState = 0.975 * (hpState + lpState - hpPrev);
        hpPrev = lpState;

        ir[n] = hpState * 0.85;
      }
      // Inject subtle asymmetric hallway early reflections
      for (var e = 0; e < earlyTimes.length; e++) {
        var idx = Math.floor((earlyTimes[e] + (irc === 1 ? 0.004 : 0) + (nextRand() - 0.5) * 0.003) * sr);
        if (idx > 0 && idx < irLen) {
          var amp = 0.34 * Math.pow(0.74, e) * (e % 2 === 0 ? 1 : -0.8);
          ir[idx] += amp;
          if (idx + 1 < irLen) ir[idx + 1] += amp * 0.45;
          if (idx + 2 < irLen) ir[idx + 2] -= amp * 0.2;
        }
      }
    }
    buffers.reverbIR = irBuf;

    curves.softClip = makeSoftClipCurve(3.4);
    curves.harshClip = makeHarshClipCurve(32);
  }

  // ---- AudioContext & Master Bus Initialization ----
  function initContext() {
    if (audioUnavailable) return false;
    if (ctx) return true;
    try {
      var AC = (typeof window !== 'undefined') && (window.AudioContext || window.webkitAudioContext);
      if (!AC) {
        audioUnavailable = true;
        return false;
      }
      ctx = new AC();

      // Master compressor protects ears from jumpscare/thunder clipping
      compressor = ctx.createDynamicsCompressor();
      safeSetParam(compressor.threshold, -12, 0);
      safeSetParam(compressor.knee, 18, 0);
      safeSetParam(compressor.ratio, 8, 0);
      safeSetParam(compressor.attack, 0.004, 0);
      safeSetParam(compressor.release, 0.22, 0);

      masterGain = ctx.createGain();
      safeSetParam(masterGain.gain, muted ? 0 : volume, 0);

      pauseDuckGain = ctx.createGain();
      safeSetParam(pauseDuckGain.gain, paused ? 0.12 : 1.0, 0);

      ambienceBus = ctx.createGain();
      safeSetParam(ambienceBus.gain, 1.0, 0);

      sfxBus = ctx.createGain();
      safeSetParam(sfxBus.gain, 1.0, 0);

      uiBus = ctx.createGain();
      safeSetParam(uiBus.gain, 1.0, 0);

      buildBuffers();

      // Dark hallway convolution reverb send (~22% wet mix)
      reverbSend = ctx.createGain();
      safeSetParam(reverbSend.gain, 1.0, 0);

      reverbNode = ctx.createConvolver();
      reverbNode.buffer = buffers.reverbIR;

      reverbWet = ctx.createGain();
      safeSetParam(reverbWet.gain, paused ? 0.06 : 0.22, 0);

      reverbSend.connect(reverbNode);
      reverbNode.connect(reverbWet);
      reverbWet.connect(pauseDuckGain);

      ambienceBus.connect(pauseDuckGain);
      sfxBus.connect(pauseDuckGain);
      pauseDuckGain.connect(masterGain);
      uiBus.connect(masterGain);

      masterGain.connect(compressor);
      compressor.connect(ctx.destination);

      // Initialize listener orientation safely
      applyListener(listenerPos.x, listenerPos.y, listenerPos.z, listenerPos.yaw, listenerPos.pitch);

      return true;
    } catch (e) {
      audioUnavailable = true;
      ctx = null;
      return false;
    }
  }

  // ---- Spatial Audio Helpers ----
  function applyListener(x, y, z, yaw, pitch) {
    if (!ctx || !ctx.listener) return;
    var L = ctx.listener;
    var t = ctx.currentTime;
    var fx = Math.cos(pitch) * Math.cos(yaw);
    var fy = Math.sin(pitch);
    var fz = Math.cos(pitch) * Math.sin(yaw);

    try {
      if (L.positionX && typeof L.positionX.setValueAtTime === 'function') {
        L.positionX.setValueAtTime(x, t);
        L.positionY.setValueAtTime(y, t);
        L.positionZ.setValueAtTime(z, t);
      } else if (typeof L.setPosition === 'function') {
        L.setPosition(x, y, z);
      }
    } catch (e) {}

    try {
      if (L.forwardX && typeof L.forwardX.setValueAtTime === 'function') {
        L.forwardX.setValueAtTime(fx, t);
        L.forwardY.setValueAtTime(fy, t);
        L.forwardZ.setValueAtTime(fz, t);
        L.upX.setValueAtTime(0, t);
        L.upY.setValueAtTime(1, t);
        L.upZ.setValueAtTime(0, t);
      } else if (typeof L.setOrientation === 'function') {
        L.setOrientation(fx, fy, fz, 0, 1, 0);
      }
    } catch (e) {}
  }

  function createPanner3D(x, y, z, opts) {
    var p = ctx.createPanner();
    try { p.panningModel = 'HRTF'; } catch (e) { p.panningModel = 'equalpower'; }
    try { p.distanceModel = 'inverse'; } catch (e) {}
    p.refDistance = (opts && opts.refDistance) || 1.6;
    p.maxDistance = (opts && opts.maxDistance) || 26;
    p.rolloffFactor = (opts && opts.rolloffFactor) || 1.35;

    var t = ctx.currentTime;
    var py = (typeof y === 'number' && isFinite(y)) ? y : 1.1;
    var px = (typeof x === 'number' && isFinite(x)) ? x : listenerPos.x;
    var pz = (typeof z === 'number' && isFinite(z)) ? z : listenerPos.z;
    try {
      if (p.positionX && typeof p.positionX.setValueAtTime === 'function') {
        p.positionX.setValueAtTime(px, t);
        p.positionY.setValueAtTime(py, t);
        p.positionZ.setValueAtTime(pz, t);
      } else if (typeof p.setPosition === 'function') {
        p.setPosition(px, py, pz);
      }
    } catch (e) {}
    return p;
  }

  // Routes a source output node either dry+wet to sfxBus/reverbSend (with optional 3D panner).
  // Returns { input, nodes } for cleanup.
  function createSpatialBus(x, y, z, wetAmount, pannerOpts) {
    var nodes = [];
    var input = ctx.createGain();
    safeSetParam(input.gain, 1.0, ctx.currentTime);
    nodes.push(input);

    var dryTarget = input;
    if (typeof x === 'number' && typeof z === 'number') {
      var panner = createPanner3D(x, y, z, pannerOpts);
      input.connect(panner);
      nodes.push(panner);
      dryTarget = panner;
    }

    dryTarget.connect(sfxBus);

    if (wetAmount && wetAmount > 0 && reverbSend) {
      var sendG = ctx.createGain();
      safeSetParam(sendG.gain, wetAmount, ctx.currentTime);
      dryTarget.connect(sendG);
      sendG.connect(reverbSend);
      nodes.push(sendG);
    }

    return { input: input, nodes: nodes };
  }

  function makeNoiseSource(buf, loop, offsetSec) {
    var src = ctx.createBufferSource();
    src.buffer = buf;
    // Always loop shared buffers since every caller supplies a bounded duration/stop()
    src.loop = true;
    var dur = (buf && buf.duration) ? buf.duration : 1;
    var maxOff = Math.max(0.01, dur - 0.15);
    return {
      src: src,
      offset: (typeof offsetSec === 'number') ? clamp(offsetSec, 0, maxOff) : Math.random() * maxOff
    };
  }

  function expEnv(gainNode, t0, attack, peak, decay) {
    var p = Math.max(0.0002, peak);
    var a = Math.max(0.002, attack);
    var d = Math.max(0.01, decay);
    safeSetParam(gainNode.gain, 0.0001, t0);
    safeRamp(gainNode.gain, p, t0 + a, true);
    safeRamp(gainNode.gain, 0.0001, t0 + a + d, true);
  }

  // ---- Continuous Layered Ambience ----
  function startAmbience() {
    if (!ctx || amb) return;
    var t0 = ctx.currentTime;

    // 1. Sub-bass Horror Drone (34Hz + 35.4Hz beating + eerie tritone 48.2Hz fading with lasagnaCount)
    var droneFilter = ctx.createBiquadFilter();
    droneFilter.type = 'lowpass';
    safeSetParam(droneFilter.frequency, 92, t0);
    safeSetParam(droneFilter.Q, 1.4, t0);

    var droneGain = ctx.createGain();
    safeSetParam(droneGain.gain, 0.0, t0);

    var droneSub1 = ctx.createOscillator();
    droneSub1.type = 'sawtooth';
    safeSetParam(droneSub1.frequency, 34.0, t0);

    var droneSub2 = ctx.createOscillator();
    droneSub2.type = 'sawtooth';
    safeSetParam(droneSub2.frequency, 35.4, t0);

    var droneSubGain = ctx.createGain();
    safeSetParam(droneSubGain.gain, 0.55, t0);

    var droneTritone = ctx.createOscillator();
    droneTritone.type = 'triangle';
    safeSetParam(droneTritone.frequency, 48.2, t0);

    var tritoneGain = ctx.createGain();
    safeSetParam(tritoneGain.gain, 0.0001, t0);

    var droneLfo = ctx.createOscillator();
    droneLfo.type = 'sine';
    safeSetParam(droneLfo.frequency, 0.075, t0);
    var droneLfoAmt = ctx.createGain();
    safeSetParam(droneLfoAmt.gain, 18, t0);
    droneLfo.connect(droneLfoAmt);
    droneLfoAmt.connect(droneFilter.frequency);

    droneSub1.connect(droneSubGain);
    droneSub2.connect(droneSubGain);
    droneSubGain.connect(droneFilter);
    droneTritone.connect(tritoneGain);
    tritoneGain.connect(droneFilter);
    droneFilter.connect(droneGain);
    droneGain.connect(ambienceBus);

    droneSub1.start(t0);
    droneSub2.start(t0);
    droneTritone.start(t0);
    droneLfo.start(t0);

    // 2. Night Rain & Dark House Room-Tone (looping stereo pink noise)
    var rainSrc = ctx.createBufferSource();
    rainSrc.buffer = buffers.pinkStereo;
    rainSrc.loop = true;

    var rainBP = ctx.createBiquadFilter();
    rainBP.type = 'bandpass';
    safeSetParam(rainBP.frequency, 980, t0);
    safeSetParam(rainBP.Q, 0.52, t0);

    var rainLP = ctx.createBiquadFilter();
    rainLP.type = 'lowpass';
    safeSetParam(rainLP.frequency, 3200, t0);

    var rainGain = ctx.createGain();
    safeSetParam(rainGain.gain, 0.0, t0);

    var roomLP = ctx.createBiquadFilter();
    roomLP.type = 'lowpass';
    safeSetParam(roomLP.frequency, 185, t0);
    safeSetParam(roomLP.Q, 0.7, t0);

    var roomGain = ctx.createGain();
    safeSetParam(roomGain.gain, 0.0, t0);

    // Subtle wind-like rain swell LFO
    var rainLfo = ctx.createOscillator();
    rainLfo.type = 'sine';
    safeSetParam(rainLfo.frequency, 0.11, t0);
    var rainLfoAmt = ctx.createGain();
    safeSetParam(rainLfoAmt.gain, 240, t0);
    rainLfo.connect(rainLfoAmt);
    rainLfoAmt.connect(rainBP.frequency);

    rainSrc.connect(rainBP);
    rainBP.connect(rainLP);
    rainLP.connect(rainGain);
    rainGain.connect(ambienceBus);

    rainSrc.connect(roomLP);
    roomLP.connect(roomGain);
    roomGain.connect(ambienceBus);

    rainSrc.start(t0);
    rainLfo.start(t0);

    // 3. Fluorescent Electrical Hum (60Hz + 120Hz + 180Hz)
    var hum60 = ctx.createOscillator();
    hum60.type = 'sine';
    safeSetParam(hum60.frequency, 60, t0);

    var hum120 = ctx.createOscillator();
    hum120.type = 'triangle';
    safeSetParam(hum120.frequency, 120, t0);

    var hum180 = ctx.createOscillator();
    hum180.type = 'sawtooth';
    safeSetParam(hum180.frequency, 180, t0);

    var humMix120 = ctx.createGain();
    safeSetParam(humMix120.gain, 0.65, t0);
    var humMix180 = ctx.createGain();
    safeSetParam(humMix180.gain, 0.22, t0);

    var humFilter = ctx.createBiquadFilter();
    humFilter.type = 'bandpass';
    safeSetParam(humFilter.frequency, 120, t0);
    safeSetParam(humFilter.Q, 1.35, t0);

    var humGain = ctx.createGain();
    safeSetParam(humGain.gain, 0.0, t0);

    hum60.connect(humFilter);
    hum120.connect(humMix120);
    humMix120.connect(humFilter);
    hum180.connect(humMix180);
    humMix180.connect(humFilter);
    humFilter.connect(humGain);
    humGain.connect(ambienceBus);

    hum60.start(t0);
    hum120.start(t0);
    hum180.start(t0);

    amb = {
      droneGain: droneGain,
      droneFilter: droneFilter,
      tritoneGain: tritoneGain,
      rainGain: rainGain,
      roomGain: roomGain,
      humGain: humGain
    };
  }

  // ---- Internal One-Shot Synthesizers ----
  function triggerHeartThump(strength, isDub) {
    if (!canPlayWorld()) return;
    var t0 = ctx.currentTime;
    var o = ctx.createOscillator();
    o.type = 'sine';
    var fStart = isDub ? 82 : 66;
    var fEnd = isDub ? 40 : 32;
    safeSetParam(o.frequency, fStart, t0);
    safeRamp(o.frequency, fEnd, t0 + (isDub ? 0.085 : 0.115), true);

    var lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    safeSetParam(lp.frequency, isDub ? 145 : 120, t0);

    var g = ctx.createGain();
    var peak = clamp(strength * (isDub ? 0.34 : 0.48), 0.02, 0.52);
    expEnv(g, t0, 0.012, peak, isDub ? 0.11 : 0.145);

    o.connect(lp);
    lp.connect(g);
    g.connect(ambienceBus);

    o.start(t0);
    o.stop(t0 + 0.19);
    bindCleanup(o, [o, lp, g]);
  }

  function triggerPantBreath(inhale, intensity) {
    if (!canPlayWorld() || !buffers.pinkStereo) return;
    var t0 = ctx.currentTime;
    var dur = inhale ? randRange(0.24, 0.34) : randRange(0.28, 0.40);
    var ns = makeNoiseSource(buffers.pinkStereo, false);
    var bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    var f0 = inhale ? randRange(650, 820) : randRange(460, 620);
    var f1 = inhale ? f0 * 1.32 : f0 * 0.68;
    safeSetParam(bp.frequency, f0, t0);
    safeRamp(bp.frequency, f1, t0 + dur, true);
    safeSetParam(bp.Q, inhale ? 2.2 : 1.7, t0);

    var g = ctx.createGain();
    var peak = clamp(0.05 + intensity * 0.085, 0.02, 0.14);
    expEnv(g, t0, dur * 0.32, peak, dur * 0.68);

    ns.src.connect(bp);
    bp.connect(g);
    g.connect(ambienceBus);

    ns.src.start(t0, ns.offset, dur + 0.05);
    bindCleanup(ns.src, [ns.src, bp, g]);
  }

  function triggerAmbientCreak() {
    if (!canPlayWorld() || paused || !buffers.white) return;
    var angle = randRange(0, Math.PI * 2);
    var dist = randRange(6, 14);
    var x = listenerPos.x + Math.cos(angle) * dist;
    var z = listenerPos.z + Math.sin(angle) * dist;
    var y = Math.random() < 0.3 ? randRange(2.4, 3.0) : randRange(0.05, 1.4);
    var kind = Math.random();
    var bus = createSpatialBus(x, y, z, 0.48, { refDistance: 2.0, maxDistance: 28, rolloffFactor: 1.15 });
    var t0 = ctx.currentTime;

    if (kind < 0.55) {
      // Distant floorboard groan / house settling
      var dur = randRange(0.35, 0.9);
      var fBase = randRange(82, 165);
      var osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      safeSetParam(osc.frequency, fBase, t0);
      safeRamp(osc.frequency, fBase * randRange(0.62, 0.85), t0 + dur, true);

      var bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      safeSetParam(bp.frequency, fBase * 2.4, t0);
      safeSetParam(bp.Q, 5.5, t0);

      var g = ctx.createGain();
      expEnv(g, t0, dur * 0.25, randRange(0.08, 0.14), dur * 0.75);

      osc.connect(bp);
      bp.connect(g);
      g.connect(bus.input);
      osc.start(t0);
      osc.stop(t0 + dur + 0.08);
      bindCleanup(osc, bus.nodes.concat([osc, bp, g]));
    } else if (kind < 0.82) {
      // Metallic pipe clink / tick inside the wall
      var pf = randRange(680, 1420);
      var po = ctx.createOscillator();
      po.type = 'triangle';
      safeSetParam(po.frequency, pf, t0);
      safeRamp(po.frequency, pf * 0.94, t0 + 0.18, true);

      var po2 = ctx.createOscillator();
      po2.type = 'sine';
      safeSetParam(po2.frequency, pf * 2.41, t0);

      var pg = ctx.createGain();
      expEnv(pg, t0, 0.003, randRange(0.05, 0.09), 0.22);

      po.connect(pg);
      po2.connect(pg);
      pg.connect(bus.input);
      po.start(t0);
      po2.start(t0);
      po.stop(t0 + 0.25);
      po2.stop(t0 + 0.25);
      bindCleanup(po, bus.nodes.concat([po, po2, pg]));
    } else {
      // Subtle timber snap / stair pop
      var ns = makeNoiseSource(buffers.crackle, false);
      var nbp = ctx.createBiquadFilter();
      nbp.type = 'bandpass';
      safeSetParam(nbp.frequency, randRange(520, 1100), t0);
      safeSetParam(nbp.Q, 2.2, t0);
      var ng = ctx.createGain();
      expEnv(ng, t0, 0.004, randRange(0.11, 0.18), 0.12);
      ns.src.connect(nbp);
      nbp.connect(ng);
      ng.connect(bus.input);
      ns.src.start(t0, ns.offset, 0.16);
      bindCleanup(ns.src, bus.nodes.concat([ns.src, nbp, ng]));
    }
  }

  // ---- Public API ----
  var A = {};

  A.unlock = function () {
    if (!initContext()) return;
    try {
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        var res = ctx.resume();
        if (res && typeof res.catch === 'function') res.catch(function () {});
      }
    } catch (e) {}
    startAmbience();
    applyMasterGain(true);
    applyPauseDuck();
  };

  A.setVolume = function (v) {
    volume = clamp(v, 0, 1);
    applyMasterGain(false);
    return volume;
  };

  A.getVolume = function () {
    return volume;
  };

  A.toggleMute = function () {
    muted = !muted;
    applyMasterGain(false);
    return muted;
  };

  A.isMuted = function () {
    return muted;
  };

  A.setPaused = function (p) {
    paused = !!p;
    applyPauseDuck();
  };

  A.updateListener = function (x, y, z, yaw, pitch) {
    listenerPos.x = (typeof x === 'number' && isFinite(x)) ? x : listenerPos.x;
    listenerPos.y = (typeof y === 'number' && isFinite(y)) ? y : listenerPos.y;
    listenerPos.z = (typeof z === 'number' && isFinite(z)) ? z : listenerPos.z;
    listenerPos.yaw = (typeof yaw === 'number' && isFinite(yaw)) ? yaw : listenerPos.yaw;
    listenerPos.pitch = (typeof pitch === 'number' && isFinite(pitch)) ? pitch : listenerPos.pitch;
    if (!isLive()) return;
    applyListener(listenerPos.x, listenerPos.y, listenerPos.z, listenerPos.yaw, listenerPos.pitch);
  };

  A.updateAmbience = function (dt, state) {
    var safeDt = clamp(typeof dt === 'number' ? dt : 0.016, 0, 0.25);
    var opts = state || {};
    var powerOn = opts.powerOn !== undefined ? !!opts.powerOn : lastPowerOn;
    var powerLevel = clamp(opts.powerLevel !== undefined ? opts.powerLevel : (powerOn ? 1 : 0), 0, 1);
    var threat = clamp(opts.threat || 0, 0, 1);
    var aggression = clamp(opts.aggression !== undefined ? opts.aggression : threat, 0, 1);
    var progressFrac = clamp(
      opts.progressFrac !== undefined ? opts.progressFrac : ((opts.lasagnaCount || 0) / 6),
      0, 1
    );
    var stamina = clamp(opts.stamina !== undefined ? opts.stamina : 1, 0, 1);
    var isSprinting = !!opts.isSprinting;
    var isCrouching = !!opts.isCrouching;
    var inGame = !!opts.inGame;

    lastPowerOn = powerOn;

    // Decay visual heartbeat pulse smoothly every frame
    heartPulse = Math.max(0, heartPulse - safeDt * 4.4);

    if (!isLive()) {
      return { heartbeatPulse: heartPulse };
    }
    if (!amb) startAmbience();

    // Update continuous layered ambience targets
    if (amb) {
      var tension = Math.max(threat, aggression * 0.72, progressFrac * 0.42);
      var baseDrone = inGame ? (0.045 + tension * 0.095) : 0.032;
      var droneCutoff = 90 + tension * 165;
      var tritoneAmt = inGame ? Math.pow(Math.max(progressFrac, aggression * 0.65), 1.25) * 0.36 : 0.02;

      smoothTarget(amb.droneGain.gain, baseDrone, 0.45);
      smoothTarget(amb.droneFilter.frequency, droneCutoff, 0.38);
      smoothTarget(amb.tritoneGain.gain, tritoneAmt, 0.7);

      // Rain & room tone subtly duck slightly when crouching quietly or intensify near power out
      var rainBase = inGame ? (powerOn ? 0.075 : 0.105) : 0.055;
      if (isCrouching) rainBase *= 0.9;
      smoothTarget(amb.rainGain.gain, rainBase, 0.6);
      smoothTarget(amb.roomGain.gain, inGame ? 0.13 : 0.07, 0.5);

      // Fluorescent electrical hum cuts sharply when power trips
      if (powerOn && powerLevel > 0.01 && inGame) {
        var flicker = 1.0;
        if (powerLevel < 0.35) {
          humFlickerPhase += safeDt * 23;
          flicker = (Math.sin(humFlickerPhase) > -0.2) ? 1.0 : 0.3;
        }
        smoothTarget(amb.humGain.gain, 0.032 * powerLevel * flicker, 0.08);
      } else {
        smoothTarget(amb.humGain.gain, 0.0, 0.025);
      }
    }

    if (paused || !inGame) {
      heartDubPending = false;
      return { heartbeatPulse: heartPulse };
    }

    // Dynamic Heartbeat (58 BPM calm -> 165 BPM terror; audible when threat > 0.12 or low stamina)
    var fatigueBoost = stamina < 0.25 ? (0.25 - stamina) / 0.25 : 0;
    var heartDriver = Math.max(threat, fatigueBoost * 0.72);
    if (heartDriver > 0.12) {
      var bpm = lerp(58, 165, Math.pow(heartDriver, 0.85));
      var beatPeriod = 60 / bpm;
      var strength = clamp((heartDriver - 0.1) / 0.9, 0.12, 1.0);

      heartBeatAccum += safeDt;
      if (heartBeatAccum >= beatPeriod) {
        heartBeatAccum -= beatPeriod;
        heartPulse = Math.max(heartPulse, clamp(0.4 + strength * 0.6, 0, 1));
        triggerHeartThump(strength, false);

        // Schedule realistic dub ~18%-28% of beat period after lub
        heartDubPending = true;
        heartDubTimer = clamp(beatPeriod * 0.27, 0.105, 0.24);
        heartDubStrength = strength;
      }

      if (heartDubPending) {
        heartDubTimer -= safeDt;
        if (heartDubTimer <= 0) {
          heartDubPending = false;
          heartPulse = Math.max(heartPulse, clamp(0.28 + heartDubStrength * 0.42, 0, 1));
          triggerHeartThump(heartDubStrength, true);
        }
      }
    } else {
      heartBeatAccum = 0;
      heartDubPending = false;
    }

    // Stamina Panting when exhausted (< 0.25)
    if (stamina < 0.25) {
      var pantLevel = (0.25 - stamina) / 0.25;
      var pantPeriod = lerp(0.95, 0.48, pantLevel) * (isSprinting ? 0.88 : 1.0);
      pantAccum += safeDt;
      if (pantAccum >= pantPeriod) {
        pantAccum -= pantPeriod;
        pantInhale = !pantInhale;
        triggerPantBreath(pantInhale, pantLevel);
      }
    } else {
      pantAccum = 0;
    }

    // Unscripted Random 3D Spatialized House Creaks (every 14–28 seconds)
    creakTimer -= safeDt;
    if (creakTimer <= 0) {
      creakTimer = randRange(14, 28);
      triggerAmbientCreak();
    }

    return { heartbeatPulse: heartPulse };
  };

  // ---- Tactile Player Foley ----
  A.playFootstep = function (material, mode) {
    if (!canPlayWorld() || paused || !buffers.white) return;
    var mat = material || 'wood';
    var m = mode || 'walk';
    var t0 = ctx.currentTime;

    var modeScale = m === 'crouch' ? 0.28 : m === 'sprint' ? 1.38 : 0.78;
    var pitchJitter = randRange(0.91, 1.09);

    var revAmt = (mat === 'tile' || mat === 'concrete') ? 0.26 : mat === 'carpet' ? 0.06 : 0.16;
    var bus = createSpatialBus(null, null, null, revAmt);

    // Sub/body impact thud
    var thud = ctx.createOscillator();
    thud.type = 'sine';
    var f0 = 96, f1 = 38, thudVol = 0.18, thudDur = 0.085;
    var texFreq = 900, texQ = 1.4, texVol = 0.11, texDur = 0.065;

    if (mat === 'tile') {
      f0 = 138; f1 = 62; thudVol = 0.11; thudDur = 0.05;
      texFreq = 2400; texQ = 2.6; texVol = 0.17; texDur = 0.042;
    } else if (mat === 'carpet') {
      f0 = 76; f1 = 32; thudVol = 0.14; thudDur = 0.09;
      texFreq = 420; texQ = 0.8; texVol = 0.08; texDur = 0.085;
    } else if (mat === 'concrete') {
      f0 = 118; f1 = 48; thudVol = 0.14; thudDur = 0.062;
      texFreq = 1850; texQ = 1.6; texVol = 0.16; texDur = 0.058;
    } else {
      // wood (warm hollow thud)
      f0 = 104; f1 = 40; thudVol = 0.2; thudDur = 0.09;
      texFreq = 760; texQ = 1.8; texVol = 0.12; texDur = 0.065;
    }

    if (m === 'crouch') {
      texFreq *= 0.72;
      f0 *= 0.88;
    } else if (m === 'sprint') {
      texFreq *= 1.18;
      f0 *= 1.08;
    }

    safeSetParam(thud.frequency, f0 * pitchJitter, t0);
    safeRamp(thud.frequency, f1 * pitchJitter, t0 + thudDur, true);

    var thudG = ctx.createGain();
    expEnv(thudG, t0, 0.004, thudVol * modeScale, thudDur);

    thud.connect(thudG);
    thudG.connect(bus.input);

    // Surface scuff/tap noise layer
    var ns = makeNoiseSource(buffers.white, false);
    var nf = ctx.createBiquadFilter();
    nf.type = mat === 'carpet' ? 'lowpass' : 'bandpass';
    safeSetParam(nf.frequency, texFreq * pitchJitter, t0);
    safeSetParam(nf.Q, texQ, t0);

    var ng = ctx.createGain();
    expEnv(ng, t0, m === 'crouch' ? 0.014 : 0.003, texVol * modeScale, texDur);

    ns.src.connect(nf);
    nf.connect(ng);
    ng.connect(bus.input);

    // Occasional subtle floorboard creak on wood steps
    var extraNodes = [];
    var cleanupSrc = thud;
    if (mat === 'wood' && m !== 'crouch' && Math.random() < 0.22) {
      var crk = ctx.createOscillator();
      crk.type = 'sawtooth';
      var cf = randRange(135, 220);
      safeSetParam(crk.frequency, cf, t0 + 0.02);
      safeRamp(crk.frequency, cf * 0.78, t0 + 0.14, true);
      var cbp = ctx.createBiquadFilter();
      cbp.type = 'bandpass';
      safeSetParam(cbp.frequency, cf * 2.2, t0 + 0.02);
      safeSetParam(cbp.Q, 6.0, t0 + 0.02);
      var cg = ctx.createGain();
      expEnv(cg, t0 + 0.02, 0.025, 0.045 * modeScale, 0.12);
      crk.connect(cbp);
      cbp.connect(cg);
      cg.connect(bus.input);
      crk.start(t0 + 0.02);
      crk.stop(t0 + 0.18);
      extraNodes.push(crk, cbp, cg);
      cleanupSrc = crk;
    }

    thud.start(t0);
    thud.stop(t0 + thudDur + 0.04);
    ns.src.start(t0, ns.offset, texDur + 0.04);
    bindCleanup(cleanupSrc, bus.nodes.concat([thud, thudG, ns.src, nf, ng], extraNodes));
  };

  A.playFlashlightClick = function (on) {
    if (!canPlayWorld() || !buffers.white) return;
    var t0 = ctx.currentTime;
    var isOn = on !== false;
    var bus = createSpatialBus(null, null, null, 0.08);

    // Dual-transient plastic/metal snap (initial press + spring latch)
    var ns1 = makeNoiseSource(buffers.white, false);
    var bp1 = ctx.createBiquadFilter();
    bp1.type = 'bandpass';
    safeSetParam(bp1.frequency, isOn ? 2800 : 2100, t0);
    safeSetParam(bp1.Q, 3.2, t0);
    var g1 = ctx.createGain();
    expEnv(g1, t0, 0.001, 0.24, 0.018);

    var ns2 = makeNoiseSource(buffers.white, false);
    var bp2 = ctx.createBiquadFilter();
    bp2.type = 'highpass';
    safeSetParam(bp2.frequency, isOn ? 3600 : 2900, t0 + 0.022);
    var g2 = ctx.createGain();
    expEnv(g2, t0 + 0.022, 0.001, 0.19, 0.014);

    // Tiny resonant click tone
    var osc = ctx.createOscillator();
    osc.type = 'triangle';
    safeSetParam(osc.frequency, isOn ? 1420 : 980, t0);
    safeRamp(osc.frequency, isOn ? 620 : 410, t0 + 0.02, true);
    var og = ctx.createGain();
    expEnv(og, t0, 0.001, 0.14, 0.022);

    ns1.src.connect(bp1); bp1.connect(g1); g1.connect(bus.input);
    ns2.src.connect(bp2); bp2.connect(g2); g2.connect(bus.input);
    osc.connect(og); og.connect(bus.input);

    ns1.src.start(t0, ns1.offset, 0.03);
    ns2.src.start(t0 + 0.022, ns2.offset, 0.028);
    osc.start(t0); osc.stop(t0 + 0.035);
    bindCleanup(ns2.src, bus.nodes.concat([ns1.src, bp1, g1, ns2.src, bp2, g2, osc, og]));
  };

  // ---- World & Prop 3D Sounds ----
  A.playDoor = function (open, x, z) {
    if (!canPlayWorld() || !buffers.white) return;
    var t0 = ctx.currentTime;
    var isOpen = open !== false;
    var dur = isOpen ? randRange(0.55, 0.8) : randRange(0.42, 0.62);
    var bus = createSpatialBus(x, 1.25, z, 0.36);

    // Swept wood hinge creak (friction noise + resonant saw groan)
    var ns = makeNoiseSource(buffers.white, false);
    var creakBP = ctx.createBiquadFilter();
    creakBP.type = 'bandpass';
    safeSetParam(creakBP.frequency, isOpen ? 390 : 520, t0);
    safeRamp(creakBP.frequency, isOpen ? 680 : 300, t0 + dur * 0.55, true);
    safeRamp(creakBP.frequency, isOpen ? 420 : 260, t0 + dur, true);
    safeSetParam(creakBP.Q, 9.5, t0);

    var creakG = ctx.createGain();
    expEnv(creakG, t0 + 0.03, dur * 0.2, 0.2, dur * 0.72);

    var groan = ctx.createOscillator();
    groan.type = 'sawtooth';
    var gf0 = isOpen ? randRange(118, 150) : randRange(145, 180);
    safeSetParam(groan.frequency, gf0, t0);
    safeRamp(groan.frequency, gf0 * (isOpen ? 1.38 : 0.68), t0 + dur, true);

    var gBP = ctx.createBiquadFilter();
    gBP.type = 'bandpass';
    safeSetParam(gBP.frequency, 420, t0);
    safeSetParam(gBP.Q, 5.2, t0);
    var gG = ctx.createGain();
    expEnv(gG, t0 + 0.04, dur * 0.18, 0.085, dur * 0.7);

    ns.src.connect(creakBP); creakBP.connect(creakG); creakG.connect(bus.input);
    groan.connect(gBP); gBP.connect(gG); gG.connect(bus.input);

    // Metallic latch click (at start when opening, at end when shutting)
    var latchT = isOpen ? t0 : t0 + dur * 0.85;
    var latchO = ctx.createOscillator();
    latchO.type = 'triangle';
    safeSetParam(latchO.frequency, isOpen ? 1650 : 720, latchT);
    safeRamp(latchO.frequency, isOpen ? 640 : 220, latchT + 0.045, true);
    var latchG = ctx.createGain();
    expEnv(latchG, latchT, 0.002, isOpen ? 0.16 : 0.24, isOpen ? 0.055 : 0.085);
    latchO.connect(latchG); latchG.connect(bus.input);

    // Subtle wood frame thud when closing
    var extra = [];
    var cleanupDoorSrc = groan;
    if (!isOpen) {
      var thud = ctx.createOscillator();
      thud.type = 'sine';
      safeSetParam(thud.frequency, 110, latchT);
      safeRamp(thud.frequency, 42, latchT + 0.12, true);
      var tg = ctx.createGain();
      expEnv(tg, latchT, 0.003, 0.28, 0.14);
      thud.connect(tg); tg.connect(bus.input);
      thud.start(latchT); thud.stop(latchT + 0.18);
      extra.push(thud, tg);
      cleanupDoorSrc = thud;
    }

    ns.src.start(t0, ns.offset, dur + 0.05);
    groan.start(t0); groan.stop(t0 + dur + 0.05);
    latchO.start(latchT); latchO.stop(latchT + 0.1);
    bindCleanup(cleanupDoorSrc, bus.nodes.concat([ns.src, creakBP, creakG, groan, gBP, gG, latchO, latchG], extra));
  };

  A.playDoorSmash = function (x, z) {
    if (!canPlayWorld() || !buffers.crackle || !buffers.white) return;
    var t0 = ctx.currentTime;
    var bus = createSpatialBus(x, 1.3, z, 0.55, { refDistance: 2.2, maxDistance: 32, rolloffFactor: 1.1 });

    // Heavy wood body slam
    var sub = ctx.createOscillator();
    sub.type = 'sine';
    safeSetParam(sub.frequency, 128, t0);
    safeRamp(sub.frequency, 28, t0 + 0.28, true);
    var subG = ctx.createGain();
    expEnv(subG, t0, 0.004, 0.72, 0.34);

    // Resonant distorted wood boom
    var boom = ctx.createOscillator();
    boom.type = 'sawtooth';
    safeSetParam(boom.frequency, 96, t0);
    safeRamp(boom.frequency, 40, t0 + 0.2, true);
    var bLP = ctx.createBiquadFilter();
    bLP.type = 'lowpass';
    safeSetParam(bLP.frequency, 520, t0);
    var bG = ctx.createGain();
    expEnv(bG, t0, 0.003, 0.34, 0.24);

    // Sharp splintering crackle burst
    var spl = makeNoiseSource(buffers.crackle, false);
    var splBP = ctx.createBiquadFilter();
    splBP.type = 'bandpass';
    safeSetParam(splBP.frequency, 1650, t0);
    safeSetParam(splBP.Q, 0.9, t0);
    var splG = ctx.createGain();
    expEnv(splG, t0, 0.005, 0.58, 0.38);

    // Wide wood-tear air burst
    var tear = makeNoiseSource(buffers.white, false);
    var tearLP = ctx.createBiquadFilter();
    tearLP.type = 'lowpass';
    safeSetParam(tearLP.frequency, 4200, t0);
    safeRamp(tearLP.frequency, 650, t0 + 0.42, true);
    var tearG = ctx.createGain();
    expEnv(tearG, t0, 0.004, 0.42, 0.45);

    // Rattling metallic latch pieces
    var rat = ctx.createOscillator();
    rat.type = 'square';
    safeSetParam(rat.frequency, 1180, t0 + 0.14);
    safeRamp(rat.frequency, 520, t0 + 0.32, true);
    var ratBP = ctx.createBiquadFilter();
    ratBP.type = 'highpass';
    safeSetParam(ratBP.frequency, 1800, t0 + 0.14);
    var ratG = ctx.createGain();
    expEnv(ratG, t0 + 0.14, 0.005, 0.16, 0.2);

    sub.connect(subG); subG.connect(bus.input);
    boom.connect(bLP); bLP.connect(bG); bG.connect(bus.input);
    spl.src.connect(splBP); splBP.connect(splG); splG.connect(bus.input);
    tear.src.connect(tearLP); tearLP.connect(tearG); tearG.connect(bus.input);
    rat.connect(ratBP); ratBP.connect(ratG); ratG.connect(bus.input);

    sub.start(t0); sub.stop(t0 + 0.42);
    boom.start(t0); boom.stop(t0 + 0.32);
    spl.src.start(t0, spl.offset, 0.44);
    tear.src.start(t0, tear.offset, 0.5);
    rat.start(t0 + 0.14); rat.stop(t0 + 0.38);

    bindCleanup(tear.src, bus.nodes.concat([
      sub, subG, boom, bLP, bG, spl.src, splBP, splG, tear.src, tearLP, tearG, rat, ratBP, ratG
    ]));
  };

  A.playPickupIngredient = function (type, totalCount) {
    if (!canPlayWorld() || !buffers.white) return;
    var t0 = ctx.currentTime;
    var c = clamp(typeof totalCount === 'number' ? totalCount : 1, 1, 8);
    var progress = (c - 1) / 7;
    var bus = createSpatialBus(null, null, null, 0.28);

    // Distinct tactile foley per ingredient type
    var foley = makeNoiseSource(buffers.white, false);
    var bp = ctx.createBiquadFilter();
    var foleyG = ctx.createGain();
    var pitchBase = 392;
    if (type === 'pasta') {
      bp.type = 'bandpass';
      safeSetParam(bp.frequency, 2800, t0);
      safeRamp(bp.frequency, 4200, t0 + 0.09, true);
      safeSetParam(bp.Q, 1.8, t0);
      expEnv(foleyG, t0, 0.008, 0.22, 0.14);
      pitchBase = 330;
    } else if (type === 'tomato') {
      bp.type = 'bandpass';
      safeSetParam(bp.frequency, 1150, t0);
      safeSetParam(bp.Q, 3.2, t0);
      expEnv(foleyG, t0, 0.004, 0.20, 0.09);
      pitchBase = 392;
    } else if (type === 'cheese') {
      bp.type = 'lowpass';
      safeSetParam(bp.frequency, 1300, t0);
      expEnv(foleyG, t0, 0.008, 0.18, 0.11);
      pitchBase = 349;
    } else {
      bp.type = 'bandpass';
      safeSetParam(bp.frequency, 1950, t0);
      safeSetParam(bp.Q, 2.2, t0);
      expEnv(foleyG, t0, 0.006, 0.24, 0.15);
      pitchBase = 261.6;
    }
    foley.src.connect(bp); bp.connect(foleyG); foleyG.connect(bus.input);
    foley.src.start(t0, foley.offset, 0.18);

    // Subtle eerie harmonic chime darkening slightly as progress climbs
    var o1 = ctx.createOscillator();
    o1.type = 'triangle';
    safeSetParam(o1.frequency, lerp(pitchBase, pitchBase * 0.82, progress), t0);
    var g1 = ctx.createGain();
    expEnv(g1, t0 + 0.015, 0.018, 0.11, 0.42);
    o1.connect(g1); g1.connect(bus.input);
    o1.start(t0 + 0.015); o1.stop(t0 + 0.52);

    var o2 = ctx.createOscillator();
    o2.type = 'sine';
    safeSetParam(o2.frequency, lerp(pitchBase * 1.5, pitchBase * 1.414, progress), t0 + 0.03);
    var g2 = ctx.createGain();
    expEnv(g2, t0 + 0.03, 0.025, 0.075, 0.52);
    o2.connect(g2); g2.connect(bus.input);
    o2.start(t0 + 0.03); o2.stop(t0 + 0.62);

    bindCleanup(o2, bus.nodes.concat([foley.src, bp, foleyG, o1, g1, o2, g2]));
  };

  A.playOvenDeposit = function (depositedTotal, requiredTotal) {
    if (!canPlayWorld() || !buffers.white) return;
    var t0 = ctx.currentTime;
    var frac = clamp((depositedTotal || 1) / (requiredTotal || 8), 0, 1);
    var bus = createSpatialBus(null, null, null, 0.36);

    // Resonant metallic pan clank
    var thud = ctx.createOscillator();
    thud.type = 'sine';
    safeSetParam(thud.frequency, 165, t0);
    safeRamp(thud.frequency, 74, t0 + 0.14, true);
    var tG = ctx.createGain();
    expEnv(tG, t0, 0.004, 0.30, 0.18);

    // Soft bright clang overtone rising gently as recipe nears completion
    var ring = ctx.createOscillator();
    ring.type = 'triangle';
    safeSetParam(ring.frequency, lerp(440, 660, frac), t0);
    var rG = ctx.createGain();
    expEnv(rG, t0, 0.006, 0.14, 0.45);

    var cl = makeNoiseSource(buffers.white, false);
    var clBP = ctx.createBiquadFilter();
    clBP.type = 'bandpass';
    safeSetParam(clBP.frequency, 2100, t0);
    safeSetParam(clBP.Q, 4.5, t0);
    var clG = ctx.createGain();
    expEnv(clG, t0, 0.002, 0.16, 0.09);

    thud.connect(tG); tG.connect(bus.input);
    ring.connect(rG); rG.connect(bus.input);
    cl.src.connect(clBP); clBP.connect(clG); clG.connect(bus.input);

    thud.start(t0); thud.stop(t0 + 0.24);
    ring.start(t0); ring.stop(t0 + 0.52);
    cl.src.start(t0, cl.offset, 0.12);
    bindCleanup(ring, bus.nodes.concat([thud, tG, ring, rG, cl.src, clBP, clG]));
  };

  A.playOvenStart = function (x, z) {
    if (!canPlayWorld() || !buffers.brown) return;
    var t0 = ctx.currentTime;
    var bus = createSpatialBus(x, 0.9, z, 0.55, { refDistance: 2.2, maxDistance: 32, rolloffFactor: 1.05 });

    // Heavy oven door slam / knob click
    var click = ctx.createOscillator();
    click.type = 'square';
    safeSetParam(click.frequency, 920, t0);
    safeRamp(click.frequency, 240, t0 + 0.04, true);
    var cG = ctx.createGain();
    expEnv(cG, t0, 0.002, 0.18, 0.045);

    // Roaring gas ignition whoosh
    var whoosh = makeNoiseSource(buffers.brown, false);
    var wBP = ctx.createBiquadFilter();
    wBP.type = 'lowpass';
    safeSetParam(wBP.frequency, 220, t0 + 0.05);
    safeRamp(wBP.frequency, 1450, t0 + 0.28, true);
    safeRamp(wBP.frequency, 280, t0 + 1.55, true);
    var wG = ctx.createGain();
    safeSetParam(wG.gain, 0.0001, t0 + 0.05);
    safeRamp(wG.gain, 0.65, t0 + 0.22, true);
    safeRamp(wG.gain, 0.0001, t0 + 1.75, true);

    // Low ominous ignition rumble
    var rmb = ctx.createOscillator();
    rmb.type = 'sawtooth';
    safeSetParam(rmb.frequency, 52, t0 + 0.06);
    safeRamp(rmb.frequency, 32, t0 + 1.5, true);
    var rLP = ctx.createBiquadFilter();
    rLP.type = 'lowpass';
    safeSetParam(rLP.frequency, 160, t0 + 0.06);
    var rG = ctx.createGain();
    expEnv(rG, t0 + 0.06, 0.09, 0.34, 1.55);

    click.connect(cG); cG.connect(bus.input);
    whoosh.src.connect(wBP); wBP.connect(wG); wG.connect(bus.input);
    rmb.connect(rLP); rLP.connect(rG); rG.connect(bus.input);

    click.start(t0); click.stop(t0 + 0.07);
    whoosh.src.start(t0 + 0.05, whoosh.offset, 1.8);
    rmb.start(t0 + 0.06); rmb.stop(t0 + 1.72);
    bindCleanup(rmb, bus.nodes.concat([click, cG, whoosh.src, wBP, wG, rmb, rLP, rG]));
  };

  A.playOvenDing = function (x, z) {
    if (!canPlayWorld()) return;
    var t0 = ctx.currentTime;
    // Echoing metallic kitchen bell sent generously into hallway reverb!
    var bus = createSpatialBus(x, 1.1, z, 0.72, { refDistance: 3.5, maxDistance: 40, rolloffFactor: 0.7 });
    var partials = [
      { f: 1760, v: 0.34, d: 2.3 },
      { f: 3520, v: 0.22, d: 1.75 },
      { f: 5240, v: 0.14, d: 1.15 },
      { f: 2637, v: 0.09, d: 2.0 }
    ];
    var nodes = [];
    for (var i = 0; i < partials.length; i++) {
      var p = partials[i];
      var o = ctx.createOscillator();
      o.type = 'sine';
      safeSetParam(o.frequency, p.f, t0);
      var g = ctx.createGain();
      expEnv(g, t0, 0.002, p.v, p.d);
      o.connect(g); g.connect(bus.input);
      o.start(t0); o.stop(t0 + p.d + 0.08);
      nodes.push(o, g);
    }
    bindCleanup(nodes[0], bus.nodes.concat(nodes));
  };

  A.playFlashlightAggravate = function (x, z) {
    if (!canPlayWorld() || !buffers.pinkStereo) return;
    var t0 = ctx.currentTime;
    if (t0 - lastAggravateTime < 2.8) return;
    lastAggravateTime = t0;

    var bus = createSpatialBus(x, 1.5, z, 0.50, { refDistance: 2.0, maxDistance: 26, rolloffFactor: 1.15 });
    var hiss = makeNoiseSource(buffers.pinkStereo, false);
    var hBP = ctx.createBiquadFilter();
    hBP.type = 'bandpass';
    safeSetParam(hBP.frequency, 2600, t0);
    safeRamp(hBP.frequency, 1900, t0 + 0.42, true);
    safeSetParam(hBP.Q, 2.0, t0);
    var hG = ctx.createGain();
    expEnv(hG, t0, 0.02, 0.34, 0.42);

    var snarl = ctx.createOscillator();
    snarl.type = 'sawtooth';
    safeSetParam(snarl.frequency, 96, t0);
    safeRamp(snarl.frequency, 62, t0 + 0.44, true);
    var sBP = ctx.createBiquadFilter();
    sBP.type = 'bandpass';
    safeSetParam(sBP.frequency, 420, t0);
    safeSetParam(sBP.Q, 3.0, t0);
    var sG = ctx.createGain();
    expEnv(sG, t0, 0.03, 0.24, 0.42);

    hiss.src.connect(hBP); hBP.connect(hG); hG.connect(bus.input);
    snarl.connect(sBP); sBP.connect(sG); sG.connect(bus.input);

    hiss.src.start(t0, hiss.offset, 0.48);
    snarl.start(t0); snarl.stop(t0 + 0.5);
    bindCleanup(snarl, bus.nodes.concat([hiss.src, hBP, hG, snarl, sBP, sG]));
  };

  A.playPickupLasagna = function (count) {
    if (!canPlayWorld() || !buffers.pinkStereo) return;
    var t0 = ctx.currentTime;
    var c = clamp(typeof count === 'number' ? count : 1, 1, 6);
    var darkness = (c - 1) / 5; // 0..1 gets darker & more dissonant as count approaches 6
    var bus = createSpatialBus(null, null, null, 0.48);

    // Haunting warm-yet-wrong low bell/chime cluster
    var base = lerp(293.66, 174.61, darkness); // D4 descending toward ominous F3
    var ratios = [1.0, 1.414, 2.012, 2.83]; // subtle tritone & detuned octave
    var oscNodes = [];
    for (var i = 0; i < ratios.length; i++) {
      var o = ctx.createOscillator();
      o.type = i % 2 === 0 ? 'triangle' : 'sine';
      var freq = base * ratios[i];
      safeSetParam(o.frequency, freq, t0);
      safeRamp(o.frequency, freq * lerp(0.99, 0.94, darkness), t0 + 1.15, true);
      var g = ctx.createGain();
      var peak = (0.14 / (1 + i * 0.55)) * (1 + darkness * 0.25);
      expEnv(g, t0 + i * 0.02, 0.025, peak, 1.05 + i * 0.12);
      o.connect(g);
      g.connect(bus.input);
      o.start(t0 + i * 0.02);
      o.stop(t0 + 1.45);
      oscNodes.push(o, g);
    }

    // Whispered reverse-swell hiss
    var wh = makeNoiseSource(buffers.pinkStereo, false);
    var whBP = ctx.createBiquadFilter();
    whBP.type = 'bandpass';
    safeSetParam(whBP.frequency, lerp(1400, 720, darkness), t0);
    safeRamp(whBP.frequency, lerp(2400, 1180, darkness), t0 + 0.58, true);
    safeSetParam(whBP.Q, 2.4, t0);
    var whG = ctx.createGain();
    safeSetParam(whG.gain, 0.0001, t0);
    safeRamp(whG.gain, 0.11 + darkness * 0.09, t0 + 0.52, true);
    safeRamp(whG.gain, 0.0001, t0 + 0.68, true);

    wh.src.connect(whBP); whBP.connect(whG); whG.connect(bus.input);
    wh.src.start(t0, wh.offset, 0.72);

    bindCleanup(oscNodes[0], bus.nodes.concat(oscNodes, [wh.src, whBP, whG]));
  };

  A.playPickupBattery = function () {
    if (!canPlayWorld() || !buffers.white) return;
    var t0 = ctx.currentTime;
    var bus = createSpatialBus(null, null, null, 0.12);

    // Metallic snap
    var snap = makeNoiseSource(buffers.white, false);
    var sHP = ctx.createBiquadFilter();
    sHP.type = 'highpass';
    safeSetParam(sHP.frequency, 2200, t0);
    var sG = ctx.createGain();
    expEnv(sG, t0, 0.001, 0.22, 0.028);

    // Quick rising electronic charge hum
    var chg = ctx.createOscillator();
    chg.type = 'triangle';
    safeSetParam(chg.frequency, 280, t0 + 0.02);
    safeRamp(chg.frequency, 840, t0 + 0.24, true);
    var cG = ctx.createGain();
    expEnv(cG, t0 + 0.02, 0.03, 0.11, 0.25);

    snap.src.connect(sHP); sHP.connect(sG); sG.connect(bus.input);
    chg.connect(cG); cG.connect(bus.input);

    snap.src.start(t0, snap.offset, 0.045);
    chg.start(t0 + 0.02); chg.stop(t0 + 0.34);
    bindCleanup(chg, bus.nodes.concat([snap.src, sHP, sG, chg, cG]));
  };

  A.playBreakerTrip = function (x, z) {
    if (!canPlayWorld() || !buffers.crackle) return;
    var t0 = ctx.currentTime;
    var bus = createSpatialBus(x, 1.4, z, 0.44, { refDistance: 2.0, maxDistance: 30, rolloffFactor: 1.1 });

    // High-voltage electrical arc crackle
    var arc = makeNoiseSource(buffers.crackle, false);
    var arcBP = ctx.createBiquadFilter();
    arcBP.type = 'bandpass';
    safeSetParam(arcBP.frequency, 3200, t0);
    safeSetParam(arcBP.Q, 1.0, t0);
    var arcG = ctx.createGain();
    expEnv(arcG, t0, 0.004, 0.56, 0.26);

    // Heavy breaker relay CLUNK
    var clunkT = t0 + 0.07;
    var clunk = ctx.createOscillator();
    clunk.type = 'sine';
    safeSetParam(clunk.frequency, 118, clunkT);
    safeRamp(clunk.frequency, 34, clunkT + 0.2, true);
    var clunkG = ctx.createGain();
    expEnv(clunkG, clunkT, 0.003, 0.52, 0.24);

    // Downward power-down whine (180Hz -> 30Hz)
    var down = ctx.createOscillator();
    down.type = 'sawtooth';
    safeSetParam(down.frequency, 180, t0 + 0.03);
    safeRamp(down.frequency, 30, t0 + 0.92, true);
    var dLP = ctx.createBiquadFilter();
    dLP.type = 'lowpass';
    safeSetParam(dLP.frequency, 720, t0 + 0.03);
    safeRamp(dLP.frequency, 110, t0 + 0.92, true);
    var dG = ctx.createGain();
    expEnv(dG, t0 + 0.03, 0.04, 0.24, 0.88);

    arc.src.connect(arcBP); arcBP.connect(arcG); arcG.connect(bus.input);
    clunk.connect(clunkG); clunkG.connect(bus.input);
    down.connect(dLP); dLP.connect(dG); dG.connect(bus.input);

    arc.src.start(t0, arc.offset, 0.32);
    clunk.start(clunkT); clunk.stop(clunkT + 0.28);
    down.start(t0 + 0.03); down.stop(t0 + 0.98);
    bindCleanup(down, bus.nodes.concat([arc.src, arcBP, arcG, clunk, clunkG, down, dLP, dG]));
  };

  A.playBreakerRepairTick = function (progress, x, z) {
    if (!canPlayWorld() || !buffers.crackle) return;
    var t0 = ctx.currentTime;
    // Gentle throttle so calling every frame doesn't overload voice count
    if (t0 - lastRepairTickTime < 0.075) return;
    lastRepairTickTime = t0;

    var p = clamp(progress || 0, 0, 1);
    var bus = createSpatialBus(x, 1.4, z, 0.16);

    // Intermittent electric spark snap
    var spk = makeNoiseSource(buffers.crackle, false);
    var sHP = ctx.createBiquadFilter();
    sHP.type = 'highpass';
    safeSetParam(sHP.frequency, 1900 + p * 1800, t0);
    var sG = ctx.createGain();
    expEnv(sG, t0, 0.002, 0.16 + p * 0.12, 0.045);

    // Rising hum pitch proportional to progress (0..1)
    var hum = ctx.createOscillator();
    hum.type = 'sawtooth';
    safeSetParam(hum.frequency, lerp(92, 260, p), t0);
    var hLP = ctx.createBiquadFilter();
    hLP.type = 'lowpass';
    safeSetParam(hLP.frequency, lerp(340, 920, p), t0);
    var hG = ctx.createGain();
    expEnv(hG, t0, 0.008, 0.09 + p * 0.06, 0.08);

    spk.src.connect(sHP); sHP.connect(sG); sG.connect(bus.input);
    hum.connect(hLP); hLP.connect(hG); hG.connect(bus.input);

    spk.src.start(t0, spk.offset, 0.06);
    hum.start(t0); hum.stop(t0 + 0.11);
    bindCleanup(hum, bus.nodes.concat([spk.src, sHP, sG, hum, hLP, hG]));
  };

  A.playBreakerRestore = function (x, z) {
    if (!canPlayWorld() || !buffers.crackle) return;
    var t0 = ctx.currentTime;
    var bus = createSpatialBus(x, 1.4, z, 0.42, { refDistance: 2.0, maxDistance: 30, rolloffFactor: 1.1 });

    // Heavy industrial switch THUNK
    var thunk = ctx.createOscillator();
    thunk.type = 'sine';
    safeSetParam(thunk.frequency, 84, t0);
    safeRamp(thunk.frequency, 142, t0 + 0.09, true);
    safeRamp(thunk.frequency, 52, t0 + 0.24, true);
    var thG = ctx.createGain();
    expEnv(thG, t0, 0.003, 0.56, 0.26);

    // Fluorescent starter flicker ticks
    var extra = [];
    var flickTimes = [0.12, 0.21, 0.29, 0.41];
    for (var i = 0; i < flickTimes.length; i++) {
      var ft = t0 + flickTimes[i];
      var fn = makeNoiseSource(buffers.crackle, false);
      var fbp = ctx.createBiquadFilter();
      fbp.type = 'bandpass';
      safeSetParam(fbp.frequency, 2800 + i * 420, ft);
      safeSetParam(fbp.Q, 2.2, ft);
      var fg = ctx.createGain();
      expEnv(fg, ft, 0.002, 0.16, 0.04);
      fn.src.connect(fbp); fbp.connect(fg); fg.connect(bus.input);
      fn.src.start(ft, fn.offset, 0.055);
      extra.push(fn.src, fbp, fg);
    }

    // Power surge hum swelling back on
    var surge = ctx.createOscillator();
    surge.type = 'triangle';
    safeSetParam(surge.frequency, 60, t0 + 0.06);
    safeRamp(surge.frequency, 120, t0 + 0.72, true);
    var sLP = ctx.createBiquadFilter();
    sLP.type = 'lowpass';
    safeSetParam(sLP.frequency, 460, t0 + 0.06);
    var sG = ctx.createGain();
    expEnv(sG, t0 + 0.06, 0.16, 0.22, 0.76);

    thunk.connect(thG); thG.connect(bus.input);
    surge.connect(sLP); sLP.connect(sG); sG.connect(bus.input);

    thunk.start(t0); thunk.stop(t0 + 0.32);
    surge.start(t0 + 0.06); surge.stop(t0 + 1.05);
    bindCleanup(surge, bus.nodes.concat([thunk, thG, surge, sLP, sG], extra));
  };

  A.playDoorUnlock = function () {
    if (!canPlayWorld() || !buffers.crackle) return;
    var t0 = ctx.currentTime;
    var bus = createSpatialBus(null, null, null, 0.56);

    // Massive subterranean lock grinding open
    var grind = ctx.createOscillator();
    grind.type = 'sawtooth';
    safeSetParam(grind.frequency, 36, t0);
    safeRamp(grind.frequency, 68, t0 + 1.25, true);
    var gLP = ctx.createBiquadFilter();
    gLP.type = 'lowpass';
    safeSetParam(gLP.frequency, 210, t0);
    safeRamp(gLP.frequency, 340, t0 + 0.9, true);
    var gG = ctx.createGain();
    expEnv(gG, t0, 0.22, 0.38, 1.38);

    grind.connect(gLP); gLP.connect(gG); gG.connect(bus.input);
    grind.start(t0); grind.stop(t0 + 1.72);

    // Heavy iron chains rattling & falling to the floor
    var chainNodes = [];
    var hits = [0.05, 0.19, 0.31, 0.46, 0.62, 0.78, 0.95, 1.08];
    for (var i = 0; i < hits.length; i++) {
      var ht = t0 + hits[i];
      var cf = randRange(980, 2100);
      var co = ctx.createOscillator();
      co.type = 'square';
      safeSetParam(co.frequency, cf, ht);
      safeRamp(co.frequency, cf * randRange(0.76, 0.92), ht + 0.11, true);
      var cbp = ctx.createBiquadFilter();
      cbp.type = 'bandpass';
      safeSetParam(cbp.frequency, cf * 1.4, ht);
      safeSetParam(cbp.Q, 4.5, ht);
      var cg = ctx.createGain();
      var amp = i > 5 ? 0.2 : randRange(0.09, 0.15);
      expEnv(cg, ht, 0.002, amp, randRange(0.08, 0.17));
      co.connect(cbp); cbp.connect(cg); cg.connect(bus.input);
      co.start(ht); co.stop(ht + 0.22);
      chainNodes.push(co, cbp, cg);
    }

    bindCleanup(grind, bus.nodes.concat([grind, gLP, gG], chainNodes));
  };

  A.playThunder = function (intensity) {
    if (!canPlayWorld() || !buffers.brown || !buffers.crackle) return;
    var t0 = ctx.currentTime;
    var amt = clamp(typeof intensity === 'number' ? intensity : 0.75, 0.15, 1.0);
    var dur = lerp(2.2, 4.1, amt);

    // Stereo crackle burst slightly offset L/R for wide exterior crack
    var hasPanner = typeof ctx.createStereoPanner === 'function';
    var crackNodes = [];
    var crackOffsets = [-0.65, 0.65];
    for (var i = 0; i < 2; i++) {
      var ct = t0 + i * 0.032;
      var cr = makeNoiseSource(buffers.crackle, false);
      var cLP = ctx.createBiquadFilter();
      cLP.type = 'bandpass';
      safeSetParam(cLP.frequency, lerp(1100, 2100, amt) * (i === 0 ? 1 : 0.85), ct);
      safeSetParam(cLP.Q, 0.8, ct);
      var cG = ctx.createGain();
      expEnv(cG, ct, 0.008, 0.28 * amt, 0.36 + i * 0.14);
      cr.src.connect(cLP); cLP.connect(cG);
      if (hasPanner) {
        var sp = ctx.createStereoPanner();
        safeSetParam(sp.pan, crackOffsets[i], ct);
        cG.connect(sp);
        sp.connect(sfxBus);
        crackNodes.push(sp);
      } else {
        cG.connect(sfxBus);
      }
      cr.src.start(ct, cr.offset, 0.6);
      crackNodes.push(cr.src, cLP, cG);
    }

    // Deep rolling filtered brown-noise rumble
    var roll = makeNoiseSource(buffers.brown, true);
    var rLP = ctx.createBiquadFilter();
    rLP.type = 'lowpass';
    safeSetParam(rLP.frequency, lerp(160, 280, amt), t0);
    safeRamp(rLP.frequency, 72, t0 + dur, true);

    var rLfo = ctx.createOscillator();
    rLfo.type = 'sine';
    safeSetParam(rLfo.frequency, randRange(1.4, 2.6), t0);
    var rLfoG = ctx.createGain();
    safeSetParam(rLfoG.gain, 58 * amt, t0);
    rLfo.connect(rLfoG);
    rLfoG.connect(rLP.frequency);

    var rG = ctx.createGain();
    expEnv(rG, t0, 0.12, 0.44 * amt, dur);

    var revG = ctx.createGain();
    safeSetParam(revG.gain, 0.32, t0);

    roll.src.connect(rLP);
    rLP.connect(rG);
    rG.connect(sfxBus);
    rG.connect(revG);
    revG.connect(reverbSend);

    roll.src.start(t0, roll.offset);
    roll.src.stop(t0 + dur + 0.2);
    rLfo.start(t0);
    rLfo.stop(t0 + dur + 0.2);
    bindCleanup(roll.src, crackNodes.concat([roll.src, rLP, rLfo, rLfoG, rG, revG]));
  };

  // ---- 3D Spatialized Horror & Monster Sounds ----
  A.playGarfieldStep = function (x, z, heavy) {
    if (!canPlayWorld() || !buffers.crackle || !buffers.white) return;
    var t0 = ctx.currentTime;
    var isHeavy = !!heavy;
    var bus = createSpatialBus(x, 0.15, z, isHeavy ? 0.34 : 0.22, {
      refDistance: 2.0, maxDistance: 28, rolloffFactor: 1.25
    });

    // Low padded paw thud
    var thud = ctx.createOscillator();
    thud.type = 'sine';
    var f0 = isHeavy ? 94 : 112;
    safeSetParam(thud.frequency, f0 * randRange(0.92, 1.08), t0);
    safeRamp(thud.frequency, isHeavy ? 27 : 38, t0 + (isHeavy ? 0.18 : 0.12), true);
    var thG = ctx.createGain();
    expEnv(thG, t0, 0.006, isHeavy ? 0.56 : 0.3, isHeavy ? 0.22 : 0.14);

    // Muffled weight thump noise
    var wt = makeNoiseSource(buffers.white, false);
    var wLP = ctx.createBiquadFilter();
    wLP.type = 'lowpass';
    safeSetParam(wLP.frequency, isHeavy ? 260 : 340, t0);
    var wG = ctx.createGain();
    expEnv(wG, t0, 0.008, isHeavy ? 0.22 : 0.12, 0.15);

    // Short high-frequency claw scrape across wood/tile
    var claw = makeNoiseSource(buffers.crackle, false);
    var cBP = ctx.createBiquadFilter();
    cBP.type = 'bandpass';
    safeSetParam(cBP.frequency, isHeavy ? 3100 : 2600, t0 + 0.03);
    safeRamp(cBP.frequency, 1200, t0 + 0.14, true);
    safeSetParam(cBP.Q, 2.8, t0 + 0.03);
    var cG = ctx.createGain();
    expEnv(cG, t0 + 0.03, 0.008, isHeavy ? 0.19 : 0.1, 0.12);

    thud.connect(thG); thG.connect(bus.input);
    wt.src.connect(wLP); wLP.connect(wG); wG.connect(bus.input);
    claw.src.connect(cBP); cBP.connect(cG); cG.connect(bus.input);

    thud.start(t0); thud.stop(t0 + 0.28);
    wt.src.start(t0, wt.offset, 0.18);
    claw.src.start(t0 + 0.03, claw.offset, 0.15);
    bindCleanup(thud, bus.nodes.concat([thud, thG, wt.src, wLP, wG, claw.src, cBP, cG]));
  };

  A.playGarfieldGrowl = function (x, z, enraged) {
    if (!canPlayWorld() || !buffers.pinkStereo) return;
    var t0 = ctx.currentTime;
    var isEnraged = !!enraged;
    var dur = isEnraged ? randRange(1.35, 1.75) : randRange(0.95, 1.3);
    var bus = createSpatialBus(x, 1.4, z, isEnraged ? 0.56 : 0.38, {
      refDistance: 2.2, maxDistance: 30, rolloffFactor: 1.15
    });

    // Core AM-modulated guttural feline purr-growl (42–68Hz)
    var baseFreq = isEnraged ? randRange(54, 68) : randRange(42, 54);
    var saw1 = ctx.createOscillator();
    saw1.type = 'sawtooth';
    safeSetParam(saw1.frequency, baseFreq, t0);
    safeRamp(saw1.frequency, baseFreq * 0.72, t0 + dur, true);

    var saw2 = ctx.createOscillator();
    saw2.type = 'sawtooth';
    safeSetParam(saw2.frequency, baseFreq * 1.49, t0); // menacing fifth/tritone undertone
    safeRamp(saw2.frequency, baseFreq * 1.02, t0 + dur, true);

    // Purr rattle amplitude modulation (~26Hz)
    var amLfo = ctx.createOscillator();
    amLfo.type = 'sine';
    safeSetParam(amLfo.frequency, isEnraged ? 30 : 23, t0);
    var amGain = ctx.createGain();
    safeSetParam(amGain.gain, 0.35, t0);
    var purrVca = ctx.createGain();
    safeSetParam(purrVca.gain, 0.65, t0);
    amLfo.connect(amGain);
    amGain.connect(purrVca.gain);

    // Dual resonant vocal formant bandpass filters (320Hz & 880Hz sweeping down)
    var f1 = ctx.createBiquadFilter();
    f1.type = 'bandpass';
    safeSetParam(f1.frequency, isEnraged ? 390 : 320, t0);
    safeRamp(f1.frequency, 190, t0 + dur, true);
    safeSetParam(f1.Q, 4.2, t0);

    var f2 = ctx.createBiquadFilter();
    f2.type = 'bandpass';
    safeSetParam(f2.frequency, isEnraged ? 1050 : 880, t0);
    safeRamp(f2.frequency, 420, t0 + dur, true);
    safeSetParam(f2.Q, 5.4, t0);

    var mix = ctx.createGain();
    expEnv(mix, t0, 0.14, isEnraged ? 0.56 : 0.36, dur - 0.1);

    saw1.connect(purrVca);
    saw2.connect(purrVca);
    purrVca.connect(f1);
    purrVca.connect(f2);
    f1.connect(mix);
    f2.connect(mix);

    // Raspy inhuman whisper/breath layer
    var rasp = makeNoiseSource(buffers.pinkStereo, false);
    var rBP = ctx.createBiquadFilter();
    rBP.type = 'bandpass';
    safeSetParam(rBP.frequency, isEnraged ? 1350 : 820, t0);
    safeRamp(rBP.frequency, 480, t0 + dur, true);
    safeSetParam(rBP.Q, 1.8, t0);
    var rG = ctx.createGain();
    expEnv(rG, t0, 0.12, isEnraged ? 0.3 : 0.16, dur);
    rasp.src.connect(rBP); rBP.connect(rG); rG.connect(mix);

    // When enraged, add distorted metallic screech overtone
    var extraNodes = [];
    if (isEnraged && curves.softClip) {
      var shaper = ctx.createWaveShaper();
      shaper.curve = curves.softClip;
      mix.connect(shaper);
      shaper.connect(bus.input);
      extraNodes.push(shaper);

      var scr = ctx.createOscillator();
      scr.type = 'sawtooth';
      safeSetParam(scr.frequency, randRange(660, 820), t0);
      safeRamp(scr.frequency, 410, t0 + dur * 0.85, true);
      var scrBP = ctx.createBiquadFilter();
      scrBP.type = 'bandpass';
      safeSetParam(scrBP.frequency, 1480, t0);
      safeSetParam(scrBP.Q, 3.8, t0);
      var scrG = ctx.createGain();
      expEnv(scrG, t0, 0.06, 0.24, dur * 0.85);
      scr.connect(scrBP); scrBP.connect(scrG); scrG.connect(bus.input);
      scr.start(t0); scr.stop(t0 + dur + 0.08);
      extraNodes.push(scr, scrBP, scrG);
    } else {
      mix.connect(bus.input);
    }

    saw1.start(t0); saw1.stop(t0 + dur + 0.1);
    saw2.start(t0); saw2.stop(t0 + dur + 0.1);
    amLfo.start(t0); amLfo.stop(t0 + dur + 0.1);
    rasp.src.start(t0, rasp.offset, dur + 0.05);

    bindCleanup(saw1, bus.nodes.concat([
      saw1, saw2, amLfo, amGain, purrVca, f1, f2, mix, rasp.src, rBP, rG
    ], extraNodes));
  };

  A.playSightingSting = function (intensity) {
    if (!canPlayWorld() || !buffers.white) return;
    var t0 = ctx.currentTime;
    // Enforce internal ~10s cooldown so sighting never spams
    if (t0 - lastSightingTime < 10.0) return;
    lastSightingTime = t0;

    var amt = clamp(typeof intensity === 'number' ? intensity : 0.85, 0.2, 1.0);
    var dur = 2.05;
    var bus = createSpatialBus(null, null, null, 0.65);

    // Dissonant high bowed-metal / horror violin cluster (830, 878, 1245Hz)
    var hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    safeSetParam(hp.frequency, 620, t0);
    safeRamp(hp.frequency, 1080, t0 + 0.55, true);
    safeRamp(hp.frequency, 520, t0 + dur, true);

    var masterG = ctx.createGain();
    safeSetParam(masterG.gain, 0.0001, t0);
    safeRamp(masterG.gain, 0.22 * amt, t0 + 0.18, true);
    safeRamp(masterG.gain, 0.34 * amt, t0 + 0.42, true);
    safeRamp(masterG.gain, 0.0001, t0 + dur, true);

    var freqs = [830, 878, 1245];
    var oscs = [];
    for (var i = 0; i < freqs.length; i++) {
      var o = ctx.createOscillator();
      o.type = 'sawtooth';
      safeSetParam(o.frequency, freqs[i], t0);
      safeRamp(o.frequency, freqs[i] * 1.025, t0 + 0.4, true);
      safeRamp(o.frequency, freqs[i] * 0.72, t0 + dur, true);
      var og = ctx.createGain();
      safeSetParam(og.gain, i === 2 ? 0.28 : 0.36, t0);
      o.connect(og);
      og.connect(hp);
      o.start(t0);
      o.stop(t0 + dur + 0.15);
      oscs.push(o, og);
    }

    // Subtle bowed rosin scrape noise
    var bow = makeNoiseSource(buffers.white, false);
    var bBP = ctx.createBiquadFilter();
    bBP.type = 'bandpass';
    safeSetParam(bBP.frequency, 2600, t0);
    safeSetParam(bBP.Q, 4.0, t0);
    var bG = ctx.createGain();
    expEnv(bG, t0, 0.22, 0.1 * amt, 1.35);
    bow.src.connect(bBP); bBP.connect(bG); bG.connect(hp);

    hp.connect(masterG);
    masterG.connect(bus.input);

    bow.src.start(t0, bow.offset, 1.65);
    bindCleanup(oscs[0], bus.nodes.concat(oscs, [hp, masterG, bow.src, bBP, bG]));
  };

  A.playJumpscare = function () {
    if (!canPlayWorld() || !buffers.white) return;
    var t0 = ctx.currentTime;
    var bus = createSpatialBus(null, null, null, 0.5);

    // 1. Massive sub-bass drop (95Hz -> 24Hz)
    var sub = ctx.createOscillator();
    sub.type = 'sine';
    safeSetParam(sub.frequency, 95, t0);
    safeRamp(sub.frequency, 24, t0 + 0.95, true);
    var subG = ctx.createGain();
    expEnv(subG, t0, 0.008, 0.85, 1.15);
    sub.connect(subG);
    subG.connect(bus.input);

    // 2. Screaming dissonant saw/FM formant shriek cluster through harsh clipping
    var shaper = ctx.createWaveShaper();
    shaper.curve = curves.harshClip || curves.softClip;
    var shriekMix = ctx.createGain();
    expEnv(shriekMix, t0, 0.012, 0.34, 1.15);
    shriekMix.connect(shaper);
    shaper.connect(bus.input);

    var fmMod = ctx.createOscillator();
    fmMod.type = 'sawtooth';
    safeSetParam(fmMod.frequency, 92, t0);
    safeRamp(fmMod.frequency, 44, t0 + 1.0, true);
    var fmAmt = ctx.createGain();
    safeSetParam(fmAmt.gain, 320, t0);
    fmMod.connect(fmAmt);

    var shriekFreqs = [310, 331, 618, 658, 932, 1315];
    var shriekNodes = [];
    for (var i = 0; i < shriekFreqs.length; i++) {
      var so = ctx.createOscillator();
      so.type = i % 2 === 0 ? 'sawtooth' : 'square';
      safeSetParam(so.frequency, shriekFreqs[i], t0);
      safeRamp(so.frequency, shriekFreqs[i] * 0.64, t0 + 1.12, true);
      fmAmt.connect(so.frequency);
      var sg = ctx.createGain();
      safeSetParam(sg.gain, 0.16, t0);
      so.connect(sg);
      sg.connect(shriekMix);
      so.start(t0);
      so.stop(t0 + 1.28);
      shriekNodes.push(so, sg);
    }

    // 3. Crunchy clipped distortion noise burst
    var ns = makeNoiseSource(buffers.white, false);
    var nBP = ctx.createBiquadFilter();
    nBP.type = 'bandpass';
    safeSetParam(nBP.frequency, 2200, t0);
    safeRamp(nBP.frequency, 680, t0 + 0.9, true);
    safeSetParam(nBP.Q, 0.65, t0);
    var nShaper = ctx.createWaveShaper();
    nShaper.curve = curves.softClip;
    var nG = ctx.createGain();
    expEnv(nG, t0, 0.005, 0.48, 0.86);
    ns.src.connect(nBP); nBP.connect(nShaper); nShaper.connect(nG); nG.connect(bus.input);

    // 4. Fading high-pitched tinnitus ring
    var ring = ctx.createOscillator();
    ring.type = 'sine';
    safeSetParam(ring.frequency, 3850, t0 + 0.08);
    var ringG = ctx.createGain();
    expEnv(ringG, t0 + 0.08, 0.14, 0.065, 2.75);
    ring.connect(ringG);
    ringG.connect(sfxBus);

    sub.start(t0); sub.stop(t0 + 1.25);
    fmMod.start(t0); fmMod.stop(t0 + 1.25);
    ns.src.start(t0, ns.offset, 0.96);
    ring.start(t0 + 0.08); ring.stop(t0 + 3.05);

    bindCleanup(ring, bus.nodes.concat(shriekNodes, [
      sub, subG, shaper, shriekMix, fmMod, fmAmt, ns.src, nBP, nShaper, nG, ring, ringG
    ]));
  };

  // ---- UI & End-State Sounds ----
  A.playUIHover = function () {
    if (!canPlayWorld()) return;
    var t0 = ctx.currentTime;
    var o = ctx.createOscillator();
    o.type = 'sine';
    safeSetParam(o.frequency, 460, t0);
    safeRamp(o.frequency, 520, t0 + 0.04, true);
    var g = ctx.createGain();
    expEnv(g, t0, 0.004, 0.045, 0.048);
    o.connect(g); g.connect(uiBus);
    o.start(t0); o.stop(t0 + 0.065);
    bindCleanup(o, [o, g]);
  };

  A.playUIClick = function () {
    if (!canPlayWorld() || !buffers.white) return;
    var t0 = ctx.currentTime;
    var o = ctx.createOscillator();
    o.type = 'triangle';
    safeSetParam(o.frequency, 340, t0);
    safeRamp(o.frequency, 150, t0 + 0.055, true);
    var g = ctx.createGain();
    expEnv(g, t0, 0.002, 0.11, 0.06);

    var ns = makeNoiseSource(buffers.white, false);
    var hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    safeSetParam(hp.frequency, 1800, t0);
    var ng = ctx.createGain();
    expEnv(ng, t0, 0.001, 0.06, 0.02);

    o.connect(g); g.connect(uiBus);
    ns.src.connect(hp); hp.connect(ng); ng.connect(uiBus);
    o.start(t0); o.stop(t0 + 0.075);
    ns.src.start(t0, ns.offset, 0.03);
    bindCleanup(o, [o, g, ns.src, hp, ng]);
  };

  A.playVictory = function () {
    if (!canPlayWorld()) return;
    var t0 = ctx.currentTime;
    // Eerie solemn relief chord (Dm(add9) slow dark organ/pad swell — NOT 8-bit chiptune)
    var freqs = [146.83, 220.0, 261.63, 329.63, 349.23];
    var lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    safeSetParam(lp.frequency, 380, t0);
    safeRamp(lp.frequency, 920, t0 + 1.2, true);
    safeRamp(lp.frequency, 320, t0 + 4.4, true);

    var padG = ctx.createGain();
    safeSetParam(padG.gain, 0.0001, t0);
    safeRamp(padG.gain, 0.24, t0 + 0.9, true);
    safeRamp(padG.gain, 0.0001, t0 + 4.6, true);

    var revG = ctx.createGain();
    safeSetParam(revG.gain, 0.55, t0);

    lp.connect(padG);
    padG.connect(uiBus);
    padG.connect(revG);
    revG.connect(reverbSend);

    var nodes = [lp, padG, revG];
    for (var i = 0; i < freqs.length; i++) {
      var o = ctx.createOscillator();
      o.type = i === 0 ? 'triangle' : 'sawtooth';
      safeSetParam(o.frequency, freqs[i] * randRange(0.996, 1.004), t0);
      var og = ctx.createGain();
      safeSetParam(og.gain, i === 0 ? 0.4 : 0.16, t0);
      o.connect(og); og.connect(lp);
      o.start(t0 + i * 0.08);
      o.stop(t0 + 4.8);
      nodes.push(o, og);
    }
    bindCleanup(nodes[3], nodes);
  };

  A.playGameOver = function () {
    if (!canPlayWorld()) return;
    var t0 = ctx.currentTime;
    // Haunting dark dissonant drone descent
    var lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    safeSetParam(lp.frequency, 640, t0);
    safeRamp(lp.frequency, 110, t0 + 3.2, true);

    var busG = ctx.createGain();
    safeSetParam(busG.gain, 0.0001, t0);
    safeRamp(busG.gain, 0.28, t0 + 0.35, true);
    safeRamp(busG.gain, 0.0001, t0 + 3.5, true);

    var revG = ctx.createGain();
    safeSetParam(revG.gain, 0.55, t0);

    lp.connect(busG);
    busG.connect(uiBus);
    busG.connect(revG);
    revG.connect(reverbSend);

    var pairs = [
      [110.0, 55.0],
      [116.54, 58.27], // minor second grind
      [155.56, 77.78], // tritone
      [220.0, 92.5]
    ];
    var nodes = [lp, busG, revG];
    for (var i = 0; i < pairs.length; i++) {
      var o = ctx.createOscillator();
      o.type = i === 0 ? 'sawtooth' : 'triangle';
      safeSetParam(o.frequency, pairs[i][0], t0);
      safeRamp(o.frequency, pairs[i][1], t0 + 3.2, true);
      var og = ctx.createGain();
      safeSetParam(og.gain, i === 0 ? 0.38 : 0.22, t0);
      o.connect(og); og.connect(lp);
      o.start(t0);
      o.stop(t0 + 3.65);
      nodes.push(o, og);
    }
    bindCleanup(nodes[3], nodes);
  };

  return A;
})();
