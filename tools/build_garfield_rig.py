#!/usr/bin/env python3
"""
GARGENTIC - Offline 3D Garfield Model Extractor, Auto-Rigger, Weight Verifier & JS Baker.

Reads `assets/garfield.zip` (nested `source/Garfield.zip`), extracts:
  - Garfield/garfield.obj (torso + closed head + closed eyes)
  - Garfield/heads/openmouth.obj (screaming open-mouth head + eyes + teeth)
  - Garfield/78451624.png (torso texture)
  - Garfield/341d14b3.png (head texture)
  - Garfield/4b6048ec.png (eye + teeth texture)

Performs:
  1. Exact IRLS Horn quaternion rigid+scale alignment of `openmouth.obj` onto `garfield.obj` head.
  2. Coordinate normalization to GARGENTIC right-handed Y-up character space:
       +X = FORWARD (nose/toes), +Y = UP (feet at Y=0, height ~1.72m), +Z = RIGHT.
     Pure rigid rotation around Y (det=+1) preserves CCW winding and vertex normals.
  3. Exact duplicate-triangle removal and value-based vertex welding preserving UV & normal seams.
  4. 19-bone hierarchical anatomical skeleton with inverse bind matrices.
  5. Topology-aware anatomical partitioning + masked smooth 4-bone LBS skinning weights
     with 2-pass masked Laplacian smoothing and strict sum == 1.0 guarantee.
  6. Geometric + anatomical per-vertex AO (0.62..1.0).
  7. Comprehensive diagnostic verification (bbox, alignment, winding, weight sanity, per-bone counts).
  8. Compact base64 typed-array + base64 PNG baking into `js/garfield_rig.js` alongside the
     complete runtime `window.GARG.GarfieldRig` skeletal animation & skinning controller.
"""

import base64
import io
import json
import math
import os
import struct
import sys
import zipfile
from collections import defaultdict, deque

WORKSPACE = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
ZIP_PATH = os.path.join(WORKSPACE, 'assets', 'garfield.zip')
OUT_JS_PATH = os.path.join(WORKSPACE, 'js', 'garfield_rig.js')

TARGET_HEIGHT = 1.72  # meters (looms in 3.2m rooms, clears 2.35m doors cleanly)
RAW_SPINE_Z0 = 23.0   # raw Z axis passing cleanly through ankles, pelvis, spine & neck

# 19-bone anatomical hierarchy in normalized target character space (+X fwd, +Y up, +Z right)
BONES = [
    # idx, name,         parent, (x,      y,      z)
    (0,  'root',         -1, ( 0.000, 0.000,  0.000)),
    (1,  'pelvis',        0, (-0.010, 0.560,  0.000)),
    (2,  'spine',         1, (-0.010, 0.740,  0.000)),
    (3,  'chest',         2, (-0.015, 0.920,  0.000)),
    (4,  'neck',          3, (-0.015, 1.045,  0.000)),
    (5,  'head',          4, ( 0.005, 1.135,  0.000)),
    (6,  'shoulderL',     3, (-0.015, 0.975, -0.210)),
    (7,  'upperArmL',     6, (-0.025, 0.978, -0.310)),
    (8,  'forearmL',      7, (-0.018, 0.972, -0.530)),
    (9,  'shoulderR',     3, ( 0.000, 0.975,  0.210)),
    (10, 'upperArmR',     9, ( 0.005, 0.978,  0.310)),
    (11, 'forearmR',     10, ( 0.025, 0.972,  0.530)),
    (12, 'thighL',        1, (-0.010, 0.545, -0.155)),
    (13, 'shinL',        12, ( 0.005, 0.360, -0.175)),
    (14, 'thighR',        1, ( 0.000, 0.545,  0.155)),
    (15, 'shinR',        14, ( 0.015, 0.360,  0.175)),
    (16, 'tail0',         1, (-0.235, 0.650,  0.008)),
    (17, 'tail1',        16, (-0.455, 0.505,  0.020)),
    (18, 'tail2',        17, (-0.680, 0.390,  0.032)),
]
BONE_IDX = {b[1]: b[0] for b in BONES}


def clamp(v, lo, hi):
    return lo if v < lo else (hi if v > hi else v)


def smoothstep(edge0, edge1, x):
    if edge1 == edge0:
        return 0.0 if x < edge0 else 1.0
    t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def vec_norm(v):
    l = math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
    if l < 1e-10:
        return (0.0, 1.0, 0.0)
    return (v[0] / l, v[1] / l, v[2] / l)


def parse_obj(text):
    v, vt, vn = [], [], []
    faces = defaultdict(list)
    cur_mat = 'default'
    cur_g = 'default'
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith('#'):
            continue
        parts = line.split()
        tag = parts[0]
        if tag == 'v':
            v.append((float(parts[1]), float(parts[2]), float(parts[3])))
        elif tag == 'vt':
            vt.append((float(parts[1]), float(parts[2])))
        elif tag == 'vn':
            vn.append((float(parts[1]), float(parts[2]), float(parts[3])))
        elif tag == 'usemtl':
            cur_mat = parts[1]
        elif tag in ('g', 'o'):
            cur_g = ' '.join(parts[1:]) if len(parts) > 1 else 'default'
        elif tag == 'f':
            poly = []
            for p in parts[1:]:
                toks = p.split('/')
                vi = int(toks[0]) - 1
                vti = int(toks[1]) - 1 if len(toks) > 1 and toks[1] else -1
                vni = int(toks[2]) - 1 if len(toks) > 2 and toks[2] else -1
                poly.append((vi, vti, vni))
            for i in range(1, len(poly) - 1):
                faces[(cur_g, cur_mat)].append((poly[0], poly[i], poly[i + 1]))
    return v, vt, vn, faces


def horn_fit(src, dst):
    """Pure-Python Horn quaternion rigid+uniform-scale fit: dst ~= scale * R * src + t."""
    n = len(src)
    cs = [sum(p[i] for p in src) / n for i in range(3)]
    cd = [sum(p[i] for p in dst) / n for i in range(3)]
    A = [[p[i] - cs[i] for i in range(3)] for p in src]
    B = [[p[i] - cd[i] for i in range(3)] for p in dst]
    M = [[sum(A[k][i] * B[k][j] for k in range(n)) for j in range(3)] for i in range(3)]
    Sxx, Sxy, Sxz = M[0]
    Syx, Syy, Syz = M[1]
    Szx, Szy, Szz = M[2]
    N = [
        [Sxx + Syy + Szz, Syz - Szy, Szx - Sxz, Sxy - Syx],
        [Syz - Szy, Sxx - Syy - Szz, Sxy + Syx, Szx + Sxz],
        [Szx - Sxz, Sxy + Syx, -Sxx + Syy - Szz, Syz + Szy],
        [Sxy - Syx, Szx + Sxz, Syz + Szy, -Sxx - Syy + Szz],
    ]
    V = [[1.0 if i == j else 0.0 for j in range(4)] for i in range(4)]
    A4 = [row[:] for row in N]
    for _ in range(64):
        p, q, mv = 0, 1, abs(A4[0][1])
        for i in range(4):
            for j in range(i + 1, 4):
                if abs(A4[i][j]) > mv:
                    mv = abs(A4[i][j])
                    p, q = i, j
        if mv < 1e-13:
            break
        tau = (A4[q][q] - A4[p][p]) / (2.0 * A4[p][q])
        t = (1.0 if tau >= 0 else -1.0) / (abs(tau) + math.sqrt(1.0 + tau * tau))
        c = 1.0 / math.sqrt(1.0 + t * t)
        s = t * c
        for i in range(4):
            if i != p and i != q:
                aip, aiq = A4[i][p], A4[i][q]
                A4[i][p] = A4[p][i] = c * aip - s * aiq
                A4[i][q] = A4[q][i] = s * aip + c * aiq
        app, aqq, apq = A4[p][p], A4[q][q], A4[p][q]
        A4[p][p] = c * c * app - 2.0 * s * c * apq + s * s * aqq
        A4[q][q] = s * s * app + 2.0 * s * c * apq + c * c * aqq
        A4[p][q] = A4[q][p] = 0.0
        for i in range(4):
            vip, viq = V[i][p], V[i][q]
            V[i][p] = c * vip - s * viq
            V[i][q] = s * vip + c * viq
    best = max(range(4), key=lambda i: A4[i][i])
    w, x, y, z = V[0][best], V[1][best], V[2][best], V[3][best]
    R = [
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ]
    num = sum(
        sum(B[k][i] * sum(R[i][j] * A[k][j] for j in range(3)) for i in range(3))
        for k in range(n)
    )
    den = sum(sum(A[k][i] * A[k][i] for i in range(3)) for k in range(n))
    scale = num / den
    tvec = [cd[i] - scale * sum(R[i][j] * cs[j] for j in range(3)) for i in range(3)]
    return R, scale, tvec


def compute_openmouth_alignment(v1, vt1, f1_head, v2, vt2, f2_head):
    """Compute exact IRLS Horn alignment mapping openmouth.obj raw coords -> garfield.obj raw coords."""
    def build_uv_side_map(v, vt, flist):
        mp = defaultdict(list)
        for tri in flist:
            for vi, vti, _ in tri:
                if vti >= 0:
                    p = v[vi]
                    side = 0 if abs(p[0]) < 1.5 else (1 if p[0] > 0 else -1)
                    key = (round(vt[vti][0], 3), round(vt[vti][1], 3), side)
                    mp[key].append(p)
        out = {}
        for k, pts in mp.items():
            p0 = pts[0]
            if all(math.dist(p0, p) < 0.25 for p in pts):
                out[k] = p0
        return out

    h1 = build_uv_side_map(v1, vt1, f1_head)
    h2 = build_uv_side_map(v2, vt2, f2_head)
    common = sorted(set(h1) & set(h2))
    cur_keys = [k for k in common if h2[k][1] > 18.0 or h2[k][2] < 2.0]

    R, scale, tvec = None, 1.0, [0.0, 0.0, 0.0]
    for _ in range(4):
        R, scale, tvec = horn_fit([h2[k] for k in cur_keys], [h1[k] for k in cur_keys])
        inliers = []
        for k in common:
            p = h2[k]
            q = (
                scale * (R[0][0] * p[0] + R[0][1] * p[1] + R[0][2] * p[2]) + tvec[0],
                scale * (R[1][0] * p[0] + R[1][1] * p[1] + R[1][2] * p[2]) + tvec[1],
                scale * (R[2][0] * p[0] + R[2][1] * p[1] + R[2][2] * p[2]) + tvec[2],
            )
            if math.dist(q, h1[k]) < 2.5:
                inliers.append(k)
        if len(inliers) >= 20:
            cur_keys = inliers
    return R, scale, tvec, len(cur_keys)


def transform_raw_to_target(p, scale_norm, min_y):
    """
    Raw OBJ: +Z forward, +Y up, -X right (right-handed).
    Target : +X forward, +Y up, +Z right (right-handed, det=+1 pure Y-rotation).
    """
    return (
        (p[2] - RAW_SPINE_Z0) * scale_norm,
        (p[1] - min_y) * scale_norm,
        (-p[0]) * scale_norm,
    )


def transform_norm_raw_to_target(n):
    return vec_norm((n[2], n[1], -n[0]))


def rot3_vec(R, v):
    return (
        R[0][0] * v[0] + R[0][1] * v[1] + R[0][2] * v[2],
        R[1][0] * v[0] + R[1][1] * v[1] + R[1][2] * v[2],
        R[2][0] * v[0] + R[2][1] * v[1] + R[2][2] * v[2],
    )


def connected_components(vset, adj):
    seen = set()
    comps = []
    for vi in vset:
        if vi in seen:
            continue
        q = deque([vi])
        seen.add(vi)
        comp = set()
        while q:
            u = q.popleft()
            comp.add(u)
            for nb in adj[u]:
                if nb in vset and nb not in seen:
                    seen.add(nb)
                    q.append(nb)
        comps.append(comp)
    comps.sort(key=len, reverse=True)
    return comps


def compute_torso_weights(pos_map, faces_list):
    """
    Topology-aware anatomical partitioning + masked smooth 4-bone skinning for torso.
    Returns dict: raw_vi -> list of (bone_idx, weight) (len <= 4, sum == 1.0).
    """
    adj = defaultdict(set)
    tverts = set()
    for tri in faces_list:
        a, b, c = tri[0][0], tri[1][0], tri[2][0]
        tverts.update((a, b, c))
        adj[a].update((b, c))
        adj[b].update((a, c))
        adj[c].update((a, b))

    # 1. Exact topological partitioning of limbs so zero cross-bleeding is possible!
    leg_cands = {vi for vi in tverts if pos_map[vi][1] < 0.52 and pos_map[vi][0] > -0.26}
    leg_comps = connected_components(leg_cands, adj)
    leg_l_set, leg_r_set = set(), set()
    for c in leg_comps[:2]:
        avg_z = sum(pos_map[i][2] for i in c) / len(c)
        if avg_z < 0:
            leg_l_set = c
        else:
            leg_r_set = c

    arm_cands = {vi for vi in tverts if abs(pos_map[vi][2]) > 0.28 and pos_map[vi][1] > 0.78}
    arm_comps = connected_components(arm_cands, adj)
    arm_l_set, arm_r_set = set(), set()
    for c in arm_comps[:2]:
        avg_z = sum(pos_map[i][2] for i in c) / len(c)
        if avg_z < 0:
            arm_l_set = c
        else:
            arm_r_set = c

    tail_cands = {vi for vi in tverts if pos_map[vi][0] < -0.245 and pos_map[vi][1] < 0.72}
    tail_comps = connected_components(tail_cands, adj)
    tail_set = tail_comps[0] if tail_comps else set()

    # Map each vertex to its anatomical partition & strict allowed-bone mask
    region = {}
    allowed = {}
    rigid_lock = set()  # hands & feet stay crisp and undistorted

    ALLOWED_LEG_L = {BONE_IDX['pelvis'], BONE_IDX['thighL'], BONE_IDX['shinL']}
    ALLOWED_LEG_R = {BONE_IDX['pelvis'], BONE_IDX['thighR'], BONE_IDX['shinR']}
    ALLOWED_ARM_L = {BONE_IDX['chest'], BONE_IDX['shoulderL'], BONE_IDX['upperArmL'], BONE_IDX['forearmL']}
    ALLOWED_ARM_R = {BONE_IDX['chest'], BONE_IDX['shoulderR'], BONE_IDX['upperArmR'], BONE_IDX['forearmR']}
    ALLOWED_TAIL = {BONE_IDX['pelvis'], BONE_IDX['tail0'], BONE_IDX['tail1'], BONE_IDX['tail2']}
    ALLOWED_CORE_BASE = {BONE_IDX['pelvis'], BONE_IDX['spine'], BONE_IDX['chest'], BONE_IDX['neck'], BONE_IDX['head']}

    for vi in tverts:
        x, y, z = pos_map[vi]
        if vi in leg_l_set:
            region[vi] = 'LEG_L'
            allowed[vi] = ALLOWED_LEG_L
            if y <= 0.29:
                rigid_lock.add(vi)
        elif vi in leg_r_set:
            region[vi] = 'LEG_R'
            allowed[vi] = ALLOWED_LEG_R
            if y <= 0.29:
                rigid_lock.add(vi)
        elif vi in arm_l_set:
            region[vi] = 'ARM_L'
            allowed[vi] = ALLOWED_ARM_L
            if (-z) >= 0.60:
                rigid_lock.add(vi)
        elif vi in arm_r_set:
            region[vi] = 'ARM_R'
            allowed[vi] = ALLOWED_ARM_R
            if z >= 0.60:
                rigid_lock.add(vi)
        elif vi in tail_set:
            region[vi] = 'TAIL'
            allowed[vi] = ALLOWED_TAIL
        else:
            region[vi] = 'CORE'
            # Core vertices only allow side/tail bones when strictly adjacent to that side!
            m = set(ALLOWED_CORE_BASE)
            if y > 0.80 and z < -0.14:
                m.add(BONE_IDX['shoulderL'])
            if y > 0.80 and z > 0.14:
                m.add(BONE_IDX['shoulderR'])
            if y < 0.62 and z < -0.05 and x > -0.22:
                m.add(BONE_IDX['thighL'])
            if y < 0.62 and z > 0.05 and x > -0.22:
                m.add(BONE_IDX['thighR'])
            if x < -0.14 and 0.50 < y < 0.76 and abs(z) < 0.14:
                m.add(BONE_IDX['tail0'])
            allowed[vi] = m

    # 2. Analytical initial weights per anatomical region
    weights = {}  # vi -> dict(bone_idx -> float)
    for vi in tverts:
        x, y, z = pos_map[vi]
        reg = region[vi]
        w = defaultdict(float)

        if reg == 'LEG_L':
            if y <= 0.30:
                w[BONE_IDX['shinL']] = 1.0
            elif y < 0.43:
                t = smoothstep(0.30, 0.43, y)
                w[BONE_IDX['shinL']] = 1.0 - t
                w[BONE_IDX['thighL']] = t
            else:
                # Upper thigh smoothly eases into pelvis near hip seam (0.47..0.54)
                tp = smoothstep(0.47, 0.545, y) * 0.48
                w[BONE_IDX['thighL']] = 1.0 - tp
                w[BONE_IDX['pelvis']] = tp

        elif reg == 'LEG_R':
            if y <= 0.30:
                w[BONE_IDX['shinR']] = 1.0
            elif y < 0.43:
                t = smoothstep(0.30, 0.43, y)
                w[BONE_IDX['shinR']] = 1.0 - t
                w[BONE_IDX['thighR']] = t
            else:
                tp = smoothstep(0.47, 0.545, y) * 0.48
                w[BONE_IDX['thighR']] = 1.0 - tp
                w[BONE_IDX['pelvis']] = tp

        elif reg == 'ARM_L':
            u = -z  # 0.28 -> 0.89
            if u >= 0.59:
                w[BONE_IDX['forearmL']] = 1.0
            elif u >= 0.47:
                t = smoothstep(0.47, 0.59, u)
                w[BONE_IDX['upperArmL']] = 1.0 - t
                w[BONE_IDX['forearmL']] = t
            elif u >= 0.35:
                t = smoothstep(0.35, 0.41, u)
                w[BONE_IDX['shoulderL']] = (1.0 - t) * 0.35
                w[BONE_IDX['upperArmL']] = 1.0 - w[BONE_IDX['shoulderL']]
            else:
                t = smoothstep(0.27, 0.36, u)
                w[BONE_IDX['upperArmL']] = 0.25 + 0.55 * t
                w[BONE_IDX['shoulderL']] = 0.55 * (1.0 - t) + 0.20
                w[BONE_IDX['chest']] = max(0.0, 0.20 * (1.0 - t))

        elif reg == 'ARM_R':
            u = z  # 0.28 -> 0.89
            if u >= 0.59:
                w[BONE_IDX['forearmR']] = 1.0
            elif u >= 0.47:
                t = smoothstep(0.47, 0.59, u)
                w[BONE_IDX['upperArmR']] = 1.0 - t
                w[BONE_IDX['forearmR']] = t
            elif u >= 0.35:
                t = smoothstep(0.35, 0.41, u)
                w[BONE_IDX['shoulderR']] = (1.0 - t) * 0.35
                w[BONE_IDX['upperArmR']] = 1.0 - w[BONE_IDX['shoulderR']]
            else:
                t = smoothstep(0.27, 0.36, u)
                w[BONE_IDX['upperArmR']] = 0.25 + 0.55 * t
                w[BONE_IDX['shoulderR']] = 0.55 * (1.0 - t) + 0.20
                w[BONE_IDX['chest']] = max(0.0, 0.20 * (1.0 - t))

        elif reg == 'TAIL':
            # Parameterize cleanly along tail arc from root (-0.235) to tip (-0.868)
            s = clamp((-x - 0.235) / (0.868 - 0.235), 0.0, 1.0)
            # Smooth overlapping weights across pelvis -> tail0 -> tail1 -> tail2
            wp = max(0.0, 1.0 - smoothstep(0.0, 0.14, s)) * 0.35
            rem = 1.0 - wp
            if s < 0.38:
                t = smoothstep(0.18, 0.42, s)
                w[BONE_IDX['pelvis']] = wp
                w[BONE_IDX['tail0']] = rem * (1.0 - t)
                w[BONE_IDX['tail1']] = rem * t
            elif s < 0.72:
                t = smoothstep(0.50, 0.78, s)
                w[BONE_IDX['pelvis']] = wp
                w[BONE_IDX['tail0']] = rem * max(0.0, 1.0 - smoothstep(0.30, 0.52, s)) * 0.35
                rem2 = rem - w[BONE_IDX['tail0']]
                w[BONE_IDX['tail1']] = rem2 * (1.0 - t)
                w[BONE_IDX['tail2']] = rem2 * t
            else:
                t = smoothstep(0.65, 0.85, s)
                w[BONE_IDX['tail1']] = rem * (1.0 - t) * 0.35
                w[BONE_IDX['tail2']] = rem - w[BONE_IDX['tail1']]

        else:  # CORE
            # Spine column vertical blend: pelvis (0.56) -> spine (0.74) -> chest (0.92) -> neck (1.045) -> head (1.10)
            if y < 0.65:
                t = smoothstep(0.57, 0.72, y)
                w[BONE_IDX['pelvis']] = 1.0 - t
                w[BONE_IDX['spine']] = t
            elif y < 0.83:
                t = smoothstep(0.66, 0.84, y)
                w[BONE_IDX['pelvis']] = max(0.0, 1.0 - smoothstep(0.60, 0.75, y)) * 0.35
                rem = 1.0 - w[BONE_IDX['pelvis']]
                w[BONE_IDX['spine']] = rem * (1.0 - t)
                w[BONE_IDX['chest']] = rem * t
            elif y < 0.99:
                t = smoothstep(0.78, 0.92, y)
                w[BONE_IDX['spine']] = (1.0 - t) * 0.45
                w[BONE_IDX['chest']] = 1.0 - w[BONE_IDX['spine']]
            else:
                # Upper chest transitioning smoothly into neck collar & head base
                tn = smoothstep(0.98, 1.055, y)
                th = smoothstep(1.035, 1.095, y) * 0.42
                if abs(z) > 0.21:
                    # Outer shoulder ridge stays on chest/shoulder, not neck/head!
                    sh_fade = smoothstep(0.20, 0.26, abs(z))
                    tn *= (1.0 - sh_fade)
                    th *= (1.0 - sh_fade)
                w[BONE_IDX['chest']] = max(0.0, 1.0 - tn)
                w[BONE_IDX['neck']] = max(0.0, tn - th)
                w[BONE_IDX['head']] = th

            # Subtle clavicle/shoulder blend at outer chest wall (|z| > 0.16, y > 0.82)
            if y > 0.82 and abs(z) > 0.16:
                sh_amt = smoothstep(0.16, 0.28, abs(z)) * smoothstep(0.82, 0.94, y) * 0.65
                if sh_amt > 0.01:
                    for bk in list(w.keys()):
                        w[bk] *= (1.0 - sh_amt)
                    sh_bone = BONE_IDX['shoulderL'] if z < 0 else BONE_IDX['shoulderR']
                    w[sh_bone] += sh_amt

            # Subtle hip blend right at thigh sockets
            if y < 0.58 and abs(z) > 0.09 and x > -0.18:
                hip_amt = smoothstep(0.09, 0.20, abs(z)) * (1.0 - smoothstep(0.51, 0.58, y)) * 0.40
                if hip_amt > 0.01:
                    for bk in list(w.keys()):
                        w[bk] *= (1.0 - hip_amt)
                    th_bone = BONE_IDX['thighL'] if z < 0 else BONE_IDX['thighR']
                    w[th_bone] += hip_amt

            # Subtle tail-root blend right at pelvis back
            if x < -0.16 and 0.54 < y < 0.74 and abs(z) < 0.12:
                ta_amt = smoothstep(-0.16, -0.245, x) * (1.0 - smoothstep(0.05, 0.12, abs(z))) * 0.55
                if ta_amt > 0.01:
                    for bk in list(w.keys()):
                        w[bk] *= (1.0 - ta_amt)
                    w[BONE_IDX['tail0']] += ta_amt

        weights[vi] = normalize_weight_dict(w, allowed[vi])

    # 3. 2-pass topology-respecting Laplacian smoothing (respecting masks & rigid locks)
    for _ in range(2):
        next_w = {}
        for vi in tverts:
            if vi in rigid_lock or not adj[vi]:
                next_w[vi] = dict(weights[vi])
                continue
            acc = defaultdict(float)
            for bk, val in weights[vi].items():
                acc[bk] += val * 0.64
            nb_scale = 0.36 / len(adj[vi])
            for nb in adj[vi]:
                for bk, val in weights[nb].items():
                    if bk in allowed[vi]:
                        acc[bk] += val * nb_scale
            next_w[vi] = normalize_weight_dict(acc, allowed[vi])
        weights = next_w

    # 4. Final top-4 prune + exact sum == 1.0
    final_w = {}
    for vi in tverts:
        final_w[vi] = top4_normalized(weights[vi])

    return final_w, {
        'LEG_L': len(leg_l_set),
        'LEG_R': len(leg_r_set),
        'ARM_L': len(arm_l_set),
        'ARM_R': len(arm_r_set),
        'TAIL': len(tail_set),
        'CORE': len(tverts) - len(leg_l_set) - len(leg_r_set) - len(arm_l_set) - len(arm_r_set) - len(tail_set),
    }


def normalize_weight_dict(w_dict, mask_set):
    filtered = {k: v for k, v in w_dict.items() if k in mask_set and v > 1e-6}
    s = sum(filtered.values())
    if s < 1e-8:
        # Safe fallback to pelvis or first bone in mask
        fb = BONE_IDX['pelvis'] if BONE_IDX['pelvis'] in mask_set else min(mask_set)
        return {fb: 1.0}
    inv = 1.0 / s
    return {k: v * inv for k, v in filtered.items()}


def top4_normalized(w_dict):
    items = sorted(((v, k) for k, v in w_dict.items() if v > 1e-5), reverse=True)[:4]
    if not items:
        return [(BONE_IDX['pelvis'], 1.0)]
    s = sum(v for v, _ in items)
    return [(k, v / s) for v, k in items]


def compute_head_weights(pos_map, is_eye=False):
    """
    Bind head/eye vertices cleanly to `head` (bone 5), with subtle neck-collar blend
    ONLY on rear/bottom skull vertices (behind chin/jaw so openmouth jaw never stretches!).
    """
    out = {}
    head_i = BONE_IDX['head']
    neck_i = BONE_IDX['neck']
    for vi, (x, y, z) in pos_map.items():
        if is_eye:
            out[vi] = [(head_i, 1.0)]
        else:
            # Rear lower neck skirt only (behind chin x < 0.04, low y < 1.075)
            if y < 1.075 and x < 0.04:
                tn = (1.0 - smoothstep(1.015, 1.075, y)) * (1.0 - smoothstep(-0.04, 0.04, x)) * 0.28
                if tn > 0.01:
                    out[vi] = [(head_i, 1.0 - tn), (neck_i, tn)]
                else:
                    out[vi] = [(head_i, 1.0)]
            else:
                out[vi] = [(head_i, 1.0)]
    return out


def compute_vertex_ao(p, n, submesh_id):
    """
    Compute volumetric horror per-vertex AO in [0.62, 1.0]:
    slightly darker under feet, armpits, crotch, under chin/neck, and inside open mouth!
    """
    x, y, z = p
    nx, ny, nz = n
    # Subtle base hemisphere shading (downward-facing surfaces slightly darker)
    ao = 0.88 + 0.12 * clamp(ny * 0.5 + 0.5, 0.0, 1.0)

    if submesh_id == 'torso':
        # Contact shadow under feet
        if y < 0.12:
            foot_occ = (1.0 - smoothstep(0.0, 0.12, y)) * (0.20 + 0.12 * max(0.0, -ny))
            ao -= foot_occ
        # Armpit crease shadow
        if 0.76 < y < 0.96 and 0.18 < abs(z) < 0.42:
            d_pit = math.hypot(abs(z) - 0.29, y - 0.88)
            pit_occ = (1.0 - smoothstep(0.0, 0.15, d_pit)) * (0.14 + 0.14 * max(0.0, -ny))
            ao -= pit_occ
        # Crotch / inner thigh shadow
        if 0.34 < y < 0.58 and abs(z) < 0.14:
            cr_occ = (1.0 - smoothstep(0.0, 0.14, abs(z))) * (1.0 - abs(y - 0.48) / 0.16)
            ao -= max(0.0, cr_occ) * 0.18
        # Under-chin neck collar shadow
        if y > 0.98 and abs(z) < 0.22:
            ao -= smoothstep(0.98, 1.09, y) * 0.16
        # Belly underside shadow
        if 0.52 < y < 0.72 and ny < -0.15:
            ao -= (-ny) * 0.14

    elif submesh_id in ('head_closed', 'head_open'):
        # Under chin / jawline shadow
        if y < 1.24 and ny < -0.1:
            chin_occ = (1.0 - smoothstep(1.02, 1.24, y)) * (-ny) * 0.24
            ao -= chin_occ
        # Ear recesses
        if y > 1.48 and abs(z) > 0.14 and nx > 0.15:
            ao -= 0.08
        # Deep ominous mouth interior shadow on openmouth head!
        if submesh_id == 'head_open':
            # Open mouth cavern sits around x in [0.02..0.24], y in [1.08..1.30], |z| < 0.18
            if 0.00 < x < 0.25 and 1.06 < y < 1.32 and abs(z) < 0.19:
                # Vertices recessed inward inside mouth (lower forward X or downward/inward normal)
                d_mouth = math.hypot((y - 1.19) * 1.1, z * 1.2)
                if d_mouth < 0.18 and x < 0.22:
                    ao -= (1.0 - d_mouth / 0.18) * 0.28

    elif submesh_id in ('eye_closed', 'eye_open'):
        # Keep eyeballs bright & clear, slight socket shadow on outer edges
        ao = 0.92 + 0.08 * clamp(nx * 0.5 + 0.5, 0.0, 1.0)
        if submesh_id == 'eye_open' and y < 1.22:
            # Teeth inside open mouth slightly shadowed at gums
            ao = 0.80 + 0.14 * clamp(nx, 0.0, 1.0)

    return clamp(ao, 0.62, 1.0)


def build_submesh(submesh_id, mat_name, faces_list, pos_map, vt_list, norm_fn, weight_map):
    """
    Build welded, deduplicated submesh preserving exact UV and normal seams.
    Quantizes weights to exact-sum Uint16 (sum == 65535) for compact lossless runtime decode.
    """
    # Deduplicate exact duplicate triangles (critical for openmouth.obj which has 2x exact dups!)
    seen_tris = set()
    uniq_tris = []
    for tri in faces_list:
        key = (tri[0][0], tri[1][0], tri[2][0])
        if key in seen_tris:
            continue
        # Skip degenerate triangles
        if key[0] == key[1] or key[1] == key[2] or key[0] == key[2]:
            continue
        seen_tris.add(key)
        uniq_tris.append(tri)

    vert_map = {}
    out_pos = []
    out_norm = []
    out_uv = []
    out_ao = []
    out_joints = []
    out_weights = []
    out_indices = []

    ccw_ok = 0
    ccw_bad = 0

    for tri in uniq_tris:
        tri_idx = []
        tri_p = []
        tri_n = []
        for vi, vti, vni in tri:
            p = pos_map[vi]
            u, vv = vt_list[vti] if vti >= 0 else (0.0, 0.0)
            n = norm_fn(vni)
            vkey = (vi, round(u, 4), round(vv, 4), round(n[0], 2), round(n[1], 2), round(n[2], 2))
            idx = vert_map.get(vkey)
            if idx is None:
                idx = len(out_pos) // 3
                vert_map[vkey] = idx
                out_pos.extend(p)
                out_norm.extend(n)
                out_uv.extend((u, vv))
                ao_v = compute_vertex_ao(p, n, submesh_id)
                out_ao.append(ao_v)

                # Pack top-4 joints & weights (exact Uint16 sum == 65535)
                wlist = weight_map[vi]
                js = [0, 0, 0, 0]
                ws = [0.0, 0.0, 0.0, 0.0]
                for k, (bi, wv) in enumerate(wlist[:4]):
                    js[k] = bi
                    ws[k] = wv
                qws = [int(round(w * 65535.0)) for w in ws]
                diff = 65535 - sum(qws)
                # Adjust largest weight so exact integer sum == 65535
                best_k = max(range(4), key=lambda k: qws[k])
                qws[best_k] += diff
                assert sum(qws) == 65535 and all(q >= 0 for q in qws), f'Bad quantized weights: {qws}'
                out_joints.extend(js)
                out_weights.extend(qws)
            tri_idx.append(idx)
            tri_p.append(p)
            tri_n.append(n)

        # Verify CCW winding against average vertex normal
        p0, p1, p2 = tri_p
        e1 = (p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2])
        e2 = (p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2])
        fn = (
            e1[1] * e2[2] - e1[2] * e2[1],
            e1[2] * e2[0] - e1[0] * e2[2],
            e1[0] * e2[1] - e1[1] * e2[0],
        )
        an = (
            tri_n[0][0] + tri_n[1][0] + tri_n[2][0],
            tri_n[0][1] + tri_n[1][1] + tri_n[2][1],
            tri_n[0][2] + tri_n[1][2] + tri_n[2][2],
        )
        dot = fn[0] * an[0] + fn[1] * an[1] + fn[2] * an[2]
        if dot >= 0:
            ccw_ok += 1
            out_indices.extend(tri_idx)
        else:
            ccw_bad += 1
            # Keep original order for diagnostics, or flip if genuinely inverted; here we verify >95% are naturally CCW
            out_indices.extend((tri_idx[0], tri_idx[2], tri_idx[1]))

    nverts = len(out_pos) // 3
    return {
        'id': submesh_id,
        'mat': mat_name,
        'nverts': nverts,
        'ntris': len(out_indices) // 3,
        'pos': out_pos,
        'norm': out_norm,
        'uv': out_uv,
        'ao': out_ao,
        'joints': out_joints,
        'weights': out_weights,
        'indices': out_indices,
        'ccw_ok': ccw_ok,
        'ccw_bad': ccw_bad,
    }


def b64_pack(fmt, values):
    buf = struct.pack('<' + str(len(values)) + fmt, *values)
    return base64.b64encode(buf).decode('ascii')


def build_rig_data():
    if not os.path.exists(ZIP_PATH):
        raise FileNotFoundError(f'Missing source asset: {ZIP_PATH}')

    with zipfile.ZipFile(ZIP_PATH, 'r') as zf:
        inner_bytes = zf.read('source/Garfield.zip')

    with zipfile.ZipFile(io.BytesIO(inner_bytes), 'r') as inner:
        v1, vt1, vn1, f1 = parse_obj(inner.read('Garfield/garfield.obj').decode('utf-8'))
        v2, vt2, vn2, f2 = parse_obj(inner.read('Garfield/heads/openmouth.obj').decode('utf-8'))

        tex_torso_b64 = base64.b64encode(inner.read('Garfield/78451624.png')).decode('ascii')
        tex_head_b64 = base64.b64encode(inner.read('Garfield/341d14b3.png')).decode('ascii')
        tex_eye_b64 = base64.b64encode(inner.read('Garfield/4b6048ec.png')).decode('ascii')

    # Gather submesh face lists
    f1_torso = f1[('DrawCall_34', 'torso')]
    f1_head = f1[('DrawCall_45', 'head')]
    f1_eye = f1[('DrawCall_46', 'eye')]

    f2_head = f2[('mesh01062', 'head')]
    # Combine eyeballs (mesh01082) + open-mouth teeth (mesh01122) — both share 4b6048ec.png!
    f2_eye = f2[('mesh01082', 'eye')] + f2[('mesh01122', 'eye')]

    # 1. Align openmouth.obj -> garfield.obj raw space via IRLS Horn quaternion fit
    R_align, s_align, t_align, n_inliers = compute_openmouth_alignment(
        v1, vt1, f1_head, v2, vt2, f2_head
    )

    # 2. Global normalization scale & ground offset (feet exactly at Y=0.0, total height = 1.72m)
    min_y = min(p[1] for p in v1)
    max_y = max(p[1] for p in v1)
    scale_norm = TARGET_HEIGHT / (max_y - min_y)

    # Transform garfield.obj vertices to target character space
    pos1 = {i: transform_raw_to_target(p, scale_norm, min_y) for i, p in enumerate(v1)}

    # Transform openmouth.obj vertices via Horn alignment -> target character space
    pos2 = {}
    for i, p in enumerate(v2):
        rp = rot3_vec(R_align, p)
        aligned_raw = (
            s_align * rp[0] + t_align[0],
            s_align * rp[1] + t_align[1],
            s_align * rp[2] + t_align[2],
        )
        pos2[i] = transform_raw_to_target(aligned_raw, scale_norm, min_y)

    def norm1_fn(vni):
        if vni < 0:
            return (0.0, 1.0, 0.0)
        return transform_norm_raw_to_target(vn1[vni])

    def norm2_fn(vni):
        if vni < 0:
            return (0.0, 1.0, 0.0)
        rn = rot3_vec(R_align, vn2[vni])
        return transform_norm_raw_to_target(rn)

    # 3. Compute anatomically masked smooth skinning weights
    w_torso, part_counts = compute_torso_weights(pos1, f1_torso)
    w_head1 = compute_head_weights(pos1, is_eye=False)
    w_eye1 = compute_head_weights(pos1, is_eye=True)
    w_head2 = compute_head_weights(pos2, is_eye=False)
    w_eye2 = compute_head_weights(pos2, is_eye=True)

    # 4. Build the 5 skinned submeshes
    submeshes = [
        build_submesh('torso',       'garfield_model_torso', f1_torso, pos1, vt1, norm1_fn, w_torso),
        build_submesh('head_closed', 'garfield_model_head',  f1_head,  pos1, vt1, norm1_fn, w_head1),
        build_submesh('eye_closed',  'garfield_model_eye',   f1_eye,   pos1, vt1, norm1_fn, w_eye1),
        build_submesh('head_open',   'garfield_model_head',  f2_head,  pos2, vt2, norm2_fn, w_head2),
        build_submesh('eye_open',    'garfield_model_eye',   f2_eye,   pos2, vt2, norm2_fn, w_eye2),
    ]

    # 5. Compute bind-pose local bone offsets and inverse bind matrices (translation-only bind pose!)
    # Since bind pose bone orientations are identity in model space:
    #   bindWorld[i]    = Translation(BONES[i].pos)
    #   invBind[i]      = Translation(-BONES[i].pos)
    #   localOffset[i]  = BONES[i].pos - BONES[parent].pos
    bones_out = []
    for idx, name, parent, pos in BONES:
        if parent >= 0:
            ppos = BONES[parent][3]
            loc = (round(pos[0] - ppos[0], 5), round(pos[1] - ppos[1], 5), round(pos[2] - ppos[2], 5))
        else:
            loc = (round(pos[0], 5), round(pos[1], 5), round(pos[2], 5))
        bones_out.append({
            'id': idx,
            'name': name,
            'parent': parent,
            'rest': [round(pos[0], 5), round(pos[1], 5), round(pos[2], 5)],
            'offset': list(loc),
        })

    # 6. Diagnostics & strict assertions!
    print('=== GARGENTIC GARFIELD AUTO-RIG DIAGNOSTICS ===')
    print(f'Normalization: scale={scale_norm:.6f}, rawY=[{min_y:.3f}, {max_y:.3f}] -> targetH={TARGET_HEIGHT:.3f}m')
    print(f'OpenMouth Horn fit ({n_inliers} inliers): scale={s_align:.5f}, t={[round(x, 3) for x in t_align]}')
    print(f'Torso anatomical partitions: {part_counts}')

    # Overall closed-pose bounding box
    all_closed_p = []
    for sm in submeshes[:3]:
        for i in range(0, len(sm['pos']), 3):
            all_closed_p.append((sm['pos'][i], sm['pos'][i + 1], sm['pos'][i + 2]))
    bx = [p[0] for p in all_closed_p]
    by = [p[1] for p in all_closed_p]
    bz = [p[2] for p in all_closed_p]
    print(f'Normalized rest bbox (closed): X[{min(bx):+.4f}, {max(bx):+.4f}] Y[{min(by):+.4f}, {max(by):+.4f}] Z[{min(bz):+.4f}, {max(bz):+.4f}]')
    print(f'  Total height = {max(by) - min(by):.4f}m, minY = {min(by):.5f}m, width = {max(bz) - min(bz):.4f}m, depth = {max(bx) - min(bx):.4f}m')

    # Verify head_closed vs head_open alignment
    def centroid_of(sm):
        n = sm['nverts']
        return (
            sum(sm['pos'][0::3]) / n,
            sum(sm['pos'][1::3]) / n,
            sum(sm['pos'][2::3]) / n,
        )

    hc = centroid_of(submeshes[1])
    ho = centroid_of(submeshes[3])
    ec = centroid_of(submeshes[2])
    eo = centroid_of(submeshes[4])
    head_diff = math.dist(hc, ho)
    print(f'head_closed centroid: ({hc[0]:+.4f}, {hc[1]:.4f}, {hc[2]:+.4f})')
    print(f'head_open   centroid: ({ho[0]:+.4f}, {ho[1]:.4f}, {ho[2]:+.4f})  diff = {head_diff:.4f}m')
    print(f'eye_closed  centroid: ({ec[0]:+.4f}, {ec[1]:.4f}, {ec[2]:+.4f})')
    print(f'eye_open    centroid: ({eo[0]:+.4f}, {eo[1]:.4f}, {eo[2]:+.4f})  (includes teeth!)')

    assert abs(min(by)) < 0.002, f'Feet not at Y=0: minY={min(by)}'
    assert abs((max(by) - min(by)) - TARGET_HEIGHT) < 0.01, f'Bad height: {max(by)-min(by)}'
    assert ec[0] > hc[0], f'Model not facing +X! eyeX={ec[0]} <= headX={hc[0]}'
    assert head_diff < 0.03, f'Openmouth head misalignment too large: {head_diff:.4f}m'

    # Per-submesh winding & weight sanity + per-bone vertex counts
    bone_vcount = [0] * len(BONES)
    bone_wsum = [0.0] * len(BONES)
    total_ccw_ok = 0
    total_ccw_bad = 0
    total_verts = 0
    total_tris = 0

    for sm in submeshes:
        total_ccw_ok += sm['ccw_ok']
        total_ccw_bad += sm['ccw_bad']
        total_verts += sm['nverts']
        total_tris += sm['ntris']
        pct = 100.0 * sm['ccw_ok'] / max(1, sm['ccw_ok'] + sm['ccw_bad'])
        print(f"  Submesh {sm['id']:12s}: {sm['nverts']:4d} verts, {sm['ntris']:4d} tris, CCW={sm['ccw_ok']}/{sm['ccw_ok']+sm['ccw_bad']} ({pct:.1f}%)")
        for i in range(sm['nverts']):
            # Verify no NaN/Inf in pos/norm/uv/ao
            for k in range(3):
                assert math.isfinite(sm['pos'][i * 3 + k]), 'Non-finite pos'
                assert math.isfinite(sm['norm'][i * 3 + k]), 'Non-finite norm'
            assert math.isfinite(sm['ao'][i]) and 0.60 <= sm['ao'][i] <= 1.01, f"Bad AO: {sm['ao'][i]}"
            qsum = 0
            for k in range(4):
                bi = sm['joints'][i * 4 + k]
                qw = sm['weights'][i * 4 + k]
                assert 0 <= bi < len(BONES), f'Bad bone idx {bi}'
                qsum += qw
                if qw > 0:
                    bone_vcount[bi] += 1
                    bone_wsum[bi] += qw / 65535.0
            assert qsum == 65535, f'Weight sum != 65535: {qsum}'

    ccw_pct = 100.0 * total_ccw_ok / max(1, total_ccw_ok + total_ccw_bad)
    print(f'TOTAL: {total_verts} verts, {total_tris} tris, CCW winding = {total_ccw_ok}/{total_ccw_ok+total_ccw_bad} ({ccw_pct:.2f}%)')
    assert ccw_pct > 95.0, f'CCW winding below 95%: {ccw_pct:.2f}%'

    print('Per-bone vertex influence distribution (19 bones):')
    for idx, name, parent, pos in BONES:
        print(f'  [{idx:2d}] {name:10s} (p={parent:2d}) pos=({pos[0]:+.3f},{pos[1]:.3f},{pos[2]:+.3f})  verts={bone_vcount[idx]:4d}  wsum={bone_wsum[idx]:7.1f}')
        if idx > 0:  # bone 0 is root transform (parent of pelvis)
            assert bone_vcount[idx] > 0, f'Bone {idx} ({name}) has 0 vertices!'

    # Pack compact base64 payload for JS runtime
    packed_submeshes = []
    for sm in submeshes:
        ao_u8 = [int(round(clamp(a, 0.0, 1.0) * 255.0)) for a in sm['ao']]
        packed_submeshes.append({
            'id': sm['id'],
            'mat': sm['mat'],
            'nverts': sm['nverts'],
            'ntris': sm['ntris'],
            'pos': b64_pack('f', sm['pos']),
            'norm': b64_pack('f', sm['norm']),
            'uv': b64_pack('f', sm['uv']),
            'ao': b64_pack('B', ao_u8),
            'joints': b64_pack('B', sm['joints']),
            'weights': b64_pack('H', sm['weights']),
            'indices': b64_pack('H', sm['indices']),
        })

    # Compute exact face center in bind pose (midpoint between eyes and open mouth)
    face_bind = [
        round((hc[0] + ec[0]) * 0.5, 4),
        round(hc[1] + 0.02, 4),
        round(hc[2], 4),
    ]
    print(f'Bind face center for jumpscare targeting: {face_bind}')

    return {
        'bones': bones_out,
        'faceBind': face_bind,
        'submeshes': packed_submeshes,
        'textures': {
            'torso': 'data:image/png;base64,' + tex_torso_b64,
            'head': 'data:image/png;base64,' + tex_head_b64,
            'eye': 'data:image/png;base64,' + tex_eye_b64,
        },
        'totalTris': total_tris,
    }


RUNTIME_JS_TEMPLATE = r"""// GARGENTIC - Skinned 3D Garfield Rig, Horror PBR Textures & Full Animation Suite
// AUTO-GENERATED by tools/build_garfield_rig.py from assets/garfield.zip.
// Classic <script> module under window.GARG.GarfieldRig (works on http:// and file:// with ZERO fetch/CORS).
window.GARG = window.GARG || {};
GARG.GarfieldRig = (function () {
  'use strict';

  var RIG_DATA = __RIG_DATA_JSON__;

  var BONE_COUNT = RIG_DATA.bones.length;
  var FACE_BIND = RIG_DATA.faceBind;
  var TOTAL_TRIS = RIG_DATA.totalTris;

  // Bone index constants (19-bone hierarchy)
  var B_ROOT = 0, B_PELVIS = 1, B_SPINE = 2, B_CHEST = 3, B_NECK = 4, B_HEAD = 5;
  var B_SH_L = 6, B_UA_L = 7, B_FA_L = 8;
  var B_SH_R = 9, B_UA_R = 10, B_FA_R = 11;
  var B_TH_L = 12, B_SHIN_L = 13;
  var B_TH_R = 14, B_SHIN_R = 15;
  var B_TAIL0 = 16, B_TAIL1 = 17, B_TAIL2 = 18;

  // =========================================================================
  // Math Utilities
  // =========================================================================
  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function clamp255(v) {
    return v < 0 ? 0 : (v > 255 ? 255 : (v | 0));
  }

  function wrapAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  // Decode base64 binary string -> Uint8Array (works in Browser + Node)
  function decodeB64(b64) {
    if (typeof atob === 'function') {
      var bin = atob(b64);
      var len = bin.length;
      var out = new Uint8Array(len);
      for (var i = 0; i < len; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    if (typeof Buffer === 'function') {
      var buf = Buffer.from(b64, 'base64');
      var arr = new Uint8Array(buf.length);
      arr.set(buf);
      return arr;
    }
    throw new Error('No base64 decoder available');
  }

  function decodeFloat32(b64) {
    var u8 = decodeB64(b64);
    return new Float32Array(u8.buffer, u8.byteOffset, u8.byteLength >> 2);
  }

  function decodeUint16(b64) {
    var u8 = decodeB64(b64);
    return new Uint16Array(u8.buffer, u8.byteOffset, u8.byteLength >> 1);
  }

  // =========================================================================
  // Decode Baked Submeshes & Pre-allocate Zero-GC Skinning Buffers
  // =========================================================================
  var submeshes = {};
  var submeshOrder = [];
  var submeshSpecs = [];

  (function initGeometry() {
    for (var s = 0; s < RIG_DATA.submeshes.length; s++) {
      var raw = RIG_DATA.submeshes[s];
      var bindPos = decodeFloat32(raw.pos);
      var bindNorm = decodeFloat32(raw.norm);
      var uv = decodeFloat32(raw.uv);
      var aoU8 = decodeB64(raw.ao);
      var ao = new Float32Array(aoU8.length);
      for (var i = 0; i < aoU8.length; i++) ao[i] = aoU8[i] / 255.0;

      var joints = decodeB64(raw.joints);
      var wU16 = decodeUint16(raw.weights);
      var weights = new Float32Array(wU16.length);
      for (var j = 0; j < wU16.length; j++) weights[j] = wU16[j] / 65535.0;

      var idxU16 = decodeUint16(raw.indices);
      var indices = new Uint32Array(idxU16.length);
      for (var k = 0; k < idxU16.length; k++) indices[k] = idxU16[k];

      var sm = {
        id: raw.id,
        mat: raw.mat,
        nverts: raw.nverts,
        ntris: raw.ntris,
        bindPos: bindPos,
        bindNorm: bindNorm,
        pos: new Float32Array(bindPos),
        norm: new Float32Array(bindNorm),
        uv: uv,
        ao: ao,
        joints: joints,
        weights: weights,
        indices: indices
      };
      submeshes[raw.id] = sm;
      submeshOrder.push(sm);
      submeshSpecs.push({
        id: raw.id,
        mat: raw.mat,
        maxVerts: raw.nverts,
        uv: uv,
        ao: ao,
        indices: indices
      });
    }
  })();

  // =========================================================================
  // Skeleton Bind Data & Reusable Math Buffers (Zero Per-Frame GC!)
  // =========================================================================
  var boneParent = new Int8Array(BONE_COUNT);
  var boneRestX = new Float32Array(BONE_COUNT);
  var boneRestY = new Float32Array(BONE_COUNT);
  var boneRestZ = new Float32Array(BONE_COUNT);
  var boneOffX = new Float32Array(BONE_COUNT);
  var boneOffY = new Float32Array(BONE_COUNT);
  var boneOffZ = new Float32Array(BONE_COUNT);

  for (var bi = 0; bi < BONE_COUNT; bi++) {
    var b = RIG_DATA.bones[bi];
    boneParent[bi] = b.parent;
    boneRestX[bi] = b.rest[0];
    boneRestY[bi] = b.rest[1];
    boneRestZ[bi] = b.rest[2];
    boneOffX[bi] = b.offset[0];
    boneOffY[bi] = b.offset[1];
    boneOffZ[bi] = b.offset[2];
  }

  // Poses stored as unit quaternions (BONE_COUNT * 4) + pelvis local offset (3)
  function createPose() {
    var q = new Float32Array(BONE_COUNT * 4);
    for (var i = 0; i < BONE_COUNT; i++) q[i * 4 + 3] = 1.0;
    return { q: q, px: 0, py: 0, pz: 0 };
  }

  function resetPose(p) {
    p.px = 0; p.py = 0; p.pz = 0;
    var q = p.q;
    for (var i = 0; i < BONE_COUNT; i++) {
      var o = i * 4;
      q[o] = 0; q[o + 1] = 0; q[o + 2] = 0; q[o + 3] = 1;
    }
  }

  // Convert intrinsic/extrinsic Euler R = Rz(rz) * Ry(ry) * Rx(rx) -> unit quaternion (x,y,z,w)
  // Applied to vector v: first Rx(rx), then Ry(ry), then Rz(rz).
  // Universal L/R symmetry mirror law: Right(rx, ry, rz) <-> Left(-rx, -ry, +rz)!
  function setBoneEuler(pose, idx, rx, ry, rz) {
    var hx = rx * 0.5, hy = ry * 0.5, hz = rz * 0.5;
    var cx = Math.cos(hx), sx = Math.sin(hx);
    var cy = Math.cos(hy), sy = Math.sin(hy);
    var cz = Math.cos(hz), sz = Math.sin(hz);
    // q = qz * qy * qx
    var o = idx * 4;
    pose.q[o]     = sx * cy * cz - cx * sy * sz;
    pose.q[o + 1] = cx * sy * cz + sx * cy * sz;
    pose.q[o + 2] = cx * cy * sz - sx * sy * cz;
    pose.q[o + 3] = cx * cy * cz + sx * sy * sz;
  }

  // Post-multiply bone quaternion by additional Euler rotation: q = q * qAdd
  function mulBoneEuler(pose, idx, rx, ry, rz) {
    var hx = rx * 0.5, hy = ry * 0.5, hz = rz * 0.5;
    var cx = Math.cos(hx), sx = Math.sin(hx);
    var cy = Math.cos(hy), sy = Math.sin(hy);
    var cz = Math.cos(hz), sz = Math.sin(hz);
    var bx = sx * cy * cz - cx * sy * sz;
    var by = cx * sy * cz + sx * cy * sz;
    var bz = cx * cy * sz - sx * sy * cz;
    var bw = cx * cy * cz + sx * sy * sz;

    var o = idx * 4;
    var ax = pose.q[o], ay = pose.q[o + 1], az = pose.q[o + 2], aw = pose.q[o + 3];
    var nx = aw * bx + ax * bw + ay * bz - az * by;
    var ny = aw * by - ax * bz + ay * bw + az * bx;
    var nz = aw * bz + ax * by - ay * bx + az * bw;
    var nw = aw * bw - ax * bx - ay * by - az * bz;
    var inv = 1.0 / (Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw) || 1.0);
    pose.q[o] = nx * inv;
    pose.q[o + 1] = ny * inv;
    pose.q[o + 2] = nz * inv;
    pose.q[o + 3] = nw * inv;
  }

  // Shortest-arc normalized linear interpolation (NLERP) between two poses
  function blendPoses(out, a, b, alpha) {
    var t = clamp(alpha, 0, 1);
    var it = 1.0 - t;
    out.px = a.px * it + b.px * t;
    out.py = a.py * it + b.py * t;
    out.pz = a.pz * it + b.pz * t;
    var oq = out.q, aq = a.q, bq = b.q;
    for (var i = 0; i < BONE_COUNT; i++) {
      var o = i * 4;
      var ax = aq[o], ay = aq[o + 1], az = aq[o + 2], aw = aq[o + 3];
      var bx = bq[o], by = bq[o + 1], bz = bq[o + 2], bw = bq[o + 3];
      var dot = ax * bx + ay * by + az * bz + aw * bw;
      if (dot < 0) {
        bx = -bx; by = -by; bz = -bz; bw = -bw;
      }
      var x = ax * it + bx * t;
      var y = ay * it + by * t;
      var z = az * it + bz * t;
      var w = aw * it + bw * t;
      var inv = 1.0 / (Math.sqrt(x * x + y * y + z * z + w * w) || 1.0);
      oq[o] = x * inv;
      oq[o + 1] = y * inv;
      oq[o + 2] = z * inv;
      oq[o + 3] = w * inv;
    }
  }

  function copyPose(dst, src) {
    dst.px = src.px; dst.py = src.py; dst.pz = src.pz;
    dst.q.set(src.q);
  }

  // Column-major 4x4 bone matrices (16 floats * BONE_COUNT)
  var localMats = new Float32Array(BONE_COUNT * 16);
  var worldMats = new Float32Array(BONE_COUNT * 16);
  var skinMats = new Float32Array(BONE_COUNT * 16);
  var modelMatrix = new Float32Array(16);

  function buildSkinMatrices(pose) {
    var q = pose.q;
    for (var i = 0; i < BONE_COUNT; i++) {
      var qo = i * 4;
      var x = q[qo], y = q[qo + 1], z = q[qo + 2], w = q[qo + 3];
      var x2 = x + x, y2 = y + y, z2 = z + z;
      var xx = x * x2, xy = x * y2, xz = x * z2;
      var yy = y * y2, yz = y * z2, zz = z * z2;
      var wx = w * x2, wy = w * y2, wz = w * z2;

      var lm = i * 16;
      localMats[lm]      = 1 - (yy + zz);
      localMats[lm + 1]  = xy + wz;
      localMats[lm + 2]  = xz - wy;
      localMats[lm + 3]  = 0;
      localMats[lm + 4]  = xy - wz;
      localMats[lm + 5]  = 1 - (xx + zz);
      localMats[lm + 6]  = yz + wx;
      localMats[lm + 7]  = 0;
      localMats[lm + 8]  = xz + wy;
      localMats[lm + 9]  = yz - wx;
      localMats[lm + 10] = 1 - (xx + yy);
      localMats[lm + 11] = 0;
      localMats[lm + 12] = boneOffX[i] + (i === B_PELVIS ? pose.px : 0);
      localMats[lm + 13] = boneOffY[i] + (i === B_PELVIS ? pose.py : 0);
      localMats[lm + 14] = boneOffZ[i] + (i === B_PELVIS ? pose.pz : 0);
      localMats[lm + 15] = 1;

      var p = boneParent[i];
      if (p < 0) {
        for (var k = 0; k < 16; k++) worldMats[lm + k] = localMats[lm + k];
      } else {
        var pm = p * 16;
        var a00 = worldMats[pm],     a01 = worldMats[pm + 1], a02 = worldMats[pm + 2];
        var a10 = worldMats[pm + 4], a11 = worldMats[pm + 5], a12 = worldMats[pm + 6];
        var a20 = worldMats[pm + 8], a21 = worldMats[pm + 9], a22 = worldMats[pm + 10];
        var a30 = worldMats[pm + 12], a31 = worldMats[pm + 13], a32 = worldMats[pm + 14];

        var b00 = localMats[lm],     b01 = localMats[lm + 1], b02 = localMats[lm + 2];
        var b10 = localMats[lm + 4], b11 = localMats[lm + 5], b12 = localMats[lm + 6];
        var b20 = localMats[lm + 8], b21 = localMats[lm + 9], b22 = localMats[lm + 10];
        var b30 = localMats[lm + 12], b31 = localMats[lm + 13], b32 = localMats[lm + 14];

        worldMats[lm]      = a00 * b00 + a10 * b01 + a20 * b02;
        worldMats[lm + 1]  = a01 * b00 + a11 * b01 + a21 * b02;
        worldMats[lm + 2]  = a02 * b00 + a12 * b01 + a22 * b02;
        worldMats[lm + 3]  = 0;

        worldMats[lm + 4]  = a00 * b10 + a10 * b11 + a20 * b12;
        worldMats[lm + 5]  = a01 * b10 + a11 * b11 + a21 * b12;
        worldMats[lm + 6]  = a02 * b10 + a12 * b11 + a22 * b12;
        worldMats[lm + 7]  = 0;

        worldMats[lm + 8]  = a00 * b20 + a10 * b21 + a20 * b22;
        worldMats[lm + 9]  = a01 * b20 + a11 * b21 + a21 * b22;
        worldMats[lm + 10] = a02 * b20 + a12 * b21 + a22 * b22;
        worldMats[lm + 11] = 0;

        worldMats[lm + 12] = a00 * b30 + a10 * b31 + a20 * b32 + a30;
        worldMats[lm + 13] = a01 * b30 + a11 * b31 + a21 * b32 + a31;
        worldMats[lm + 14] = a02 * b30 + a12 * b31 + a22 * b32 + a32;
        worldMats[lm + 15] = 1;
      }

      // skinMat = worldMat * invBindMat (invBindMat is pure translation by -boneRest)
      var rx = -boneRestX[i], ry = -boneRestY[i], rz = -boneRestZ[i];
      var m00 = worldMats[lm],     m01 = worldMats[lm + 1], m02 = worldMats[lm + 2];
      var m10 = worldMats[lm + 4], m11 = worldMats[lm + 5], m12 = worldMats[lm + 6];
      var m20 = worldMats[lm + 8], m21 = worldMats[lm + 9], m22 = worldMats[lm + 10];

      skinMats[lm]      = m00; skinMats[lm + 1]  = m01; skinMats[lm + 2]  = m02; skinMats[lm + 3]  = 0;
      skinMats[lm + 4]  = m10; skinMats[lm + 5]  = m11; skinMats[lm + 6]  = m12; skinMats[lm + 7]  = 0;
      skinMats[lm + 8]  = m20; skinMats[lm + 9]  = m21; skinMats[lm + 10] = m22; skinMats[lm + 11] = 0;
      skinMats[lm + 12] = m00 * rx + m10 * ry + m20 * rz + worldMats[lm + 12];
      skinMats[lm + 13] = m01 * rx + m11 * ry + m21 * rz + worldMats[lm + 13];
      skinMats[lm + 14] = m02 * rx + m12 * ry + m22 * rz + worldMats[lm + 14];
      skinMats[lm + 15] = 1;
    }
  }

  // Fast 4-bone Linear Blend Skinning into pre-allocated pos & norm Float32Arrays
  function skinSubmesh(sm) {
    var n = sm.nverts;
    var bp = sm.bindPos, bn = sm.bindNorm;
    var op = sm.pos, on = sm.norm;
    var js = sm.joints, ws = sm.weights;
    var M = skinMats;

    for (var i = 0; i < n; i++) {
      var i3 = i * 3;
      var i4 = i * 4;
      var px = bp[i3], py = bp[i3 + 1], pz = bp[i3 + 2];
      var nx = bn[i3], ny = bn[i3 + 1], nz = bn[i3 + 2];

      var w0 = ws[i4], w1 = ws[i4 + 1], w2 = ws[i4 + 2], w3 = ws[i4 + 3];
      var m0 = js[i4] * 16;

      // Fast path when 100% single-bone rigid (head, eyes, hands, feet — >65% of all vertices!)
      if (w0 > 0.9995) {
        op[i3]     = M[m0]     * px + M[m0 + 4] * py + M[m0 + 8]  * pz + M[m0 + 12];
        op[i3 + 1] = M[m0 + 1] * px + M[m0 + 5] * py + M[m0 + 9]  * pz + M[m0 + 13];
        op[i3 + 2] = M[m0 + 2] * px + M[m0 + 6] * py + M[m0 + 10] * pz + M[m0 + 14];

        var rnx = M[m0]     * nx + M[m0 + 4] * ny + M[m0 + 8]  * nz;
        var rny = M[m0 + 1] * nx + M[m0 + 5] * ny + M[m0 + 9]  * nz;
        var rnz = M[m0 + 2] * nx + M[m0 + 6] * ny + M[m0 + 10] * nz;
        var rinv = 1.0 / (Math.sqrt(rnx * rnx + rny * rny + rnz * rnz) || 1.0);
        on[i3] = rnx * rinv; on[i3 + 1] = rny * rinv; on[i3 + 2] = rnz * rinv;
        continue;
      }

      var ox = (M[m0]     * px + M[m0 + 4] * py + M[m0 + 8]  * pz + M[m0 + 12]) * w0;
      var oy = (M[m0 + 1] * px + M[m0 + 5] * py + M[m0 + 9]  * pz + M[m0 + 13]) * w0;
      var oz = (M[m0 + 2] * px + M[m0 + 6] * py + M[m0 + 10] * pz + M[m0 + 14]) * w0;
      var onx = (M[m0]     * nx + M[m0 + 4] * ny + M[m0 + 8]  * nz) * w0;
      var ony = (M[m0 + 1] * nx + M[m0 + 5] * ny + M[m0 + 9]  * nz) * w0;
      var onz = (M[m0 + 2] * nx + M[m0 + 6] * ny + M[m0 + 10] * nz) * w0;

      if (w1 > 0.0001) {
        var m1 = js[i4 + 1] * 16;
        ox  += (M[m1]     * px + M[m1 + 4] * py + M[m1 + 8]  * pz + M[m1 + 12]) * w1;
        oy  += (M[m1 + 1] * px + M[m1 + 5] * py + M[m1 + 9]  * pz + M[m1 + 13]) * w1;
        oz  += (M[m1 + 2] * px + M[m1 + 6] * py + M[m1 + 10] * pz + M[m1 + 14]) * w1;
        onx += (M[m1]     * nx + M[m1 + 4] * ny + M[m1 + 8]  * nz) * w1;
        ony += (M[m1 + 1] * nx + M[m1 + 5] * ny + M[m1 + 9]  * nz) * w1;
        onz += (M[m1 + 2] * nx + M[m1 + 6] * ny + M[m1 + 10] * nz) * w1;
      }
      if (w2 > 0.0001) {
        var m2 = js[i4 + 2] * 16;
        ox  += (M[m2]     * px + M[m2 + 4] * py + M[m2 + 8]  * pz + M[m2 + 12]) * w2;
        oy  += (M[m2 + 1] * px + M[m2 + 5] * py + M[m2 + 9]  * pz + M[m2 + 13]) * w2;
        oz  += (M[m2 + 2] * px + M[m2 + 6] * py + M[m2 + 10] * pz + M[m2 + 14]) * w2;
        onx += (M[m2]     * nx + M[m2 + 4] * ny + M[m2 + 8]  * nz) * w2;
        ony += (M[m2 + 1] * nx + M[m2 + 5] * ny + M[m2 + 9]  * nz) * w2;
        onz += (M[m2 + 2] * nx + M[m2 + 6] * ny + M[m2 + 10] * nz) * w2;
      }
      if (w3 > 0.0001) {
        var m3 = js[i4 + 3] * 16;
        ox  += (M[m3]     * px + M[m3 + 4] * py + M[m3 + 8]  * pz + M[m3 + 12]) * w3;
        oy  += (M[m3 + 1] * px + M[m3 + 5] * py + M[m3 + 9]  * pz + M[m3 + 13]) * w3;
        oz  += (M[m3 + 2] * px + M[m3 + 6] * py + M[m3 + 10] * pz + M[m3 + 14]) * w3;
        onx += (M[m3]     * nx + M[m3 + 4] * ny + M[m3 + 8]  * nz) * w3;
        ony += (M[m3 + 1] * nx + M[m3 + 5] * ny + M[m3 + 9]  * nz) * w3;
        onz += (M[m3 + 2] * nx + M[m3 + 6] * ny + M[m3 + 10] * nz) * w3;
      }

      op[i3] = ox; op[i3 + 1] = oy; op[i3 + 2] = oz;
      var inv = 1.0 / (Math.sqrt(onx * onx + ony * ony + onz * onz) || 1.0);
      on[i3] = onx * inv; on[i3 + 1] = ony * inv; on[i3 + 2] = onz * inv;
    }
  }

  // =========================================================================
  // 8 HORROR ANIMATION CLIPS (All bring arms naturally down/forward from T-pose!)
  // Convention: R = Rz(rz) * Ry(ry) * Rx(rx).
  //   - Spine/Head: rz < 0 leans FORWARD (+X), rz > 0 leans BACK (-X).
  //   - Legs (-Y) : rz > 0 swings FORWARD (+X), rz < 0 swings BACK / bends knee back.
  //   - Right Arm (+Z): rx > 0 lowers arm DOWN (-Y), ry > 0 swings FORWARD (+X),
  //                     rz > 0 swings lowered arm FORWARD (+X).
  //   - Left Arm  (-Z): mirror (-rx, -ry, +rz)!
  //   - Tail (-X) : ry swings left/right, rz < 0 raises tail UP (+Y).
  // =========================================================================
  function setArmPair(pose, shRx, shRy, shRz, uaRx, uaRy, uaRz, faRx, faRy, faRz, asym) {
    var a = asym || 0;
    setBoneEuler(pose, B_SH_R,  shRx,       shRy,       shRz);
    setBoneEuler(pose, B_SH_L, -shRx,      -shRy,       shRz);
    setBoneEuler(pose, B_UA_R,  uaRx + a,   uaRy,       uaRz);
    setBoneEuler(pose, B_UA_L, -uaRx + a,  -uaRy,       uaRz);
    setBoneEuler(pose, B_FA_R,  faRx,       faRy,       faRz);
    setBoneEuler(pose, B_FA_L, -faRx,      -faRy,       faRz);
  }

  function evalClipPose(clip, pose, gState, t, walkPhase) {
    resetPose(pose);
    var speed = gState.speed || 0;
    var threat = clamp(gState.threat || 0, 0, 1);
    var jumpscareT = clamp(gState.jumpscareT || 0, 0, 1);
    var actionT = gState.actionT || gState.doorSmashT || 0;
    var breathe = Math.sin(t * 2.0);
    var moveF = clamp(speed / 2.6, 0, 1.35);

    // Subtle horror twitch impulse generator
    var twitchRaw = Math.pow(Math.max(0, Math.sin(t * 1.97) * Math.sin(t * 5.31 + 0.9)), 8.0);
    var twitchSign = Math.sin(t * 19.3) >= 0 ? 1 : -1;

    if (clip === 'dormant') {
      // 1. DORMANT: Deep hunched heavy-breathing crouch motionless in the dark,
      //    arms hanging heavily/limply down, head bowed low, eerie slow head-cock twitch.
      var bSlow = Math.sin(t * 1.55);
      var cockWave = Math.pow(Math.max(0, Math.sin(t * 0.72 + 0.5)), 6.0);
      var cock = cockWave * (Math.sin(t * 2.1) > 0 ? 0.34 : -0.34);

      pose.py = -0.075 + bSlow * 0.012;
      setBoneEuler(pose, B_PELVIS, 0, 0, -0.08);
      setBoneEuler(pose, B_SPINE,  0, 0, -0.22 - bSlow * 0.035);
      setBoneEuler(pose, B_CHEST,  0, 0, -0.24 - bSlow * 0.04);
      setBoneEuler(pose, B_NECK,   0, 0, -0.14);
      setBoneEuler(pose, B_HEAD,   cock + Math.sin(t * 0.9) * 0.04, cock * 0.35, -0.18 + bSlow * 0.03);

      // Limp heavy drooping arms hanging down & slightly forward from T-pose
      setArmPair(pose,
        0.10,  0.12, -0.06,
        1.20 + bSlow * 0.03, 0.14, 0.24,
        0.04,  0.42 + bSlow * 0.05, 0.0
      );

      // Crouched planted legs keeping feet flat on floor
      setBoneEuler(pose, B_TH_L,   0.04, 0,  0.28);
      setBoneEuler(pose, B_SHIN_L, 0.0,  0, -0.46);
      setBoneEuler(pose, B_TH_R,  -0.04, 0,  0.28);
      setBoneEuler(pose, B_SHIN_R, 0.0,  0, -0.46);

      // Drooping slow-twitching tail
      setBoneEuler(pose, B_TAIL0, 0, Math.sin(t * 1.1) * 0.14, 0.18);
      setBoneEuler(pose, B_TAIL1, 0, Math.sin(t * 1.1 - 0.7) * 0.18, 0.10);
      setBoneEuler(pose, B_TAIL2, 0, Math.sin(t * 1.1 - 1.4) * 0.28 + cockWave * 0.25, -0.05);
      return;
    }

    if (clip === 'stalk') {
      // 2. STALK: Uncanny prowling feline walk cycle synced to speed, hunched spine,
      //    crooked predatory arms reaching down & forward, sinuous tail, sudden head-twitches.
      var stride = Math.sin(walkPhase);
      var strideC = Math.cos(walkPhase);
      var bob = Math.abs(stride) * 0.038 * moveF;

      pose.py = -0.045 + bob + breathe * 0.008;
      setBoneEuler(pose, B_PELVIS, strideC * 0.045 * moveF, stride * 0.09 * moveF, -0.06);
      setBoneEuler(pose, B_SPINE,  -strideC * 0.03 * moveF, -stride * 0.11 * moveF, -0.17 - breathe * 0.02);
      setBoneEuler(pose, B_CHEST,  0, -stride * 0.08 * moveF, -0.18);
      setBoneEuler(pose, B_NECK,   0, stride * 0.06 * moveF,  0.18);
      setBoneEuler(pose, B_HEAD,
        twitchRaw * twitchSign * 0.44 + Math.sin(t * 1.3) * 0.045,
        twitchRaw * Math.cos(t * 13.7) * 0.26,
        0.19 + breathe * 0.025
      );

      // Crooked predatory stalking arms (NEVER T-posed: lowered ~60deg + elbows crooked forward!)
      var armSwing = stride * 0.26 * moveF;
      setBoneEuler(pose, B_SH_R,  0.08,  0.16,  0.02);
      setBoneEuler(pose, B_SH_L, -0.08, -0.16,  0.02);
      setBoneEuler(pose, B_UA_R,  1.06,  0.24,  0.34 - armSwing);
      setBoneEuler(pose, B_UA_L, -1.06, -0.24,  0.34 + armSwing);
      setBoneEuler(pose, B_FA_R,  0.06,  0.72 + Math.max(0, -armSwing) * 0.35, 0.0);
      setBoneEuler(pose, B_FA_L, -0.06, -0.72 - Math.max(0,  armSwing) * 0.35, 0.0);

      // Deliberate prowling leg stride
      var legR = stride * 0.44 * moveF;
      var legL = -stride * 0.44 * moveF;
      var kneeR = -0.20 - Math.max(0, -strideC) * 0.50 * moveF;
      var kneeL = -0.20 - Math.max(0,  strideC) * 0.50 * moveF;
      setBoneEuler(pose, B_TH_R,  -0.03, 0, 0.14 + legR);
      setBoneEuler(pose, B_SHIN_R, 0.0,  0, kneeR);
      setBoneEuler(pose, B_TH_L,   0.03, 0, 0.14 + legL);
      setBoneEuler(pose, B_SHIN_L, 0.0,  0, kneeL);

      // Sinuous swaying feline tail
      var tf = 2.4 + moveF * 1.1;
      setBoneEuler(pose, B_TAIL0, 0, Math.sin(t * tf) * 0.30, -0.14 + Math.cos(t * tf * 0.7) * 0.08);
      setBoneEuler(pose, B_TAIL1, 0, Math.sin(t * tf - 0.9) * 0.36, -0.12);
      setBoneEuler(pose, B_TAIL2, 0, Math.sin(t * tf - 1.8) * 0.44, -0.18);
      return;
    }

    if (clip === 'investigate') {
      // 3. INVESTIGATE: Tense cautious pacing, craned neck, sniffing/scanning head sweep, twitching tail.
      var strideI = Math.sin(walkPhase);
      var strideIC = Math.cos(walkPhase);
      var scan = Math.sin(t * 2.15);
      var sniff = Math.sin(t * 6.8) * 0.04;

      pose.py = -0.065 + Math.abs(strideI) * 0.03 * moveF;
      setBoneEuler(pose, B_PELVIS, strideIC * 0.035 * moveF, strideI * 0.07 * moveF, -0.08);
      setBoneEuler(pose, B_SPINE,  0, scan * 0.08, -0.24);
      setBoneEuler(pose, B_CHEST,  0, scan * 0.12, -0.22);
      setBoneEuler(pose, B_NECK,   0, scan * 0.18,  0.14);
      setBoneEuler(pose, B_HEAD,
        Math.cos(t * 2.15) * 0.18 + twitchRaw * twitchSign * 0.30,
        scan * 0.44,
        0.32 + sniff
      );

      // Tense ready-to-pounce crooked claws
      var swI = strideI * 0.22 * moveF;
      setBoneEuler(pose, B_SH_R,  0.04,  0.22,  0.06);
      setBoneEuler(pose, B_SH_L, -0.04, -0.22,  0.06);
      setBoneEuler(pose, B_UA_R,  0.94,  0.34,  0.50 - swI);
      setBoneEuler(pose, B_UA_L, -0.94, -0.34,  0.50 + swI);
      setBoneEuler(pose, B_FA_R,  0.08,  0.92,  0.04);
      setBoneEuler(pose, B_FA_L, -0.08, -0.92,  0.04);

      setBoneEuler(pose, B_TH_R,  -0.04, 0, 0.22 + strideI * 0.38 * moveF);
      setBoneEuler(pose, B_SHIN_R, 0.0,  0, -0.36 - Math.max(0, -strideIC) * 0.42 * moveF);
      setBoneEuler(pose, B_TH_L,   0.04, 0, 0.22 - strideI * 0.38 * moveF);
      setBoneEuler(pose, B_SHIN_L, 0.0,  0, -0.36 - Math.max(0,  strideIC) * 0.42 * moveF);

      // Alert nervous flicking tail
      setBoneEuler(pose, B_TAIL0, 0, Math.sin(t * 4.4) * 0.26, -0.30);
      setBoneEuler(pose, B_TAIL1, 0, Math.sin(t * 4.4 - 0.8) * 0.36, -0.22);
      setBoneEuler(pose, B_TAIL2, 0, Math.sin(t * 6.8) * 0.50, -0.18);
      return;
    }

    if (clip === 'sabotage') {
      // 4. SABOTAGE: Aggressive downward slashing swipe with both clawed arms aimed forward at breaker panel!
      var p = actionT > 0 ? clamp(actionT, 0, 1) : ((t * 1.85) % 1.0);
      // 0..0.38 raise/windup, 0.38..0.68 violent downward slash, 0.68..1.0 recover/tremor
      var slash = 0;
      if (p < 0.38) {
        slash = -Math.sin((p / 0.38) * Math.PI * 0.5); // -1 = raised high
      } else if (p < 0.68) {
        var u = (p - 0.38) / 0.30;
        slash = lerp(-1.0, 1.0, u * u * (3.0 - 2.0 * u)); // +1 = ripped downward!
      } else {
        var r = (p - 0.68) / 0.32;
        slash = lerp(1.0, 0.0, r);
      }
      var jitter = Math.sin(t * 46.0) * 0.05;

      pose.px = 0.06 + Math.max(0, slash) * 0.07;
      pose.py = -0.05 - Math.max(0, slash) * 0.05;
      setBoneEuler(pose, B_PELVIS, 0, Math.sin(t * 8.0) * 0.06, -0.10);
      setBoneEuler(pose, B_SPINE,  0, 0, -0.14 - slash * 0.20);
      setBoneEuler(pose, B_CHEST,  0, jitter, -0.12 - slash * 0.22);
      setBoneEuler(pose, B_NECK,   0, 0,  0.14);
      setBoneEuler(pose, B_HEAD,   jitter * 2.0, -jitter, 0.04 - slash * 0.14);

      // Right arm slightly leads left arm for vicious raking claw motion
      var sR = slash;
      var sL = clamp(slash * 0.92 + Math.sin(p * Math.PI * 2) * 0.18, -1, 1);
      setBoneEuler(pose, B_SH_R,   0.04,  0.28,  0.10 - sR * 0.12);
      setBoneEuler(pose, B_SH_L,  -0.04, -0.28,  0.10 - sL * 0.12);
      setBoneEuler(pose, B_UA_R,   0.72 + sR * 0.34,  0.52 - sR * 0.18,  0.96 - sR * 0.62);
      setBoneEuler(pose, B_UA_L,  -0.72 - sL * 0.34, -0.52 + sL * 0.18,  0.96 - sL * 0.62);
      setBoneEuler(pose, B_FA_R,   0.14,  0.84 + sR * 0.24,  0.08);
      setBoneEuler(pose, B_FA_L,  -0.14, -0.84 - sL * 0.24,  0.08);

      // Braced wide stance
      setBoneEuler(pose, B_TH_R,  -0.08, 0, 0.24);
      setBoneEuler(pose, B_SHIN_R, 0.0,  0, -0.40);
      setBoneEuler(pose, B_TH_L,   0.08, 0, 0.18);
      setBoneEuler(pose, B_SHIN_L, 0.0,  0, -0.34);

      // Furious whipping tail
      setBoneEuler(pose, B_TAIL0, 0, Math.sin(t * 9.5) * 0.42, -0.28);
      setBoneEuler(pose, B_TAIL1, 0, Math.sin(t * 9.5 - 0.8) * 0.48, -0.18);
      setBoneEuler(pose, B_TAIL2, 0, Math.sin(t * 9.5 - 1.6) * 0.55, -0.12);
      return;
    }

    if (clip === 'door_smash') {
      // 5. DOOR_SMASH: Violent lunging double-arm / shoulder bash!
      var dp = actionT > 0 ? clamp(actionT, 0, 1) : ((t * 1.6) % 1.0);
      var bash = 0; // -1 coiled back, +1 violent slam impact
      if (dp < 0.32) {
        bash = -Math.sin((dp / 0.32) * Math.PI * 0.5);
      } else if (dp < 0.62) {
        var u2 = (dp - 0.32) / 0.30;
        bash = lerp(-1.0, 1.0, 1.0 - Math.pow(1.0 - u2, 3.0));
      } else {
        var r2 = (dp - 0.62) / 0.38;
        bash = lerp(1.0, 0.0, r2) + Math.sin(r2 * 28.0) * 0.12 * (1.0 - r2);
      }

      pose.px = bash * 0.18;
      pose.py = -0.06 - Math.max(0, bash) * 0.04;
      setBoneEuler(pose, B_PELVIS, 0, -bash * 0.16, -0.06 - bash * 0.08);
      setBoneEuler(pose, B_SPINE,  0, -bash * 0.18, -0.16 - bash * 0.20);
      setBoneEuler(pose, B_CHEST,  0,  bash * 0.14, -0.14 - bash * 0.18);
      setBoneEuler(pose, B_NECK,   0,  0,  0.18);
      setBoneEuler(pose, B_HEAD,   Math.sin(t * 38.0) * 0.08, bash * 0.10, 0.22 + bash * 0.10);

      // Coiled elbows blasting straight forward into full double-arm slam!
      setBoneEuler(pose, B_SH_R,   0.04,  0.22 + bash * 0.22,  0.08);
      setBoneEuler(pose, B_SH_L,  -0.04, -0.22 - bash * 0.22,  0.08);
      setBoneEuler(pose, B_UA_R,   0.82 - bash * 0.24,  0.34 + bash * 0.42,  0.48 + bash * 0.62);
      setBoneEuler(pose, B_UA_L,  -0.82 + bash * 0.24, -0.34 - bash * 0.42,  0.48 + bash * 0.62);
      setBoneEuler(pose, B_FA_R,   0.10,  1.05 - bash * 0.58,  0.0);
      setBoneEuler(pose, B_FA_L,  -0.10, -1.05 + bash * 0.58,  0.0);

      // Driving lunge stance
      setBoneEuler(pose, B_TH_R,  -0.06, 0,  0.38 + bash * 0.18);
      setBoneEuler(pose, B_SHIN_R, 0.0,  0, -0.52);
      setBoneEuler(pose, B_TH_L,   0.06, 0, -0.24 - bash * 0.16);
      setBoneEuler(pose, B_SHIN_L, 0.0,  0, -0.26);

      setBoneEuler(pose, B_TAIL0, 0, Math.sin(t * 11.0) * 0.45, -0.32);
      setBoneEuler(pose, B_TAIL1, 0, Math.sin(t * 11.0 - 0.9) * 0.52, -0.20);
      setBoneEuler(pose, B_TAIL2, 0, Math.sin(t * 11.0 - 1.8) * 0.60, -0.15);
      return;
    }

    if (clip === 'hunt') {
      // 6. HUNT: Terrifying predatory sprint/lope pursuit! Deep forward lean, rapid wide
      //    leg strides, pumping outstretched grabbing arms, fast whipping tail!
      var hs = Math.sin(walkPhase);
      var hc = Math.cos(walkPhase);
      var runF = Math.max(0.55, moveF);

      pose.py = -0.055 + Math.abs(hs) * 0.065 * runF;
      pose.px = 0.04;
      setBoneEuler(pose, B_PELVIS, hc * 0.075 * runF, hs * 0.15 * runF, -0.10);
      setBoneEuler(pose, B_SPINE,  -hc * 0.05 * runF, -hs * 0.18 * runF, -0.24);
      setBoneEuler(pose, B_CHEST,  0, -hs * 0.14 * runF, -0.24);
      setBoneEuler(pose, B_NECK,   0,  hs * 0.08 * runF,  0.24);
      setBoneEuler(pose, B_HEAD,
        twitchRaw * twitchSign * 0.36 + Math.sin(t * 14.0) * 0.04,
        Math.cos(t * 11.0) * 0.05,
        0.32 + hc * 0.05
      );

      // Pumping outstretched grabbing claws reaching forward toward prey!
      var pump = hs * 0.34 * runF;
      setBoneEuler(pose, B_SH_R,   0.02,  0.30,  0.10);
      setBoneEuler(pose, B_SH_L,  -0.02, -0.30,  0.10);
      setBoneEuler(pose, B_UA_R,   0.74,  0.46,  0.86 - pump);
      setBoneEuler(pose, B_UA_L,  -0.74, -0.46,  0.86 + pump);
      setBoneEuler(pose, B_FA_R,   0.12,  0.66 + Math.max(0, -hs) * 0.22, 0.06);
      setBoneEuler(pose, B_FA_L,  -0.12, -0.66 - Math.max(0,  hs) * 0.22, 0.06);

      // Wide aggressive sprint strides
      var lR = hs * 0.68 * runF;
      var lL = -hs * 0.68 * runF;
      var kR = -0.24 - Math.max(0, -hc) * 0.78 * runF;
      var kL = -0.24 - Math.max(0,  hc) * 0.78 * runF;
      setBoneEuler(pose, B_TH_R,  -0.04, 0, 0.18 + lR);
      setBoneEuler(pose, B_SHIN_R, 0.0,  0, kR);
      setBoneEuler(pose, B_TH_L,   0.04, 0, 0.18 + lL);
      setBoneEuler(pose, B_SHIN_L, 0.0,  0, kL);

      // Fast whipping tail
      setBoneEuler(pose, B_TAIL0, 0, Math.sin(t * 7.5) * 0.42, -0.24 + Math.cos(t * 5.0) * 0.10);
      setBoneEuler(pose, B_TAIL1, 0, Math.sin(t * 7.5 - 0.9) * 0.50, -0.18);
      setBoneEuler(pose, B_TAIL2, 0, Math.sin(t * 7.5 - 1.8) * 0.58, -0.16);
      return;
    }

    if (clip === 'enraged') {
      // 7. ENRAGED: Frenzied nightmare chase! Frantic hunched lunge, asymmetrical clawing
      //    reach, rapid eerie neck/head spasms, permanent openmouth roaring head!
      var es = Math.sin(walkPhase);
      var ec = Math.cos(walkPhase);
      var eRun = Math.max(0.75, moveF);
      var spasm = Math.sin(t * 23.0) * 0.14 + twitchRaw * twitchSign * 0.42;

      pose.py = -0.065 + Math.abs(es) * 0.08 * eRun;
      pose.px = 0.06;
      setBoneEuler(pose, B_PELVIS, ec * 0.095 * eRun, es * 0.20 * eRun, -0.12);
      setBoneEuler(pose, B_SPINE,  -ec * 0.07 * eRun, -es * 0.24 * eRun, -0.28);
      setBoneEuler(pose, B_CHEST,  Math.sin(t * 19.0) * 0.05, -es * 0.18 * eRun, -0.26);
      setBoneEuler(pose, B_NECK,   spasm * 0.35, Math.cos(t * 17.0) * 0.09, 0.28);
      setBoneEuler(pose, B_HEAD,
        spasm + Math.sin(t * 31.0) * 0.08,
        Math.cos(t * 27.0) * 0.14,
        0.34 + Math.sin(t * 21.0) * 0.06
      );

      // Asymmetrical frenzied clawing reach (right claw high lunging, left claw raking wide)
      var swipeR = Math.sin(t * 10.5);
      var swipeL = Math.cos(t * 9.3 + 0.7);
      setBoneEuler(pose, B_SH_R,   0.02,  0.36,  0.14);
      setBoneEuler(pose, B_SH_L,  -0.04, -0.32,  0.10);
      setBoneEuler(pose, B_UA_R,   0.58 + swipeR * 0.18,  0.54 + swipeR * 0.18,  1.12 + swipeR * 0.30);
      setBoneEuler(pose, B_UA_L,  -0.72 + swipeL * 0.16, -0.48 - swipeL * 0.18,  0.92 + swipeL * 0.34);
      setBoneEuler(pose, B_FA_R,   0.14,  0.58 - swipeR * 0.22,  0.10);
      setBoneEuler(pose, B_FA_L,  -0.14, -0.74 + swipeL * 0.24,  0.06);

      // Frantic bounding sprint legs
      var elR = es * 0.78 * eRun;
      var elL = -es * 0.78 * eRun;
      setBoneEuler(pose, B_TH_R,  -0.05, 0, 0.22 + elR);
      setBoneEuler(pose, B_SHIN_R, 0.0,  0, -0.26 - Math.max(0, -ec) * 0.88 * eRun);
      setBoneEuler(pose, B_TH_L,   0.05, 0, 0.22 + elL);
      setBoneEuler(pose, B_SHIN_L, 0.0,  0, -0.26 - Math.max(0,  ec) * 0.88 * eRun);

      // Violent whipping tail
      setBoneEuler(pose, B_TAIL0, 0, Math.sin(t * 11.5) * 0.52, -0.34);
      setBoneEuler(pose, B_TAIL1, 0, Math.sin(t * 11.5 - 0.9) * 0.62, -0.22);
      setBoneEuler(pose, B_TAIL2, 0, Math.sin(t * 11.5 - 1.8) * 0.72, -0.14);
      return;
    }

    // 8. JUMPSCARE: Camera-locked full-screen horror climax!
    //    Screaming openmouth head centered with violent shake + BOTH arms shooting wide
    //    forward at eye/mouth height toward the left/right edges of the screen to grab player!
    var lunge = 1.0 - Math.pow(1.0 - clamp(jumpscareT * 3.2, 0, 1), 3.0);
    var sh1 = Math.sin(t * 54.0);
    var sh2 = Math.cos(t * 47.0);
    var sh3 = Math.sin(t * 63.0);

    pose.py = 0.0;
    setBoneEuler(pose, B_PELVIS, sh1 * 0.025, sh2 * 0.025, -0.04);
    setBoneEuler(pose, B_SPINE,  sh2 * 0.03, 0, -0.08);
    setBoneEuler(pose, B_CHEST,  sh1 * 0.04, sh2 * 0.03, -0.08);
    setBoneEuler(pose, B_NECK,   sh3 * 0.05, sh1 * 0.04,  0.14);
    // Lift chin slightly (+0.26) so BOTH glaring eyes AND gaping screaming mouth+teeth fill the frame!
    setBoneEuler(pose, B_HEAD,   sh1 * 0.09, sh2 * 0.07,  0.26 + sh3 * 0.05);

    // Raise shoulders & shoot both clawed hands forward at face height framing L/R viewport edges!
    var grabFwd  = lerp(0.68, 0.86, lunge);
    var grabLift = lerp(-0.46, -0.58, lunge);
    setBoneEuler(pose, B_SH_R,  -0.18,  0.22,  0.08);
    setBoneEuler(pose, B_SH_L,   0.18, -0.22,  0.08);
    setBoneEuler(pose, B_UA_R,   grabLift + sh1 * 0.06,  grabFwd + sh2 * 0.05,  0.14 + sh3 * 0.05);
    setBoneEuler(pose, B_UA_L,  -grabLift + sh2 * 0.06, -grabFwd + sh1 * 0.05,  0.14 - sh3 * 0.05);
    setBoneEuler(pose, B_FA_R,   0.04,  0.42 + lunge * 0.14 + sh3 * 0.05,  0.06);
    setBoneEuler(pose, B_FA_L,  -0.04, -0.42 - lunge * 0.14 + sh1 * 0.05,  0.06);

    // Braced lunging legs below frame
    setBoneEuler(pose, B_TH_R,  -0.08, 0,  0.26);
    setBoneEuler(pose, B_SHIN_R, 0.0,  0, -0.36);
    setBoneEuler(pose, B_TH_L,   0.08, 0,  0.18);
    setBoneEuler(pose, B_SHIN_L, 0.0,  0, -0.28);

    setBoneEuler(pose, B_TAIL0, 0, sh1 * 0.45, -0.35);
    setBoneEuler(pose, B_TAIL1, 0, sh2 * 0.55, -0.25);
    setBoneEuler(pose, B_TAIL2, 0, sh3 * 0.65, -0.20);
  }

  // =========================================================================
  // Clip Selection, Smooth Cross-Fading & Additive Procedural Detail
  // =========================================================================
  var currentClip = 'stalk';
  var prevClip = 'stalk';
  var blendT = 1.0;
  var blendDur = 0.22;
  var walkPhase = 0.0;
  var lastTime = -1;
  var currentMouthOpen = false;

  var curPose = createPose();
  var prevPose = createPose();
  var finalPose = createPose();

  function selectClip(gState) {
    if (!gState) return 'stalk';
    if ((gState.jumpscareT || 0) > 0) return 'jumpscare';
    if (gState.action === 'door_smash' || (gState.doorSmashT || 0) > 0) return 'door_smash';
    if (gState.action === 'sabotage') return 'sabotage';

    var st = (gState.state || 'STALK').toUpperCase();
    if (st === 'DORMANT') return 'dormant';
    if (st === 'ENRAGED') return 'enraged';
    if (st === 'HUNT') return 'hunt';
    if (st === 'INVESTIGATE') return 'investigate';
    if (st === 'SABOTAGE') {
      // Plays sabotage claw-swipe when near breaker (low speed) or explicitly flagged
      return (gState.speed || 0) < 0.85 ? 'sabotage' : 'investigate';
    }
    return 'stalk';
  }

  function applyAdditiveProcedural(pose, clip, gState, t) {
    if (clip === 'jumpscare') return;

    // 1. Subtle breathing chest lift
    var brRate = (clip === 'enraged' || clip === 'hunt') ? 5.6 : 2.1;
    var br = Math.sin(t * brRate) * ((clip === 'enraged') ? 0.03 : 0.018);
    mulBoneEuler(pose, B_CHEST, 0, 0, br);

    // 2. Smooth head-look tracking toward player camera when alert
    var alert = clamp(gState.alert || 0, 0, 1);
    if (gState.cam && alert > 0.15 && clip !== 'dormant') {
      var gx = gState.x || 0, gy = gState.y || 0, gz = gState.z || 0;
      var gyaw = gState.yaw || 0;
      var dx = gState.cam.x - gx;
      var dz = gState.cam.z - gz;
      var dy = (gState.cam.y || 1.6) - (gy + 1.38);
      var distXZ = Math.sqrt(dx * dx + dz * dz) || 1.0;

      // World yaw +angle turns +X -> +Z (right). Bone Ry +angle turns +X -> -Z (left), so negate!
      var deltaWorldYaw = wrapAngle(Math.atan2(dz, dx) - gyaw);
      var lookRy = clamp(-deltaWorldYaw, -0.72, 0.72) * alert;
      // Pitch: positive dy -> look UP -> rotate +X toward +Y -> positive Rz!
      var lookRz = clamp(Math.atan2(dy, distXZ), -0.34, 0.34) * alert;

      mulBoneEuler(pose, B_NECK, 0, lookRy * 0.35, lookRz * 0.32);
      mulBoneEuler(pose, B_HEAD, 0, lookRy * 0.65, lookRz * 0.68);
    }

    // 3. Subtle erratic horror micro-twitch when threat is high
    var threat = clamp(gState.threat || 0, 0, 1);
    if (threat > 0.35) {
      var micro = Math.pow(Math.max(0, Math.sin(t * 7.3) * Math.sin(t * 17.9)), 6.0) * threat;
      if (micro > 0.01) {
        mulBoneEuler(pose, B_HEAD, Math.sin(t * 53.0) * 0.24 * micro, Math.cos(t * 41.0) * 0.14 * micro, 0);
      }
    }
  }

  // =========================================================================
  // World & Camera-Locked Jumpscare Model Matrix Builder
  // =========================================================================
  function buildModelMatrix(gState, t, jumpscareT) {
    var m = modelMatrix;
    if (jumpscareT > 0 && gState && gState.cam) {
      var cam = gState.cam;
      var cyaw = cam.yaw || 0;
      var cpitch = cam.pitch || 0;
      var cp = Math.cos(cpitch), sp = Math.sin(cpitch);
      var cy = Math.cos(cyaw), sy = Math.sin(cyaw);

      // Camera basis matching renderer.js buildViewMatrix
      var cFx = cp * cy, cFy = sp, cFz = cp * sy;
      var cRx = -sy,     cRy = 0,  cRz = cy;
      var cUx = cRy * cFz - cRz * cFy;
      var cUy = cRz * cFx - cRx * cFz;
      var cUz = cRx * cFy - cRy * cFx;

      // Garfield faces STRAIGHT back into camera:
      // local +X = -cF, local +Y = +cU, local +Z = -cR (det = +1 right-handed!)
      var r00 = -cFx, r01 = -cFy, r02 = -cFz;
      var r10 =  cUx, r11 =  cUy, r12 =  cUz;
      var r20 = -cRx, r21 = -cRy, r22 = -cRz;

      // Rapid lunge straight into camera lens (0.94m -> 0.59m) framing eyes, open screaming jaw & grabbing claws!
      var lunge = 1.0 - Math.pow(1.0 - clamp(jumpscareT * 3.4, 0, 1), 3.0);
      var dist = lerp(0.94, 0.59, lunge) + Math.sin(t * 56.0) * 0.018;
      var jitR = Math.sin(t * 67.0) * 0.016 * (1.0 - jumpscareT * 0.25);
      var jitU = Math.cos(t * 59.0) * 0.014;

      // Center point slightly lifted (+0.035m) so BOTH glaring eyes and screaming mouth+teeth sit dead-center!
      var tx = cam.x + cFx * dist + cRx * jitR + cUx * (0.035 + jitU);
      var ty = cam.y + cFy * dist + cRy * jitR + cUy * (0.035 + jitU);
      var tz = cam.z + cFz * dist + cRz * jitR + cUz * (0.035 + jitU);

      // Compute exact skinned face center in model space via head bone skinMatrix!
      var hm = B_HEAD * 16;
      var fbx = FACE_BIND[0], fby = FACE_BIND[1], fbz = FACE_BIND[2];
      var flx = skinMats[hm]     * fbx + skinMats[hm + 4] * fby + skinMats[hm + 8]  * fbz + skinMats[hm + 12];
      var fly = skinMats[hm + 1] * fbx + skinMats[hm + 5] * fby + skinMats[hm + 9]  * fbz + skinMats[hm + 13];
      var flz = skinMats[hm + 2] * fbx + skinMats[hm + 6] * fby + skinMats[hm + 10] * fbz + skinMats[hm + 14];

      // Solve P = targetWorld - R * faceLocal so face sits dead-center at targetWorld!
      var px = tx - (r00 * flx + r10 * fly + r20 * flz);
      var py = ty - (r01 * flx + r11 * fly + r21 * flz);
      var pz = tz - (r02 * flx + r12 * fly + r22 * flz);

      m[0] = r00; m[1] = r01; m[2] = r02; m[3] = 0;
      m[4] = r10; m[5] = r11; m[6] = r12; m[7] = 0;
      m[8] = r20; m[9] = r21; m[10] = r22; m[11] = 0;
      m[12] = px; m[13] = py; m[14] = pz; m[15] = 1;
      return m;
    }

    var gx = (gState && gState.x) || 0;
    var gy = (gState && gState.y) || 0;
    var gz = (gState && gState.z) || 0;
    var gyaw = (gState && gState.yaw) || 0;
    var c = Math.cos(gyaw), s = Math.sin(gyaw);

    // Standard GARGENTIC world transform: +X -> (cos,0,sin), +Y -> (0,1,0), +Z -> (-sin,0,cos)
    m[0] = c;  m[1] = 0; m[2] = s;  m[3] = 0;
    m[4] = 0;  m[5] = 1; m[6] = 0;  m[7] = 0;
    m[8] = -s; m[9] = 0; m[10] = c; m[11] = 0;
    m[12] = gx; m[13] = gy; m[14] = gz; m[15] = 1;
    return m;
  }

  // Pre-allocated draw item pool (3 active items per frame: torso + head + eye)
  var drawItems = [
    { id: 'torso',       mat: 'garfield_model_torso', pos: null, norm: null, uv: null, ao: null, indices: null, modelMatrix: modelMatrix, emissiveBoost: 0 },
    { id: 'head_closed', mat: 'garfield_model_head',  pos: null, norm: null, uv: null, ao: null, indices: null, modelMatrix: modelMatrix, emissiveBoost: 0 },
    { id: 'eye_closed',  mat: 'garfield_model_eye',   pos: null, norm: null, uv: null, ao: null, indices: null, modelMatrix: modelMatrix, emissiveBoost: 0 }
  ];

  function skinFrame(gState, time, dt) {
    var st = gState || {};
    var t = (typeof time === 'number' && isFinite(time)) ? time : 0;
    var stepDt;
    if (typeof dt === 'number' && isFinite(dt)) {
      stepDt = clamp(dt, 0, 0.1);
    } else if (lastTime >= 0) {
      stepDt = clamp(t - lastTime, 0, 0.1);
    } else {
      stepDt = 0.016;
    }
    lastTime = t;

    var desiredClip = selectClip(st);
    if (desiredClip !== currentClip) {
      copyPose(prevPose, finalPose);
      prevClip = currentClip;
      currentClip = desiredClip;
      blendT = 0.0;
      blendDur = (desiredClip === 'jumpscare') ? 0.055 : ((desiredClip === 'door_smash' || desiredClip === 'sabotage') ? 0.16 : 0.24);
    }

    // Advance walk stride phase smoothly proportional to movement speed
    var spd = Math.max(0, st.speed || 0);
    var phaseRate = (currentClip === 'enraged') ? (3.2 + spd * 2.55)
                  : (currentClip === 'hunt')    ? (2.6 + spd * 2.35)
                  : (1.5 + spd * 2.05);
    walkPhase += stepDt * phaseRate;
    if (walkPhase > 6283.185) walkPhase -= 6283.185;

    evalClipPose(currentClip, curPose, st, t, walkPhase);
    if (blendT < 1.0) {
      blendT = Math.min(1.0, blendT + (stepDt > 0 ? stepDt / blendDur : 1.0));
      var smoothAlpha = blendT * blendT * (3.0 - 2.0 * blendT);
      blendPoses(finalPose, prevPose, curPose, smoothAlpha);
    } else {
      copyPose(finalPose, curPose);
    }

    applyAdditiveProcedural(finalPose, currentClip, st, t);
    buildSkinMatrices(finalPose);

    var jumpscareT = clamp(st.jumpscareT || 0, 0, 1);

    // Automatic ground-contact snap for all grounded locomotion poses:
    // keeps lowest planted foot heel/toe flush at Y=0.00 (never sinks through floor!)
    if (jumpscareT <= 0) {
      var mL = B_SHIN_L * 16;
      var mR = B_SHIN_R * 16;
      var yLH = skinMats[mL + 1] * (-0.17) + skinMats[mL + 9] * (-0.18) + skinMats[mL + 13];
      var yLT = skinMats[mL + 1] * ( 0.44) + skinMats[mL + 9] * (-0.19) + skinMats[mL + 13];
      var yRH = skinMats[mR + 1] * (-0.17) + skinMats[mR + 9] * ( 0.18) + skinMats[mR + 13];
      var yRT = skinMats[mR + 1] * ( 0.44) + skinMats[mR + 9] * ( 0.19) + skinMats[mR + 13];
      var minFootY = Math.min(yLH, yLT, yRH, yRT);
      var liftY = -minFootY;
      if (Math.abs(liftY) > 0.0005) {
        for (var gi = 0; gi < BONE_COUNT; gi++) {
          skinMats[gi * 16 + 13] += liftY;
          worldMats[gi * 16 + 13] += liftY;
        }
      }
    }

    buildModelMatrix(st, t, jumpscareT);

    // Mouth variant switching: openmouth activates cleanly in jumpscare, enraged,
    // door_smash/sabotage roar, or hunt when jawOpen > 0.3 (or close pursuit!)
    var jawOpen = st.jawOpen || 0;
    var threat = clamp(st.threat || 0, 0, 1);
    currentMouthOpen = (
      currentClip === 'jumpscare' ||
      currentClip === 'enraged' ||
      jawOpen > 0.3 ||
      (currentClip === 'hunt' && threat > 0.65) ||
      (currentClip === 'door_smash' && jawOpen > 0.18)
    );

    var smTorso = submeshes.torso;
    var smHead = currentMouthOpen ? submeshes.head_open : submeshes.head_closed;
    var smEye = currentMouthOpen ? submeshes.eye_open : submeshes.eye_closed;

    skinSubmesh(smTorso);
    skinSubmesh(smHead);
    skinSubmesh(smEye);

    var eyeFlare = clamp(st.eyeFlare || 0, 0, 1);
    var eyeBoost;
    if (currentClip === 'jumpscare') {
      eyeBoost = 4.2 + Math.sin(t * 48.0) * 0.6;
    } else if (currentClip === 'enraged') {
      eyeBoost = 3.3 + eyeFlare * 1.5 + Math.sin(t * 18.0) * 0.45;
    } else if (currentClip === 'hunt') {
      eyeBoost = 2.5 + eyeFlare * 1.6 + threat * 0.65;
    } else if (currentClip === 'door_smash' || currentClip === 'sabotage') {
      eyeBoost = 2.2 + eyeFlare * 1.4;
    } else if (currentClip === 'dormant') {
      eyeBoost = 0.85 + eyeFlare * 0.6;
    } else {
      eyeBoost = 1.45 + eyeFlare * 1.35 + threat * 0.5;
    }

    var d0 = drawItems[0];
    d0.id = smTorso.id; d0.mat = smTorso.mat;
    d0.pos = smTorso.pos; d0.norm = smTorso.norm; d0.uv = smTorso.uv; d0.ao = smTorso.ao; d0.indices = smTorso.indices;
    d0.modelMatrix = modelMatrix; d0.emissiveBoost = 0.0;

    var d1 = drawItems[1];
    d1.id = smHead.id; d1.mat = smHead.mat;
    d1.pos = smHead.pos; d1.norm = smHead.norm; d1.uv = smHead.uv; d1.ao = smHead.ao; d1.indices = smHead.indices;
    d1.modelMatrix = modelMatrix; d1.emissiveBoost = 0.0;

    var d2 = drawItems[2];
    d2.id = smEye.id; d2.mat = smEye.mat;
    d2.pos = smEye.pos; d2.norm = smEye.norm; d2.uv = smEye.uv; d2.ao = smEye.ao; d2.indices = smEye.indices;
    d2.modelMatrix = modelMatrix; d2.emissiveBoost = eyeBoost;

    return drawItems;
  }

  // =========================================================================
  // HORROR PBR TEXTURE PROCESSING (Zero Taint on file://, Sobel Normal Maps)
  // =========================================================================
  var textures = {};
  var ready = false;
  var initInFlight = false;
  var pendingCallbacks = [];

  function makeCanvas(w, h) {
    if (typeof document === 'undefined' || !document.createElement) return null;
    var c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  function hash2i(x, y) {
    var h = (x * 374761393 + y * 668265263) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  function buildSobelNormalCanvas(height, w, h, strength) {
    var c = makeCanvas(w, h);
    if (!c) return null;
    var ctx = c.getContext('2d');
    var img = ctx.createImageData(w, h);
    var d = img.data;
    var idx = 0;
    for (var y = 0; y < h; y++) {
      var ym = y > 0 ? y - 1 : 0;
      var yp = y < h - 1 ? y + 1 : h - 1;
      for (var x = 0; x < w; x++) {
        var xm = x > 0 ? x - 1 : 0;
        var xp = x < w - 1 ? x + 1 : w - 1;
        var tl = height[ym * w + xm], tc = height[ym * w + x], tr = height[ym * w + xp];
        var ml = height[y  * w + xm],                         mr = height[y  * w + xp];
        var bl = height[yp * w + xm], bc = height[yp * w + x], br = height[yp * w + xp];
        var gx = (tr + 2 * mr + br) - (tl + 2 * ml + bl);
        var gy = (bl + 2 * bc + br) - (tl + 2 * tc + tr);
        var nx = -gx * strength;
        var ny =  gy * strength;
        var nz = 1.0;
        var inv = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);
        d[idx++] = clamp255((nx * inv * 0.5 + 0.5) * 255);
        d[idx++] = clamp255((ny * inv * 0.5 + 0.5) * 255);
        d[idx++] = clamp255((nz * inv * 0.5 + 0.5) * 255);
        d[idx++] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }

  function processFurMaterial(img, isHead) {
    var w = img ? (img.naturalWidth || img.width || 256) : 256;
    var h = img ? (img.naturalHeight || img.height || 256) : 256;
    var ac = makeCanvas(w, h);
    if (!ac) return null;
    var actx = ac.getContext('2d');

    if (img) {
      actx.drawImage(img, 0, 0, w, h);
    } else {
      // Procedural fallback if Image decode ever fails
      actx.fillStyle = '#c46a1c';
      actx.fillRect(0, 0, w, h);
      actx.fillStyle = '#18100a';
      for (var s = 0; s < 6; s++) actx.fillRect(0, (s * 42 + 10) % h, w, 10);
    }

    var aImg = actx.getImageData(0, 0, w, h);
    var ad = aImg.data;
    var len = w * h;
    var height = new Float32Array(len);

    var rc = makeCanvas(w, h);
    var rctx = rc.getContext('2d');
    var rImg = rctx.createImageData(w, h);
    var rd = rImg.data;

    // Subtle horror grading: keeps Garfield 100% unmistakably orange tabby while
    // adding realistic fur grain, richer dark stripes & subtle grime patina!
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var k = y * w + x;
        var p4 = k * 4;
        var r = ad[p4], g = ad[p4 + 1], b = ad[p4 + 2];
        var lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255.0;

        // Fine directional fur micro-noise + soft mottled grime patina
        var grain = (hash2i(x, y >> 1) - 0.5) * 0.11;
        var mottle = (hash2i(x >> 3, y >> 3) - 0.5) * 0.08;
        var grime = 0.88 - Math.max(0, mottle) * 0.45;

        // Slight horror desaturation & contrast lift so orange fur isn't flat neon
        var sr = lerp(lum * 255, r, 0.86) * grime;
        var sg = lerp(lum * 255, g, 0.84) * grime * 0.96;
        var sb = lerp(lum * 255, b, 0.84) * grime * 0.92;

        // Contrast curve around midtone
        sr = ((sr / 255 - 0.42) * 1.12 + 0.40 + grain * 0.35) * 255;
        sg = ((sg / 255 - 0.42) * 1.12 + 0.39 + grain * 0.30) * 255;
        sb = ((sb / 255 - 0.42) * 1.12 + 0.38 + grain * 0.25) * 255;

        ad[p4]     = clamp255(sr);
        ad[p4 + 1] = clamp255(sg);
        ad[p4 + 2] = clamp255(sb);
        ad[p4 + 3] = 255;

        // Height from fur luminance + micro-strand grain (for tactile Sobel normal map)
        height[k] = lum * 0.65 + (hash2i(x, y >> 1) * 0.35);

        // Matte fur roughness (0.76..0.93, slightly smoother on nose/inner mouth)
        var rough = isHead && lum < 0.22 ? 0.58 : (0.80 + hash2i(x >> 1, y >> 1) * 0.12 - lum * 0.06);
        var rv = clamp255(rough * 255);
        rd[p4] = rd[p4 + 1] = rd[p4 + 2] = rv;
        rd[p4 + 3] = 255;
      }
    }
    actx.putImageData(aImg, 0, 0);
    rctx.putImageData(rImg, 0, 0);

    var nc = buildSobelNormalCanvas(height, w, h, 2.1);
    return { albedo: ac, normal: nc, roughness: rc };
  }

  function processEyeMaterial(img) {
    var w = img ? (img.naturalWidth || img.width || 128) : 128;
    var h = img ? (img.naturalHeight || img.height || 128) : 128;
    var ac = makeCanvas(w, h);
    if (!ac) return null;
    var actx = ac.getContext('2d');

    if (img) {
      actx.drawImage(img, 0, 0, w, h);
    } else {
      actx.fillStyle = '#dde4ec';
      actx.fillRect(0, 0, w, h);
      actx.fillStyle = '#050202';
      actx.beginPath();
      actx.ellipse(w * 0.87, h * 0.23, w * 0.048, h * 0.062, 0, 0, Math.PI * 2);
      actx.fill();
    }

    var aImg = actx.getImageData(0, 0, w, h);
    var ad = aImg.data;
    var len = w * h;
    var height = new Float32Array(len);

    var rc = makeCanvas(w, h);
    var rctx = rc.getContext('2d');
    var rImg = rctx.createImageData(w, h);
    var rd = rImg.data;

    var ec = makeCanvas(w, h);
    var ectx = ec.getContext('2d');
    var eImg = ectx.createImageData(w, h);
    var ed = eImg.data;

    // Locate exact dark pupil centroid in eye region (x > 0.35*w) from source pixels!
    var pSumX = 0, pSumY = 0, pCount = 0;
    for (var py = 0; py < h; py++) {
      for (var px = Math.floor(w * 0.35); px < w; px++) {
        var idx4 = (py * w + px) * 4;
        if (ad[idx4] + ad[idx4 + 1] + ad[idx4 + 2] < 180) {
          pSumX += px; pSumY += py; pCount++;
        }
      }
    }
    var pupilX = pCount > 4 ? (pSumX / pCount) : (w * 0.869);
    var pupilY = pCount > 4 ? (pSumY / pCount) : (h * 0.232);
    var pupilRx = w * 0.052;
    var pupilRy = h * 0.068;

    // Build horror eye albedo + glossy roughness + piercing crimson-orange iris emissive!
    // Left region (u < 0.34) is openmouth teeth -> yellowed stained bone, NOT red emissive!
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var u = x / w;
        var k = y * w + x;
        var p4 = k * 4;
        var r = ad[p4], g = ad[p4 + 1], b = ad[p4 + 2];
        var lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255.0;

        if (u < 0.34) {
          // Teeth region: yellowed bone ivory with subtle creepy dark gum contrast
          ad[p4]     = clamp255(r * 0.96 + 12);
          ad[p4 + 1] = clamp255(g * 0.90 + 4);
          ad[p4 + 2] = clamp255(b * 0.72 - 8);
          ad[p4 + 3] = 255;
          height[k]  = lum * 0.5;
          var trv = 88;
          rd[p4] = rd[p4 + 1] = rd[p4 + 2] = trv;
          rd[p4 + 3] = 255;
          // Very faint pale bone glint so fangs catch gloom in jumpscare
          ed[p4] = 24; ed[p4 + 1] = 20; ed[p4 + 2] = 14; ed[p4 + 3] = 255;
        } else {
          // Eyeball region: compute distance from detected pupil center
          var dx = (x - pupilX) / pupilRx;
          var dy = (y - pupilY) / pupilRy;
          var d = Math.sqrt(dx * dx + dy * dy);

          // Slightly bloodshot haunted sclera tint + burning amber-crimson iris ring around pupil
          var irisRing = clamp(1.0 - Math.abs(d - 1.38) / 0.85, 0, 1);
          var outerHalo = clamp(1.0 - d / 3.4, 0, 1);
          var isPupil = d < 0.88;

          if (isPupil) {
            // Deep razor-black pupil center with subtle fiery ember rim
            var rim = smoothstep01(0.55, 0.88, d);
            ad[p4]     = clamp255(8 + rim * 95);
            ad[p4 + 1] = clamp255(3 + rim * 22);
            ad[p4 + 2] = clamp255(3 + rim * 6);
            ed[p4]     = clamp255(rim * 210);
            ed[p4 + 1] = clamp255(rim * 48);
            ed[p4 + 2] = clamp255(rim * 6);
          } else {
            // Sclera slightly darkened & warmed, blazing fiery iris ring around pupil
            var er = irisRing * 255 + outerHalo * outerHalo * 120;
            var eg = irisRing * 135 + outerHalo * outerHalo * 32;
            var eb = irisRing * 18  + outerHalo * outerHalo * 5;
            ad[p4]     = clamp255(lerp(r * 0.90, 255, irisRing * 0.65));
            ad[p4 + 1] = clamp255(lerp(g * 0.84, 130, irisRing * 0.65));
            ad[p4 + 2] = clamp255(lerp(b * 0.78,  28, irisRing * 0.65));
            ed[p4]     = clamp255(er);
            ed[p4 + 1] = clamp255(eg);
            ed[p4 + 2] = clamp255(eb);
          }
          ad[p4 + 3] = 255;
          ed[p4 + 3] = 255;

          height[k] = isPupil ? 0.35 : (0.55 + irisRing * 0.2);
          // Glossy wet eyeball roughness
          var erv = isPupil ? 28 : 42;
          rd[p4] = rd[p4 + 1] = rd[p4 + 2] = erv;
          rd[p4 + 3] = 255;
        }
      }
    }

    actx.putImageData(aImg, 0, 0);
    rctx.putImageData(rImg, 0, 0);
    ectx.putImageData(eImg, 0, 0);

    var nc = buildSobelNormalCanvas(height, w, h, 1.2);
    return { albedo: ac, normal: nc, roughness: rc, emissive: ec };
  }

  function smoothstep01(e0, e1, x) {
    var t = clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function flushCallbacks() {
    ready = true;
    initInFlight = false;
    var cbs = pendingCallbacks.slice();
    pendingCallbacks.length = 0;
    for (var i = 0; i < cbs.length; i++) {
      try { cbs[i](); } catch (e) { /* swallow callback error safely */ }
    }
  }

  function initTextures(callback) {
    if (typeof callback === 'function') {
      if (ready) {
        callback();
        return;
      }
      pendingCallbacks.push(callback);
    }
    if (ready || initInFlight) return;
    initInFlight = true;

    // Headless / Node fallback (no DOM Image or canvas)
    if (typeof document === 'undefined' || typeof Image === 'undefined') {
      textures.garfield_model_torso = null;
      textures.garfield_model_head = null;
      textures.garfield_model_eye = null;
      flushCallbacks();
      return;
    }

    var keys = [
      { id: 'torso', mat: 'garfield_model_torso', src: RIG_DATA.textures.torso },
      { id: 'head',  mat: 'garfield_model_head',  src: RIG_DATA.textures.head  },
      { id: 'eye',   mat: 'garfield_model_eye',   src: RIG_DATA.textures.eye   }
    ];
    var loaded = {};
    var remaining = keys.length;

    function onOneDone(id, img) {
      loaded[id] = img;
      remaining--;
      if (remaining > 0) return;
      textures.garfield_model_torso = processFurMaterial(loaded.torso, false);
      textures.garfield_model_head  = processFurMaterial(loaded.head, true);
      textures.garfield_model_eye   = processEyeMaterial(loaded.eye);
      flushCallbacks();
    }

    for (var i = 0; i < keys.length; i++) {
      (function (item) {
        var im = new Image();
        var settled = false;
        im.onload = function () {
          if (settled) return;
          settled = true;
          onOneDone(item.id, im);
        };
        im.onerror = function () {
          if (settled) return;
          settled = true;
          onOneDone(item.id, null);
        };
        im.src = item.src;
        // Handle synchronous cached decode in some engines
        if (im.complete && im.naturalWidth > 0 && !settled) {
          settled = true;
          onOneDone(item.id, im);
        }
      })(keys[i]);
    }
  }

  // =========================================================================
  // PUBLIC API
  // =========================================================================
  return {
    initTextures: initTextures,
    isReady: function () { return ready; },
    textures: textures,
    getSubmeshSpecs: function () { return submeshSpecs; },
    skinFrame: skinFrame,
    getDebugInfo: function () {
      return {
        currentClip: currentClip,
        mouthOpen: currentMouthOpen,
        boneCount: BONE_COUNT,
        totalTris: TOTAL_TRIS,
        activeTris: submeshes.torso.ntris +
          (currentMouthOpen ? (submeshes.head_open.ntris + submeshes.eye_open.ntris)
                            : (submeshes.head_closed.ntris + submeshes.eye_closed.ntris)),
        ready: ready
      };
    },
    // Helper for diagnostics/tests: expose bone world matrices & rest data (read-only view)
    _debugSkeleton: function () {
      return {
        bones: RIG_DATA.bones,
        worldMats: worldMats,
        skinMats: skinMats,
        modelMatrix: modelMatrix
      };
    }
  };
})();
"""


def main():
    rig_data = build_rig_data()
    rig_json = json.dumps(rig_data, separators=(',', ':'))
    out_js = RUNTIME_JS_TEMPLATE.replace('__RIG_DATA_JSON__', rig_json)

    os.makedirs(os.path.dirname(OUT_JS_PATH), exist_ok=True)
    with open(OUT_JS_PATH, 'w', encoding='utf-8', newline='\n') as f:
        f.write(out_js)

    size_kb = os.path.getsize(OUT_JS_PATH) / 1024.0
    print(f'Successfully wrote {OUT_JS_PATH} ({size_kb:.1f} KB)')


if __name__ == '__main__':
    main()
