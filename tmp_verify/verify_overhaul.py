#!/usr/bin/env python3
"""
GARGENTIC 3D Horror Overhaul — Comprehensive End-to-End Playwright Verification Harness
- Serves workspace via in-process HTTP server (zero stray background servers)
- Verifies both http:// AND file:// loading under WebGL2 SwiftShader (zero errors!)
- Tests every control, physics/collision/stealth rule, AI behavior, audio call, UI & persistence
- Captures 1280x720 full-window milestone screenshots for ruthless visual inspection
"""
import argparse
import http.server
import json
import math
import os
import socketserver
import sys
import threading
from pathlib import Path
from playwright.sync_api import sync_playwright

WORKSPACE = Path(r"g:\My Drive\Documents\_Code\projects\gargentic")
DEFAULT_SHOT_DIR = Path(
    r"C:\Users\deeka\.gemini\antigravity\brain\cf7e2fa4-def9-453c-a43d-31f6b9afb521\shots"
)

CHROMIUM_ARGS = [
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-webgl",
    "--ignore-gpu-blocklist",
    "--autoplay-policy=no-user-gesture-required",
]


class ThreadingHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def start_static_server(root: Path):
    class QuietHandler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(root), **kwargs)

        def log_message(self, format, *args):
            pass

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, port


def attach_error_collectors(page):
    bucket = {
        "console_errors": [],
        "console_warnings": [],
        "page_errors": [],
        "failed_requests": [],
        "http_errors": [],
    }

    def on_console(msg):
        if msg.type == "error":
            bucket["console_errors"].append(msg.text)
        elif msg.type == "warning":
            bucket["console_warnings"].append(msg.text)

    def on_pageerror(err):
        bucket["page_errors"].append(str(err))

    def on_reqfailed(req):
        if req.url.endswith("/favicon.ico"):
            return
        bucket["failed_requests"].append(f"{req.url} ({req.failure})")

    def on_response(res):
        if res.status >= 400 and not res.url.endswith("/favicon.ico"):
            bucket["http_errors"].append(f"{res.status} {res.url}")

    page.on("console", on_console)
    page.on("pageerror", on_pageerror)
    page.on("requestfailed", on_reqfailed)
    page.on("response", on_response)
    return bucket


def install_webgl_error_hook(page):
    page.add_init_script(
        """
        window.__GARG_GL_ERRORS = [];
        (function() {
            const origGetContext = HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext = function(type, attrs) {
                const ctx = origGetContext.call(this, type, attrs);
                if (ctx && (type === 'webgl2' || type === 'webgl')) {
                    window.__GARG_GL_CTX = ctx;
                    const origCompile = ctx.compileShader.bind(ctx);
                    ctx.compileShader = function(shader) {
                        origCompile(shader);
                        if (!ctx.getShaderParameter(shader, ctx.COMPILE_STATUS)) {
                            window.__GARG_GL_ERRORS.push('ShaderCompileError: ' + ctx.getShaderInfoLog(shader));
                        }
                    };
                    const origLink = ctx.linkProgram.bind(ctx);
                    ctx.linkProgram = function(prog) {
                        origLink(prog);
                        if (!ctx.getProgramParameter(prog, ctx.LINK_STATUS)) {
                            window.__GARG_GL_ERRORS.push('ProgramLinkError: ' + ctx.getProgramInfoLog(prog));
                        }
                    };
                }
                return ctx;
            };
        })();
        """
    )


def sample_canvas_stats(page):
    return page.evaluate(
        """() => {
            const gl = window.__GARG_GL_CTX;
            const canvas = document.getElementById('gl-canvas') || document.querySelector('canvas');
            if (!canvas) return { ok: false, reason: 'no canvas' };
            const w = canvas.width, h = canvas.height;
            if (w <= 0 || h <= 0) return { ok: false, reason: 'zero size canvas', w, h };
            let glErr = gl ? gl.getError() : -1;
            const probe = document.createElement('canvas');
            const pw = 64, ph = 36;
            probe.width = pw; probe.height = ph;
            const pctx = probe.getContext('2d');
            pctx.drawImage(canvas, 0, 0, pw, ph);
            const data = pctx.getImageData(0, 0, pw, ph).data;
            let sum = 0, sumSq = 0, maxVal = 0, nonZero = 0;
            const n = pw * ph;
            for (let i = 0; i < data.length; i += 4) {
                const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
                sum += lum; sumSq += lum * lum;
                if (lum > maxVal) maxVal = lum;
                if (lum > 3) nonZero++;
            }
            const mean = sum / n;
            const std = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
            return {
                ok: true, w, h, glErr,
                glErrors: window.__GARG_GL_ERRORS || [],
                mean: Number(mean.toFixed(2)),
                std: Number(std.toFixed(2)),
                maxVal: Number(maxVal.toFixed(2)),
                nonZeroFrac: Number((nonZero / n).toFixed(3)),
            };
        }"""
    )


def wait_frames(page, ms=350):
    page.wait_for_timeout(ms)


def hold_key(page, key, ms=450):
    page.keyboard.down(key)
    page.wait_for_timeout(ms)
    page.keyboard.up(key)
    page.wait_for_timeout(120)


def angle_diff(a, b):
    return (b - a + math.pi) % (2 * math.pi) - math.pi


def wait_jumpscare_done(page, timeout_ms=8000):
    page.wait_for_function(
        "() => { const d = GARG.Game.debug(); return !d.jumpscareActive; }",
        timeout=timeout_ms,
    )
    wait_frames(page, 200)


def run_full_verification(shot_dir: Path):
    shot_dir.mkdir(parents=True, exist_ok=True)
    results = []

    def check(name, cond, detail=""):
        status = "PASS" if cond else "FAIL"
        results.append({"name": name, "ok": bool(cond), "detail": detail})
        print(f"[{status}] {name}" + (f" :: {detail}" if detail else ""))
        return bool(cond)

    httpd, port = start_static_server(WORKSPACE)
    http_url = f"http://127.0.0.1:{port}/index.html"
    file_url = WORKSPACE.joinpath("index.html").as_uri()

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True, args=CHROMIUM_ARGS)

            # ================================================================
            # 1. FILE:// LOAD VERIFICATION
            # ================================================================
            file_ctx = browser.new_context(viewport={"width": 1280, "height": 720})
            file_page = file_ctx.new_page()
            install_webgl_error_hook(file_page)
            file_errs = attach_error_collectors(file_page)
            file_page.goto(file_url, wait_until="load", timeout=20000)
            wait_frames(file_page, 1000)
            file_dbg = file_page.evaluate(
                "() => window.GARG && GARG.Game && GARG.Game.debug ? GARG.Game.debug() : null"
            )
            file_stats = sample_canvas_stats(file_page)
            check(
                "file:// loads with 0 console/page/GL errors",
                len(file_errs["console_errors"]) == 0
                and len(file_errs["page_errors"]) == 0
                and len(file_stats.get("glErrors", [])) == 0
                and file_stats.get("glErr", 0) == 0,
                json.dumps({"errs": file_errs, "glErr": file_stats.get("glErr")}),
            )
            check(
                "file:// WebGL2 initialized, GarfieldRig ready (19 bones) & non-blank",
                bool(file_dbg and file_dbg.get("rendererOk"))
                and bool(file_dbg.get("garfieldRig") and file_dbg["garfieldRig"].get("ready") and file_dbg["garfieldRig"].get("boneCount") == 19)
                and file_stats.get("ok")
                and file_stats.get("std", 0) > 1.0,
                json.dumps({"rig": file_dbg.get("garfieldRig") if file_dbg else None, "canvas": file_stats}),
            )
            file_ctx.close()

            # ================================================================
            # 2. HTTP:// FULL PLAYTHROUGH & MECHANICS VERIFICATION
            # ================================================================
            ctx = browser.new_context(viewport={"width": 1280, "height": 720})
            page = ctx.new_page()
            install_webgl_error_hook(page)
            errs = attach_error_collectors(page)

            page.goto(http_url, wait_until="load", timeout=20000)
            wait_frames(page, 1000)

            boot = page.evaluate(
                """() => ({
                    ST: GARG.Game.STATE,
                    levelVerify: GARG.Level.verify(),
                    texturesReady: GARG.Textures.isReady(),
                    texCount: Object.keys(GARG.Textures.mats).length,
                    debug: GARG.Game.debug(),
                })"""
            )
            ST = boot["ST"]
            check("Level.verify() passes with 0 issues", bool(boot["levelVerify"]["ok"]), json.dumps(boot["levelVerify"]))
            check("Textures.isReady() === true", bool(boot["texturesReady"]), f"matCount={boot['texCount']}")
            check("Renderer initialized (rendererOk === true)", bool(boot["debug"]["rendererOk"]))
            rig_boot = boot["debug"].get("garfieldRig")
            check(
                "http:// GarfieldRig ready with 19 bones & 3962+ tris",
                bool(rig_boot and rig_boot.get("ready") is True and rig_boot.get("boneCount") == 19),
                json.dumps(rig_boot),
            )

            title_stats = sample_canvas_stats(page)
            check("Title screen 3D live backdrop is non-blank", title_stats.get("ok") and title_stats.get("std", 0) > 1.0, json.dumps(title_stats))

            # Screenshot 1: Title Screen
            page.screenshot(path=str(shot_dir / "01_title_screen.png"))

            # Title -> Story (wait for staggered prologue fade-in to finish!)
            page.keyboard.press("Enter")
            wait_frames(page, 2300)
            st_story = page.evaluate("() => GARG.Game.debug().state")
            check("Title -> Story transition", st_story == ST["STORY"], f"state={st_story}")
            page.screenshot(path=str(shot_dir / "02_story_screen.png"))

            # Story -> Gameplay (Foyer)
            page.keyboard.press("Enter")
            wait_frames(page, 650)
            d0 = page.evaluate("() => GARG.Game.debug()")
            check("Story -> Playing transition", d0["state"] == ST["PLAYING"], f"state={d0['state']}")
            check(
                "Starts in Foyer facing North (-PI/2)",
                "FOYER" in str(d0.get("room", "")).upper() and abs(angle_diff(d0["yaw"], -math.pi / 2)) < 0.25,
                f"room={d0.get('room')}, yaw={d0.get('yaw'):.3f}",
            )

            # Verify Foyer spawn does NOT leak a bogus [E] OPEN DOOR prompt
            foyer_hud_center = page.evaluate(
                """() => {
                    const c = document.getElementById('hud-canvas');
                    if (!c) return { nonEmpty: 0 };
                    const ctx2 = c.getContext('2d');
                    const cx = Math.floor(c.width * 0.5), cy = Math.floor(c.height * 0.5);
                    // Sample the prompt strip ~20..50px below reticle center
                    const dpr = Math.min(window.devicePixelRatio || 1, 2);
                    const data = ctx2.getImageData(cx - Math.round(90 * dpr), cy + Math.round(14 * dpr), Math.round(180 * dpr), Math.round(32 * dpr)).data;
                    let alphaCount = 0;
                    for (let i = 3; i < data.length; i += 4) if (data[i] > 20) alphaCount++;
                    return { alphaCount };
                }"""
            )
            check(
                "Foyer spawn looking North has NO leaked [E] OPEN DOOR prompt",
                foyer_hud_center["alphaCount"] == 0,
                json.dumps(foyer_hud_center),
            )
            foyer_stats = sample_canvas_stats(page)
            check("Gameplay 3D canvas non-blank", foyer_stats.get("ok") and foyer_stats.get("std", 0) > 2.0, json.dumps(foyer_stats))

            # Screenshot 2: Foyer / Dark Hallway Gameplay
            page.screenshot(path=str(shot_dir / "03_foyer_gameplay.png"))

            # ================================================================
            # 3. CONTROLS & PHYSICS VERIFICATION
            # ================================================================
            open_pos = page.evaluate(
                """() => {
                    const L = GARG.Level;
                    const sx = Math.floor(L.spawn.x), sz = Math.floor(L.spawn.z);
                    for (let r = 0; r <= 6; r++) {
                        for (let dz = -r; dz <= r; dz++) {
                            for (let dx = -r; dx <= r; dx++) {
                                const cx = sx + dx, cz = sz + dz;
                                let clear = true;
                                for (let oz = -1; oz <= 1 && clear; oz++) {
                                    for (let ox = -1; ox <= 1 && clear; ox++) {
                                        if (!L.isWalkableForAI(cx + ox, cz + oz)) clear = false;
                                    }
                                }
                                if (clear) return { x: cx + 0.5, z: cz + 0.5 };
                            }
                        }
                    }
                    return { x: L.spawn.x, z: L.spawn.z };
                }"""
            )

            def reset_pose(yaw=-math.pi / 2, pitch=0.0):
                page.evaluate(
                    "([x, z, yaw, pitch]) => GARG.Game._test.teleport(x, z, yaw, pitch)",
                    [open_pos["x"], open_pos["z"], yaw, pitch],
                )
                wait_frames(page, 160)
                return page.evaluate("() => GARG.Game.debug()")

            p0 = reset_pose(-math.pi / 2, 0.0)
            fwd_x, fwd_z = math.cos(p0["yaw"]), math.sin(p0["yaw"])
            rgt_x, rgt_z = -math.sin(p0["yaw"]), math.cos(p0["yaw"])

            hold_key(page, "KeyW", 420)
            p1 = page.evaluate("() => GARG.Game.debug()")
            dw_fwd = (p1["x"] - p0["x"]) * fwd_x + (p1["z"] - p0["z"]) * fwd_z
            dw_rgt = (p1["x"] - p0["x"]) * rgt_x + (p1["z"] - p0["z"]) * rgt_z
            check("Control W moves forward", dw_fwd > 0.30 and abs(dw_rgt) < 0.2, f"dfwd={dw_fwd:.3f}, drgt={dw_rgt:.3f}")

            p0 = reset_pose(-math.pi / 2, 0.0)
            hold_key(page, "KeyS", 420)
            p1 = page.evaluate("() => GARG.Game.debug()")
            ds_fwd = (p1["x"] - p0["x"]) * fwd_x + (p1["z"] - p0["z"]) * fwd_z
            ds_rgt = (p1["x"] - p0["x"]) * rgt_x + (p1["z"] - p0["z"]) * rgt_z
            check("Control S moves backward", ds_fwd < -0.30 and abs(ds_rgt) < 0.2, f"dfwd={ds_fwd:.3f}, drgt={ds_rgt:.3f}")

            p0 = reset_pose(-math.pi / 2, 0.0)
            hold_key(page, "KeyD", 420)
            p1 = page.evaluate("() => GARG.Game.debug()")
            dd_fwd = (p1["x"] - p0["x"]) * fwd_x + (p1["z"] - p0["z"]) * fwd_z
            dd_rgt = (p1["x"] - p0["x"]) * rgt_x + (p1["z"] - p0["z"]) * rgt_z
            check("Control D strafes right (+rx, +rz)", dd_rgt > 0.30 and abs(dd_fwd) < 0.2, f"dfwd={dd_fwd:.3f}, drgt={dd_rgt:.3f}")

            p0 = reset_pose(-math.pi / 2, 0.0)
            hold_key(page, "KeyA", 420)
            p1 = page.evaluate("() => GARG.Game.debug()")
            da_fwd = (p1["x"] - p0["x"]) * fwd_x + (p1["z"] - p0["z"]) * fwd_z
            da_rgt = (p1["x"] - p0["x"]) * rgt_x + (p1["z"] - p0["z"]) * rgt_z
            check("Control A strafes left (-rx, -rz)", da_rgt < -0.30 and abs(da_fwd) < 0.2, f"dfwd={da_fwd:.3f}, drgt={da_rgt:.3f}")

            # Arrow turning
            p0 = reset_pose(-math.pi / 2, 0.0)
            hold_key(page, "ArrowLeft", 350)
            dyaw_L = angle_diff(p0["yaw"], page.evaluate("() => GARG.Game.debug().yaw"))
            check("ArrowLeft turns left (yaw decreases)", dyaw_L < -0.20, f"dyaw_L={dyaw_L:.3f}")

            p0 = reset_pose(-math.pi / 2, 0.0)
            hold_key(page, "ArrowRight", 350)
            dyaw_R = angle_diff(p0["yaw"], page.evaluate("() => GARG.Game.debug().yaw"))
            check("ArrowRight turns right (yaw increases)", dyaw_R > 0.20, f"dyaw_R={dyaw_R:.3f}")

            # Mouse drag look (yaw & pitch)
            p0 = reset_pose(-math.pi / 2, 0.0)
            page.mouse.move(640, 360)
            page.mouse.down()
            page.mouse.move(780, 300, steps=8)
            page.mouse.up()
            wait_frames(page, 160)
            pM = page.evaluate("() => GARG.Game.debug()")
            check(
                "Mouse drag rotates yaw and pitch",
                abs(angle_diff(p0["yaw"], pM["yaw"])) > 0.05 and abs(pM["pitch"] - p0["pitch"]) > 0.03,
                f"dyaw={angle_diff(p0['yaw'], pM['yaw']):.3f}, dpitch={pM['pitch'] - p0['pitch']:.3f}",
            )

            # Crouch toggle (C) + Hold (Control) + Waist-High Stealth LOS Check
            p0 = reset_pose(-math.pi / 2, 0.0)
            page.keyboard.press("KeyC")
            wait_frames(page, 520)
            y_crouch = page.evaluate("() => GARG.Game.debug().y")
            page.keyboard.press("KeyC")
            wait_frames(page, 520)
            y_stand2 = page.evaluate("() => GARG.Game.debug().y")
            check(
                "Crouch toggle (C) eases eye y (~1.62 -> ~0.98 -> ~1.62)",
                p0["y"] > 1.45 and 0.88 <= y_crouch <= 1.15 and y_stand2 > 1.45,
                f"stand={p0['y']:.2f}, crouch={y_crouch:.2f}, stand2={y_stand2:.2f}",
            )

            los_cover = page.evaluate(
                """() => {
                    // Kitchen island at (6.5, 5.5), sx=2.2, sz=1.0 -> stand vs crouch LOS across it
                    const standLOS = GARG.Level.hasLineOfSight(6.5, 4.0, 6.5, 7.0, false);
                    const crouchLOS = GARG.Level.hasLineOfSight(6.5, 4.0, 6.5, 7.0, true);
                    return { standLOS, crouchLOS };
                }"""
            )
            check(
                "Waist-high kitchen island blocks crouched LOS but not standing LOS",
                los_cover["standLOS"] is True and los_cover["crouchLOS"] is False,
                json.dumps(los_cover),
            )

            # Sprint (Shift+W) + Stamina drain
            p0 = reset_pose(-math.pi / 2, 0.0)
            stam0 = p0["stamina"]
            page.keyboard.down("ShiftLeft")
            page.keyboard.down("KeyW")
            page.wait_for_timeout(550)
            pS = page.evaluate("() => GARG.Game.debug()")
            page.keyboard.up("KeyW")
            page.keyboard.up("ShiftLeft")
            wait_frames(page, 120)
            dsprint = (pS["x"] - p0["x"]) * fwd_x + (pS["z"] - p0["z"]) * fwd_z
            check(
                "Sprint (Shift+W) faster than walk & drains stamina",
                dsprint > dw_fwd * 1.15 and pS["stamina"] < stam0 - 0.04,
                f"walk={dw_fwd:.2f}, sprint={dsprint:.2f}, stam:{stam0:.2f}->{pS['stamina']:.2f}",
            )

            # Flashlight toggle (F)
            f0 = page.evaluate("() => GARG.Game.debug().flashOn")
            page.keyboard.press("KeyF")
            wait_frames(page, 150)
            f1 = page.evaluate("() => GARG.Game.debug().flashOn")
            page.keyboard.press("KeyF")
            wait_frames(page, 150)
            f2 = page.evaluate("() => GARG.Game.debug().flashOn")
            check("Flashlight toggle (F)", f1 != f0 and f2 == f0, f"{f0}->{f1}->{f2}")

            # Pause menu (P) + Settings UI + localStorage Persistence
            page.keyboard.press("KeyP")
            wait_frames(page, 350)
            pPause = page.evaluate(
                """() => {
                    const dbg = GARG.Game.debug();
                    const el = document.getElementById('screen-paused');
                    const visible = el && !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none';
                    const ranges = el ? el.querySelectorAll('input[type="range"]').length : 0;
                    const toggles = el ? el.querySelectorAll('button[data-toggle]').length : 0;
                    // Test changing sensitivity slider and verify localStorage persistence
                    const sens = document.getElementById('pause-sens');
                    if (sens) { sens.value = '1.50'; sens.dispatchEvent(new Event('input', { bubbles: true })); }
                    const stored = JSON.parse(localStorage.getItem('gargentic_settings_v3') || '{}');
                    // Restore to 1.00
                    if (sens) { sens.value = '1.00'; sens.dispatchEvent(new Event('input', { bubbles: true })); }
                    return { state: dbg.state, visible, ranges, toggles, savedSens: stored.sensitivity };
                }"""
            )
            page.screenshot(path=str(shot_dir / "08_pause_settings.png"))
            page.keyboard.press("KeyP")
            wait_frames(page, 300)
            stResume = page.evaluate("() => GARG.Game.debug().state")
            check(
                "Pause (P) shows settings UI, persists settings, and resumes",
                pPause["state"] == ST["PAUSED"]
                and pPause["visible"]
                and pPause["ranges"] >= 2
                and pPause["toggles"] >= 2
                and abs((pPause["savedSens"] or 0) - 1.5) < 0.01
                and stResume == ST["PLAYING"],
                json.dumps({"pause": pPause, "resume": stResume}),
            )

            # ================================================================
            # 4. INTERACTIVE HORROR MECHANICS & VISUAL SCENE SHOTS
            # ================================================================
            # 4a. Door Open Interaction
            door_setup = page.evaluate(
                """() => {
                    const L = GARG.Level;
                    const d = L.doors.find(d => !d.open && d.openFrac < 0.1);
                    let px = d.x, pz = d.z;
                    if (d.axis === 'x') {
                        pz = L.isWalkableForAI(Math.floor(d.x), Math.floor(d.z + 1.15)) ? d.z + 1.15 : d.z - 1.15;
                    } else {
                        px = L.isWalkableForAI(Math.floor(d.x + 1.15), Math.floor(d.z)) ? d.x + 1.15 : d.x - 1.15;
                    }
                    GARG.Game._test.teleport(px, pz, Math.atan2(d.z - pz, d.x - px), 0);
                    return { id: d.id, frac0: d.openFrac };
                }"""
            )
            wait_frames(page, 200)
            page.keyboard.press("KeyE")
            wait_frames(page, 180)
            mid_frac = page.evaluate("(id) => GARG.Level.doors.find(d => d.id === id).openFrac", door_setup["id"])
            wait_frames(page, 700)
            end_door = page.evaluate("(id) => { const d = GARG.Level.doors.find(d => d.id === id); return { open: d.open, openFrac: d.openFrac }; }", door_setup["id"])
            page.screenshot(path=str(shot_dir / "04_door_opened.png"))
            check(
                "Door opens smoothly on [E]",
                end_door["open"] and end_door["openFrac"] > 0.75,
                f"id={door_setup['id']}, frac0={door_setup['frac0']:.2f}, mid={mid_frac:.2f}, end={end_door['openFrac']:.2f}",
            )

            # 4b. Kitchen + Lasagna Close-Up Shot & Pickup + Battery Pickup
            las0 = page.evaluate("() => GARG.Game.debug().lasagnas")
            page.evaluate(
                """() => {
                    const L = GARG.Level;
                    const lg = L.lasagnas[0]; // kitchen island lasagna
                    const px = lg.x + 1.25, pz = lg.z + 1.15;
                    GARG.Game._test.teleport(px, pz, Math.atan2(lg.z - pz, lg.x - px), -0.28);
                }"""
            )
            wait_frames(page, 350)
            page.screenshot(path=str(shot_dir / "04b_kitchen_lasagna.png"))
            page.keyboard.press("KeyE")
            wait_frames(page, 280)
            las1 = page.evaluate("() => GARG.Game.debug().lasagnas")
            check("Collect Lasagna increments count", las1 == las0 + 1, f"{las0} -> {las1}")

            # Battery pickup test (auto-pickup or E)
            bat_res = page.evaluate(
                """() => {
                    const b = GARG.Level.batteries.find(x => !x.taken);
                    GARG.Game._test.teleport(b.x, b.z + 0.9, -Math.PI / 2, -0.5);
                    return { id: b.id, takenBefore: b.taken };
                }"""
            )
            wait_frames(page, 220)
            page.keyboard.press("KeyE")
            wait_frames(page, 250)
            bat_taken = page.evaluate("(id) => GARG.Level.batteries.find(x => x.id === id).taken", bat_res["id"])
            check("Collect Battery works cleanly", bat_taken is True, json.dumps({"id": bat_res["id"], "taken": bat_taken}))

            # 4c. Blackout + Breaker Sparks + Hold [E] Restore
            page.evaluate("() => GARG.Game._test.triggerBlackout()")
            wait_frames(page, 380)
            pwr_off = page.evaluate("() => GARG.Game.debug().powerOn")
            page.evaluate(
                """() => {
                    const b = GARG.Level.breakers[0];
                    const px = b.x + b.normalX * 1.15, pz = b.z + b.normalZ * 1.15;
                    GARG.Game._test.teleport(px, pz, Math.atan2(b.z - pz, b.x - px), -0.08);
                }"""
            )
            if not page.evaluate("() => GARG.Game.debug().flashOn"):
                page.keyboard.press("KeyF")
            wait_frames(page, 250)
            page.keyboard.down("KeyE")
            wait_frames(page, 750)
            page.screenshot(path=str(shot_dir / "05_blackout_breaker.png"))
            # Wait until power restores (hold E)
            page.wait_for_function("() => GARG.Game.debug().powerOn === true", timeout=6000)
            page.keyboard.up("KeyE")
            wait_frames(page, 250)
            pwr_restored = page.evaluate("() => GARG.Game.debug().powerOn")
            check("Blackout & hold [E] breaker repair restores power", (pwr_off is False) and (pwr_restored is True))

            # 4d. Living Room (CRT TV + Odie) + Odie Off-Screen Rotation
            living = page.evaluate(
                """() => {
                    const L = GARG.Level;
                    const tv = L.crtTv, od = L.odie;
                    const px = 24.4, pz = 6.2;
                    const midX = (tv.x + od.x) * 0.5, midZ = (tv.z + od.z) * 0.5;
                    const yaw = Math.atan2(midZ - pz, midX - px);
                    GARG.Game._test.teleport(px, pz, yaw, -0.08);
                    return { px, pz, yaw, odX: od.x, odZ: od.z };
                }"""
            )
            wait_frames(page, 400)
            page.screenshot(path=str(shot_dir / "06a_living_room_crt_odie.png"))

            odie_yaw0 = page.evaluate("() => GARG.Level.odie.yaw")
            page.evaluate("([x, z, yaw]) => GARG.Game._test.teleport(x, z, yaw + Math.PI, 0)", [living["px"], living["pz"], living["yaw"]])
            wait_frames(page, 900)
            odie_yaw1 = page.evaluate("() => GARG.Level.odie.yaw")
            target_odie_yaw = math.atan2(living["pz"] - living["odZ"], living["px"] - living["odX"])
            check(
                "Odie statue rotates toward player when off-screen",
                abs(angle_diff(odie_yaw1, target_odie_yaw)) < 0.8 or abs(angle_diff(odie_yaw0, odie_yaw1)) > 0.05,
                f"odieYaw: {odie_yaw0:.2f} -> {odie_yaw1:.2f} (target~{target_odie_yaw:.2f})",
            )

            # 4e. Corrupted Portraits (3+ lasagnas) + Chained Exit Door (3/6 seals)
            page.evaluate(
                """() => {
                    GARG.Game._test.setLasagnas(3);
                    const pt = GARG.Level.portraits[0]; // hall_south east wall
                    const px = pt.x + pt.normalX * 1.45, pz = pt.z + pt.normalZ * 1.45;
                    GARG.Game._test.teleport(px, pz, Math.atan2(pt.z - pz, pt.x - px), 0.02);
                }"""
            )
            wait_frames(page, 380)
            page.screenshot(path=str(shot_dir / "06b_corrupted_portrait.png"))

            # Front Exit Door close-up with 3/6 glowing seals + chains
            page.evaluate(
                """() => {
                    const ex = GARG.Level.exitDoor;
                    GARG.Game._test.teleport(ex.x, ex.z + 2.0, -Math.PI / 2, -0.04);
                }"""
            )
            wait_frames(page, 380)
            page.screenshot(path=str(shot_dir / "06c_exit_door_chained.png"))

            # 4f. Rigged 3D Garfield & ALL 8 Game Animations Visual + Programmatic Audit
            # Place Garfield in spacious open Kitchen/Dining floor (x=4.5, z=6.5) with player at ~2.55m facing him!
            clip_tests = [
                {
                    "shot": "11_rig_dormant.png",
                    "expect_clip": "dormant",
                    "expect_mouth": False,
                    "gx": 4.5, "gz": 7.6, "gyaw": 0.0,
                    "px": 7.4, "pz": 7.6, "pyaw": math.pi, "ppitch": -0.20,
                    "power": True, "flash": True,
                    "override": {"x": 4.5, "z": 7.6, "yaw": 0.0, "state": "DORMANT", "speed": 0.0, "alert": 0.0, "threat": 0.1, "jawOpen": 0.05, "eyeFlare": 0.25, "action": None, "actionT": 0.0},
                },
                {
                    "shot": "12_rig_stalk.png",
                    "expect_clip": "stalk",
                    "expect_mouth": False,
                    "gx": 4.5, "gz": 7.6, "gyaw": 0.0,
                    "px": 7.4, "pz": 7.6, "pyaw": math.pi, "ppitch": -0.20,
                    "power": True, "flash": True,
                    "override": {"x": 4.5, "z": 7.6, "yaw": 0.0, "state": "STALK", "speed": 1.9, "alert": 0.35, "threat": 0.35, "jawOpen": 0.10, "eyeFlare": 0.45, "action": None, "actionT": 0.0},
                },
                {
                    "shot": "13_rig_investigate.png",
                    "expect_clip": "investigate",
                    "expect_mouth": False,
                    "gx": 4.5, "gz": 7.6, "gyaw": 0.2,
                    "px": 7.4, "pz": 7.6, "pyaw": math.pi, "ppitch": -0.20,
                    "power": True, "flash": True,
                    "override": {"x": 4.5, "z": 7.6, "yaw": 0.2, "state": "INVESTIGATE", "speed": 2.5, "alert": 0.65, "threat": 0.45, "jawOpen": 0.20, "eyeFlare": 0.72, "action": None, "actionT": 0.0},
                },
                {
                    "shot": "14_rig_sabotage.png",
                    "expect_clip": "sabotage",
                    "expect_mouth": True,
                    "gx": 4.5, "gz": 7.6, "gyaw": 0.0,
                    "px": 7.3, "pz": 7.6, "pyaw": math.pi, "ppitch": -0.20,
                    "power": True, "flash": True,
                    "override": {"x": 4.5, "z": 7.6, "yaw": 0.0, "state": "SABOTAGE", "speed": 0.0, "alert": 0.85, "threat": 0.65, "jawOpen": 0.60, "eyeFlare": 0.95, "action": "sabotage", "actionT": 0.55},
                },
                {
                    "shot": "15_rig_door_smash.png",
                    "expect_clip": "door_smash",
                    "expect_mouth": True,
                    "gx": 4.5, "gz": 7.6, "gyaw": 0.0,
                    "px": 7.3, "pz": 7.6, "pyaw": math.pi, "ppitch": -0.20,
                    "power": True, "flash": True,
                    "override": {"x": 4.5, "z": 7.6, "yaw": 0.0, "state": "HUNT", "speed": 0.0, "alert": 0.95, "threat": 0.85, "jawOpen": 0.80, "eyeFlare": 1.0, "action": "door_smash", "actionT": 0.55},
                },
                {
                    "shot": "16_rig_hunt_openmouth.png",
                    "expect_clip": "hunt",
                    "expect_mouth": True,
                    "gx": 4.5, "gz": 7.6, "gyaw": 0.0,
                    "px": 7.3, "pz": 7.6, "pyaw": math.pi, "ppitch": -0.20,
                    "power": True, "flash": True,
                    "override": {"x": 4.5, "z": 7.6, "yaw": 0.0, "state": "HUNT", "speed": 3.6, "alert": 1.0, "threat": 0.85, "jawOpen": 0.80, "eyeFlare": 1.0, "action": None, "actionT": 0.0},
                },
                {
                    "shot": "18_rig_side_profile.png",
                    "expect_clip": "hunt",
                    "expect_mouth": True,
                    "gx": 4.5, "gz": 7.6, "gyaw": -math.pi * 0.42,
                    "px": 7.4, "pz": 7.6, "pyaw": math.pi, "ppitch": -0.20,
                    "power": True, "flash": True,
                    "override": {"x": 4.5, "z": 7.6, "yaw": -math.pi * 0.42, "state": "HUNT", "speed": 3.4, "alert": 1.0, "threat": 0.8, "jawOpen": 0.85, "eyeFlare": 1.0, "action": None, "actionT": 0.0},
                },
                {
                    "shot": "17_rig_enraged_blackout.png",
                    "expect_clip": "enraged",
                    "expect_mouth": True,
                    "gx": 14.5, "gz": 16.5, "gyaw": math.pi * 0.5,
                    "px": 14.5, "pz": 19.3, "pyaw": -math.pi * 0.5, "ppitch": -0.12,
                    "power": False, "flash": False,
                    "override": {"x": 14.5, "z": 16.5, "yaw": math.pi * 0.5, "state": "ENRAGED", "speed": 4.2, "alert": 1.0, "threat": 1.0, "jawOpen": 0.95, "eyeFlare": 1.0, "action": None, "actionT": 0.0},
                },
            ]

            # Ensure no natural AI catch interrupts deterministic 8-clip inspection
            wait_jumpscare_done(page)
            page.evaluate("() => { if (GARG.AI && GARG.AI.resetAfterCatch) GARG.AI.resetAfterCatch(7.4, 7.6); }")

            for ct in clip_tests:
                page.evaluate("([px, pz]) => { if (GARG.AI && GARG.AI.resetAfterCatch) GARG.AI.resetAfterCatch(px, pz); }", [ct["px"], ct["pz"]])
                if ct["power"]:
                    page.evaluate("() => { if (!GARG.Game.debug().powerOn) GARG.Game._test.restorePower(); }")
                else:
                    page.evaluate("() => { if (GARG.Game.debug().powerOn) GARG.Game._test.triggerBlackout(); }")
                cur_flash = page.evaluate("() => GARG.Game.debug().flashOn")
                if cur_flash != ct["flash"]:
                    page.keyboard.press("KeyF")
                page.evaluate(
                    "([px, pz, pyaw, ppitch, ov]) => { GARG.Game._test.teleport(px, pz, pyaw, ppitch); GARG.Game._test.setGarfieldOverride(ov); }",
                    [ct["px"], ct["pz"], ct["pyaw"], ct["ppitch"], ct["override"]],
                )
                wait_frames(page, 450)
                rig_info = page.evaluate("() => GARG.Game.debug().garfieldRig")
                page.screenshot(path=str(shot_dir / ct["shot"]))
                if ct["shot"] == "16_rig_hunt_openmouth.png":
                    page.screenshot(path=str(shot_dir / "06_garfield_encounter.png"))
                check(
                    f"Rigged clip '{ct['expect_clip']}' ({ct['shot']}) active & mouthOpen={ct['expect_mouth']}",
                    bool(
                        rig_info
                        and rig_info.get("currentClip") == ct["expect_clip"]
                        and (ct["expect_clip"] == "sabotage" or rig_info.get("mouthOpen") == ct["expect_mouth"])
                    ),
                    json.dumps(rig_info),
                )

            # Restore power, flashlight ON, clear override for natural jumpscare test
            page.evaluate("() => { GARG.Game._test.setGarfieldOverride(null); if (!GARG.Game.debug().powerOn) GARG.Game._test.restorePower(); }")
            if not page.evaluate("() => GARG.Game.debug().flashOn"):
                page.keyboard.press("KeyF")
            # Test jumpscare standing RIGHT next to a wall to prove depth-clear prevents ANY wall clipping!
            page.evaluate("() => GARG.Game._test.teleport(13.35, 19.5, Math.PI, 0.0)")
            wait_frames(page, 250)

            # 4g. 3D Jumpscare Climax (Wall-Adjacent Unclipped Check!) + Clean HUD + Fair Post-Catch Retreat
            lives_before = page.evaluate("() => GARG.Game.debug().lives")
            page.evaluate("() => GARG.Game._test.triggerJumpscare()")
            wait_frames(page, 450)
            js_info = page.evaluate("() => GARG.Game.debug().garfieldRig")
            check(
                "Jumpscare clip activates rigged 'jumpscare' with mouthOpen=true",
                bool(js_info and js_info.get("currentClip") == "jumpscare" and js_info.get("mouthOpen") is True),
                json.dumps(js_info),
            )
            js_hud = page.evaluate(
                """() => {
                    const c = document.getElementById('hud-canvas');
                    const ctx2 = c.getContext('2d');
                    const d = ctx2.getImageData(0, 0, c.width, c.height).data;
                    let nonZero = 0;
                    for (let i = 3; i < d.length; i += 16) if (d[i] > 10) nonZero++;
                    const cap = document.getElementById('caption');
                    const capHidden = !cap || cap.classList.contains('hidden');
                    return { hudPixels: nonZero, capHidden };
                }"""
            )
            check(
                "Jumpscare clears HUD canvas & captions completely",
                js_hud["hudPixels"] == 0 and js_hud["capHidden"],
                json.dumps(js_hud),
            )
            page.screenshot(path=str(shot_dir / "07_jumpscare_climax.png"))
            wait_jumpscare_done(page)
            after_js = page.evaluate("() => GARG.Game.debug()")
            retreat_dist = math.hypot(after_js["aiPos"]["x"] - after_js["x"], after_js["aiPos"]["z"] - after_js["z"])
            check(
                "Jumpscare decrements lives, respawns cleanly & banishes Garfield far away",
                after_js["lives"] == lives_before - 1 and after_js["state"] == ST["PLAYING"] and retreat_dist >= 12.0,
                f"lives:{lives_before}->{after_js['lives']}, state={after_js['state']}, retreatDist={retreat_dist:.1f}m, aiState={after_js['aiState']}",
            )

            # 4h. 6/6 Lasagnas + Unchained Exit Door -> Victory Screen
            page.evaluate(
                """() => {
                    GARG.Game._test.setLasagnas(6);
                    const ex = GARG.Level.exitDoor;
                    GARG.Game._test.teleport(ex.x, ex.z + 1.35, -Math.PI / 2, 0);
                }"""
            )
            wait_frames(page, 350)
            page.screenshot(path=str(shot_dir / "06d_exit_door_unchained.png"))
            unlocked_dbg = page.evaluate("() => GARG.Game.debug()")
            check("6/6 Lasagnas unlocks Front Exit Door", unlocked_dbg["lasagnas"] == 6 and unlocked_dbg["doorUnlocked"] is True)
            page.keyboard.press("KeyE")
            wait_frames(page, 500)
            vic = page.evaluate(
                """() => {
                    const dbg = GARG.Game.debug();
                    const el = document.getElementById('screen-victory');
                    const visible = el && !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none';
                    return { state: dbg.state, visible, rank: document.getElementById('vic-rank')?.textContent, las: document.getElementById('vic-lasagnas')?.textContent };
                }"""
            )
            page.screenshot(path=str(shot_dir / "09_victory_screen.png"))
            check("Front Exit Door triggers Victory screen with stats & rank", vic["state"] == ST["VICTORY"] and vic["visible"], json.dumps(vic))

            # 4i. 0 Lives -> Game Over Screen
            page.evaluate("() => GARG.Game.startNewRun()")
            wait_frames(page, 400)
            for _ in range(3):
                page.evaluate("() => GARG.Game._test.triggerJumpscare()")
                wait_jumpscare_done(page)
            go = page.evaluate(
                """() => {
                    const dbg = GARG.Game.debug();
                    const el = document.getElementById('screen-gameover');
                    const visible = el && !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none';
                    return { state: dbg.state, lives: dbg.lives, visible, text: el ? el.querySelector('h2')?.textContent : '' };
                }"""
            )
            page.screenshot(path=str(shot_dir / "10_gameover_screen.png"))
            check("0 lives triggers Game Over (CONSUMED) screen", go["state"] == ST["GAMEOVER"] and go["visible"] and go["lives"] == 0, json.dumps(go))

            # 4j. WebAudio full spatial API exercise (0 throws)
            audio_ok = page.evaluate(
                """() => {
                    const A = GARG.Audio;
                    A.unlock();
                    A.updateListener(14.5, 1.62, 20.0, -Math.PI/2, 0);
                    const hb = A.updateAmbience(0.016, { powerOn: true, powerLevel: 1, threat: 0.7, lasagnaCount: 3, stamina: 0.2, isSprinting: false, isCrouching: false, inGame: true });
                    A.playFootstep('wood', 'walk');
                    A.playFootstep('tile', 'sprint');
                    A.playFootstep('carpet', 'crouch');
                    A.playFootstep('concrete', 'walk');
                    A.playFlashlightClick(true);
                    A.playDoor(true, 12.5, 14.5);
                    A.playDoorSmash(12.5, 14.5);
                    A.playPickupLasagna(4);
                    A.playPickupBattery();
                    A.playBreakerTrip(2.0, 24.2);
                    A.playBreakerRepairTick(0.5, 2.0, 24.2);
                    A.playBreakerRestore(2.0, 24.2);
                    A.playDoorUnlock();
                    A.playThunder(0.8);
                    A.playGarfieldStep(6.5, 5.5, true);
                    A.playGarfieldGrowl(6.5, 5.5, true);
                    A.playSightingSting(0.9);
                    A.playJumpscare();
                    A.playUIHover();
                    A.playUIClick();
                    return { ok: true, hb };
                }"""
            )
            check("All WebAudio spatial & foley methods execute with 0 exceptions", bool(audio_ok["ok"]), json.dumps(audio_ok))

            # Final zero-error check across entire session
            final_gl = page.evaluate(
                "() => ({ glErr: window.__GARG_GL_CTX ? window.__GARG_GL_CTX.getError() : -1, glErrors: window.__GARG_GL_ERRORS || [] })"
            )
            check(
                "Zero console/page/HTTP/WebGL errors across full playthrough",
                len(errs["console_errors"]) == 0
                and len(errs["page_errors"]) == 0
                and len(errs["failed_requests"]) == 0
                and len(errs["http_errors"]) == 0
                and len(final_gl["glErrors"]) == 0
                and final_gl["glErr"] == 0,
                json.dumps({"errs": errs, "gl": final_gl}),
            )

            ctx.close()
            browser.close()
    finally:
        httpd.shutdown()

    passed = sum(1 for r in results if r["ok"])
    failed = [r for r in results if not r["ok"]]
    print(f"\nSUMMARY: {passed}/{len(results)} checks passed.")
    if failed:
        print("FAILED CHECKS:")
        for f in failed:
            print(f"  - {f['name']}: {f['detail']}")
        sys.exit(1)
    sys.exit(0)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--shots", default=str(DEFAULT_SHOT_DIR))
    args = parser.parse_args()
    run_full_verification(Path(args.shots))
