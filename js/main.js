// GARGENTIC — main.js. First-person controls, physics, interactions, lighting, loop.
window.GARG = window.GARG || {};
GARG.Game = (function () {
  'use strict';

  var STATE = {
    TITLE: 0,
    STORY: 1,
    PLAYING: 2,
    PAUSED: 3,
    GAMEOVER: 4,
    VICTORY: 5,
    ERROR: 6
  };

  // Player / Camera constants (Y-up right-handed, floor y=0)
  var EYE_STAND = 1.62;
  var EYE_CROUCH = 0.98;
  var PLAYER_RADIUS = 0.28;
  var WALK_SPEED = 2.9;
  var CROUCH_SPEED = 1.55;
  var SPRINT_SPEED = 5.1;
  var TURN_SPEED = 2.2;
  var BASE_FOV = 70;
  var SPRINT_FOV = 77;
  var PITCH_LIMIT = 1.15;
  var BATTERY_DRAIN = 0.0085;
  var BATTERY_PICKUP = 0.48;
  var JUMPSCARE_DUR = 1.35;
  var TIME_LIMIT = 390; // 6:30 fair countdown timer
  var MAX_CARRY = 2;
  var REQUIRED_TOTAL = 8;
  var BAKE_DURATION = 22.0;

  var state = STATE.TITLE;
  var level = null;
  var Textures = null;
  var Scene3D = null;
  var Renderer = null;
  var Audio = null;
  var AI = null;
  var UI = null;
  var glCanvas = null;

  var rendererOk = false;
  var lastTime = 0;
  var worldTime = 0;
  var runTime = 0;

  // Player state
  var px = 15, py = EYE_STAND, pz = 25;
  var yaw = -Math.PI / 2, pitch = 0, roll = 0;
  var vx = 0, vz = 0;
  var curFov = BASE_FOV;
  var crouchToggle = false;
  var isCrouching = false;
  var isSprinting = false;
  var winded = false;
  var bobPhase = 0;
  var bobY = 0;
  var bobX = 0;
  var stepDistAccum = 0;
  var sprintNoiseTimer = 0;

  // Physically swayed flashlight direction
  var flashYaw = -Math.PI / 2;
  var flashPitch = 0;
  var flashOn = true;
  var battery = 1.0;

  // Run stats & progression
  var lives = 3;
  var stamina = 1.0;
  var timeRemaining = TIME_LIMIT;
  var defeatReason = 'consumed';
  var carrying = [];
  var deposited = { pasta: 0, tomato: 0, cheese: 0, meat: 0 };
  var depositedTotal = 0;
  var ovenState = 'COLLECTING'; // 'COLLECTING' | 'READY_TO_START' | 'BAKING' | 'DONE'
  var ovenBakeProgress = 0;
  var lasagnaCount = 0;
  var doorUnlocked = false;
  var blackoutsCount = 0;

  // Power / Blackout system
  var powerOn = true;
  var powerLevel = 1.0;
  var powerTarget = 1.0;
  var powerFlicker = 0;
  var powerRestoreFlickerT = 0;
  var overloadTimer = 95;
  var repairProgress = 0;
  var repairSparkTimer = 0;
  var repairNoiseTimer = 0;

  // Storm lightning
  var lightningTimer = 22;
  var lightningPhase = -1;
  var lightningIntensity = 0;
  var thunderDelay = -1;
  var thunderIntensity = 0;

  // Jumpscare & threat feedback
  var jumpscareT = 0;
  var jumpscareActive = false;
  var damageFlash = 0;
  var heartbeatPulse = 0;
  var lastSightStingT = -20;

  // Input state
  var keys = {};
  var dragging = false;
  var lastMouseX = 0;
  var lastMouseY = 0;
  var pointerLocked = false;
  var escPausedThisFrame = false;

  // Current contextual interaction target
  var activeInteract = null;
  var garfieldOverride = null;

  var LASAGNA_CAPTIONS = [
    '',
    'The cheese is still hot. He knows one is gone.',
    'Something scratched behind the dining wall.',
    'The portraits are staring back now.',
    'Heavy steps above the ceiling. Keep the light low.',
    'One pan left. Do not stop moving.',
    'SIX OFFERINGS. THE FRONT DOOR IS UNCHAINED.'
  ];

  // ---------- Safe Helpers ----------
  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function angleDiff(target, cur) {
    var d = target - cur;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
  }

  function hasFn(obj, name) {
    return obj && typeof obj[name] === 'function';
  }

  function applySettings(s) {
    if (!s) return;
    if (hasFn(Audio, 'setVolume')) Audio.setVolume(clamp((s.volume || 0) / 100, 0, 1));
    if (hasFn(Renderer, 'setOptions')) {
      Renderer.setOptions({
        vhsEnabled: !!s.vhsEnabled,
        grainStrength: s.vhsEnabled ? 1.0 : 0.0,
        fov: curFov
      });
    }
  }

  function getSettings() {
    if (hasFn(UI, 'getSettings')) return UI.getSettings();
    return { sensitivity: 1.0, volume: 85, vhsEnabled: true, invertY: false };
  }

  function getExitDoor() {
    return (level && (level.exitDoor || level.door)) || { x: 15, z: 1, faceZ: 1, unlocked: false };
  }

  function getFloorMat(x, z) {
    if (hasFn(level, 'getFloorMat')) return level.getFloorMat(x, z) || 'wood';
    return 'wood';
  }

  function getRoomName(x, z) {
    if (hasFn(level, 'getRoomAt')) {
      var r = level.getRoomAt(x, z);
      if (r && r.name) return r.name;
    }
    return 'DARK HALLWAY';
  }

  function dist2D(ax, az, bx, bz) {
    var dx = ax - bx;
    var dz = az - bz;
    return Math.sqrt(dx * dx + dz * dz);
  }

  // ---------- Boot ----------
  function init() {
    level = GARG.Level;
    Textures = GARG.Textures;
    Scene3D = GARG.Scene3D;
    Renderer = GARG.Renderer;
    Audio = GARG.Audio;
    AI = GARG.AI;
    UI = GARG.UI;
    glCanvas = document.getElementById('gl-canvas');

    if (UI && hasFn(UI, 'init')) {
      UI.init({
        onStart: onStartFromTitle,
        onSkipStory: startNewRun,
        onResume: resumeGame,
        onRestart: startNewRun,
        onQuitToTitle: quitToTitle,
        onSettingsChange: applySettings
      });
    }

    if (!level) {
      failBoot('Level module (js/level.js) failed to load.');
      return;
    }

    if (hasFn(level, 'verify')) {
      try {
        var check = level.verify();
        if (check && !check.ok && window.console && console.warn) {
          console.warn('[GARG.Level.verify] issues:', check.issues);
        }
      } catch (e) {
        if (window.console && console.warn) console.warn('[GARG.Level.verify] threw:', e);
      }
    }

    function afterTextures() {
      if (!Renderer || !hasFn(Renderer, 'init')) {
        failBoot('3D Renderer module (js/renderer.js) failed to load.');
        return;
      }
      var res;
      try {
        res = Renderer.init(glCanvas, level, Textures, Scene3D);
      } catch (e) {
        failBoot('WebGL2 initialization error: ' + (e && e.message ? e.message : String(e)));
        return;
      }
      if (!res || res.ok === false) {
        failBoot((res && res.error) ? res.error : 'Unable to initialize WebGL2 context.');
        return;
      }
      rendererOk = true;

      if (hasFn(AI, 'init')) {
        AI.init(level, {
          onCatch: onAICatch,
          onStep: function (gx, gz, heavy) {
            if (hasFn(Audio, 'playGarfieldStep')) Audio.playGarfieldStep(gx, gz, heavy);
          },
          onGrowl: function (gx, gz, enraged) {
            if (hasFn(Audio, 'playGarfieldGrowl')) Audio.playGarfieldGrowl(gx, gz, enraged);
          },
          onDoorSmash: function (door) {
            if (door) {
              door.open = true;
              door.targetFrac = 1;
              door.smashed = true;
              if (hasFn(Audio, 'playDoorSmash')) Audio.playDoorSmash(door.x, door.z);
              var d = dist2D(px, pz, door.x, door.z);
              if (d < 14 && hasFn(Renderer, 'triggerShake')) {
                Renderer.triggerShake(clamp(0.42 * (1 - d / 14), 0.08, 0.42), 0.35);
              }
            }
          },
          onSightPlayer: function (intensity) {
            if (worldTime - lastSightStingT > 10.0) {
              lastSightStingT = worldTime;
              if (hasFn(Audio, 'playSightingSting')) Audio.playSightingSting(intensity || 0.8);
            }
          },
          onSabotageBreaker: function (breaker) {
            if (powerOn) triggerBlackout(breaker, false);
          },
          onFlashlightAggravate: function (gx, gz) {
            if (hasFn(Audio, 'playFlashlightAggravate')) Audio.playFlashlightAggravate(gx, gz);
          },
          onCaption: function (text) {
            if (state === STATE.PLAYING && text && hasFn(UI, 'caption')) {
              UI.caption(text, 3000, false);
            }
          }
        });
      }

      applySettings(getSettings());
      resetPlayerToSpawn();
      bindInput();
      UI.showScreen('title');
      lastTime = performance.now();
      requestAnimationFrame(loop);
    }

    var pending = 0;
    var booted = false;
    function markTaskDone() {
      pending--;
      if (pending <= 0 && !booted) {
        booted = true;
        afterTextures();
      }
    }

    var hasTexInit = Textures && hasFn(Textures, 'init');
    var rig = GARG.GarfieldRig;
    var hasRigInit = rig && hasFn(rig, 'initTextures');
    if (hasTexInit) pending++;
    if (hasRigInit) pending++;

    if (pending === 0) {
      booted = true;
      afterTextures();
      return;
    }

    if (hasTexInit) {
      var texDone = false;
      function onTexDone() {
        if (texDone) return;
        texDone = true;
        markTaskDone();
      }
      try {
        Textures.init(onTexDone);
      } catch (e) {
        if (window.console && console.warn) console.warn('[Textures.init] threw:', e);
        onTexDone();
      }
    }

    if (hasRigInit) {
      var rigDone = false;
      function onRigDone() {
        if (rigDone) return;
        rigDone = true;
        markTaskDone();
      }
      try {
        rig.initTextures(onRigDone);
      } catch (e) {
        if (window.console && console.warn) console.warn('[GarfieldRig.initTextures] threw:', e);
        onRigDone();
      }
    }
  }

  function failBoot(msg) {
    rendererOk = false;
    state = STATE.ERROR;
    if (hasFn(UI, 'showError')) UI.showError(msg);
  }

  // ---------- Run Lifecycle ----------
  function resetPlayerToSpawn() {
    var sp = (level && level.spawn) || { x: 15, z: 25, yaw: -Math.PI / 2 };
    px = sp.x;
    pz = sp.z;
    py = EYE_STAND;
    yaw = typeof sp.yaw === 'number' ? sp.yaw : -Math.PI / 2;
    pitch = 0;
    roll = 0;
    vx = 0;
    vz = 0;
    flashYaw = yaw;
    flashPitch = pitch;
    crouchToggle = false;
    isCrouching = false;
    isSprinting = false;
    winded = false;
    bobPhase = 0;
    bobY = 0;
    bobX = 0;
    stepDistAccum = 0;
    curFov = BASE_FOV;
  }

  function onStartFromTitle() {
    if (state !== STATE.TITLE) return;
    if (hasFn(Audio, 'unlock')) Audio.unlock();
    state = STATE.STORY;
    UI.showScreen('story');
  }

  function startNewRun() {
    if (hasFn(Audio, 'unlock')) Audio.unlock();
    if (hasFn(Audio, 'setPaused')) Audio.setPaused(false);
    if (hasFn(level, 'resetRuntime')) level.resetRuntime();

    resetPlayerToSpawn();
    lives = 3;
    battery = 1.0;
    stamina = 1.0;
    flashOn = true;
    timeRemaining = TIME_LIMIT;
    defeatReason = 'consumed';
    carrying = [];
    deposited = { pasta: 0, tomato: 0, cheese: 0, meat: 0 };
    depositedTotal = 0;
    ovenState = 'COLLECTING';
    ovenBakeProgress = 0;
    lasagnaCount = 0;
    doorUnlocked = false;
    blackoutsCount = 0;
    runTime = 0;

    powerOn = true;
    powerLevel = 1.0;
    powerTarget = 1.0;
    powerFlicker = 0;
    powerRestoreFlickerT = 0;
    overloadTimer = 95 + Math.random() * 20;
    repairProgress = 0;
    repairSparkTimer = 0;
    repairNoiseTimer = 0;

    lightningTimer = 18 + Math.random() * 14;
    lightningPhase = -1;
    lightningIntensity = 0;
    thunderDelay = -1;

    jumpscareT = 0;
    jumpscareActive = false;
    damageFlash = 0;
    heartbeatPulse = 0;
    activeInteract = null;
    keys = {};
    dragging = false;

    if (hasFn(AI, 'start')) AI.start();

    state = STATE.PLAYING;
    UI.showScreen('none');
    UI.setPointerLockHint(!pointerLocked);
    UI.caption('Gather the ingredients. Bring them to the kitchen oven.', 4200, false);

    requestLockSafe();
  }

  function pauseGame() {
    if (state !== STATE.PLAYING) return;
    state = STATE.PAUSED;
    keys = {};
    dragging = false;
    if (hasFn(Audio, 'setPaused')) Audio.setPaused(true);
    exitLockSafe();
    UI.showScreen('paused');
  }

  function resumeGame() {
    if (state !== STATE.PAUSED) return;
    state = STATE.PLAYING;
    if (hasFn(Audio, 'setPaused')) Audio.setPaused(false);
    UI.showScreen('none');
    UI.setPointerLockHint(!pointerLocked);
    requestLockSafe();
  }

  function quitToTitle() {
    keys = {};
    dragging = false;
    jumpscareActive = false;
    jumpscareT = 0;
    if (hasFn(AI, 'stop')) AI.stop();
    if (hasFn(Audio, 'setPaused')) Audio.setPaused(false);
    if (hasFn(UI, 'caption')) UI.caption('');
    exitLockSafe();
    state = STATE.TITLE;
    UI.showScreen('title');
  }

  function computeRank() {
    if (lives >= 3 && timeRemaining >= 150 && blackoutsCount <= 2) return 'S';
    if (lives >= 2 && timeRemaining >= 80) return 'A';
    if (lives >= 1 && timeRemaining >= 25) return 'B';
    return 'C';
  }

  function triggerVictory() {
    if (state === STATE.VICTORY) return;
    state = STATE.VICTORY;
    keys = {};
    dragging = false;
    jumpscareActive = false;
    exitLockSafe();
    if (hasFn(AI, 'stop')) AI.stop();
    if (hasFn(Audio, 'playVictory')) Audio.playVictory();
    UI.setEndStats('victory', {
      ingredients: depositedTotal,
      requiredTotal: REQUIRED_TOTAL,
      timeSec: runTime,
      timeLeftSec: timeRemaining,
      livesLeft: lives,
      blackouts: blackoutsCount,
      rank: computeRank()
    });
    UI.caption('');
    UI.showScreen('victory');
  }

  function triggerGameOver() {
    if (state === STATE.GAMEOVER) return;
    state = STATE.GAMEOVER;
    keys = {};
    dragging = false;
    jumpscareActive = false;
    exitLockSafe();
    if (hasFn(AI, 'stop')) AI.stop();
    if (hasFn(Audio, 'playGameOver')) Audio.playGameOver();
    UI.setEndStats('gameover', {
      ingredients: depositedTotal,
      requiredTotal: REQUIRED_TOTAL,
      timeSec: runTime,
      livesLeft: 0,
      blackouts: blackoutsCount,
      reason: defeatReason
    });
    UI.caption('');
    UI.showScreen('gameover');
  }

  // ---------- Pointer Lock Helpers ----------
  function requestLockSafe() {
    if (!glCanvas || typeof glCanvas.requestPointerLock !== 'function') return;
    try {
      var p = glCanvas.requestPointerLock();
      if (p && typeof p.catch === 'function') p.catch(function () {});
    } catch (_) {
      // safe no-op in sandboxes/headless environments
    }
  }

  function exitLockSafe() {
    if (document.pointerLockElement && typeof document.exitPointerLock === 'function') {
      try { document.exitPointerLock(); } catch (_) {}
    }
  }

  // ---------- Input ----------
  function bindInput() {
    document.addEventListener('keydown', function (e) {
      var k = e.key.toLowerCase();
      if (k === 'arrowup' || k === 'arrowdown' || k === 'arrowleft' || k === 'arrowright' || k === ' ') {
        e.preventDefault();
      }
      var wasDown = !!keys[k];
      keys[k] = true;

      if (k === 'm' && !wasDown) {
        if (hasFn(Audio, 'toggleMute')) Audio.toggleMute();
        return;
      }

      if (k === 'enter' && !wasDown) {
        if (state === STATE.TITLE) { onStartFromTitle(); return; }
        if (state === STATE.STORY) { startNewRun(); return; }
        if (state === STATE.GAMEOVER || state === STATE.VICTORY) { startNewRun(); return; }
      }

      if ((k === 'p' || k === 'escape') && !wasDown) {
        if (state === STATE.PLAYING) {
          escPausedThisFrame = (k === 'escape');
          pauseGame();
          return;
        }
        if (state === STATE.PAUSED) {
          resumeGame();
          return;
        }
      }

      if (state === STATE.PLAYING && !jumpscareActive && !wasDown) {
        if (k === 'f') {
          flashOn = !flashOn;
          if (hasFn(Audio, 'playFlashlightClick')) Audio.playFlashlightClick(flashOn);
        } else if (k === 'c') {
          crouchToggle = !crouchToggle;
        } else if (k === 'e') {
          tryInstantInteract();
        }
      }
    });

    document.addEventListener('keyup', function (e) {
      keys[e.key.toLowerCase()] = false;
    });

    window.addEventListener('blur', function () {
      keys = {};
      dragging = false;
    });

    if (glCanvas) {
      glCanvas.addEventListener('mousedown', function (e) {
        if (hasFn(Audio, 'unlock')) Audio.unlock();
        if (state !== STATE.PLAYING) return;
        if (!pointerLocked) {
          dragging = true;
          lastMouseX = e.clientX;
          lastMouseY = e.clientY;
          if (e.button === 0) requestLockSafe();
        }
      });
    }

    document.addEventListener('mouseup', function () {
      dragging = false;
    });

    document.addEventListener('mousemove', function (e) {
      if (state !== STATE.PLAYING || jumpscareActive) return;
      var s = getSettings();
      var sens = (s.sensitivity || 1.0) * 0.0024;
      var inv = s.invertY ? -1 : 1;

      if (pointerLocked) {
        yaw += (e.movementX || 0) * sens;
        pitch = clamp(pitch - (e.movementY || 0) * sens * inv, -PITCH_LIMIT, PITCH_LIMIT);
      } else if (dragging) {
        var dx = e.clientX - lastMouseX;
        var dy = e.clientY - lastMouseY;
        lastMouseX = e.clientX;
        lastMouseY = e.clientY;
        yaw += dx * sens * 1.45;
        pitch = clamp(pitch - dy * sens * 1.45 * inv, -PITCH_LIMIT, PITCH_LIMIT);
      }
    });

    document.addEventListener('pointerlockchange', function () {
      var lockedNow = (document.pointerLockElement === glCanvas);
      var wasLocked = pointerLocked;
      pointerLocked = lockedNow;
      if (state === STATE.PLAYING) {
        UI.setPointerLockHint(!pointerLocked);
        if (wasLocked && !lockedNow && !escPausedThisFrame) {
          // Non-intrusive: keep playing with drag/arrow fallback + hint visible
          UI.setPointerLockHint(true);
        }
      } else {
        UI.setPointerLockHint(false);
      }
      escPausedThisFrame = false;
    });

    window.addEventListener('resize', function () {
      if (hasFn(Renderer, 'resize')) Renderer.resize();
      if (hasFn(UI, 'resize')) UI.resize();
    });
  }

  // ---------- Power / Blackout & Storm ----------
  function breakerSparkPos(breaker) {
    if (!breaker) return { x: px, y: 1.4, z: pz };
    return {
      x: breaker.x + (breaker.normalX || 0) * 0.18,
      y: typeof breaker.y === 'number' ? breaker.y : 1.4,
      z: breaker.z + (breaker.normalZ || 0) * 0.18
    };
  }

  function triggerBlackout(breaker, fromOven) {
    if (!powerOn) return;
    powerOn = false;
    powerTarget = 0.0;
    blackoutsCount++;
    repairProgress = 0;
    overloadTimer = 75 + Math.random() * 20;

    var br = breaker || (level.breakers && level.breakers[0]) || null;
    var sp = breakerSparkPos(br);

    if (hasFn(Audio, 'playBreakerTrip')) Audio.playBreakerTrip(sp.x, sp.z);
    if (hasFn(Renderer, 'spawnSparks')) Renderer.spawnSparks(sp.x, sp.y, sp.z, 22);
    if (hasFn(Renderer, 'triggerShake')) Renderer.triggerShake(fromOven ? 0.42 : 0.32, 0.38);
    if (hasFn(UI, 'caption')) {
      UI.caption(
        fromOven
          ? "THE OVEN BLEW THE BREAKER! HE'S HUNGRY — RESTORE THE POWER!"
          : 'THE POWER DIED. RESET THE BREAKER.',
        fromOven ? 4800 : 4200,
        true
      );
    }
  }

  function restorePower(breaker) {
    powerOn = true;
    powerTarget = 1.0;
    powerRestoreFlickerT = 1.15;
    repairProgress = 0;
    overloadTimer = 75 + Math.random() * 20;

    var sp = breakerSparkPos(breaker);
    if (hasFn(Audio, 'playBreakerRestore')) Audio.playBreakerRestore(sp.x, sp.z);
    if (hasFn(Renderer, 'spawnSparks')) Renderer.spawnSparks(sp.x, sp.y, sp.z, 12);
    if (hasFn(AI, 'onNoise')) AI.onNoise(sp.x, sp.z, 14, 2, 0.08);
    if (hasFn(UI, 'caption')) {
      UI.caption(
        ovenState === 'BAKING'
          ? 'Power restored. The oven roars back to life.'
          : 'The lights stutter back to life.',
        2800,
        false
      );
    }
  }

  function updateStorm(dt) {
    if (lightningPhase >= 0) {
      lightningPhase += dt;
      // Crisp double-flash: 0 -> 1 -> 0.4 -> 0.9 -> 0 over ~0.62s
      if (lightningPhase < 0.07) {
        lightningIntensity = lightningPhase / 0.07;
      } else if (lightningPhase < 0.16) {
        lightningIntensity = lerp(1.0, 0.38, (lightningPhase - 0.07) / 0.09);
      } else if (lightningPhase < 0.24) {
        lightningIntensity = lerp(0.38, 0.92, (lightningPhase - 0.16) / 0.08);
      } else if (lightningPhase < 0.62) {
        lightningIntensity = Math.max(0, lerp(0.92, 0.0, (lightningPhase - 0.24) / 0.38));
      } else {
        lightningIntensity = 0;
        lightningPhase = -1;
      }
    } else {
      lightningTimer -= dt;
      if (lightningTimer <= 0) {
        lightningPhase = 0;
        lightningTimer = 18 + Math.random() * 17;
        thunderIntensity = 0.55 + Math.random() * 0.45;
        thunderDelay = 0.9 + Math.random() * 1.3;
      }
    }

    if (thunderDelay >= 0) {
      thunderDelay -= dt;
      if (thunderDelay < 0) {
        if (hasFn(Audio, 'playThunder')) Audio.playThunder(thunderIntensity);
      }
    }
  }

  // ---------- Contextual Interactions ----------
  function findBestInteract() {
    var fx = Math.cos(yaw);
    var fz = Math.sin(yaw);
    var best = null;
    var bestScore = -Infinity;

    function consider(type, obj, x, z, maxDist, key, label, urgent, bonus) {
      var dx = x - px;
      var dz = z - pz;
      var d = Math.sqrt(dx * dx + dz * dz);
      if (d > maxDist) return;
      var invD = d > 0.001 ? 1 / d : 0;
      var dot = (dx * invD) * fx + (dz * invD) * fz;
      // Tightened look-at cone so side-room doors don't leak prompts when looking forward
      if (type === 'door') {
        if (d <= 1.05 ? dot < 0.35 : dot < 0.72) return;
      } else {
        if (d > 0.85 && dot < 0.68) return;
      }
      var score = dot * 2.2 - d * 0.75 + (bonus || 0);
      if (score > bestScore) {
        bestScore = score;
        best = { type: type, obj: obj, dist: d, key: key, label: label, urgent: !!urgent };
      }
    }

    var i;
    // 1. World Ingredients
    if (level.ingredients) {
      for (i = 0; i < level.ingredients.length; i++) {
        var ing = level.ingredients[i];
        if (ing.state !== 'world') continue;
        var ingLabel = (ing.label || ing.type || 'INGREDIENT').toUpperCase();
        if (carrying.length < MAX_CARRY) {
          consider('ingredient', ing, ing.x, ing.z, 2.35, 'E', 'TAKE ' + ingLabel, false, 0.80);
        } else {
          consider('ingredient_full', ing, ing.x, ing.z, 2.35, '', 'HANDS FULL (2/2) — BRING TO OVEN', false, 0.45);
        }
      }
    }
    // 2. Kitchen Oven
    if (level.oven) {
      var ov = level.oven;
      var ovX = (ov.interactX !== undefined) ? (ov.x * 0.5 + ov.interactX * 0.5) : ov.x;
      var ovZ = (ov.interactZ !== undefined) ? (ov.z * 0.5 + ov.interactZ * 0.5) : ov.z;
      if (ovenState === 'DONE') {
        consider('oven', ov, ovX, ovZ, 2.5, 'E', 'CLAIM LASAGNA', true, 1.1);
      } else if (ovenState === 'BAKING') {
        var bakeLabel = !powerOn
          ? 'BREAKER TRIPPED — RESTORE POWER TO BAKE'
          : ('BAKING LASAGNA · ' + Math.round(ovenBakeProgress * 100) + '%');
        consider('oven', ov, ovX, ovZ, 2.5, '', bakeLabel, !powerOn, 0.85);
      } else if (ovenState === 'READY_TO_START') {
        consider('oven', ov, ovX, ovZ, 2.5, 'E', 'START OVEN', true, 1.0);
      } else if (carrying.length > 0) {
        consider('oven', ov, ovX, ovZ, 2.5, 'E', 'ADD TO OVEN (' + carrying.length + (carrying.length === 1 ? ' ITEM)' : ' ITEMS)'), false, 0.92);
      } else {
        consider('oven', ov, ovX, ovZ, 2.5, '', 'OVEN — ' + depositedTotal + '/' + REQUIRED_TOTAL + ' INGREDIENTS', false, 0.35);
      }
    }
    // 3. Batteries
    if (level.batteries) {
      for (i = 0; i < level.batteries.length; i++) {
        var bt = level.batteries[i];
        if (!bt.taken) consider('battery', bt, bt.x, bt.z, 2.35, 'E', 'TAKE BATTERY', false, 0.55);
      }
    }
    // 4. Breaker Boxes (when power is off)
    if (!powerOn && level.breakers) {
      for (i = 0; i < level.breakers.length; i++) {
        var br = level.breakers[i];
        consider('breaker', br, br.x, br.z, 2.2, 'E', 'HOLD TO RESET BREAKER', true, 0.85);
      }
    }
    // 5. Front Exit Door (permanently sealed atmospheric barrier)
    var ex = getExitDoor();
    var exX = ex.x;
    var exZ = ex.z + (ex.faceZ ? ex.faceZ * 0.5 : 0.5);
    consider('exit', ex, exX, exZ, 2.35, '', 'CHAINED SHUT — FEED HIM FIRST', false, 0.25);
    // 6. Interior Doors
    if (level.doors) {
      for (i = 0; i < level.doors.length; i++) {
        var dr = level.doors[i];
        consider('door', dr, dr.x, dr.z, 2.15, 'E', dr.open ? 'CLOSE DOOR' : 'OPEN DOOR', false, 0.15);
      }
    }

    return best;
  }

  function collectIngredient(ing) {
    if (!ing || ing.state !== 'world' || carrying.length >= MAX_CARRY) return;
    ing.state = 'carried';
    carrying.push(ing);
    if (hasFn(Audio, 'playPickupIngredient')) {
      Audio.playPickupIngredient(ing.type, depositedTotal + carrying.length);
    }
    if (hasFn(AI, 'onNoise')) AI.onNoise(ing.x, ing.z, 10.5, 2, 0.08);
    if (hasFn(UI, 'caption')) {
      UI.caption(
        carrying.length >= MAX_CARRY
          ? 'Picked up ' + (ing.label || ing.type) + '. Hands full — take it to the kitchen oven.'
          : 'Picked up ' + (ing.label || ing.type) + ' (' + carrying.length + '/' + MAX_CARRY + ').',
        2600,
        false
      );
    }
  }

  function depositCarriedAtOven() {
    if (carrying.length === 0) return;
    var countAdded = carrying.length;
    for (var i = 0; i < carrying.length; i++) {
      var item = carrying[i];
      item.state = 'deposited';
      deposited[item.type] = (deposited[item.type] || 0) + 1;
      depositedTotal++;
    }
    carrying = [];
    lasagnaCount = depositedTotal;

    var ov = level.oven || { x: px, z: pz };
    if (hasFn(Audio, 'playOvenDeposit')) Audio.playOvenDeposit(depositedTotal, REQUIRED_TOTAL);
    if (hasFn(AI, 'onNoise')) AI.onNoise(ov.x, ov.z, 12.0, 2, 0.09);

    if (depositedTotal >= REQUIRED_TOTAL) {
      ovenState = 'READY_TO_START';
      if (hasFn(UI, 'caption')) UI.caption('All ingredients assembled! Press E to start the oven.', 3800, true);
    } else if (hasFn(UI, 'caption')) {
      UI.caption('Added ' + countAdded + ' to the pan (' + depositedTotal + '/' + REQUIRED_TOTAL + ').', 2500, false);
    }
  }

  function startOven() {
    if (ovenState !== 'READY_TO_START') return;
    ovenState = 'BAKING';
    ovenBakeProgress = 0;
    var ov = level.oven || { x: px, z: pz };
    if (hasFn(Audio, 'playOvenStart')) Audio.playOvenStart(ov.x, ov.z);
    if (hasFn(AI, 'onNoise')) AI.onNoise(ov.x, ov.z, 26, 3, 0.25);
    if (hasFn(AI, 'onOvenStarted')) AI.onOvenStarted(ov.x, ov.z);
    triggerBlackout((level.breakers && (level.breakers[1] || level.breakers[0])) || null, true);
  }

  function finishBaking() {
    if (ovenState === 'DONE') return;
    ovenState = 'DONE';
    ovenBakeProgress = 1.0;
    var ov = level.oven || { x: px, z: pz };
    if (hasFn(Audio, 'playOvenDing')) Audio.playOvenDing(ov.x, ov.z);
    if (hasFn(AI, 'onOvenDing')) AI.onOvenDing(ov.x, ov.z);
    if (hasFn(Renderer, 'triggerShake')) Renderer.triggerShake(0.18, 0.25);
    if (hasFn(UI, 'caption') && !jumpscareActive) {
      UI.caption('DING! THE LASAGNA IS DONE — CLAIM IT AT THE KITCHEN OVEN!', 5000, true);
    }
  }

  function collectBattery(bt) {
    if (!bt || bt.taken) return;
    bt.taken = true;
    battery = clamp(battery + BATTERY_PICKUP, 0, 1);
    if (hasFn(Audio, 'playPickupBattery')) Audio.playPickupBattery();
    if (hasFn(AI, 'onNoise')) AI.onNoise(bt.x, bt.z, 8.0, 1, 0.04);
    if (hasFn(UI, 'caption')) UI.caption('Battery cell recovered (+48%).', 2200, false);
  }

  function tryInstantInteract() {
    var it = findBestInteract();
    if (!it) return;
    if (it.type === 'ingredient') {
      collectIngredient(it.obj);
    } else if (it.type === 'ingredient_full') {
      if (hasFn(UI, 'caption')) UI.caption('Hands full (2/2). Deliver them to the kitchen oven.', 2400, false);
    } else if (it.type === 'oven') {
      if (ovenState === 'DONE') {
        triggerVictory();
      } else if (ovenState === 'READY_TO_START') {
        startOven();
      } else if (ovenState === 'BAKING') {
        if (hasFn(UI, 'caption')) {
          UI.caption(
            !powerOn ? 'Breaker tripped! Restore power so the oven can finish.' : 'Baking... stay alive until it dings.',
            2600, !powerOn
          );
        }
      } else if (carrying.length > 0) {
        depositCarriedAtOven();
      } else if (hasFn(UI, 'caption')) {
        UI.caption('Bring ingredients here (' + depositedTotal + '/' + REQUIRED_TOTAL + ').', 2400, false);
      }
    } else if (it.type === 'battery') {
      collectBattery(it.obj);
    } else if (it.type === 'door') {
      var door = it.obj;
      door.open = !door.open;
      door.targetFrac = door.open ? 1 : 0;
      if (hasFn(Audio, 'playDoor')) Audio.playDoor(door.open, door.x, door.z);
      if (hasFn(AI, 'onNoise')) AI.onNoise(door.x, door.z, 6.5, 1, 0.04);
    } else if (it.type === 'exit') {
      if (hasFn(UI, 'caption')) {
        UI.caption('Chained shut. Bake the lasagna first.', 2600, false);
      }
    }
  }

  function updateAutoPickups() {
    var i;
    if (carrying.length < MAX_CARRY && level.ingredients) {
      for (i = 0; i < level.ingredients.length; i++) {
        var ing = level.ingredients[i];
        if (ing.state === 'world' && dist2D(px, pz, ing.x, ing.z) < 0.62) {
          collectIngredient(ing);
          if (carrying.length >= MAX_CARRY) break;
        }
      }
    }
    if (level.batteries) {
      for (i = 0; i < level.batteries.length; i++) {
        var bt = level.batteries[i];
        if (!bt.taken && dist2D(px, pz, bt.x, bt.z) < 0.65) {
          collectBattery(bt);
        }
      }
    }
  }

  function updateDoors(dt) {
    if (!level.doors) return;
    for (var i = 0; i < level.doors.length; i++) {
      var d = level.doors[i];
      var target = typeof d.targetFrac === 'number' ? d.targetFrac : (d.open ? 1 : 0);
      var cur = typeof d.openFrac === 'number' ? d.openFrac : 0;
      var spd = d.smashed ? 8.5 : 3.2;
      if (cur < target) d.openFrac = Math.min(target, cur + spd * dt);
      else if (cur > target) d.openFrac = Math.max(target, cur - spd * dt);
    }
  }

  // ---------- Jumpscare & Lives ----------
  function onAICatch() {
    if (state !== STATE.PLAYING || jumpscareActive) return;
    lives = Math.max(0, lives - 1);
    jumpscareActive = true;
    jumpscareT = 0.001;
    damageFlash = 1.0;
    if (hasFn(UI, 'clearHUD')) UI.clearHUD();
    if (hasFn(UI, 'caption')) UI.caption('');
    if (hasFn(Audio, 'playJumpscare')) Audio.playJumpscare();
    if (hasFn(Renderer, 'triggerShake')) Renderer.triggerShake(1.0, 1.2);
    if (hasFn(Renderer, 'triggerFlash')) Renderer.triggerFlash(0.85, 0.08, 0.06, 0.85, 0.65);
  }

  function updateJumpscare(dt) {
    jumpscareT += dt / JUMPSCARE_DUR;
    damageFlash = Math.max(0, damageFlash - dt * 0.9);
    if (jumpscareT >= 1) {
      jumpscareActive = false;
      jumpscareT = 0;
      damageFlash = 0;
      if (lives <= 0) {
        triggerGameOver();
      } else {
        resetPlayerToSpawn();
        if (hasFn(AI, 'resetAfterCatch')) AI.resetAfterCatch(px, pz);
        if (hasFn(UI, 'caption')) UI.caption('HE LET YOU GO... FOR NOW.', 3400, true);
      }
    }
  }

  // ---------- Gameplay Update ----------
  function updateGameplay(dt) {
    runTime += dt;
    updateStorm(dt);
    updateDoors(dt);

    if (jumpscareActive) {
      updateJumpscare(dt);
      return;
    }

    // Fair countdown timer
    timeRemaining = Math.max(0, timeRemaining - dt);
    if (timeRemaining <= 0) {
      defeatReason = 'timeout';
      lives = 0;
      onAICatch();
      return;
    }

    damageFlash = Math.max(0, damageFlash - dt * 1.6);

    // Keyboard turning (ArrowLeft / ArrowRight)
    if (keys['arrowleft']) yaw -= TURN_SPEED * dt;
    if (keys['arrowright']) yaw += TURN_SPEED * dt;

    // Crouch: C toggles, Control holds
    isCrouching = crouchToggle || !!keys['control'];

    // Movement input (W/S/ArrowUp/ArrowDown forward/back, A/D strafe!)
    var fx = Math.cos(yaw);
    var fz = Math.sin(yaw);
    var rx = -Math.sin(yaw);
    var rz = Math.cos(yaw);

    var moveF = 0;
    var moveR = 0;
    if (keys['w'] || keys['arrowup']) moveF += 1;
    if (keys['s'] || keys['arrowdown']) moveF -= 1;
    if (keys['a']) moveR -= 1;
    if (keys['d']) moveR += 1;

    var wantsMove = (moveF !== 0 || moveR !== 0);
    var mx = fx * moveF + rx * moveR;
    var mz = fz * moveF + rz * moveR;
    var mLen = Math.sqrt(mx * mx + mz * mz);
    if (mLen > 0.001) {
      mx /= mLen;
      mz /= mLen;
    }

    // Sprint & Stamina with winded lockout
    var wantsSprint = !!keys['shift'] && wantsMove && !isCrouching;
    if (winded && stamina >= 0.22) winded = false;
    isSprinting = wantsSprint && !winded && stamina > 0.01;

    if (isSprinting) {
      stamina = Math.max(0, stamina - 0.26 * dt);
      if (stamina < 0.01) {
        winded = true;
        isSprinting = false;
      }
      sprintNoiseTimer -= dt;
      if (sprintNoiseTimer <= 0) {
        sprintNoiseTimer = 0.45;
        if (hasFn(AI, 'onNoise')) AI.onNoise(px, pz, 11.5, 2, 0.055);
      }
    } else {
      stamina = Math.min(1, stamina + 0.20 * dt);
    }

    // Smooth velocity acceleration & deceleration
    var targetSpeed = isSprinting ? SPRINT_SPEED : (isCrouching ? CROUCH_SPEED : WALK_SPEED);
    var targetVx = mx * targetSpeed;
    var targetVz = mz * targetSpeed;
    var accel = wantsMove ? 11.5 : 13.0;
    var blend = Math.min(1, dt * accel);
    vx = lerp(vx, targetVx, blend);
    vz = lerp(vz, targetVz, blend);

    var speed = Math.sqrt(vx * vx + vz * vz);
    var nx = px + vx * dt;
    var nz = pz + vz * dt;
    if (hasFn(level, 'resolvePlayerMove')) {
      var res = level.resolvePlayerMove(px, pz, nx, nz, PLAYER_RADIUS);
      if (res) {
        px = res.x;
        pz = res.z;
      }
    } else {
      px = nx;
      pz = nz;
    }

    // Smooth crouch eye height, FOV & strafe camera roll
    var targetEye = isCrouching ? EYE_CROUCH : EYE_STAND;
    py = lerp(py, targetEye, Math.min(1, dt * 10));

    var targetFov = isSprinting ? SPRINT_FOV : BASE_FOV;
    curFov = lerp(curFov, targetFov, Math.min(1, dt * 7));

    var targetRoll = -moveR * (isSprinting ? 0.022 : 0.018);
    roll = lerp(roll, targetRoll, Math.min(1, dt * 9));

    // Head-bob + synchronized footsteps
    if (speed > 0.25) {
      var freq = isSprinting ? 12.2 : (isCrouching ? 5.8 : 8.2);
      var amp = isSprinting ? 0.055 : (isCrouching ? 0.018 : 0.032);
      bobPhase += dt * freq;
      bobY = Math.sin(bobPhase) * amp;
      bobX = Math.cos(bobPhase * 0.5) * amp * 0.45;

      stepDistAccum += speed * dt;
      var stride = isSprinting ? 1.55 : (isCrouching ? 0.98 : 1.25);
      if (stepDistAccum >= stride) {
        stepDistAccum -= stride;
        var mode = isSprinting ? 'sprint' : (isCrouching ? 'crouch' : 'walk');
        if (hasFn(Audio, 'playFootstep')) Audio.playFootstep(getFloorMat(px, pz), mode);
      }
    } else {
      bobY = lerp(bobY, Math.sin(worldTime * 1.4) * 0.006, Math.min(1, dt * 5));
      bobX = lerp(bobX, 0, Math.min(1, dt * 5));
      stepDistAccum = 0;
    }

    // Physically swayed flashlight lags behind camera look
    var swayRate = Math.min(1, dt * 11.5);
    flashYaw += angleDiff(yaw, flashYaw) * swayRate;
    flashPitch += (pitch - flashPitch) * swayRate;

    // Flashlight battery drain (never soft-locks: drops to dim flickering beam at 0%)
    if (flashOn && battery > 0) {
      battery = Math.max(0, battery - BATTERY_DRAIN * dt);
      if (battery <= 0 && hasFn(UI, 'caption')) {
        UI.caption('The beam flickers out. Only embers remain.', 3000, false);
      }
    }

    // Auto pickups (fast frantic grabs)
    updateAutoPickups();

    // Oven baking progress (pauses whenever the breaker is tripped!)
    if (ovenState === 'BAKING' && powerOn) {
      ovenBakeProgress = Math.min(1.0, ovenBakeProgress + dt / BAKE_DURATION);
      if (ovenBakeProgress >= 1.0) {
        finishBaking();
      }
    }

    // Power / Breaker system
    if (powerOn) {
      overloadTimer -= dt;
      if (overloadTimer <= 0) {
        triggerBlackout(level.breakers && level.breakers[0], false);
      }
    }
    var pStep = Math.min(1, dt * 2.8);
    powerLevel = lerp(powerLevel, powerTarget, pStep);
    if (powerRestoreFlickerT > 0) {
      powerRestoreFlickerT -= dt;
      powerFlicker = 0.45 + 0.55 * Math.abs(Math.sin(powerRestoreFlickerT * 36));
    } else {
      powerFlicker = powerOn ? (0.94 + 0.06 * Math.sin(worldTime * 11.3)) : 0.0;
    }

    // Find best interactable & handle holding E to reset breaker
    activeInteract = findBestInteract();
    if (!powerOn && activeInteract && activeInteract.type === 'breaker' && keys['e']) {
      var br = activeInteract.obj;
      var hasLight = flashOn && battery > 0.01;
      var repairDur = hasLight ? 2.2 : 3.4;
      repairProgress = Math.min(1, repairProgress + dt / repairDur);

      repairSparkTimer -= dt;
      if (repairSparkTimer <= 0) {
        repairSparkTimer = 0.22 + Math.random() * 0.2;
        var sp = breakerSparkPos(br);
        if (hasFn(Renderer, 'spawnSparks')) Renderer.spawnSparks(sp.x, sp.y, sp.z, 5);
        if (hasFn(Audio, 'playBreakerRepairTick')) Audio.playBreakerRepairTick(repairProgress, sp.x, sp.z);
      }
      repairNoiseTimer -= dt;
      if (repairNoiseTimer <= 0) {
        repairNoiseTimer = 0.65;
        if (hasFn(AI, 'onNoise')) AI.onNoise(br.x, br.z, 11.0, 2, 0.075);
      }

      if (repairProgress >= 1) {
        restorePower(br);
      }
    } else {
      repairProgress = Math.max(0, repairProgress - dt * 0.7);
    }

    // AI update
    var timeFrac = clamp(1.0 - timeRemaining / TIME_LIMIT, 0, 1);
    var progressFrac = clamp(depositedTotal / REQUIRED_TOTAL, 0, 1);
    if (hasFn(AI, 'update')) {
      AI.update(dt, {
        x: px,
        z: pz,
        yaw: yaw,
        pitch: pitch,
        isSprinting: isSprinting && speed > 0.4,
        isCrouching: isCrouching,
        flashOn: flashOn && battery > 0.01,
        flashRange: battery > 0.01 ? 13.5 : 4.0,
        powerOn: powerOn,
        timeFrac: timeFrac,
        progressFrac: progressFrac,
        ovenState: ovenState,
        lasagnaCount: depositedTotal,
        doorUnlocked: doorUnlocked
      });
    }

    // Spatial Audio listener + ambience
    var threat = hasFn(AI, 'getThreat') ? AI.getThreat() : 0;
    var gDbg = (hasFn(AI, 'getDebugState')) ? AI.getDebugState() : null;
    if (hasFn(Audio, 'updateListener')) {
      Audio.updateListener(px, py + bobY, pz, yaw, pitch);
    }
    if (hasFn(Audio, 'updateAmbience')) {
      var amb = Audio.updateAmbience(dt, {
        powerOn: powerOn,
        powerLevel: powerLevel * powerFlicker,
        threat: threat,
        aggression: gDbg ? gDbg.aggression : threat,
        progressFrac: progressFrac,
        lasagnaCount: depositedTotal,
        stamina: stamina,
        isSprinting: isSprinting,
        isCrouching: isCrouching,
        inGame: true
      });
      if (amb && typeof amb.heartbeatPulse === 'number') heartbeatPulse = amb.heartbeatPulse;
    }
  }

  // ---------- Render Frame Builder ----------
  function renderBackdropFrame(dt) {
    updateStorm(dt);
    // Live eerie camera gliding gently down the dark central hallway
    var sp = (level && level.spawn) || { x: 15, z: 25 };
    var driftZ = 24.0 - 3.0 + Math.sin(worldTime * 0.14) * 3.0;
    var driftX = sp.x + Math.sin(worldTime * 0.21) * 0.26;
    var driftYaw = -Math.PI / 2 + Math.sin(worldTime * 0.17) * 0.09;
    var driftPitch = -0.02 + Math.sin(worldTime * 0.25) * 0.025;
    var driftRoll = Math.sin(worldTime * 0.13) * 0.012;
    var flicker = (Math.sin(worldTime * 19.7) > 0.92) ? 0.32 : (0.82 + 0.18 * Math.sin(worldTime * 3.1));

    var gState = {
      x: 15, y: 0, z: 6, yaw: Math.PI / 2,
      speed: 0, state: 'STALK', alert: 0.2, threat: 0.15, jawOpen: 0.15, eyeFlare: 0.9,
      action: null, actionT: 0
    };

    var fx = Math.cos(driftYaw) * Math.cos(driftPitch);
    var fy = Math.sin(driftPitch);
    var fz = Math.sin(driftYaw) * Math.cos(driftPitch);

    Renderer.render({
      time: worldTime,
      dt: dt,
      cam: { x: driftX, y: 1.56 + Math.sin(worldTime * 0.6) * 0.03, z: driftZ, yaw: driftYaw, pitch: driftPitch, roll: driftRoll, fov: 66 },
      flashlight: { on: true, x: driftX + 0.18, y: 1.40, z: driftZ - 0.12, dirX: fx, dirY: fy, dirZ: fz, intensity: 0.62 * flicker, flicker: flicker, battery: 0.8 },
      power: { on: true, level: 0.68 * flicker, flicker: flicker },
      lightning: lightningIntensity,
      threat: 0.12,
      heartbeat: 0,
      damageFlash: 0,
      lasagnaCount: 0,
      doorUnlocked: false,
      jumpscareT: 0,
      garfield: gState,
      level: level
    });

    if (hasFn(Audio, 'updateAmbience')) {
      Audio.updateAmbience(dt, {
        powerOn: true,
        powerLevel: 0.5 * flicker,
        threat: 0.08,
        lasagnaCount: 0,
        stamina: 1,
        isSprinting: false,
        isCrouching: false,
        inGame: false
      });
    }
  }

  function renderGameplayFrame(dt) {
    var threat = hasFn(AI, 'getThreat') ? AI.getThreat() : 0;
    var gState = hasFn(AI, 'getRenderState') ? AI.getRenderState() : {
      x: 5, y: 0, z: 5, yaw: 0, speed: 0, state: 'STALK', alert: 0, threat: 0, jawOpen: 0, eyeFlare: 0,
      action: null, actionT: 0
    };

    var camX = px + Math.cos(yaw + Math.PI / 2) * bobX;
    var camY = py + bobY;
    var camZ = pz + Math.sin(yaw + Math.PI / 2) * bobX;

    // Physically offset & swayed flashlight position/direction
    var rx = -Math.sin(yaw);
    var rz = Math.cos(yaw);
    var fPosX = camX + rx * 0.18 + Math.cos(yaw) * 0.14;
    var fPosY = camY - 0.14 + Math.sin(worldTime * 1.9) * 0.008;
    var fPosZ = camZ + rz * 0.18 + Math.sin(yaw) * 0.14;

    var fSwayYaw = flashYaw + Math.sin(worldTime * 1.3) * 0.006;
    var fSwayPitch = flashPitch + Math.cos(worldTime * 1.7) * 0.005;
    var fDirX = Math.cos(fSwayPitch) * Math.cos(fSwayYaw);
    var fDirY = Math.sin(fSwayPitch);
    var fDirZ = Math.cos(fSwayPitch) * Math.sin(fSwayYaw);

    var lowSputter = 1.0;
    var flashIntensity = 1.0;
    if (battery <= 0.005) {
      // Dim dying-amber emergency beam so player is NEVER soft-locked
      lowSputter = 0.65 + 0.35 * Math.sin(worldTime * 27.0);
      flashIntensity = 0.22 * lowSputter;
    } else if (battery < 0.2) {
      lowSputter = (Math.sin(worldTime * 29.0) > 0.72) ? 0.35 : 0.92;
      flashIntensity = 0.85 * lowSputter;
    }

    // During jumpscare, position 3D Nightmare Garfield right in front of the lens!
    var renderGarfield = {
      x: gState.x,
      y: typeof gState.y === 'number' ? gState.y : 0,
      z: gState.z,
      yaw: gState.yaw,
      speed: gState.speed || 0,
      state: gState.state || 'STALK',
      alert: gState.alert || 0,
      threat: gState.threat || 0,
      aggression: gState.aggression || 0,
      directorPhase: gState.directorPhase || 'BUILDUP',
      jawOpen: gState.jawOpen || 0,
      eyeFlare: gState.eyeFlare || 0,
      action: gState.action || null,
      actionT: typeof gState.actionT === 'number' ? gState.actionT : 0
    };
    if (garfieldOverride) {
      for (var gk in garfieldOverride) {
        if (Object.prototype.hasOwnProperty.call(garfieldOverride, gk)) {
          renderGarfield[gk] = garfieldOverride[gk];
        }
      }
    }
    var renderPitch = pitch;
    var renderRoll = roll;
    if (jumpscareActive) {
      var lunge = Math.min(1, jumpscareT * 3.8);
      var dist = lerp(1.55, 0.78, lunge);
      renderGarfield = {
        x: camX + Math.cos(yaw) * dist,
        y: (camY - 1.55) * 0.25,
        z: camZ + Math.sin(yaw) * dist,
        yaw: yaw + Math.PI,
        speed: 4.5,
        state: 'ENRAGED',
        alert: 1.0,
        threat: 1.0,
        jawOpen: 1.0,
        eyeFlare: 1.0,
        action: null,
        actionT: 0
      };
      renderPitch = pitch * 0.3 + Math.sin(worldTime * 48) * 0.04;
      renderRoll = Math.sin(worldTime * 42) * 0.08;
    }

    Renderer.render({
      time: worldTime,
      dt: dt,
      cam: { x: camX, y: camY, z: camZ, yaw: yaw, pitch: renderPitch, roll: renderRoll, fov: curFov },
      flashlight: {
        on: flashOn,
        x: fPosX, y: fPosY, z: fPosZ,
        dirX: fDirX, dirY: fDirY, dirZ: fDirZ,
        intensity: flashIntensity,
        flicker: lowSputter,
        battery: battery
      },
      power: { on: powerOn, level: powerLevel, flicker: powerFlicker },
      lightning: lightningIntensity,
      threat: jumpscareActive ? 1.0 : threat,
      heartbeat: heartbeatPulse,
      damageFlash: damageFlash,
      progressFrac: clamp(depositedTotal / REQUIRED_TOTAL, 0, 1),
      oven: {
        state: ovenState,
        bakeProgress: ovenBakeProgress,
        depositedTotal: depositedTotal,
        requiredTotal: REQUIRED_TOTAL
      },
      lasagnaCount: depositedTotal,
      doorUnlocked: doorUnlocked,
      jumpscareT: jumpscareActive ? jumpscareT : 0,
      garfield: renderGarfield,
      level: level
    });

    if (jumpscareActive) {
      if (hasFn(UI, 'clearHUD')) UI.clearHUD();
    } else if (state === STATE.PLAYING && hasFn(UI, 'drawHUD')) {
      var exposure = 0.22;
      if (isCrouching) exposure -= 0.14;
      if (flashOn && battery > 0.01) exposure += 0.32;
      if (powerOn) exposure += 0.14;
      if (isSprinting) exposure += 0.36;
      exposure = Math.max(exposure, threat * 0.9);
      exposure = clamp(exposure, 0.04, 1.0);

      var prompt = activeInteract ? {
        key: activeInteract.key,
        label: activeInteract.label,
        urgent: activeInteract.urgent
      } : null;

      var progress = (repairProgress > 0.005) ? {
        frac: repairProgress,
        label: (flashOn && battery > 0.01) ? 'RESETTING BREAKER' : 'RESETTING IN DARK',
        color: (flashOn && battery > 0.01) ? '#f0ae5c' : '#e65a4c'
      } : null;

      var carryTypes = carrying.map(function (c) { return c.type; });
      UI.drawHUD({
        recipe: level.recipe,
        recipeOrder: level.recipeOrder,
        recipeLabels: level.recipeLabels,
        deposited: deposited,
        depositedTotal: depositedTotal,
        requiredTotal: REQUIRED_TOTAL,
        carrying: carryTypes,
        maxCarry: MAX_CARRY,
        ovenState: ovenState,
        ovenBakeProgress: ovenBakeProgress,
        timeRemaining: timeRemaining,
        lives: lives,
        maxLives: 3,
        battery: battery,
        flashOn: flashOn,
        stamina: stamina,
        winded: winded,
        crouching: isCrouching,
        sprinting: isSprinting,
        roomName: getRoomName(px, pz),
        powerOn: powerOn,
        powerLevel: powerLevel,
        threat: threat,
        aggression: renderGarfield.aggression || 0,
        exposure: exposure,
        prompt: prompt,
        progress: progress,
        muted: hasFn(Audio, 'isMuted') ? Audio.isMuted() : false,
        eyesGlow: !powerOn && threat > 0.25,
        time: worldTime
      });
    }
  }

  // ---------- Main Loop ----------
  function loop(ts) {
    requestAnimationFrame(loop);
    var dt = clamp((ts - lastTime) / 1000, 0.001, 0.05);
    lastTime = ts;
    worldTime += dt;

    if (!rendererOk) return;

    if (state === STATE.TITLE || state === STATE.STORY) {
      renderBackdropFrame(dt);
    } else if (state === STATE.PLAYING) {
      updateGameplay(dt);
      if (state === STATE.PLAYING) renderGameplayFrame(dt);
    } else if (state === STATE.PAUSED) {
      renderGameplayFrame(0);
    }
  }

  // ---------- Public API & Verification Hooks ----------
  var _test = {
    teleport: function (x, z, newYaw, newPitch) {
      if (typeof x === 'number') px = x;
      if (typeof z === 'number') pz = z;
      if (typeof newYaw === 'number') { yaw = newYaw; flashYaw = newYaw; }
      if (typeof newPitch === 'number') { pitch = clamp(newPitch, -PITCH_LIMIT, PITCH_LIMIT); flashPitch = pitch; }
      vx = 0; vz = 0;
    },
    triggerBlackout: function () {
      triggerBlackout(level && level.breakers && level.breakers[0], false);
    },
    restorePower: function () {
      restorePower(level && level.breakers && level.breakers[0]);
    },
    depositAllIngredients: function () {
      deposited = { pasta: 0, tomato: 0, cheese: 0, meat: 0 };
      depositedTotal = 0;
      carrying = [];
      if (level && level.ingredients) {
        for (var i = 0; i < level.ingredients.length; i++) {
          var ing = level.ingredients[i];
          ing.state = 'deposited';
          deposited[ing.type] = (deposited[ing.type] || 0) + 1;
          depositedTotal++;
        }
      }
      lasagnaCount = depositedTotal;
      ovenState = depositedTotal >= REQUIRED_TOTAL ? 'READY_TO_START' : 'COLLECTING';
      ovenBakeProgress = 0;
    },
    setLasagnas: function (n) {
      if ((n || 0) >= 6) _test.depositAllIngredients();
    },
    startOven: function () {
      _test.depositAllIngredients();
      startOven();
    },
    finishBaking: function () {
      _test.depositAllIngredients();
      finishBaking();
    },
    setTimeRemaining: function (sec) {
      timeRemaining = clamp(typeof sec === 'number' ? sec : TIME_LIMIT, 0, TIME_LIMIT);
    },
    triggerJumpscare: function () {
      if (state !== STATE.PLAYING) return;
      onAICatch();
    },
    triggerVictory: function () {
      triggerVictory();
    },
    openNearestDoor: function () {
      if (!level || !level.doors) return null;
      var best = null, bd = Infinity;
      for (var i = 0; i < level.doors.length; i++) {
        var d = level.doors[i];
        var dd = dist2D(px, pz, d.x, d.z);
        if (dd < bd) { bd = dd; best = d; }
      }
      if (best) {
        best.open = true;
        best.targetFrac = 1;
        if (hasFn(Audio, 'playDoor')) Audio.playDoor(true, best.x, best.z);
      }
      return best;
    },
    setGarfieldOverride: function (obj) {
      garfieldOverride = (obj && typeof obj === 'object') ? obj : null;
    },
    parkGarfield: function (x, z) {
      if (hasFn(AI, 'resetAfterCatch')) AI.resetAfterCatch(x !== undefined ? x : 10.7, z !== undefined ? z : 3.8);
    }
  };

  function debug() {
    var gPos = hasFn(AI, 'getPos') ? AI.getPos() : { x: 0, z: 0 };
    return {
      state: state,
      x: px,
      y: py,
      z: pz,
      yaw: yaw,
      pitch: pitch,
      room: getRoomName(px, pz),
      lives: lives,
      lasagnas: depositedTotal,
      depositedTotal: depositedTotal,
      requiredTotal: REQUIRED_TOTAL,
      deposited: {
        pasta: deposited.pasta || 0,
        tomato: deposited.tomato || 0,
        cheese: deposited.cheese || 0,
        meat: deposited.meat || 0
      },
      carrying: carrying.map(function (c) { return c.type; }),
      ovenState: ovenState,
      ovenBakeProgress: ovenBakeProgress,
      timeRemaining: timeRemaining,
      timeLimit: TIME_LIMIT,
      defeatReason: defeatReason,
      battery: battery,
      stamina: stamina,
      flashOn: flashOn,
      powerOn: powerOn,
      doorUnlocked: doorUnlocked,
      blackouts: blackoutsCount,
      aiState: hasFn(AI, 'getState') ? AI.getState() : 'UNKNOWN',
      aiPos: gPos,
      aiDebug: hasFn(AI, 'getDebugState') ? AI.getDebugState() : null,
      threat: hasFn(AI, 'getThreat') ? AI.getThreat() : 0,
      rendererOk: rendererOk,
      pointerLocked: pointerLocked,
      crouching: isCrouching,
      jumpscareActive: jumpscareActive,
      garfieldRig: (GARG.GarfieldRig && hasFn(GARG.GarfieldRig, 'getDebugInfo')) ? GARG.GarfieldRig.getDebugInfo() : null
    };
  }

  return {
    STATE: STATE,
    init: init,
    getState: function () { return state; },
    startNewRun: startNewRun,
    debug: debug,
    _test: _test
  };
})();

(function () {
  function boot() { GARG.Game.init(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
