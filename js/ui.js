// GARGENTIC — ui.js. Screens, settings persistence, captions, high-DPI horror HUD.
window.GARG = window.GARG || {};
GARG.UI = (function () {
  'use strict';

  var SETTINGS_KEY = 'gargentic_settings_v3';
  var DEFAULT_SETTINGS = {
    sensitivity: 1.0,
    volume: 85,
    vhsEnabled: true,
    invertY: false
  };

  var settings = cloneDefaults();
  var callbacks = {};
  var screens = {};
  var hudCanvas = null;
  var hudCtx = null;
  var vhsOverlay = null;
  var pointerHintEl = null;
  var captionEl = null;
  var titleSettingsDrawer = null;
  var titleSettingsBtn = null;

  var viewW = 1280;
  var viewH = 720;
  var dpr = 1;

  // Smooth caption state
  var captionFadeTimer = null;
  var captionHideTimer = null;

  // Smooth HUD state interpolation
  var shownStaminaAlpha = 0;
  var shownExposure = 0;
  var shownReticleOpen = 0;
  var lastHudTime = 0;

  function $(id) { return document.getElementById(id); }

  function cloneDefaults() {
    return {
      sensitivity: DEFAULT_SETTINGS.sensitivity,
      volume: DEFAULT_SETTINGS.volume,
      vhsEnabled: DEFAULT_SETTINGS.vhsEnabled,
      invertY: DEFAULT_SETTINGS.invertY
    };
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function loadSettings() {
    var s = cloneDefaults();
    try {
      var raw = window.localStorage ? window.localStorage.getItem(SETTINGS_KEY) : null;
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          if (typeof parsed.sensitivity === 'number' && isFinite(parsed.sensitivity)) {
            s.sensitivity = clamp(parsed.sensitivity, 0.3, 2.5);
          }
          if (typeof parsed.volume === 'number' && isFinite(parsed.volume)) {
            s.volume = Math.round(clamp(parsed.volume, 0, 100));
          }
          if (typeof parsed.vhsEnabled === 'boolean') {
            s.vhsEnabled = parsed.vhsEnabled;
          }
          if (typeof parsed.invertY === 'boolean') {
            s.invertY = parsed.invertY;
          }
        }
      }
    } catch (_) {
      // ignore storage errors on restricted file:// / private contexts
    }
    return s;
  }

  function saveSettings() {
    try {
      if (window.localStorage) {
        window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
      }
    } catch (_) {
      // ignore storage errors
    }
  }

  function applySettingsToDOM() {
    var sensInputs = document.querySelectorAll('input[data-setting="sensitivity"]');
    var sensVals = document.querySelectorAll('output[data-setting-val="sensitivity"]');
    var i;
    for (i = 0; i < sensInputs.length; i++) sensInputs[i].value = settings.sensitivity.toFixed(2);
    for (i = 0; i < sensVals.length; i++) sensVals[i].textContent = settings.sensitivity.toFixed(2);

    var volInputs = document.querySelectorAll('input[data-setting="volume"]');
    var volVals = document.querySelectorAll('output[data-setting-val="volume"]');
    for (i = 0; i < volInputs.length; i++) volInputs[i].value = String(settings.volume);
    for (i = 0; i < volVals.length; i++) volVals[i].textContent = settings.volume + '%';

    var vhsBtns = document.querySelectorAll('button[data-toggle="vhsEnabled"]');
    for (i = 0; i < vhsBtns.length; i++) {
      vhsBtns[i].classList.toggle('is-on', settings.vhsEnabled);
      vhsBtns[i].setAttribute('aria-pressed', settings.vhsEnabled ? 'true' : 'false');
      vhsBtns[i].textContent = settings.vhsEnabled ? 'ON' : 'OFF';
    }

    var invBtns = document.querySelectorAll('button[data-toggle="invertY"]');
    for (i = 0; i < invBtns.length; i++) {
      invBtns[i].classList.toggle('is-on', settings.invertY);
      invBtns[i].setAttribute('aria-pressed', settings.invertY ? 'true' : 'false');
      invBtns[i].textContent = settings.invertY ? 'ON' : 'OFF';
    }

    if (vhsOverlay) {
      vhsOverlay.classList.toggle('vhs-off', !settings.vhsEnabled);
    }
  }

  function notifySettingsChange() {
    saveSettings();
    applySettingsToDOM();
    if (typeof callbacks.onSettingsChange === 'function') {
      callbacks.onSettingsChange(getSettings());
    }
  }

  function playHover() {
    if (GARG.Audio && typeof GARG.Audio.playUIHover === 'function') GARG.Audio.playUIHover();
  }

  function playClick() {
    if (GARG.Audio && typeof GARG.Audio.playUIClick === 'function') GARG.Audio.playUIClick();
  }

  function bindButton(id, fn) {
    var el = $(id);
    if (!el) return;
    el.addEventListener('mouseenter', playHover);
    el.addEventListener('click', function () {
      if (GARG.Audio && typeof GARG.Audio.unlock === 'function') GARG.Audio.unlock();
      playClick();
      if (typeof fn === 'function') fn();
    });
  }

  function bindSettingsControls() {
    var sensInputs = document.querySelectorAll('input[data-setting="sensitivity"]');
    var i;
    for (i = 0; i < sensInputs.length; i++) {
      sensInputs[i].addEventListener('input', function (e) {
        var val = parseFloat(e.target.value);
        if (!isFinite(val)) return;
        settings.sensitivity = clamp(Math.round(val * 20) / 20, 0.3, 2.5);
        notifySettingsChange();
      });
    }

    var volInputs = document.querySelectorAll('input[data-setting="volume"]');
    for (i = 0; i < volInputs.length; i++) {
      volInputs[i].addEventListener('input', function (e) {
        var val = parseFloat(e.target.value);
        if (!isFinite(val)) return;
        settings.volume = Math.round(clamp(val, 0, 100));
        notifySettingsChange();
      });
    }

    var vhsBtns = document.querySelectorAll('button[data-toggle="vhsEnabled"]');
    for (i = 0; i < vhsBtns.length; i++) {
      vhsBtns[i].addEventListener('mouseenter', playHover);
      vhsBtns[i].addEventListener('click', function () {
        if (GARG.Audio && typeof GARG.Audio.unlock === 'function') GARG.Audio.unlock();
        playClick();
        settings.vhsEnabled = !settings.vhsEnabled;
        notifySettingsChange();
      });
    }

    var invBtns = document.querySelectorAll('button[data-toggle="invertY"]');
    for (i = 0; i < invBtns.length; i++) {
      invBtns[i].addEventListener('mouseenter', playHover);
      invBtns[i].addEventListener('click', function () {
        if (GARG.Audio && typeof GARG.Audio.unlock === 'function') GARG.Audio.unlock();
        playClick();
        settings.invertY = !settings.invertY;
        notifySettingsChange();
      });
    }
  }

  function init(cbs) {
    callbacks = cbs || {};
    settings = loadSettings();

    screens.title = $('screen-title');
    screens.story = $('screen-story');
    screens.paused = $('screen-paused');
    screens.gameover = $('screen-gameover');
    screens.victory = $('screen-victory');
    screens.error = $('screen-error');

    hudCanvas = $('hud-canvas');
    hudCtx = hudCanvas ? hudCanvas.getContext('2d') : null;
    vhsOverlay = $('vhs-overlay');
    pointerHintEl = $('pointer-hint');
    captionEl = $('caption');
    titleSettingsDrawer = $('title-settings-drawer');
    titleSettingsBtn = $('btn-title-settings');

    applySettingsToDOM();
    bindSettingsControls();
    resize();

    bindButton('btn-begin', function () {
      if (typeof callbacks.onStart === 'function') callbacks.onStart();
    });
    bindButton('btn-title-settings', function () {
      if (!titleSettingsDrawer || !titleSettingsBtn) return;
      var open = titleSettingsDrawer.classList.toggle('hidden') === false;
      titleSettingsBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    bindButton('btn-story-continue', function () {
      if (typeof callbacks.onSkipStory === 'function') callbacks.onSkipStory();
    });
    bindButton('btn-resume', function () {
      if (typeof callbacks.onResume === 'function') callbacks.onResume();
    });
    bindButton('btn-restart', function () {
      if (typeof callbacks.onRestart === 'function') callbacks.onRestart();
    });
    bindButton('btn-pause-title', function () {
      if (typeof callbacks.onQuitToTitle === 'function') callbacks.onQuitToTitle();
    });
    bindButton('btn-go-retry', function () {
      if (typeof callbacks.onRestart === 'function') callbacks.onRestart();
    });
    bindButton('btn-go-menu', function () {
      if (typeof callbacks.onQuitToTitle === 'function') callbacks.onQuitToTitle();
    });
    bindButton('btn-vic-again', function () {
      if (typeof callbacks.onRestart === 'function') callbacks.onRestart();
    });
    bindButton('btn-vic-menu', function () {
      if (typeof callbacks.onQuitToTitle === 'function') callbacks.onQuitToTitle();
    });
  }

  function getSettings() {
    return {
      sensitivity: settings.sensitivity,
      volume: settings.volume,
      vhsEnabled: settings.vhsEnabled,
      invertY: settings.invertY
    };
  }

  function showScreen(name) {
    var k;
    for (k in screens) {
      if (screens.hasOwnProperty(k) && screens[k]) {
        screens[k].classList.toggle('hidden', k !== name);
      }
    }
    if (name !== 'title' && titleSettingsDrawer && titleSettingsBtn) {
      titleSettingsDrawer.classList.add('hidden');
      titleSettingsBtn.setAttribute('aria-expanded', 'false');
    }
    if (name !== 'none') {
      setPointerLockHint(false);
    }
    if (name !== 'none') {
      clearHUD();
    }
  }

  function clearHUD() {
    if (!hudCtx) return;
    hudCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    hudCtx.clearRect(0, 0, viewW, viewH);
  }

  function showError(msg) {
    var el = $('error-message');
    if (el) el.textContent = msg || 'Unable to initialize the 3D WebGL2 rendering context.';
    showScreen('error');
  }

  function setPointerLockHint(visible) {
    if (!pointerHintEl) return;
    pointerHintEl.classList.toggle('hidden', !visible);
  }

  function caption(text, durationMs, urgent) {
    if (!captionEl) return;
    if (captionFadeTimer) { clearTimeout(captionFadeTimer); captionFadeTimer = null; }
    if (captionHideTimer) { clearTimeout(captionHideTimer); captionHideTimer = null; }

    if (!text) {
      captionEl.classList.remove('visible');
      captionEl.classList.add('hidden');
      return;
    }

    var dur = typeof durationMs === 'number' && durationMs > 0 ? durationMs : 3200;
    captionEl.textContent = text;
    captionEl.classList.toggle('urgent', !!urgent);
    captionEl.classList.remove('hidden', 'fading-out', 'visible');
    void captionEl.offsetWidth;
    captionEl.classList.add('visible');

    var fadeDelay = Math.max(400, dur - 420);
    captionFadeTimer = setTimeout(function () {
      captionEl.classList.remove('visible');
      captionEl.classList.add('fading-out');
    }, fadeDelay);

    captionHideTimer = setTimeout(function () {
      captionEl.classList.add('hidden');
      captionEl.classList.remove('fading-out');
    }, dur + 40);
  }

  function formatTime(sec) {
    var s = Math.max(0, Math.floor(sec || 0));
    var m = Math.floor(s / 60);
    var r = s % 60;
    return m + ':' + (r < 10 ? '0' : '') + r;
  }

  function setEndStats(which, data) {
    if (!data) return;
    var reqTotal = data.requiredTotal || 8;
    var depTotal = typeof data.ingredients === 'number' ? data.ingredients : (data.lasagnas || 0);
    var ingStr = depTotal + ' / ' + reqTotal;
    var timeStr = formatTime(data.timeSec);
    var blackouts = String(data.blackouts || 0);
    if (which === 'gameover') {
      var isTimeout = data.reason === 'timeout';
      var gEye = $('go-eyebrow');
      var gTitle = $('go-title');
      var gSub = $('go-sub');
      if (gEye) gEye.textContent = isTimeout ? 'OUT OF TIME' : 'SIGNAL LOST';
      if (gTitle) gTitle.textContent = isTimeout ? 'TIME EXPIRED' : 'CONSUMED';
      if (gSub) gSub.textContent = isTimeout
        ? 'You kept him waiting too long.'
        : 'Monday has claimed another.';

      var gi = $('go-ingredients');
      var gt = $('go-time');
      var gb = $('go-blackouts');
      if (gi) gi.textContent = ingStr;
      if (gt) gt.textContent = timeStr;
      if (gb) gb.textContent = blackouts;
    } else if (which === 'victory') {
      var vi = $('vic-ingredients');
      var vt = $('vic-time');
      var vli = $('vic-lives');
      var vb = $('vic-blackouts');
      var vr = $('vic-rank');
      if (vi) vi.textContent = ingStr;
      if (vt) vt.textContent = formatTime(data.timeLeftSec !== undefined ? data.timeLeftSec : data.timeSec);
      if (vli) vli.textContent = Math.max(0, data.livesLeft || 0) + ' / 3';
      if (vb) vb.textContent = blackouts;
      if (vr) vr.textContent = data.rank || 'B';
    }
  }

  function resize() {
    if (!hudCanvas) return;
    viewW = Math.max(320, window.innerWidth || 1280);
    viewH = Math.max(200, window.innerHeight || 720);
    dpr = clamp(window.devicePixelRatio || 1, 1, 2);
    hudCanvas.width = Math.round(viewW * dpr);
    hudCanvas.height = Math.round(viewH * dpr);
    hudCanvas.style.width = viewW + 'px';
    hudCanvas.style.height = viewH + 'px';
    if (hudCtx) {
      hudCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  // ---------- High-DPI Minimalist Horror HUD Drawing ----------

  function drawHexSeal(g, cx, cy, r, collected, pulse) {
    g.beginPath();
    for (var i = 0; i < 6; i++) {
      var a = (Math.PI / 3) * i - Math.PI / 2;
      var px = cx + Math.cos(a) * r;
      var py = cy + Math.sin(a) * r;
      if (i === 0) g.moveTo(px, py);
      else g.lineTo(px, py);
    }
    g.closePath();

    if (collected) {
      g.save();
      g.shadowColor = pulse > 0 ? 'rgba(230, 82, 48, 0.9)' : 'rgba(214, 130, 52, 0.72)';
      g.shadowBlur = 8 + pulse * 10;
      g.fillStyle = pulse > 0 ? 'rgba(218, 86, 48, 0.28)' : 'rgba(214, 142, 61, 0.22)';
      g.fill();
      g.strokeStyle = pulse > 0 ? '#f08a62' : '#ebb064';
      g.lineWidth = 1.4;
      g.stroke();
      g.restore();

      // Inner layered lasagna sigil bars
      g.fillStyle = pulse > 0 ? '#f4a87e' : '#f0be7a';
      g.fillRect(cx - r * 0.42, cy - 3.6, r * 0.84, 1.8);
      g.fillStyle = '#cf4a32';
      g.fillRect(cx - r * 0.46, cy - 0.8, r * 0.92, 1.8);
      g.fillStyle = '#ebb064';
      g.fillRect(cx - r * 0.42, cy + 2.0, r * 0.84, 1.8);
    } else {
      g.fillStyle = 'rgba(10, 10, 14, 0.45)';
      g.fill();
      g.strokeStyle = 'rgba(214, 198, 178, 0.24)';
      g.lineWidth = 1.1;
      g.stroke();
    }
  }

  function drawLifePip(g, cx, cy, alive, threatPulse) {
    var r = 4.2;
    g.beginPath();
    g.moveTo(cx, cy - r);
    g.lineTo(cx + r, cy);
    g.lineTo(cx, cy + r);
    g.lineTo(cx - r, cy);
    g.closePath();

    if (alive) {
      g.save();
      g.shadowColor = threatPulse > 0.2 ? 'rgba(230, 56, 46, 0.85)' : 'rgba(201, 43, 36, 0.45)';
      g.shadowBlur = 5 + threatPulse * 8;
      g.fillStyle = threatPulse > 0.2 ? '#e64d42' : '#c93a30';
      g.fill();
      g.strokeStyle = 'rgba(245, 210, 200, 0.5)';
      g.lineWidth = 0.8;
      g.stroke();
      g.restore();
    } else {
      g.fillStyle = 'rgba(20, 16, 18, 0.5)';
      g.fill();
      g.strokeStyle = 'rgba(160, 148, 140, 0.22)';
      g.lineWidth = 0.9;
      g.stroke();
    }
  }

  function drawExposureEye(g, cx, cy, exposure, threat, aggression, t) {
    var halfW = 13;
    var open = clamp(exposure, 0, 1);
    var agg = clamp(aggression || 0, 0, 1);
    var halfH = 1.6 + open * 6.4;

    g.save();
    g.beginPath();
    g.moveTo(cx - halfW, cy);
    g.quadraticCurveTo(cx, cy - halfH * 1.45, cx + halfW, cy);
    g.quadraticCurveTo(cx, cy + halfH * 1.45, cx - halfW, cy);
    g.closePath();

    g.fillStyle = 'rgba(8, 8, 12, 0.52)';
    g.fill();
    var hot = Math.max(threat, agg);
    g.strokeStyle = hot > 0.55
      ? 'rgba(230, 72, 62, ' + (0.65 + 0.3 * Math.sin(t * (7 + hot * 4))) + ')'
      : 'rgba(220, 210, 196, ' + (0.28 + open * 0.46) + ')';
    g.lineWidth = 1.25;
    g.stroke();

    if (open > 0.08) {
      g.save();
      g.clip();
      var irisR = 2.6 + open * 2.2;
      g.fillStyle = hot > 0.48
        ? 'rgba(224, 62, 48, 0.94)'
        : (hot > 0.25 ? 'rgba(228, 134, 62, 0.88)' : 'rgba(218, 162, 92, 0.85)');
      g.beginPath();
      g.arc(cx, cy, irisR, 0, Math.PI * 2);
      g.fill();

      // Vertical feline-slit pupil narrows sharply as Garfield's aggression climbs
      var pupilW = Math.max(0.8, irisR * (hot > 0.55 ? 0.22 : (hot > 0.3 ? 0.34 : 0.48)));
      var pupilH = irisR * 0.84;
      g.fillStyle = '#070709';
      g.beginPath();
      g.ellipse(cx, cy, pupilW, pupilH, 0, 0, Math.PI * 2);
      g.fill();
      g.restore();
    }
    g.restore();
  }

  function drawFlashlightIcon(g, x, y, on, lowBatt) {
    g.save();
    g.translate(x, y);
    var color = !on ? 'rgba(180, 170, 158, 0.35)' : (lowBatt ? '#e04e3e' : '#ebd8b4');
    g.strokeStyle = color;
    g.fillStyle = !on ? 'rgba(180, 170, 158, 0.12)' : (lowBatt ? 'rgba(224, 78, 62, 0.24)' : 'rgba(235, 200, 130, 0.2)');
    g.lineWidth = 1.2;

    // Handle body
    g.fillRect(0, 3, 12, 6);
    g.strokeRect(0, 3, 12, 6);

    // Lamp head
    g.beginPath();
    g.moveTo(12, 3);
    g.lineTo(17, 1);
    g.lineTo(17, 11);
    g.lineTo(12, 9);
    g.closePath();
    g.fill();
    g.stroke();

    // Subtle beam rays when ON
    if (on) {
      g.strokeStyle = lowBatt ? 'rgba(230, 82, 66, 0.55)' : 'rgba(240, 202, 132, 0.65)';
      g.lineWidth = 1.0;
      g.beginPath();
      g.moveTo(19, 3.5); g.lineTo(24, 1.5);
      g.moveTo(19.5, 6); g.lineTo(25.5, 6);
      g.moveTo(19, 8.5); g.lineTo(24, 10.5);
      g.stroke();
    }
    g.restore();
  }

  function drawHUD(st) {
    if (!hudCtx || !st) return;
    var g = hudCtx;
    var t = typeof st.time === 'number' ? st.time : performance.now() / 1000;
    var dt = lastHudTime > 0 ? clamp(t - lastHudTime, 0, 0.1) : 0.016;
    lastHudTime = t;

    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, viewW, viewH);

    var padX = 28;
    var padY = 24;
    var threat = clamp(st.threat || 0, 0, 1);
    var aggression = clamp(st.aggression || 0, 0, 1);
    var recipe = st.recipe || { pasta: 3, tomato: 2, cheese: 2, meat: 1 };
    var recipeOrder = st.recipeOrder || ['pasta', 'tomato', 'cheese', 'meat'];
    var recipeLabels = st.recipeLabels || { pasta: 'PASTA', tomato: 'TOMATO', cheese: 'CHEESE', meat: 'BEEF' };
    var deposited = st.deposited || { pasta: 0, tomato: 0, cheese: 0, meat: 0 };
    var carrying = st.carrying || [];
    var ovenState = st.ovenState || 'COLLECTING';
    var bakeProg = clamp(st.ovenBakeProgress || 0, 0, 1);
    var powerOn = st.powerOn !== false;

    // ---------- TOP-LEFT: Minimalist Recipe Checklist, Carry Hands & Lives ----------
    var rowY = padY + 6;
    g.textBaseline = 'middle';
    g.textAlign = 'left';

    g.font = '600 9px "Consolas", "SFMono-Regular", "Menlo", monospace';
    g.fillStyle = 'rgba(214, 198, 178, 0.48)';
    g.fillText('LASAGNA RECIPE', padX, rowY);
    rowY += 15;

    for (var ri = 0; ri < recipeOrder.length; ri++) {
      var rk = recipeOrder[ri];
      var have = deposited[rk] || 0;
      var need = recipe[rk] || 1;
      var done = have >= need;

      // Tiny check diamond
      g.beginPath();
      g.arc(padX + 4, rowY, 3.0, 0, Math.PI * 2);
      if (done) {
        g.fillStyle = '#f0ae5c';
        g.fill();
      } else {
        g.strokeStyle = 'rgba(214, 198, 178, 0.34)';
        g.lineWidth = 1.0;
        g.stroke();
      }

      g.font = done
        ? '600 10px "Consolas", "SFMono-Regular", "Menlo", monospace'
        : '500 10px "Consolas", "SFMono-Regular", "Menlo", monospace';
      g.fillStyle = done ? 'rgba(240, 186, 112, 0.94)' : 'rgba(232, 224, 212, 0.78)';
      g.fillText(recipeLabels[rk] || rk.toUpperCase(), padX + 13, rowY + 0.5);

      g.textAlign = 'right';
      g.fillStyle = done ? 'rgba(240, 186, 112, 0.95)' : 'rgba(214, 198, 178, 0.56)';
      g.fillText(have + '/' + need, padX + 114, rowY + 0.5);
      g.textAlign = 'left';
      rowY += 14.5;
    }

    // Carrying hands indicator
    rowY += 4;
    var carryMax = st.maxCarry || 2;
    var carryText = carrying.length > 0
      ? carrying.map(function (c) { return (recipeLabels[c] || c).toUpperCase(); }).join(' + ')
      : 'EMPTY';
    g.font = '600 9.2px "Consolas", "SFMono-Regular", "Menlo", monospace';
    g.fillStyle = carrying.length >= carryMax ? '#f0ae5c' : 'rgba(214, 206, 193, 0.58)';
    g.fillText('HANDS (' + carrying.length + '/' + carryMax + '): ' + carryText, padX, rowY);
    rowY += 14;

    // 3 Life pips
    var lives = Math.max(0, st.lives || 0);
    var maxLives = st.maxLives || 3;
    var lifeBaseX = padX + 5;
    var lifeY = rowY + 2;
    for (var li = 0; li < maxLives; li++) {
      drawLifePip(g, lifeBaseX + li * 15, lifeY, li < lives, threat > 0.35 ? (0.5 + 0.5 * Math.sin(t * 7)) : 0);
    }

    // Crisp Oven Objective Banner below lives once all ingredients deposited
    if (ovenState !== 'COLLECTING') {
      var banY = lifeY + 18;
      var banText = '';
      var banUrgent = false;
      if (ovenState === 'READY_TO_START') {
        banText = 'START KITCHEN OVEN';
        banUrgent = true;
      } else if (ovenState === 'BAKING') {
        if (!powerOn) {
          banText = 'RESET BREAKER TO BAKE';
          banUrgent = true;
        } else {
          banText = 'BAKING LASAGNA · ' + Math.round(bakeProg * 100) + '%';
        }
      } else if (ovenState === 'DONE') {
        banText = 'CLAIM LASAGNA AT OVEN';
        banUrgent = true;
      }

      if (banText) {
        g.save();
        g.font = '600 9.5px "Consolas", "SFMono-Regular", "Menlo", monospace';
        var bw = Math.max(158, g.measureText(banText).width + 18);
        g.fillStyle = 'rgba(8, 7, 10, 0.78)';
        g.strokeStyle = banUrgent ? 'rgba(230, 82, 62, 0.72)' : 'rgba(240, 174, 92, 0.65)';
        g.lineWidth = 1.0;
        g.fillRect(padX, banY, bw, 20);
        g.strokeRect(padX, banY, bw, 20);
        g.fillStyle = banUrgent ? '#f4a288' : '#f2c47e';
        g.textAlign = 'left';
        g.textBaseline = 'middle';
        g.fillText(banText, padX + 9, banY + 10.5);

        if (ovenState === 'BAKING') {
          g.fillStyle = powerOn ? 'rgba(240, 174, 92, 0.85)' : 'rgba(200, 62, 52, 0.55)';
          g.fillRect(padX + 1, banY + 18, (bw - 2) * bakeProg, 2);
        }
        g.restore();
      }
    }

    // ---------- TOP-CENTER: Subtle Fair Countdown Clock ----------
    if (typeof st.timeRemaining === 'number') {
      var rem = Math.max(0, st.timeRemaining);
      var clockStr = formatTime(rem);
      var warnLow = rem < 90;
      var warnCrit = rem < 45;
      var clockAlpha = warnCrit ? (0.68 + 0.32 * Math.abs(Math.sin(t * 5.2))) : 0.86;
      g.save();
      g.textAlign = 'center';
      g.textBaseline = 'top';
      g.font = '600 13.5px "Consolas", "SFMono-Regular", "Menlo", monospace';
      g.shadowColor = warnCrit ? 'rgba(220, 42, 34, 0.75)' : 'rgba(0, 0, 0, 0.9)';
      g.shadowBlur = warnCrit ? 10 : 6;
      g.fillStyle = warnCrit
        ? 'rgba(242, 92, 82, ' + clockAlpha.toFixed(2) + ')'
        : (warnLow ? 'rgba(240, 178, 92, 0.92)' : 'rgba(235, 228, 216, 0.72)');
      g.fillText(clockStr, viewW * 0.5, padY + 2);
      g.restore();
    }

    // ---------- TOP-RIGHT: Room Name, Power Status & Exposure Eye ----------
    var rightX = viewW - padX;
    var roomName = (st.roomName || 'DARK HALLWAY').toUpperCase();

    g.textAlign = 'right';
    g.textBaseline = 'top';
    g.font = '600 11px "Consolas", "SFMono-Regular", "Menlo", monospace';
    g.fillStyle = 'rgba(235, 228, 216, 0.78)';
    var spacedRoom = roomName.split('').join(' ');
    g.fillText(spacedRoom, rightX, padY);

    var blink = Math.sin(t * 6.5) > 0;
    var powerLabel = powerOn ? 'POWER ON' : 'BREAKER TRIPPED';
    var dotColor = powerOn ? 'rgba(98, 168, 108, 0.85)' : (blink ? '#e64139' : 'rgba(130, 32, 28, 0.65)');
    var labelColor = powerOn ? 'rgba(165, 200, 168, 0.58)' : (blink ? 'rgba(240, 130, 120, 0.92)' : 'rgba(200, 90, 82, 0.52)');

    var powerY = padY + 21;
    g.font = '500 9.5px "Consolas", "SFMono-Regular", "Menlo", monospace';
    g.fillStyle = labelColor;
    g.fillText(powerLabel, rightX - 11, powerY - 1);

    g.save();
    g.fillStyle = dotColor;
    if (!powerOn && blink) {
      g.shadowColor = 'rgba(230, 65, 57, 0.9)';
      g.shadowBlur = 7;
    }
    g.beginPath();
    g.arc(rightX - 3, powerY + 3.5, 2.8, 0, Math.PI * 2);
    g.fill();
    g.restore();

    // Exposure / Stealth eye (pupil tightens & turns crimson with aggression!)
    var targetExp = clamp(typeof st.exposure === 'number' ? st.exposure : 0.25, 0, 1);
    shownExposure += (targetExp - shownExposure) * Math.min(1, dt * 6);
    drawExposureEye(g, rightX - 14, powerY + 25, shownExposure, threat, aggression, t);

    // Subtle red glint beside eye in darkness if Garfield is active
    if (st.eyesGlow) {
      var glowA = 0.35 + 0.35 * Math.sin(t * 4.5);
      g.fillStyle = 'rgba(225, 48, 38, ' + glowA.toFixed(2) + ')';
      g.beginPath(); g.arc(rightX - 38, powerY + 25, 1.8, 0, Math.PI * 2); g.fill();
      g.beginPath(); g.arc(rightX - 32, powerY + 25, 1.8, 0, Math.PI * 2); g.fill();
    }

    // ---------- CENTER: Reticle, Contextual Prompt & Progress Ring ----------
    var cx = viewW * 0.5;
    var cy = viewH * 0.5;
    var hasPrompt = !!st.prompt;
    var hasProgress = !!(st.progress && st.progress.frac > 0);
    var targetOpen = (hasPrompt || hasProgress) ? 1 : 0;
    shownReticleOpen += (targetOpen - shownReticleOpen) * Math.min(1, dt * 12);

    // Whisper-subtle center dot
    g.fillStyle = hasPrompt ? 'rgba(240, 224, 198, 0.95)' : 'rgba(235, 228, 216, 0.42)';
    g.beginPath();
    g.arc(cx, cy, hasPrompt ? 1.8 : 1.35, 0, Math.PI * 2);
    g.fill();

    // Expanding thin ring when interacting / aiming at interactable
    if (shownReticleOpen > 0.03) {
      var ringR = 5 + shownReticleOpen * 10;
      g.strokeStyle = (st.prompt && st.prompt.urgent)
        ? 'rgba(230, 82, 72, ' + (shownReticleOpen * 0.78).toFixed(2) + ')'
        : 'rgba(235, 220, 192, ' + (shownReticleOpen * 0.58).toFixed(2) + ')';
      g.lineWidth = 1.1;
      g.beginPath();
      g.arc(cx, cy, ringR, 0, Math.PI * 2);
      g.stroke();
    }

    // Progress Ring (e.g. holding E on breaker box)
    if (hasProgress) {
      var frac = clamp(st.progress.frac, 0, 1);
      var prR = 23;
      g.strokeStyle = 'rgba(20, 18, 22, 0.65)';
      g.lineWidth = 3.2;
      g.beginPath();
      g.arc(cx, cy, prR, 0, Math.PI * 2);
      g.stroke();

      g.save();
      g.strokeStyle = st.progress.color || '#f0ae5c';
      g.lineWidth = 2.4;
      g.shadowColor = 'rgba(240, 174, 92, 0.55)';
      g.shadowBlur = 8;
      g.beginPath();
      g.arc(cx, cy, prR, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac);
      g.stroke();
      g.restore();

      g.textAlign = 'center';
      g.textBaseline = 'top';
      g.font = '600 10px "Consolas", "SFMono-Regular", "Menlo", monospace';
      g.fillStyle = 'rgba(240, 224, 198, 0.92)';
      g.fillText((st.progress.label ? st.progress.label + '  ' : '') + Math.round(frac * 100) + '%', cx, cy + prR + 10);
    } else if (hasPrompt) {
      var pKey = typeof st.prompt === 'object' ? (st.prompt.key || '') : '';
      var pLabel = typeof st.prompt === 'object' ? (st.prompt.label || '') : String(st.prompt);
      var pUrgent = typeof st.prompt === 'object' && !!st.prompt.urgent;

      var promptY = cy + 28;
      g.font = '600 10.5px "Consolas", "SFMono-Regular", "Menlo", monospace';
      var labelW = g.measureText(pLabel).width;
      var badgeW = pKey ? 22 : 0;
      var contentW = badgeW + (pKey ? 8 : 0) + labelW;
      var pillPadX = 11;
      var pillH = 26;
      var pillW = contentW + pillPadX * 2;
      var startX = cx - contentW / 2;

      // Dark translucent backdrop pill for sharp legibility over bright emissives
      g.save();
      g.fillStyle = 'rgba(5, 5, 8, 0.78)';
      g.strokeStyle = pUrgent ? 'rgba(230, 82, 72, 0.48)' : 'rgba(214, 198, 178, 0.24)';
      g.lineWidth = 1.0;
      g.fillRect(cx - pillW / 2, promptY - pillH / 2, pillW, pillH);
      g.strokeRect(cx - pillW / 2, promptY - pillH / 2, pillW, pillH);

      if (pKey) {
        g.fillStyle = 'rgba(18, 16, 22, 0.92)';
        g.strokeStyle = pUrgent ? 'rgba(230, 82, 72, 0.85)' : 'rgba(235, 220, 192, 0.7)';
        g.lineWidth = 1.0;
        g.fillRect(startX, promptY - 9, badgeW, 18);
        g.strokeRect(startX, promptY - 9, badgeW, 18);

        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillStyle = '#f5ece0';
        g.fillText(pKey, startX + badgeW / 2, promptY + 0.5);
      }

      g.textAlign = 'left';
      g.textBaseline = 'middle';
      g.shadowColor = 'rgba(0, 0, 0, 0.9)';
      g.shadowBlur = 4;
      g.fillStyle = pUrgent ? 'rgba(248, 148, 138, 0.98)' : 'rgba(242, 236, 226, 0.96)';
      g.fillText(pLabel, startX + (pKey ? badgeW + 8 : 0), promptY + 0.5);
      g.restore();
    }

    // ---------- BOTTOM-LEFT: Flashlight Gauge, Crouch & Stamina ----------
    var botY = viewH - padY;
    var battery = clamp(typeof st.battery === 'number' ? st.battery : 1, 0, 1);
    var lowBatt = battery < 0.2;
    var battFlick = lowBatt && Math.sin(t * 24) > 0.35;
    var flashOn = !!st.flashOn;

    drawFlashlightIcon(g, padX, botY - 14, flashOn && (!lowBatt || !battFlick), lowBatt);

    var gx = padX + 34;
    var gy = botY - 10.5;
    var gw = 98;
    var gh = 5;

    // Background track
    g.fillStyle = 'rgba(10, 10, 14, 0.58)';
    g.fillRect(gx, gy, gw, gh);

    // Subtle segments
    var fillW = gw * battery;
    if (fillW > 0.5) {
      g.fillStyle = !flashOn
        ? 'rgba(190, 178, 160, 0.35)'
        : (lowBatt ? (battFlick ? '#7a201b' : '#e6493d') : '#e2a354');
      g.fillRect(gx, gy, fillW, gh);
    }
    g.strokeStyle = 'rgba(214, 198, 178, 0.22)';
    g.lineWidth = 0.8;
    g.strokeRect(gx, gy, gw, gh);

    // Segment dividers (4 ticks)
    g.fillStyle = 'rgba(6, 6, 9, 0.7)';
    for (var s = 1; s < 4; s++) {
      g.fillRect(gx + (gw * s) / 4, gy, 1, gh);
    }

    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.font = '500 9px "Consolas", "SFMono-Regular", "Menlo", monospace';
    g.fillStyle = lowBatt && flashOn ? 'rgba(240, 118, 108, 0.88)' : 'rgba(214, 206, 193, 0.5)';
    g.fillText(battery <= 0.005 ? 'LOW' : Math.round(battery * 100) + '%', gx + gw + 8, gy + 2.5);

    // Crouch indicator badge
    if (st.crouching) {
      g.font = '600 9px "Consolas", "SFMono-Regular", "Menlo", monospace';
      g.fillStyle = 'rgba(220, 206, 180, 0.65)';
      g.fillText('CROUCH', padX, botY - 26);
    }

    // Whisper-thin stamina bar (appears only when < 99% or winded)
    var stamina = clamp(typeof st.stamina === 'number' ? st.stamina : 1, 0, 1);
    var showStam = stamina < 0.99 || !!st.winded;
    shownStaminaAlpha += ((showStam ? 1 : 0) - shownStaminaAlpha) * Math.min(1, dt * 6);
    if (shownStaminaAlpha > 0.02) {
      var sw = 132;
      var sh = 2;
      var sy = botY - (st.crouching ? 37 : 26);
      g.save();
      g.globalAlpha = shownStaminaAlpha;
      g.fillStyle = 'rgba(10, 10, 14, 0.5)';
      g.fillRect(padX, sy, sw, sh);
      g.fillStyle = st.winded ? 'rgba(214, 82, 72, 0.8)' : 'rgba(226, 218, 202, 0.65)';
      g.fillRect(padX, sy, sw * stamina, sh);
      g.restore();
    }

    // ---------- BOTTOM-RIGHT: Mute Badge ----------
    if (st.muted) {
      g.textAlign = 'right';
      g.textBaseline = 'bottom';
      g.font = '600 9.5px "Consolas", "SFMono-Regular", "Menlo", monospace';
      g.fillStyle = 'rgba(226, 118, 108, 0.78)';
      g.fillText('AUDIO MUTED [M]', rightX, botY - 2);
    }
  }

  return {
    init: init,
    getSettings: getSettings,
    showScreen: showScreen,
    showError: showError,
    setPointerLockHint: setPointerLockHint,
    caption: caption,
    setEndStats: setEndStats,
    resize: resize,
    clearHUD: clearHUD,
    drawHUD: drawHUD
  };
})();
