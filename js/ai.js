// GARGENTIC - ai.js
// Nightmare Garfield Stalker AI (zero-GC A*, dynamic stealth/hearing/vision,
// door smashing, breaker sabotage, enraged climax) + creepy Odie statue gaze.
window.GARG = window.GARG || {};

GARG.AI = (function () {
  'use strict';

  var STATE_DORMANT = 'DORMANT';
  var STATE_STALK = 'STALK';
  var STATE_INVESTIGATE = 'INVESTIGATE';
  var STATE_SABOTAGE = 'SABOTAGE';
  var STATE_HUNT = 'HUNT';
  var STATE_ENRAGED = 'ENRAGED';

  var TWO_PI = Math.PI * 2;
  var INF = 1e30;

  var DIRS_X = [1, -1, 0, 0];
  var DIRS_Z = [0, 0, 1, -1];

  var level = null;
  var W = 0;
  var H = 0;
  var gridSize = 0;

  var cb = {
    onCatch: null,
    onStep: null,
    onGrowl: null,
    onDoorSmash: null,
    onSightPlayer: null,
    onSabotageBreaker: null,
    onFlashlightAggravate: null,
    onCaption: null
  };

  // Reusable zero-GC A* buffers
  var gScore = null;
  var fScore = null;
  var parentArr = null;
  var closedArr = null;
  var inOpenArr = null;
  var seenStamp = null;
  var searchStamp = 0;

  var heapNodes = null;
  var heapF = null;
  var heapPos = null;
  var heapSize = 0;

  var pathX = null;
  var pathZ = null;
  var pathLen = 0;
  var pathIdx = 0;

  // Entity state
  var active = false;
  var state = STATE_DORMANT;
  var gx = 2.5;
  var gz = 2.5;
  var yaw = 0;
  var targetYaw = 0;
  var curSpeed = 0;

  var alert = 0;
  var threat = 0;
  var jawOpen = 0;
  var eyeFlare = 0;
  var catchFired = false;

  // Dynamic Stress Orchestrator (Left 4 Dead 2 / Alien: Isolation style)
  var PHASE_BUILDUP = 'BUILDUP';
  var PHASE_PEAK = 'PEAK';
  var PHASE_RELAX = 'RELAX';
  var directorPhase = PHASE_BUILDUP;
  var aggression = 0.06;
  var baseAggression = 0.06;
  var stress = 0;
  var peakTimer = 0;
  var relaxTimer = 0;
  var elapsedAI = 0;
  var garfieldHungry = false;
  var flashlightBeamTimer = 0;
  var flashAggravateHintShown = false;
  var flashAggravateCooldown = 0;
  var relaxTargetX = 2.5;
  var relaxTargetZ = 2.5;
  var hasRelaxTarget = false;
  var stareTimer = 0;

  // Timers & state memory
  var dormantTimer = 7.0;
  var dormantGrowlsLeft = 2;
  var repathTimer = 0;
  var growlTimer = 2.5;
  var stepDistAccum = 0;

  var patrolRoomId = null;
  var lastPatrolRoomId = null;
  var patrolTargetX = 2.5;
  var patrolTargetZ = 2.5;
  var hasPatrolTarget = false;
  var pauseTimer = 0;
  var pauseCooldown = 0;
  var lookSweepPhase = 0;

  var investigateX = 2.5;
  var investigateZ = 2.5;
  var investigateSearchTimer = 0;
  var investigatingArrival = false;

  var lastKnownX = 0;
  var lastKnownZ = 0;
  var hasLastKnown = false;
  var searchTimer = 0;
  var lostSightSince = 0;

  var sabotageTimer = 36;
  var targetBreaker = null;
  var sabotageWindup = 0;

  var smashingDoor = null;
  var smashTimer = 0;

  // Rig animation action cues ('door_smash' | 'sabotage' | null)
  var animAction = null;
  var animActionElapsed = 0;
  var animActionDur = 0;
  var animActionT = 0;

  // Anti-stuck watchdog
  var stuckAnchorX = 0;
  var stuckAnchorZ = 0;
  var stuckTimer = 0;
  var stuckCount = 0;

  // Player velocity estimation for slight LOS-break prediction
  var prevPlayerX = null;
  var prevPlayerZ = null;
  var playerVelX = 0;
  var playerVelZ = 0;

  // Cooldowns to prevent audio/caption spam
  var sightStingCooldown = 0;
  var captionCooldown = 0;
  var enragedRoamTimer = 0;
  var lastNoisePriority = 0;

  // Reusable small output objects
  var posOut = { x: 0, z: 0 };
  var renderOut = {
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    speed: 0,
    state: STATE_DORMANT,
    alert: 0,
    threat: 0,
    aggression: 0.06,
    directorPhase: 'BUILDUP',
    jawOpen: 0,
    eyeFlare: 0,
    action: null,
    actionT: 0
  };

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function angleDelta(from, to) {
    var d = (to - from) % TWO_PI;
    if (d > Math.PI) d -= TWO_PI;
    if (d < -Math.PI) d += TWO_PI;
    return d;
  }

  function turnToward(desired, maxRate, dt) {
    var d = angleDelta(yaw, desired);
    var maxStep = maxRate * dt;
    if (Math.abs(d) <= maxStep) {
      yaw = desired;
    } else {
      yaw += (d > 0 ? maxStep : -maxStep);
    }
    // Keep yaw bounded nicely
    if (yaw > Math.PI) yaw -= TWO_PI;
    else if (yaw < -Math.PI) yaw += TWO_PI;
  }

  function dist2D(x0, z0, x1, z1) {
    var dx = x1 - x0;
    var dz = z1 - z0;
    return Math.sqrt(dx * dx + dz * dz);
  }

  function safeWalkable(ix, iz) {
    if (!level || ix < 0 || ix >= W || iz < 0 || iz >= H) return false;
    if (typeof level.isWalkableForAI === 'function') {
      return !!level.isWalkableForAI(ix, iz);
    }
    if (level.grid && level.grid[iz]) {
      return level.grid[iz][ix] === 0;
    }
    return false;
  }

  function safeGetDoorAt(ix, iz) {
    if (!level || typeof level.getDoorAt !== 'function') return null;
    if (ix < 0 || ix >= W || iz < 0 || iz >= H) return null;
    return level.getDoorAt(ix, iz) || null;
  }

  function safeHasLOS(x0, z0, x1, z1, targetCrouched) {
    if (!level) return false;
    if (typeof level.hasLineOfSight === 'function') {
      return !!level.hasLineOfSight(x0, z0, x1, z1, !!targetCrouched);
    }
    var dx = x1 - x0;
    var dz = z1 - z0;
    var d = Math.sqrt(dx * dx + dz * dz);
    if (d < 0.01) return true;
    var steps = Math.ceil(d / 0.2);
    for (var i = 1; i < steps; i++) {
      var t = i / steps;
      var cx = Math.floor(x0 + dx * t);
      var cz = Math.floor(z0 + dz * t);
      if (level.grid && level.grid[cz] && level.grid[cz][cx] !== 0) return false;
      var dr = safeGetDoorAt(cx, cz);
      if (dr && dr.openFrac < 0.45) return false;
    }
    return true;
  }

  function emitCaption(text) {
    if (captionCooldown > 0 || !cb.onCaption) return;
    captionCooldown = 11.0;
    cb.onCaption(text);
  }

  function emitGrowl(enraged) {
    if (cb.onGrowl) cb.onGrowl(gx, gz, !!enraged);
    jawOpen = Math.max(jawOpen, enraged ? 0.92 : 0.65);
  }

  function emitSight(intensity) {
    if (sightStingCooldown > 0 || !cb.onSightPlayer) return;
    sightStingCooldown = 8.0;
    cb.onSightPlayer(clamp(intensity, 0.1, 1.0));
  }

  // ---- Zero-GC Binary Min-Heap for A* ----
  function heapClear() {
    heapSize = 0;
  }

  function heapSwap(i, j) {
    var ni = heapNodes[i], nj = heapNodes[j];
    var fi = heapF[i], fj = heapF[j];
    heapNodes[i] = nj; heapNodes[j] = ni;
    heapF[i] = fj; heapF[j] = fi;
    heapPos[nj] = i;
    heapPos[ni] = j;
  }

  function heapPush(node, f) {
    var i = heapSize++;
    heapNodes[i] = node;
    heapF[i] = f;
    heapPos[node] = i;
    while (i > 0) {
      var p = (i - 1) >> 1;
      if (heapF[i] < heapF[p]) {
        heapSwap(i, p);
        i = p;
      } else {
        break;
      }
    }
  }

  function heapUpdate(node, f) {
    var i = heapPos[node];
    if (i < 0) {
      heapPush(node, f);
      return;
    }
    var old = heapF[i];
    heapF[i] = f;
    if (f < old) {
      while (i > 0) {
        var p = (i - 1) >> 1;
        if (heapF[i] < heapF[p]) {
          heapSwap(i, p);
          i = p;
        } else {
          break;
        }
      }
    }
  }

  function heapPop() {
    var root = heapNodes[0];
    heapPos[root] = -1;
    var last = --heapSize;
    if (last > 0) {
      heapNodes[0] = heapNodes[last];
      heapF[0] = heapF[last];
      heapPos[heapNodes[0]] = 0;
      var i = 0;
      while (true) {
        var l = (i << 1) + 1;
        var r = l + 1;
        var smallest = i;
        if (l < heapSize && heapF[l] < heapF[smallest]) smallest = l;
        if (r < heapSize && heapF[r] < heapF[smallest]) smallest = r;
        if (smallest !== i) {
          heapSwap(i, smallest);
          i = smallest;
        } else {
          break;
        }
      }
    }
    return root;
  }

  function resetSearchStamp() {
    searchStamp = (searchStamp + 1) >>> 0;
    if (searchStamp === 0) {
      seenStamp.fill(0);
      searchStamp = 1;
    }
  }

  function findNearestWalkableCell(cx, cz, maxRadius) {
    var ix = clamp(Math.floor(cx), 0, W - 1);
    var iz = clamp(Math.floor(cz), 0, H - 1);
    if (safeWalkable(ix, iz)) return iz * W + ix;

    var bestIdx = -1;
    var bestD = INF;
    var rMax = maxRadius || 3;
    for (var r = 1; r <= rMax; r++) {
      for (var dz = -r; dz <= r; dz++) {
        for (var dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
          var nx = ix + dx;
          var nz = iz + dz;
          if (!safeWalkable(nx, nz)) continue;
          var d = (nx + 0.5 - cx) * (nx + 0.5 - cx) + (nz + 0.5 - cz) * (nz + 0.5 - cz);
          if (d < bestD) {
            bestD = d;
            bestIdx = nz * W + nx;
          }
        }
      }
      if (bestIdx >= 0) return bestIdx;
    }
    return -1;
  }

  // Zero-GC A* pathfinder from (gx, gz) to (tx, tz)
  function computePath(tx, tz) {
    if (!level || gridSize <= 0) return false;

    var startIdx = findNearestWalkableCell(gx, gz, 2);
    var goalIdx = findNearestWalkableCell(tx, tz, 3);
    if (startIdx < 0 || goalIdx < 0) {
      pathLen = 0;
      pathIdx = 0;
      return false;
    }
    if (startIdx === goalIdx) {
      pathX[0] = (goalIdx % W) + 0.5;
      pathZ[0] = ((goalIdx / W) | 0) + 0.5;
      pathLen = 1;
      pathIdx = 0;
      return true;
    }

    var goalX = goalIdx % W;
    var goalZ = (goalIdx / W) | 0;

    resetSearchStamp();
    heapClear();

    seenStamp[startIdx] = searchStamp;
    gScore[startIdx] = 0;
    fScore[startIdx] = Math.abs(goalX - (startIdx % W)) + Math.abs(goalZ - ((startIdx / W) | 0));
    parentArr[startIdx] = -1;
    closedArr[startIdx] = 0;
    inOpenArr[startIdx] = 1;
    heapPos[startIdx] = -1;
    heapPush(startIdx, fScore[startIdx]);

    var found = false;
    var closestIdx = startIdx;
    var closestH = fScore[startIdx];

    while (heapSize > 0) {
      var cur = heapPop();
      inOpenArr[cur] = 0;
      if (cur === goalIdx) {
        found = true;
        break;
      }
      closedArr[cur] = 1;

      var cx = cur % W;
      var cz = (cur / W) | 0;
      var curG = gScore[cur];

      for (var d = 0; d < 4; d++) {
        var nx = cx + DIRS_X[d];
        var nz = cz + DIRS_Z[d];
        if (!safeWalkable(nx, nz)) continue;

        var nIdx = nz * W + nx;
        if (seenStamp[nIdx] === searchStamp && closedArr[nIdx]) continue;

        var stepCost = 1.0;
        var dr = safeGetDoorAt(nx, nz);
        if (dr && dr.openFrac < 0.6) {
          stepCost += 2.0; // prefer open corridors unless chasing/sabotaging directly through
        }

        var tentativeG = curG + stepCost;
        var isNew = (seenStamp[nIdx] !== searchStamp);
        if (isNew || tentativeG < gScore[nIdx]) {
          var h = Math.abs(goalX - nx) + Math.abs(goalZ - nz);
          var f = tentativeG + h;
          seenStamp[nIdx] = searchStamp;
          parentArr[nIdx] = cur;
          gScore[nIdx] = tentativeG;
          fScore[nIdx] = f;
          closedArr[nIdx] = 0;

          if (h < closestH) {
            closestH = h;
            closestIdx = nIdx;
          }

          if (isNew) {
            inOpenArr[nIdx] = 1;
            heapPos[nIdx] = -1;
            heapPush(nIdx, f);
          } else if (inOpenArr[nIdx]) {
            heapUpdate(nIdx, f);
          } else {
            inOpenArr[nIdx] = 1;
            heapPos[nIdx] = -1;
            heapPush(nIdx, f);
          }
        }
      }
    }

    var endNode = found ? goalIdx : closestIdx;
    if (endNode === startIdx) {
      pathLen = 0;
      pathIdx = 0;
      return false;
    }

    // Reconstruct path backwards into pathX/pathZ then reverse in-place
    var count = 0;
    var node = endNode;
    while (node !== -1 && node !== startIdx && count < gridSize) {
      pathX[count] = (node % W) + 0.5;
      pathZ[count] = ((node / W) | 0) + 0.5;
      count++;
      node = parentArr[node];
    }

    // Reverse in-place
    for (var i = 0, j = count - 1; i < j; i++, j--) {
      var txp = pathX[i]; pathX[i] = pathX[j]; pathX[j] = txp;
      var tzp = pathZ[i]; pathZ[i] = pathZ[j]; pathZ[j] = tzp;
    }

    // Replace final center with exact target if it's walkable and within same cell
    if (found && safeWalkable(Math.floor(tx), Math.floor(tz))) {
      var lastCellX = Math.floor(pathX[count - 1]);
      var lastCellZ = Math.floor(pathZ[count - 1]);
      if (lastCellX === Math.floor(tx) && lastCellZ === Math.floor(tz)) {
        pathX[count - 1] = tx;
        pathZ[count - 1] = tz;
      }
    }

    pathLen = count;
    pathIdx = 0;
    return found;
  }

  // Straight-line walkability check for string-pulling lookahead
  // Also avoids diagonal corner-clipping near closed doors or solid walls.
  function hasWalkableLine(x0, z0, x1, z1) {
    var dx = x1 - x0;
    var dz = z1 - z0;
    var d = Math.sqrt(dx * dx + dz * dz);
    if (d < 0.05) return true;
    var steps = Math.ceil(d / 0.22);
    var bodyMargin = 0.20;
    for (var i = 1; i <= steps; i++) {
      var t = i / steps;
      var sx = x0 + dx * t;
      var sz = z0 + dz * t;
      var ix = Math.floor(sx);
      var iz = Math.floor(sz);
      if (!safeWalkable(ix, iz)) return false;
      // Don't string-pull straight past a closed door at an angle
      var dr = safeGetDoorAt(ix, iz);
      if (dr && dr.openFrac < 0.6) return false;
      // Small side margin to keep Garfield centered away from sharp corners
      if (!safeWalkable(Math.floor(sx + bodyMargin), iz) && sx - ix > 1 - bodyMargin) return false;
      if (!safeWalkable(Math.floor(sx - bodyMargin), iz) && sx - ix < bodyMargin) return false;
      if (!safeWalkable(ix, Math.floor(sz + bodyMargin)) && sz - iz > 1 - bodyMargin) return false;
      if (!safeWalkable(ix, Math.floor(sz - bodyMargin)) && sz - iz < bodyMargin) return false;
    }
    return true;
  }

  function findClosedDoorAhead(moveDirX, moveDirZ) {
    if (!level || !level.doors) return null;
    var doors = level.doors;
    var best = null;
    var bestDist = 1.05;
    for (var i = 0; i < doors.length; i++) {
      var dr = doors[i];
      if (!dr || dr.smashed || dr.openFrac >= 0.6) continue;
      var dx = dr.x - gx;
      var dz = dr.z - gz;
      var d = Math.sqrt(dx * dx + dz * dz);
      if (d < bestDist) {
        // Ensure door is generally ahead of movement vector or very close (<0.75m)
        if (d < 0.75 || (dx * moveDirX + dz * moveDirZ) > 0.15 * d) {
          bestDist = d;
          best = dr;
        }
      }
    }
    return best;
  }

  function resetSabotageCooldown(timeFrac) {
    var tf = clamp(timeFrac || 0, 0, 1);
    var base = lerp(64, 46, tf);
    sabotageTimer = base + (Math.random() - 0.5) * 10;
  }

  function chooseBreakerTarget() {
    if (!level || !level.breakers || level.breakers.length === 0) return null;
    // Choose breaker with mild preference for the one farther from player or closer to Garfield
    var best = null;
    var bestScore = -INF;
    for (var i = 0; i < level.breakers.length; i++) {
      var b = level.breakers[i];
      if (!b) continue;
      var tx = b.x + (b.normalX || 0) * 0.8;
      var tz = b.z + (b.normalZ || 0) * 0.8;
      var cell = findNearestWalkableCell(tx, tz, 2);
      if (cell < 0) continue;
      var d = dist2D(gx, gz, tx, tz);
      var score = -d + Math.random() * 8;
      if (score > bestScore) {
        bestScore = score;
        best = b;
      }
    }
    return best;
  }

  function randomWalkablePoint() {
    for (var tries = 0; tries < 80; tries++) {
      var ix = 1 + ((Math.random() * (W - 2)) | 0);
      var iz = 1 + ((Math.random() * (H - 2)) | 0);
      if (safeWalkable(ix, iz)) {
        return { x: ix + 0.5, z: iz + 0.5 };
      }
    }
    if (level && level.garfieldSpawn) {
      return { x: level.garfieldSpawn.x, z: level.garfieldSpawn.z };
    }
    return { x: gx, z: gz };
  }

  function roomCenterWalkable(room) {
    var cx = (room.x0 + room.x1) * 0.5;
    var cz = (room.z0 + room.z1) * 0.5;
    var cell = findNearestWalkableCell(cx, cz, 3);
    if (cell >= 0) {
      return { x: (cell % W) + 0.5, z: ((cell / W) | 0) + 0.5 };
    }
    // Try random cells inside room
    for (var t = 0; t < 16; t++) {
      var ix = room.x0 + ((Math.random() * Math.max(1, room.x1 - room.x0)) | 0);
      var iz = room.z0 + ((Math.random() * Math.max(1, room.z1 - room.z0)) | 0);
      if (safeWalkable(ix, iz)) {
        return { x: ix + 0.5, z: iz + 0.5 };
      }
    }
    return null;
  }

  function pickPatrolTarget(playerState) {
    var px = playerState ? playerState.x : gx;
    var pz = playerState ? playerState.z : gz;
    var doorUnlocked = playerState && playerState.doorUnlocked;

    // Climax: when front door is unchained, stalk fiercely between player's wing & central hall / exit
    if (doorUnlocked) {
      if (Math.random() < 0.45 && level && level.exitDoor) {
        var ec = findNearestWalkableCell(level.exitDoor.x, level.exitDoor.z + 1.5, 3);
        if (ec >= 0) {
          patrolTargetX = (ec % W) + 0.5;
          patrolTargetZ = ((ec / W) | 0) + 0.5;
          hasPatrolTarget = true;
          patrolRoomId = 'exit_vestibule';
          return;
        }
      }
      var ang = Math.random() * TWO_PI;
      var rad = 3.5 + Math.random() * 5.0;
      var wx = clamp(px + Math.cos(ang) * rad, 1.5, W - 1.5);
      var wz = clamp(pz + Math.sin(ang) * rad, 1.5, H - 1.5);
      var wc = findNearestWalkableCell(wx, wz, 3);
      if (wc >= 0) {
        patrolTargetX = (wc % W) + 0.5;
        patrolTargetZ = ((wc / W) | 0) + 0.5;
        hasPatrolTarget = true;
        patrolRoomId = null;
        return;
      }
    }

    var rooms = (level && level.rooms) ? level.rooms : null;
    if (rooms && rooms.length > 0) {
      var ingredients = level.ingredients || [];
      var lasagnas = level.lasagnas || [];
      var totalW = 0;
      var weights = new Array(rooms.length);

      for (var i = 0; i < rooms.length; i++) {
        var r = rooms[i];
        var w = 1.0;
        var rcx = (r.x0 + r.x1) * 0.5;
        var rcz = (r.z0 + r.z1) * 0.5;
        var dp = dist2D(rcx, rcz, px, pz);
        var dg = dist2D(rcx, rcz, gx, gz);

        // Favor rooms with uncollected ingredients (or legacy lasagnas)
        var hasItem = false;
        for (var j = 0; j < ingredients.length; j++) {
          var ing = ingredients[j];
          if (ing && ing.state === 'world' && ing.room === r.id) {
            hasItem = true;
            break;
          }
        }
        if (!hasItem) {
          for (var j2 = 0; j2 < lasagnas.length; j2++) {
            var l = lasagnas[j2];
            if (l && !l.taken && l.room === r.id) {
              hasItem = true;
              break;
            }
          }
        }
        if (hasItem) w += 2.3;

        // Favor kitchen when Garfield is hungry!
        if (garfieldHungry && r.id === 'kitchen') w += 3.5;

        // Favor rooms 7..15m from player to keep tension alive without unfair camping
        if (dp >= 7 && dp <= 15) w += 3.0;
        else if (dp > 15 && dp <= 22) w += 1.4;
        else if (dp < 5) w *= 0.35;

        // Slight penalty for staying in the same room
        if (r.id === lastPatrolRoomId || dg < 2.5) w *= 0.18;

        weights[i] = w;
        totalW += w;
      }

      var roll = Math.random() * totalW;
      var chosen = rooms[0];
      for (var k = 0; k < rooms.length; k++) {
        roll -= weights[k];
        if (roll <= 0) {
          chosen = rooms[k];
          break;
        }
      }

      var pt = roomCenterWalkable(chosen);
      if (pt) {
        lastPatrolRoomId = patrolRoomId;
        patrolRoomId = chosen.id;
        patrolTargetX = pt.x;
        patrolTargetZ = pt.z;
        hasPatrolTarget = true;
        return;
      }
    }

    var rnd = randomWalkablePoint();
    patrolTargetX = rnd.x;
    patrolTargetZ = rnd.z;
    hasPatrolTarget = true;
  }

  function getSpeedForState(s, timeFrac, isBlackout) {
    var tf = clamp(timeFrac || 0, 0, 1);
    var hungerBoost = garfieldHungry ? 0.2 : 0;
    if (s === STATE_ENRAGED || (s === STATE_HUNT && isBlackout && aggression >= 0.72)) {
      return Math.min(4.35, 3.55 + tf * 0.60 + hungerBoost); // 3.55 -> 4.35 m/s (player sprints 5.1)
    }
    if (s === STATE_HUNT) {
      return Math.min(3.95, 3.10 + tf * 0.65 + hungerBoost); // 3.10 -> 3.95 m/s
    }
    if (s === STATE_INVESTIGATE || s === STATE_SABOTAGE) {
      return Math.min(2.90, 2.15 + tf * 0.55 + hungerBoost * 0.6);
    }
    if (s === STATE_STALK) {
      if (directorPhase === PHASE_RELAX) return 1.50 + tf * 0.25;
      return 1.50 + tf * 0.55 + hungerBoost * 0.5; // gentle early prowl -> urgent late prowl
    }
    return 0;
  }

  function pickRelaxTarget(px, pz) {
    var bestX = level && level.garfieldSpawn ? level.garfieldSpawn.x : gx;
    var bestZ = level && level.garfieldSpawn ? level.garfieldSpawn.z : gz;
    var bestDist = -1;
    if (level && level.rooms) {
      for (var i = 0; i < level.rooms.length; i++) {
        var r = level.rooms[i];
        var pt = roomCenterWalkable(r);
        if (!pt) continue;
        var d = dist2D(pt.x, pt.z, px, pz);
        if (d > bestDist) {
          bestDist = d;
          bestX = pt.x;
          bestZ = pt.z;
        }
      }
    }
    relaxTargetX = bestX;
    relaxTargetZ = bestZ;
    hasRelaxTarget = true;
  }

  function enterRelaxPhase(px, pz, timeFrac) {
    directorPhase = PHASE_RELAX;
    var tf = clamp(timeFrac || 0, 0, 1);
    if (garfieldHungry) {
      relaxTimer = 7.0 + Math.random() * 2.5;
    } else {
      relaxTimer = lerp(22.0, 12.0, tf) + (Math.random() - 0.5) * 3.0;
    }
    peakTimer = 0;
    hasLastKnown = false;
    searchTimer = 0;
    stareTimer = 0;
    pickRelaxTarget(px, pz);
    enterState(STATE_STALK);
    repathTimer = 0;
  }

  function enterPeakPhase(px, pz, enraged) {
    directorPhase = PHASE_PEAK;
    peakTimer = 0;
    hasRelaxTarget = false;
    stareTimer = 0;
    lastKnownX = px;
    lastKnownZ = pz;
    hasLastKnown = true;
    searchTimer = enraged ? 5.5 : 4.5;
    enterState(enraged ? STATE_ENRAGED : STATE_HUNT);
    emitSight(enraged ? 0.9 : 0.72);
  }

  function updateOdie(dt, playerState) {
    if (!level || !level.odie || !playerState) return;
    var odie = level.odie;
    var dx = odie.x - playerState.x;
    var dz = odie.z - playerState.z;
    var d = Math.sqrt(dx * dx + dz * dz);
    if (d < 0.05) return;

    var pyaw = playerState.yaw || 0;
    var pfx = Math.cos(pyaw);
    var pfz = Math.sin(pyaw);
    var dot = (pfx * dx + pfz * dz) / d;

    var playerLookingAtOdie = (dot >= 0.25) && safeHasLOS(playerState.x, playerState.z, odie.x, odie.z, false);
    if (!playerLookingAtOdie) {
      var desired = Math.atan2(playerState.z - odie.z, playerState.x - odie.x);
      var diff = angleDelta(odie.yaw || 0, desired);
      var rate = 1.45 * dt;
      if (Math.abs(diff) <= rate) odie.yaw = desired;
      else odie.yaw = (odie.yaw || 0) + (diff > 0 ? rate : -rate);
      if (odie.yaw > Math.PI) odie.yaw -= TWO_PI;
      else if (odie.yaw < -Math.PI) odie.yaw += TWO_PI;
    }
  }

  function checkShouldBeEnraged(playerState) {
    if (!playerState) return false;
    var powerOn = (playerState.powerOn !== false);
    return aggression >= 0.84 || (garfieldHungry && !powerOn && aggression >= 0.62);
  }

  function enterState(newState) {
    if (state === newState) return;
    state = newState;
    pauseTimer = 0;
    investigatingArrival = false;
    repathTimer = 0;
    if (newState === STATE_HUNT) {
      emitGrowl(false);
    } else if (newState === STATE_ENRAGED) {
      emitGrowl(true);
    }
  }

  function moveAlongPath(speed, dt) {
    if (pathLen === 0 || pathIdx >= pathLen) {
      curSpeed = lerp(curSpeed, 0, Math.min(1, dt * 8));
      return false;
    }

    // Advance past already-reached waypoints
    while (pathIdx < pathLen) {
      var wdx = pathX[pathIdx] - gx;
      var wdz = pathZ[pathIdx] - gz;
      if (wdx * wdx + wdz * wdz < 0.30 * 0.30) {
        pathIdx++;
      } else {
        break;
      }
    }
    if (pathIdx >= pathLen) {
      curSpeed = lerp(curSpeed, 0, Math.min(1, dt * 8));
      return false;
    }

    // String-pulling lookahead: pick farthest waypoint (up to +3) with clear walkable line
    var steerIdx = pathIdx;
    var maxLook = Math.min(pathLen - 1, pathIdx + 3);
    for (var k = maxLook; k > pathIdx; k--) {
      if (hasWalkableLine(gx, gz, pathX[k], pathZ[k])) {
        steerIdx = k;
        break;
      }
    }

    var tx = pathX[steerIdx];
    var tz = pathZ[steerIdx];
    var dx = tx - gx;
    var dz = tz - gz;
    var d = Math.sqrt(dx * dx + dz * dz);
    if (d < 0.001) return true;

    var dirX = dx / d;
    var dirZ = dz / d;

    // Check for closed door ahead to smash open!
    var door = findClosedDoorAhead(dirX, dirZ);
    if (door) {
      smashingDoor = door;
      smashTimer = (state === STATE_HUNT || state === STATE_ENRAGED) ? 0.22 : 0.45;
      animAction = 'door_smash';
      animActionElapsed = 0;
      animActionDur = smashTimer + 0.55;
      animActionT = 0;
      jawOpen = Math.max(jawOpen, 0.72);
      targetYaw = Math.atan2(door.z - gz, door.x - gx);
      curSpeed = 0;
      return true;
    }

    var step = speed * dt;
    var moveDist = Math.min(step, d);
    var nx = gx + dirX * moveDist;
    var nz = gz + dirZ * moveDist;

    // Safe guard against stepping into non-walkable wall cell
    if (safeWalkable(Math.floor(nx), Math.floor(nz))) {
      gx = nx;
      gz = nz;
    } else if (safeWalkable(Math.floor(nx), Math.floor(gz))) {
      gx = nx;
    } else if (safeWalkable(Math.floor(gx), Math.floor(nz))) {
      gz = nz;
    }

    // Track actual speed & footsteps
    curSpeed = lerp(curSpeed, speed, Math.min(1, dt * 10));
    targetYaw = Math.atan2(dirZ, dirX);

    stepDistAccum += moveDist;
    var stepInterval = 1.02;
    var heavy = false;
    if (state === STATE_ENRAGED) { stepInterval = 0.78; heavy = true; }
    else if (state === STATE_HUNT) { stepInterval = 0.85; heavy = true; }
    else if (state === STATE_INVESTIGATE || state === STATE_SABOTAGE) { stepInterval = 0.92; }

    if (stepDistAccum >= stepInterval) {
      stepDistAccum -= stepInterval;
      if (cb.onStep) cb.onStep(gx, gz, heavy);
    }

    // Advance pathIdx if lookahead moved us past earlier waypoints
    while (pathIdx < steerIdx && dist2D(gx, gz, pathX[pathIdx], pathZ[pathIdx]) < 0.65) {
      pathIdx++;
    }

    return true;
  }

  function runAntiStuck(dt) {
    var moved = dist2D(gx, gz, stuckAnchorX, stuckAnchorZ);
    if (moved >= 0.08) {
      stuckAnchorX = gx;
      stuckAnchorZ = gz;
      stuckTimer = 0;
      stuckCount = 0;
      return;
    }
    stuckTimer += dt;
    if (stuckTimer >= 1.2) {
      stuckTimer = 0;
      stuckCount++;
      repathTimer = 0;
      if (stuckCount >= 2) {
        var cell = findNearestWalkableCell(gx, gz, 2);
        if (cell >= 0) {
          gx = (cell % W) + 0.5;
          gz = ((cell / W) | 0) + 0.5;
        }
        stuckCount = 0;
        if (state === STATE_STALK) {
          hasPatrolTarget = false;
        } else if (state === STATE_INVESTIGATE) {
          enterState(STATE_STALK);
          hasPatrolTarget = false;
        }
      }
      stuckAnchorX = gx;
      stuckAnchorZ = gz;
    }
  }

  // ---- Public API ----
  var AI = {};

  AI.init = function (lvl, callbacks) {
    level = lvl;
    W = level.W;
    H = level.H;
    gridSize = W * H;

    if (typeof callbacks === 'function') {
      cb = {
        onCatch: callbacks,
        onStep: null,
        onGrowl: null,
        onDoorSmash: null,
        onSightPlayer: null,
        onSabotageBreaker: null,
        onFlashlightAggravate: null,
        onCaption: null
      };
    } else {
      callbacks = callbacks || {};
      cb = {
        onCatch: callbacks.onCatch || null,
        onStep: callbacks.onStep || null,
        onGrowl: callbacks.onGrowl || null,
        onDoorSmash: callbacks.onDoorSmash || null,
        onSightPlayer: callbacks.onSightPlayer || null,
        onSabotageBreaker: callbacks.onSabotageBreaker || null,
        onFlashlightAggravate: callbacks.onFlashlightAggravate || null,
        onCaption: callbacks.onCaption || null
      };
    }

    gScore = new Float32Array(gridSize);
    fScore = new Float32Array(gridSize);
    parentArr = new Int32Array(gridSize);
    closedArr = new Uint8Array(gridSize);
    inOpenArr = new Uint8Array(gridSize);
    seenStamp = new Uint32Array(gridSize);
    searchStamp = 0;

    heapNodes = new Int32Array(gridSize);
    heapF = new Float32Array(gridSize);
    heapPos = new Int32Array(gridSize);
    heapPos.fill(-1);
    heapSize = 0;

    pathX = new Float32Array(gridSize);
    pathZ = new Float32Array(gridSize);
    pathLen = 0;
    pathIdx = 0;

    if (level.garfieldSpawn) {
      gx = level.garfieldSpawn.x;
      gz = level.garfieldSpawn.z;
    } else {
      var fallback = randomWalkablePoint();
      gx = fallback.x;
      gz = fallback.z;
    }
    stuckAnchorX = gx;
    stuckAnchorZ = gz;
    yaw = 0;
    targetYaw = 0;
  };

  AI.start = function () {
    active = true;
    state = STATE_DORMANT;
    dormantTimer = 7.0;
    dormantGrowlsLeft = 2;
    growlTimer = 2.0 + Math.random() * 1.5;

    if (level && level.garfieldSpawn) {
      gx = level.garfieldSpawn.x;
      gz = level.garfieldSpawn.z;
    }
    var cell = findNearestWalkableCell(gx, gz, 2);
    if (cell >= 0 && !safeWalkable(Math.floor(gx), Math.floor(gz))) {
      gx = (cell % W) + 0.5;
      gz = ((cell / W) | 0) + 0.5;
    }

    pathLen = 0;
    pathIdx = 0;
    curSpeed = 0;
    alert = 0;
    threat = 0;
    jawOpen = 0.05;
    eyeFlare = 0.18;
    catchFired = false;

    directorPhase = PHASE_BUILDUP;
    aggression = 0.06;
    baseAggression = 0.06;
    stress = 0;
    peakTimer = 0;
    relaxTimer = 0;
    elapsedAI = 0;
    garfieldHungry = false;
    flashlightBeamTimer = 0;
    flashAggravateHintShown = false;
    flashAggravateCooldown = 0;
    hasRelaxTarget = false;
    stareTimer = 0;

    hasPatrolTarget = false;
    patrolRoomId = null;
    lastPatrolRoomId = null;
    pauseTimer = 0;
    pauseCooldown = 0;
    hasLastKnown = false;
    searchTimer = 0;
    lostSightSince = 0;
    investigatingArrival = false;
    investigateSearchTimer = 0;
    lastNoisePriority = 0;

    smashingDoor = null;
    smashTimer = 0;
    animAction = null;
    animActionElapsed = 0;
    animActionDur = 0;
    animActionT = 0;
    targetBreaker = null;
    sabotageWindup = 0;
    resetSabotageCooldown(0);

    stuckAnchorX = gx;
    stuckAnchorZ = gz;
    stuckTimer = 0;
    stuckCount = 0;
    prevPlayerX = null;
    prevPlayerZ = null;
    playerVelX = 0;
    playerVelZ = 0;
    sightStingCooldown = 0;
    captionCooldown = 0;
    stepDistAccum = 0;
    repathTimer = 0;
  };

  AI.stop = function () {
    active = false;
    curSpeed = 0;
    animAction = null;
    animActionElapsed = 0;
    animActionDur = 0;
    animActionT = 0;
  };

  AI.resetAfterCatch = function (playerX, playerZ) {
    var bestX = level && level.garfieldSpawn ? level.garfieldSpawn.x : gx;
    var bestZ = level && level.garfieldSpawn ? level.garfieldSpawn.z : gz;
    var bestDist = -1;

    // Candidate 1: garfieldSpawn
    if (level && level.garfieldSpawn && safeWalkable(Math.floor(level.garfieldSpawn.x), Math.floor(level.garfieldSpawn.z))) {
      var sd = dist2D(level.garfieldSpawn.x, level.garfieldSpawn.z, playerX, playerZ);
      if (sd > bestDist) {
        bestDist = sd;
        bestX = level.garfieldSpawn.x;
        bestZ = level.garfieldSpawn.z;
      }
    }

    // Candidate 2: room centers
    if (level && level.rooms) {
      for (var i = 0; i < level.rooms.length; i++) {
        var pt = roomCenterWalkable(level.rooms[i]);
        if (!pt) continue;
        var rd = dist2D(pt.x, pt.z, playerX, playerZ);
        if (rd > bestDist) {
          bestDist = rd;
          bestX = pt.x;
          bestZ = pt.z;
        }
      }
    }

    // Candidate 3: full grid scan if still < 14m
    if (bestDist < 14 && level) {
      for (var iz = 1; iz < H - 1; iz++) {
        for (var ix = 1; ix < W - 1; ix++) {
          if (!safeWalkable(ix, iz)) continue;
          var d = dist2D(ix + 0.5, iz + 0.5, playerX, playerZ);
          if (d > bestDist) {
            bestDist = d;
            bestX = ix + 0.5;
            bestZ = iz + 0.5;
          }
        }
      }
    }

    gx = bestX;
    gz = bestZ;
    stuckAnchorX = gx;
    stuckAnchorZ = gz;
    stuckTimer = 0;
    stuckCount = 0;

    pathLen = 0;
    pathIdx = 0;
    curSpeed = 0;
    state = STATE_DORMANT;
    dormantTimer = 6.0;
    dormantGrowlsLeft = 2;
    growlTimer = 2.5 + Math.random() * 1.5;

    alert = 0;
    threat = 0;
    jawOpen = 0.05;
    eyeFlare = 0.2;
    catchFired = false;

    // Post-catch breathing room: enter RELAX peaceful trough
    directorPhase = PHASE_RELAX;
    aggression = Math.max(0.06, baseAggression * 0.7);
    stress = 0;
    peakTimer = 0;
    relaxTimer = garfieldHungry ? 9.0 : 16.0;
    hasRelaxTarget = false;
    stareTimer = 0;
    flashlightBeamTimer = 0;

    hasPatrolTarget = false;
    hasLastKnown = false;
    searchTimer = 0;
    pauseTimer = 0;
    smashingDoor = null;
    smashTimer = 0;
    animAction = null;
    animActionElapsed = 0;
    animActionDur = 0;
    animActionT = 0;
    targetBreaker = null;
    sabotageWindup = 0;
    investigatingArrival = false;
    investigateSearchTimer = 0;
    resetSabotageCooldown(0.35);
    repathTimer = 0;
  };

  AI.onOvenStarted = function (ovenX, ovenZ) {
    if (!active) return;
    garfieldHungry = true;
    // Breaks RELAX immediately; raises aggression noticeably (not instant max) so he ramps hard in the dark!
    directorPhase = PHASE_BUILDUP;
    relaxTimer = 0;
    hasRelaxTarget = false;
    aggression = Math.max(aggression, 0.58);
    alert = Math.max(alert, 0.78);
    investigateX = ovenX;
    investigateZ = ovenZ;
    lastKnownX = ovenX;
    lastKnownZ = ovenZ;
    hasLastKnown = true;
    investigatingArrival = false;
    investigateSearchTimer = 3.2;
    repathTimer = 0;
    if (state === STATE_DORMANT) {
      dormantTimer = 0;
    }
    enterState(STATE_INVESTIGATE);
    emitGrowl(true);
  };

  AI.onOvenDing = function (ovenX, ovenZ) {
    if (!active) return;
    garfieldHungry = true;
    aggression = Math.max(aggression, 0.82);
    alert = 1.0;
    relaxTimer = 0;
    hasRelaxTarget = false;
    investigateX = ovenX;
    investigateZ = ovenZ;
    if (state === STATE_DORMANT) dormantTimer = 0;
    enterPeakPhase(ovenX, ovenZ, aggression >= 0.84);
    emitGrowl(true);
  };

  AI.onLasagnaCollected = function (count, px, pz) {
    // Legacy compatibility hook: gentle noise + mild aggression bump
    AI.onNoise(px, pz, 12, 2, 0.09);
  };

  AI.onNoise = function (x, z, radius, priority, aggBoost) {
    if (!active) return;
    var p = priority || 1;
    var d = dist2D(gx, gz, x, z);
    var hearMult = lerp(0.85, 1.35, clamp(elapsedAI / 390, 0, 1));
    if (state === STATE_ENRAGED) hearMult *= 1.25;
    var effectiveRadius = (radius || 8) * hearMult;

    if (d > effectiveRadius) return;

    var prox = clamp(1 - d / Math.max(0.01, effectiveRadius), 0, 1);
    var boost = (typeof aggBoost === 'number' ? aggBoost : (p >= 2 ? 0.11 : 0.05)) * (0.4 + 0.6 * prox);
    aggression = clamp(aggression + boost, 0, 1);

    if (state === STATE_DORMANT) {
      if (d < 8.0 || p >= 2) {
        investigateX = x;
        investigateZ = z;
        lastKnownX = x;
        lastKnownZ = z;
        hasLastKnown = true;
        enterState(STATE_INVESTIGATE);
        investigatingArrival = false;
        investigateSearchTimer = 2.5;
        alert = Math.max(alert, 0.45);
        repathTimer = 0;
      }
      return;
    }

    if (directorPhase === PHASE_RELAX) {
      // During peaceful troughs, only very loud close noises interrupt
      if (p >= 3 && d < 10) {
        directorPhase = PHASE_BUILDUP;
        relaxTimer = 0;
        hasRelaxTarget = false;
      } else {
        return;
      }
    }

    if (state === STATE_HUNT || state === STATE_ENRAGED) {
      if (lostSightSince > 0.35 && p >= 1) {
        lastKnownX = x;
        lastKnownZ = z;
        hasLastKnown = true;
        searchTimer = Math.max(searchTimer, 3.8);
        repathTimer = 0;
      }
      return;
    }

    if (aggression >= 0.64 && p >= 2) {
      enterPeakPhase(x, z, aggression >= 0.84);
      repathTimer = 0;
      return;
    }

    if (state === STATE_INVESTIGATE && !investigatingArrival && p < lastNoisePriority && d > dist2D(gx, gz, investigateX, investigateZ)) {
      return;
    }

    investigateX = x;
    investigateZ = z;
    lastNoisePriority = p;
    investigatingArrival = false;
    investigateSearchTimer = 2.5;
    alert = Math.max(alert, p >= 2 ? 0.58 : 0.40);
    enterState(STATE_INVESTIGATE);
    repathTimer = 0;
  };

  AI.update = function (dt, playerState) {
    if (!level || !playerState) return;
    if (dt <= 0) return;
    if (dt > 0.1) dt = 0.1;

    // Creepy Odie statue always watches when you look away (even during dormant grace!)
    updateOdie(dt, playerState);

    if (!active) return;

    sightStingCooldown = Math.max(0, sightStingCooldown - dt);
    captionCooldown = Math.max(0, captionCooldown - dt);
    pauseCooldown = Math.max(0, pauseCooldown - dt);
    repathTimer = Math.max(0, repathTimer - dt);
    flashAggravateCooldown = Math.max(0, flashAggravateCooldown - dt);
    growlTimer -= dt;
    elapsedAI += dt;

    // Advance active animation cue ('door_smash' / 'sabotage') smoothly 0 -> 1
    if (animAction) {
      animActionElapsed += dt;
      animActionT = animActionDur > 0 ? clamp(animActionElapsed / animActionDur, 0, 1) : 1;
      if (animActionElapsed >= animActionDur) {
        animAction = null;
        animActionElapsed = 0;
        animActionDur = 0;
        animActionT = 0;
      }
    }

    var px = playerState.x;
    var pz = playerState.z;
    var pyaw = playerState.yaw || 0;
    var isSprinting = !!playerState.isSprinting;
    var isCrouching = !!playerState.isCrouching;
    var flashOn = !!playerState.flashOn;
    var flashRange = playerState.flashRange || 13.5;
    var powerOn = (playerState.powerOn !== false);
    var timeFrac = clamp(
      typeof playerState.timeFrac === 'number' ? playerState.timeFrac : (elapsedAI / 390),
      0, 1
    );
    var progressFrac = clamp(
      typeof playerState.progressFrac === 'number' ? playerState.progressFrac : ((playerState.lasagnaCount || 0) / 6),
      0, 1
    );
    var doorUnlocked = !!playerState.doorUnlocked;

    // Baseline aggression floor climbs smoothly with time, recipe progress & hunger
    baseAggression = clamp(
      0.06 + timeFrac * 0.30 + progressFrac * 0.12 + (garfieldHungry ? 0.28 : 0),
      0.06, 0.78
    );

    // Estimate player velocity for subtle LOS-break prediction
    if (prevPlayerX !== null) {
      var ivx = clamp((px - prevPlayerX) / dt, -6, 6);
      var ivz = clamp((pz - prevPlayerZ) / dt, -6, 6);
      playerVelX = lerp(playerVelX, ivx, Math.min(1, dt * 8));
      playerVelZ = lerp(playerVelZ, ivz, Math.min(1, dt * 8));
    }
    prevPlayerX = px;
    prevPlayerZ = pz;

    var distToPlayer = dist2D(gx, gz, px, pz);

    // ---- DORMANT state ----
    if (state === STATE_DORMANT) {
      dormantTimer -= dt;
      curSpeed = lerp(curSpeed, 0, Math.min(1, dt * 6));
      jawOpen = lerp(jawOpen, 0.08 + Math.sin(dormantTimer * 2.1) * 0.04, Math.min(1, dt * 4));
      eyeFlare = lerp(eyeFlare, 0.22, Math.min(1, dt * 4));
      alert = lerp(alert, 0.0, Math.min(1, dt * 3));
      threat = lerp(threat, distToPlayer < 4.5 ? clamp(1 - distToPlayer / 4.5, 0, 0.45) : 0, Math.min(1, dt * 4));

      if (dormantGrowlsLeft > 0 && growlTimer <= 0) {
        emitGrowl(false);
        dormantGrowlsLeft--;
        growlTimer = 2.6 + Math.random() * 2.0;
      }

      // Wakes immediately if player sprints right nearby (< 8m)
      if (isSprinting && distToPlayer < 8.0) {
        investigateX = px;
        investigateZ = pz;
        lastKnownX = px;
        lastKnownZ = pz;
        hasLastKnown = true;
        investigatingArrival = false;
        investigateSearchTimer = 2.5;
        alert = 0.55;
        enterState(STATE_INVESTIGATE);
        return;
      }

      // Catch check even in dormant if player literally walks into him with LOS
      if (!catchFired && distToPlayer < 0.72 && safeHasLOS(gx, gz, px, pz, isCrouching)) {
        catchFired = true;
        jawOpen = 1.0;
        eyeFlare = 1.0;
        if (cb.onCatch) cb.onCatch();
        return;
      }

      if (dormantTimer <= 0) {
        enterState(STATE_STALK);
        hasPatrolTarget = false;
      }
      return;
    }

    // ---- Door smashing windup ----
    if (smashingDoor) {
      turnToward(targetYaw, 10.0, dt);
      smashTimer -= dt;
      jawOpen = lerp(jawOpen, 0.95, Math.min(1, dt * 14));
      eyeFlare = lerp(eyeFlare, 1.0, Math.min(1, dt * 10));
      if (smashTimer <= 0) {
        var sd = smashingDoor;
        smashingDoor = null;
        sd.open = true;
        sd.targetFrac = 1;
        sd.smashed = true;
        if (cb.onDoorSmash) cb.onDoorSmash(sd);
        if (distToPlayer < 15.0) {
          emitCaption('A DOOR SPLINTERS OPEN.');
        }
        repathTimer = 0;
      }
      return;
    }

    // ---- Sabotage windup at breaker ----
    if (sabotageWindup > 0) {
      sabotageWindup -= dt;
      jawOpen = lerp(jawOpen, 0.9, Math.min(1, dt * 12));
      eyeFlare = lerp(eyeFlare, 1.0, Math.min(1, dt * 10));
      if (sabotageWindup <= 0 && targetBreaker) {
        var br = targetBreaker;
        targetBreaker = null;
        resetSabotageCooldown(clamp(elapsedAI / 390, 0, 1));
        if (cb.onSabotageBreaker) cb.onSabotageBreaker(br);
        emitCaption('SOMETHING RIPPED THE BREAKER.');
        aggression = Math.max(aggression, 0.45);
        alert = Math.max(alert, 0.72);
        // After plunging house into dark, stalk toward player's general region (gradual ramp!)
        var ang = Math.random() * TWO_PI;
        investigateX = clamp(px + Math.cos(ang) * 3.0, 1.5, W - 1.5);
        investigateZ = clamp(pz + Math.sin(ang) * 3.0, 1.5, H - 1.5);
        investigatingArrival = false;
        investigateSearchTimer = 3.0;
        enterState(STATE_INVESTIGATE);
        emitGrowl(false);
        repathTimer = 0;
      }
      return;
    }

    // ---- Vision, Flashlight Aggravation & Stress Orchestrator ----
    var visionRange = flashOn ? 13.5 : (powerOn ? 11.0 : 6.0);
    var stealthCrouch = isCrouching && !isSprinting && !flashOn;
    if (stealthCrouch) {
      visionRange *= 0.60; // 40% reduction when crouching quietly in the dark
    }

    var canLOS = (distToPlayer <= Math.max(visionRange, flashOn ? flashRange + 2.0 : 0, 11.5)) &&
                 safeHasLOS(gx, gz, px, pz, isCrouching);

    var seesPlayer = false;
    if (canLOS && (distToPlayer <= visionRange || distToPlayer < 1.35)) {
      seesPlayer = true;
    }

    // Check if player's flashlight is shining directly AT Garfield (crucial mechanic!)
    var playerFwdX = Math.cos(pyaw);
    var playerFwdZ = Math.sin(pyaw);
    var toGx = gx - px;
    var toGz = gz - pz;
    var invDist = distToPlayer > 0.001 ? 1 / distToPlayer : 0;
    var playerLookDot = (playerFwdX * toGx + playerFwdZ * toGz) * invDist;
    var shiningAtGarfield = flashOn && canLOS && distToPlayer <= flashRange && playerLookDot > 0.78;

    // Gradual dynamic aggression update:
    if (shiningAtGarfield) {
      flashlightBeamTimer += dt;
      var beamProx = clamp(1 - distToPlayer / Math.max(0.1, flashRange), 0, 1);
      var beamRate = 0.20 + 0.18 * beamProx;
      aggression = clamp(aggression + beamRate * dt, 0, 1);
      eyeFlare = lerp(eyeFlare, 1.0, Math.min(1, dt * 10));
      targetYaw = Math.atan2(pz - gz, px - gx);

      if (flashAggravateCooldown <= 0) {
        flashAggravateCooldown = 2.6;
        if (cb.onFlashlightAggravate) cb.onFlashlightAggravate(gx, gz);
        if (!flashAggravateHintShown) {
          flashAggravateHintShown = true;
          emitCaption("Don't shine the light in his eyes.");
        }
      }
      // Sustained blinding flashlight can shatter even RELAX if close!
      if (directorPhase === PHASE_RELAX && distToPlayer < 7.0 && flashlightBeamTimer > 1.1) {
        directorPhase = PHASE_BUILDUP;
        relaxTimer = 0;
        hasRelaxTarget = false;
      }
    } else {
      flashlightBeamTimer = Math.max(0, flashlightBeamTimer - dt * 1.5);
    }

    // Lights OFF climbs aggression gradually (never instant max!); Lights ON slowly cools toward baseAggression
    if (!powerOn) {
      var darkRate = 0.045 + 0.035 * timeFrac;
      aggression = clamp(aggression + darkRate * dt, 0, 1);
    } else if (!shiningAtGarfield && directorPhase !== PHASE_PEAK) {
      if (aggression > baseAggression) {
        aggression = Math.max(baseAggression, aggression - 0.028 * dt);
      } else {
        aggression = Math.min(baseAggression, aggression + 0.015 * dt);
      }
    }

    // Sighting sting when player locks eyes with Garfield at close-mid range
    if (canLOS && distToPlayer < 11.0 && playerLookDot > 0.55 && (aggression > 0.30 || distToPlayer < 6.5)) {
      var intensity = clamp(1.0 - distToPlayer / 11.0, 0.25, 1.0);
      emitSight(intensity);
    }

    // Hearing sprinting directly via playerState
    var hearMult = lerp(0.85, 1.35, timeFrac) * (!powerOn ? 1.2 : 1.0);
    if (isSprinting && distToPlayer <= 11.0 * hearMult) {
      aggression = clamp(aggression + 0.09 * dt, 0, 1);
      if (directorPhase !== PHASE_RELAX && (state === STATE_STALK || state === STATE_SABOTAGE)) {
        investigateX = px;
        investigateZ = pz;
        investigatingArrival = false;
        investigateSearchTimer = 2.5;
        alert = Math.max(alert, 0.52);
        enterState(STATE_INVESTIGATE);
        repathTimer = 0;
      } else if ((state === STATE_HUNT || state === STATE_ENRAGED) && lostSightSince > 0.3) {
        lastKnownX = px;
        lastKnownZ = pz;
        hasLastKnown = true;
        searchTimer = Math.max(searchTimer, 4.0);
      }
    }

    // ---- Sabotage timer (disabled first 75s so early game stays gentle!) ----
    if (powerOn && elapsedAI >= 75 && directorPhase === PHASE_BUILDUP &&
        level.breakers && level.breakers.length > 0 && state !== STATE_HUNT && state !== STATE_ENRAGED) {
      sabotageTimer -= dt;
      if (sabotageTimer <= 0 && state === STATE_STALK && !seesPlayer) {
        var brPick = chooseBreakerTarget();
        if (brPick) {
          targetBreaker = brPick;
          enterState(STATE_SABOTAGE);
          repathTimer = 0;
        } else {
          resetSabotageCooldown(timeFrac);
        }
      }
    }

    // ---- Stress Orchestrator Phase Transitions ----
    if (directorPhase === PHASE_RELAX) {
      relaxTimer -= dt;
      stress = Math.max(0, stress - 0.14 * dt);
      aggression = Math.max(baseAggression * 0.72, aggression - 0.085 * dt);

      // Break RELAX early only if player walks straight into him or blinds him close up
      if (seesPlayer && distToPlayer < 2.4) {
        enterPeakPhase(px, pz, checkShouldBeEnraged(playerState));
      } else if (relaxTimer <= 0) {
        directorPhase = PHASE_BUILDUP;
        hasRelaxTarget = false;
        hasPatrolTarget = false;
      }
    } else if (directorPhase === PHASE_PEAK) {
      peakTimer += dt;
      var peakStressRate = (seesPlayer || distToPlayer < 8.0) ? 0.15 : 0.085;
      stress = clamp(stress + peakStressRate * dt, 0, 1);

      var maxPeakDur = lerp(16.0, 24.0, timeFrac) + (garfieldHungry ? 4.0 : 0);
      if ((stress >= 0.92 && !seesPlayer && lostSightSince > 1.2) || peakTimer >= maxPeakDur) {
        enterRelaxPhase(px, pz, timeFrac);
      }
    } else {
      // BUILDUP phase
      stress = Math.max(0, stress - 0.04 * dt);
      if (seesPlayer) {
        if (distToPlayer < 1.65 || aggression >= 0.62) {
          enterPeakPhase(px, pz, checkShouldBeEnraged(playerState));
        } else {
          // Mostly passive eerie stalking when lights are on & aggression is low: slow down & stare!
          stareTimer += dt;
          aggression = clamp(aggression + (powerOn ? 0.055 : 0.095) * dt, 0, 1);
          if (stareTimer > 2.2 && distToPlayer < 9.5) {
            emitGrowl(false);
            stareTimer = 0;
          }
        }
      } else {
        stareTimer = Math.max(0, stareTimer - dt);
        if (shiningAtGarfield && aggression >= 0.56) {
          enterPeakPhase(px, pz, checkShouldBeEnraged(playerState));
        }
      }
    }

    // ---- Track LOS & Pursuit Memory ----
    if (seesPlayer) {
      lastKnownX = clamp(px + playerVelX * 0.32, 0.5, W - 0.5);
      lastKnownZ = clamp(pz + playerVelZ * 0.32, 0.5, H - 0.5);
      if (!safeWalkable(Math.floor(lastKnownX), Math.floor(lastKnownZ))) {
        lastKnownX = px;
        lastKnownZ = pz;
      }
      hasLastKnown = true;
      lostSightSince = 0;
      if (directorPhase === PHASE_PEAK) {
        searchTimer = checkShouldBeEnraged(playerState) ? 5.0 : 4.5;
        alert = lerp(alert, 1.0, Math.min(1, dt * 6));
        enterState(checkShouldBeEnraged(playerState) ? STATE_ENRAGED : STATE_HUNT);
      } else {
        alert = lerp(alert, clamp(aggression + 0.15, 0.25, 0.8), Math.min(1, dt * 3));
      }
    } else {
      lostSightSince += dt;
      if (state === STATE_HUNT || state === STATE_ENRAGED) {
        if (searchTimer > 0) searchTimer -= dt;
        if (state === STATE_HUNT && checkShouldBeEnraged(playerState)) {
          enterState(STATE_ENRAGED);
        }
      } else {
        var targetAlert = (state === STATE_INVESTIGATE || state === STATE_SABOTAGE) ? 0.5 : clamp(aggression, 0.12, 0.65);
        alert = lerp(alert, targetAlert, Math.min(1, dt * 0.45));
      }
    }

    // ---- State Behavior Execution ----
    var speed = getSpeedForState(state, timeFrac, !powerOn);
    var turnRate = (state === STATE_HUNT || state === STATE_ENRAGED) ? 10.0 : 5.5;

    if (state === STATE_STALK) {
      if (directorPhase === PHASE_RELAX) {
        if (!hasRelaxTarget || dist2D(gx, gz, relaxTargetX, relaxTargetZ) < 1.2) {
          pickPatrolTarget(playerState);
          relaxTargetX = patrolTargetX;
          relaxTargetZ = patrolTargetZ;
          hasRelaxTarget = true;
          repathTimer = 0;
        }
        if (repathTimer <= 0) {
          repathTimer = 0.55;
          computePath(relaxTargetX, relaxTargetZ);
        }
        moveAlongPath(speed, dt);
        runAntiStuck(dt);
      } else if (seesPlayer && powerOn && aggression < 0.56 && distToPlayer < 9.5) {
        // Eerie passive stalk stare instead of immediate attack while lights are on & aggression is low
        curSpeed = lerp(curSpeed, 0, Math.min(1, dt * 7));
        targetYaw = Math.atan2(pz - gz, px - gx);
        turnToward(targetYaw, 4.5, dt);
      } else if (pauseTimer > 0) {
        pauseTimer -= dt;
        curSpeed = lerp(curSpeed, 0, Math.min(1, dt * 8));
        lookSweepPhase += dt * 2.2;
        turnToward(targetYaw + Math.sin(lookSweepPhase) * 0.55, 3.8, dt);
      } else {
        if (!hasPatrolTarget || dist2D(gx, gz, patrolTargetX, patrolTargetZ) < 0.85) {
          if (hasPatrolTarget && pauseCooldown <= 0) {
            pauseTimer = 1.2 + Math.random() * 1.0;
            pauseCooldown = 8.0;
            lookSweepPhase = Math.random() * TWO_PI;
            hasPatrolTarget = false;
            return;
          }
          pickPatrolTarget(playerState);
          repathTimer = 0;
        }
        if (repathTimer <= 0) {
          repathTimer = 0.45;
          computePath(patrolTargetX, patrolTargetZ);
        }
        var moving = moveAlongPath(speed, dt);
        if (!moving) {
          hasPatrolTarget = false;
        } else {
          // Occasional pause when passing through a doorway
          var curDoor = safeGetDoorAt(Math.floor(gx), Math.floor(gz));
          if (curDoor && pauseCooldown <= 0 && Math.random() < 0.015) {
            pauseTimer = 1.2 + Math.random() * 1.0;
            pauseCooldown = 9.0;
            lookSweepPhase = 0;
          }
          runAntiStuck(dt);
        }
      }
    } else if (state === STATE_INVESTIGATE) {
      if (!investigatingArrival) {
        if (repathTimer <= 0) {
          repathTimer = 0.3;
          computePath(investigateX, investigateZ);
        }
        var invDist = dist2D(gx, gz, investigateX, investigateZ);
        var invMoving = moveAlongPath(speed, dt);
        if (invDist < 0.9 || !invMoving) {
          investigatingArrival = true;
          investigateSearchTimer = 2.5;
          lookSweepPhase = 0;
        } else {
          runAntiStuck(dt);
        }
      } else {
        curSpeed = lerp(curSpeed, 0, Math.min(1, dt * 8));
        investigateSearchTimer -= dt;
        lookSweepPhase += dt * 2.8;
        turnToward(targetYaw + Math.sin(lookSweepPhase) * 0.85, 4.0, dt);
        if (investigateSearchTimer <= 0) {
          enterState(checkShouldBeEnraged(playerState) ? STATE_ENRAGED : STATE_STALK);
          hasPatrolTarget = false;
          investigatingArrival = false;
        }
      }
    } else if (state === STATE_SABOTAGE) {
      if (!powerOn || !targetBreaker) {
        targetBreaker = null;
        resetSabotageCooldown(timeFrac);
        enterState(STATE_STALK);
        hasPatrolTarget = false;
      } else {
        var btx = targetBreaker.x + (targetBreaker.normalX || 0) * 0.8;
        var btz = targetBreaker.z + (targetBreaker.normalZ || 0) * 0.8;
        var bDist = dist2D(gx, gz, btx, btz);
        if (bDist < 1.1) {
          sabotageWindup = 0.35;
          animAction = 'sabotage';
          animActionElapsed = 0;
          animActionDur = 0.75;
          animActionT = 0;
          jawOpen = Math.max(jawOpen, 0.55);
          targetYaw = Math.atan2(targetBreaker.z - gz, targetBreaker.x - gx);
          curSpeed = 0;
        } else {
          if (repathTimer <= 0) {
            repathTimer = 0.35;
            computePath(btx, btz);
          }
          if (!moveAlongPath(speed, dt)) {
            targetBreaker = null;
            resetSabotageCooldown(timeFrac);
            enterState(STATE_STALK);
            hasPatrolTarget = false;
          } else {
            runAntiStuck(dt);
          }
        }
      }
    } else if (state === STATE_HUNT || state === STATE_ENRAGED) {
      if (seesPlayer) {
        if (repathTimer <= 0) {
          repathTimer = 0.16;
          computePath(px, pz);
        }
        // Direct glide when close with clear LOS
        if (distToPlayer < 4.5 && hasWalkableLine(gx, gz, px, pz)) {
          pathX[0] = px;
          pathZ[0] = pz;
          pathLen = 1;
          pathIdx = 0;
        }
        moveAlongPath(speed, dt);
        runAntiStuck(dt);
      } else if (hasLastKnown && searchTimer > 0) {
        var lkDist = dist2D(gx, gz, lastKnownX, lastKnownZ);
        if (lkDist > 0.85) {
          if (repathTimer <= 0) {
            repathTimer = 0.22;
            computePath(lastKnownX, lastKnownZ);
          }
          var chasingLK = moveAlongPath(speed, dt);
          if (!chasingLK) {
            hasLastKnown = false;
          } else {
            runAntiStuck(dt);
          }
        } else {
          // Arrived at last known spot: scan left-right aggressively
          curSpeed = lerp(curSpeed, 0, Math.min(1, dt * 8));
          lookSweepPhase += dt * 3.4;
          turnToward(targetYaw + Math.sin(lookSweepPhase) * 0.95, 5.2, dt);
        }
      } else {
        // Player successfully broke LOS and evaded!
        if (doorUnlocked) {
          // Climax: keep prowling aggressively between player's wing and central hall/exit
          enragedRoamTimer -= dt;
          if (!hasPatrolTarget || enragedRoamTimer <= 0 || dist2D(gx, gz, patrolTargetX, patrolTargetZ) < 1.1) {
            pickPatrolTarget(playerState);
            enragedRoamTimer = 7.0;
            repathTimer = 0;
          }
          if (repathTimer <= 0) {
            repathTimer = 0.3;
            computePath(patrolTargetX, patrolTargetZ);
          }
          moveAlongPath(speed * 0.85, dt);
          runAntiStuck(dt);
        } else {
          hasLastKnown = false;
          alert = Math.max(0.28, alert * 0.6);
          enterRelaxPhase(px, pz, timeFrac);
          hasPatrolTarget = false;
        }
      }
    }

    // Smooth yaw turn
    turnToward(targetYaw, turnRate, dt);

    // ---- Growls ----
    if (growlTimer <= 0) {
      if (state === STATE_ENRAGED) {
        emitGrowl(true);
        growlTimer = 2.4 + Math.random() * 1.9;
      } else if (state === STATE_HUNT) {
        emitGrowl(false);
        growlTimer = 3.8 + Math.random() * 2.4;
      } else if (state === STATE_INVESTIGATE || state === STATE_SABOTAGE) {
        emitGrowl(false);
        growlTimer = 6.0 + Math.random() * 5.0;
      } else {
        emitGrowl(false);
        growlTimer = 9.0 + Math.random() * 7.0;
      }
    }

    // ---- Threat, Jaw & Eye Flare ----
    var baseThreat = clamp(1.0 - distToPlayer / 14.0, 0, 1);
    if (state === STATE_ENRAGED) baseThreat = Math.min(1, baseThreat + 0.32);
    else if (state === STATE_HUNT) baseThreat = Math.min(1, baseThreat + 0.22);
    if (seesPlayer) baseThreat = Math.min(1, baseThreat + 0.18);
    threat = lerp(threat, baseThreat, Math.min(1, dt * 6));

    var desiredJaw = 0.12;
    var desiredEye = 0.45;
    if (state === STATE_ENRAGED) {
      desiredJaw = 0.90;
      desiredEye = 1.0;
    } else if (state === STATE_HUNT) {
      desiredJaw = (distToPlayer < 6.5 || seesPlayer) ? 0.78 : 0.60;
      desiredEye = 1.0;
    } else if (state === STATE_INVESTIGATE || state === STATE_SABOTAGE) {
      desiredJaw = 0.28;
      desiredEye = 0.72;
    }
    jawOpen = lerp(jawOpen, desiredJaw, Math.min(1, dt * 8));
    eyeFlare = lerp(eyeFlare, desiredEye, Math.min(1, dt * 6));

    // ---- Catch Condition ----
    if (!catchFired && distToPlayer < 0.72 && safeHasLOS(gx, gz, px, pz, isCrouching)) {
      catchFired = true;
      animAction = null;
      animActionElapsed = 0;
      animActionDur = 0;
      animActionT = 0;
      jawOpen = 1.0;
      eyeFlare = 1.0;
      if (cb.onCatch) cb.onCatch();
    }
  };

  AI.getRenderState = function () {
    renderOut.x = gx;
    renderOut.y = 0;
    renderOut.z = gz;
    renderOut.yaw = yaw;
    renderOut.speed = curSpeed;
    renderOut.state = state;
    renderOut.alert = alert;
    renderOut.threat = threat;
    renderOut.aggression = aggression;
    renderOut.directorPhase = directorPhase;
    renderOut.jawOpen = jawOpen;
    renderOut.eyeFlare = eyeFlare;
    renderOut.action = animAction;
    renderOut.actionT = animActionT;
    return renderOut;
  };

  AI.getDebugState = function () {
    return {
      state: state,
      directorPhase: directorPhase,
      aggression: aggression,
      baseAggression: baseAggression,
      stress: stress,
      garfieldHungry: garfieldHungry,
      relaxTimer: relaxTimer,
      peakTimer: peakTimer,
      flashlightBeamTimer: flashlightBeamTimer
    };
  };

  AI.getState = function () {
    return state;
  };

  AI.getThreat = function () {
    return threat;
  };

  AI.getPos = function () {
    posOut.x = gx;
    posOut.z = gz;
    return posOut;
  };

  return AI;
})();
