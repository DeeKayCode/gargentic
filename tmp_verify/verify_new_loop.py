import os
import threading
import functools
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(".").resolve()
SHOT_DIR = Path(r"C:\Users\deeka\.gemini\antigravity\brain\a089cfad-83ee-46ba-b659-031a9ee0f65d\scratch\shots")
SHOT_DIR.mkdir(parents=True, exist_ok=True)


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass


def start_server():
    handler = functools.partial(QuietHandler, directory=str(ROOT))
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    return server, f"http://127.0.0.1:{port}/index.html"


def check(cond, msg):
    if not cond:
        raise AssertionError(f"ASSERT FAILED: {msg}")
    print(f"  PASS: {msg}")


def wait_frames(page, n=4):
    page.evaluate(
        """async (count) => {
            for (let i = 0; i < count; i++) {
                await new Promise(r => requestAnimationFrame(r));
            }
        }""",
        n,
    )


def run_suite(label, url, take_shots):
    print(f"\n=== [{label}] {url} ===")
    with sync_playwright() as p:
        browser = p.chromium.launch(
            headless=True,
            args=[
                "--use-gl=angle",
                "--use-angle=swiftshader",
                "--enable-webgl",
                "--enable-unsafe-swiftshader",
                "--ignore-gpu-blocklist",
                "--disable-dev-shm-usage",
            ],
        )
        page = browser.new_page(viewport={"width": 1280, "height": 720})
        console_errors = []
        page_errors = []
        page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: page_errors.append(str(e)))

        page.goto(url, wait_until="domcontentloaded")
        page.wait_for_function("() => window.GARG && GARG.Game && GARG.Game.debug().rendererOk === true", timeout=25000)
        wait_frames(page, 6)

        init_dbg = page.evaluate("() => GARG.Game.debug()")
        check(init_dbg["rendererOk"] is True, "WebGL2 rendererOk === true")
        check(
            init_dbg["garfieldRig"] and init_dbg["garfieldRig"]["ready"] is True and init_dbg["garfieldRig"]["boneCount"] == 19,
            "Rigged 3D Garfield loaded (19 bones)",
        )
        gl_err = page.evaluate("() => { const gl = document.getElementById('gl-canvas').getContext('webgl2'); return gl ? gl.getError() : -1; }")
        check(gl_err == 0, "gl.getError() === 0 on title screen")

        if take_shots:
            page.screenshot(path=str(SHOT_DIR / "01_title.png"))

        # Title -> Story -> Playing
        page.click("#btn-begin")
        page.wait_for_selector("#screen-story:not(.hidden)")
        wait_frames(page, 4)
        if take_shots:
            page.screenshot(path=str(SHOT_DIR / "02_story.png"))
        page.click("#btn-story-continue")
        wait_frames(page, 6)

        start_dbg = page.evaluate("() => GARG.Game.debug()")
        check(start_dbg["state"] == 2, "Game state PLAYING")
        check(start_dbg["ovenState"] == "COLLECTING", "Oven starts in COLLECTING")
        check(start_dbg["depositedTotal"] == 0 and start_dbg["requiredTotal"] == 8, "Recipe starts 0/8")
        check(start_dbg["timeLimit"] == 390 and 380 < start_dbg["timeRemaining"] <= 390, "Fair 6:30 countdown timer active")
        check(
            start_dbg["aiDebug"] and start_dbg["aiDebug"]["aggression"] <= 0.12 and start_dbg["aiDebug"]["directorPhase"] == "BUILDUP",
            "AI starts easy/calm in BUILDUP",
        )
        if take_shots:
            page.screenshot(path=str(SHOT_DIR / "03_foyer_hud.png"))

        # 1. Carrying 2 ingredients + HANDS FULL check + deposit at Kitchen Oven
        page.evaluate("() => { GARG.Game._test.parkGarfield(5.7, 15.8); GARG.Game._test.teleport(5.7, 15.8, -Math.PI / 2, -0.35); }")
        wait_frames(page, 4)
        if take_shots:
            page.screenshot(path=str(SHOT_DIR / "04_ingredients_dining.png"))
        page.keyboard.press("e")
        wait_frames(page, 3)
        dbg = page.evaluate("() => GARG.Game.debug()")
        check(dbg["carrying"] == ["pasta"], f"Picked up pasta (got {dbg['carrying']})")

        page.evaluate("() => GARG.Game._test.teleport(7.3, 15.8, -Math.PI / 2, -0.35)")
        wait_frames(page, 3)
        page.keyboard.press("e")
        wait_frames(page, 3)
        dbg = page.evaluate("() => GARG.Game.debug()")
        check(dbg["carrying"] == ["pasta", "cheese"], f"Picked up cheese (2/2 hands full, got {dbg['carrying']})")

        # Try picking up a 3rd item (tomato_1 at 6.5, 5.5) -> blocked!
        page.evaluate("() => { GARG.Game._test.parkGarfield(6.5, 6.8); GARG.Game._test.teleport(6.5, 6.8, -Math.PI / 2, -0.3); }")
        wait_frames(page, 3)
        if take_shots:
            page.screenshot(path=str(SHOT_DIR / "04b_hands_full_tomato.png"))
        page.keyboard.press("e")
        wait_frames(page, 3)
        dbg = page.evaluate("() => GARG.Game.debug()")
        check(len(dbg["carrying"]) == 2, "Cannot pick up 3rd item while hands full (2/2)")

        # Deposit at Kitchen Oven (10.7, 2.5, interactZ 3.3)
        page.evaluate("() => { GARG.Game._test.parkGarfield(10.7, 3.8); GARG.Game._test.teleport(10.7, 3.8, -Math.PI / 2, -0.25); }")
        wait_frames(page, 3)
        page.keyboard.press("e")
        wait_frames(page, 4)
        dbg = page.evaluate("() => GARG.Game.debug()")
        check(
            len(dbg["carrying"]) == 0 and dbg["depositedTotal"] == 2 and dbg["deposited"]["pasta"] == 1 and dbg["deposited"]["cheese"] == 1,
            f"Deposited 2 items at Kitchen Oven (got total={dbg['depositedTotal']})",
        )

        # 2. All 8 ingredients -> READY_TO_START -> Start Oven -> trips breaker + hungry!
        page.evaluate("() => { GARG.Game._test.parkGarfield(10.7, 3.8); GARG.Game._test.depositAllIngredients(); GARG.Game._test.teleport(10.7, 3.8, -Math.PI / 2, -0.25); }")
        wait_frames(page, 4)
        dbg = page.evaluate("() => GARG.Game.debug()")
        check(dbg["ovenState"] == "READY_TO_START" and dbg["depositedTotal"] == 8, "All 8 ingredients assembled -> READY_TO_START")
        if take_shots:
            page.screenshot(path=str(SHOT_DIR / "05_oven_ready.png"))

        page.keyboard.press("e")
        wait_frames(page, 6)
        dbg = page.evaluate("() => GARG.Game.debug()")
        check(dbg["ovenState"] == "BAKING", "Oven started -> BAKING")
        check(dbg["powerOn"] is False, "Starting oven tripped the light breaker!")
        check(dbg["aiDebug"]["garfieldHungry"] is True, "Starting oven made Garfield hungry!")
        bake_blackout = dbg["ovenBakeProgress"]
        wait_frames(page, 8)
        dbg_paused = page.evaluate("() => GARG.Game.debug()")
        check(abs(dbg_paused["ovenBakeProgress"] - bake_blackout) < 0.001, "Baking pauses while breaker is tripped")

        # Restore power -> glowing oven actively bakes!
        page.evaluate("() => { GARG.Game._test.parkGarfield(10.7, 4.1); GARG.Game._test.restorePower(); GARG.Game._test.teleport(10.7, 4.35, -Math.PI / 2, -0.34); }")
        wait_frames(page, 12)
        dbg_baking = page.evaluate("() => GARG.Game.debug()")
        check(dbg_baking["powerOn"] is True and dbg_baking["ovenBakeProgress"] > bake_blackout, "Power restored -> oven actively baking")
        if take_shots:
            page.screenshot(path=str(SHOT_DIR / "06_oven_baking.png"))

        # Finish baking -> steaming golden lasagna -> claim to win!
        page.evaluate("() => { GARG.Game._test.parkGarfield(10.7, 4.0); GARG.Game._test.finishBaking(); GARG.Game._test.teleport(10.7, 4.0, -Math.PI / 2, -0.22); }")
        wait_frames(page, 6)
        dbg = page.evaluate("() => GARG.Game.debug()")
        check(dbg["ovenState"] == "DONE", "Oven finished -> DONE")
        if take_shots:
            page.screenshot(path=str(SHOT_DIR / "07_oven_done_lasagna.png"))

        page.keyboard.press("e")
        wait_frames(page, 4)
        dbg = page.evaluate("() => GARG.Game.debug()")
        check(dbg["state"] == 5, "Claiming finished lasagna triggers VICTORY")
        if take_shots:
            page.wait_for_timeout(600)
            page.screenshot(path=str(SHOT_DIR / "08_victory.png"))

        # 3. Timer expiry -> TIME EXPIRED Game Over
        page.click("#btn-vic-again")
        wait_frames(page, 5)
        page.evaluate("() => GARG.Game._test.setTimeRemaining(0.05)")
        page.wait_for_function("() => GARG.Game.debug().state === 4", timeout=10000)
        wait_frames(page, 4)
        go_title = (page.text_content("#go-title") or "").strip()
        check(go_title == "TIME EXPIRED", f'Timer expiry triggers TIME EXPIRED screen (got "{go_title}")')
        if take_shots:
            page.screenshot(path=str(SHOT_DIR / "09_timeout_gameover.png"))

        # 4. Flashlight beam aggravation live check
        page.click("#btn-go-retry")
        wait_frames(page, 4)
        agg_res = page.evaluate(
            """() => {
                GARG.AI.start();
                const ps = { x: 8.5, z: 4.5, yaw: Math.PI, pitch: 0, isSprinting: false, isCrouching: false, flashOn: true, flashRange: 13.5, powerOn: true, timeFrac: 0.05, progressFrac: 0 };
                for (let i = 0; i < 80; i++) GARG.AI.update(0.1, ps);
                const afterDormant = GARG.AI.getDebugState().aggression;
                for (let i = 0; i < 18; i++) {
                    const gp = GARG.AI.getPos();
                    ps.yaw = Math.atan2(gp.z - ps.z, gp.x - ps.x);
                    GARG.AI.update(0.1, ps);
                }
                const afterBeam = GARG.AI.getDebugState().aggression;
                return { afterDormant, afterBeam, phase: GARG.AI.getDebugState().directorPhase };
            }"""
        )
        check(
            agg_res["afterBeam"] > agg_res["afterDormant"] + 0.15,
            f"Flashlight beam raises aggression ({agg_res['afterDormant']:.2f} -> {agg_res['afterBeam']:.2f}, {agg_res['phase']})",
        )

        # 5. Final error checks
        gl_err2 = page.evaluate("() => { const gl = document.getElementById('gl-canvas').getContext('webgl2'); return gl ? gl.getError() : -1; }")
        check(gl_err2 == 0, "gl.getError() === 0 after full loop")
        check(len(console_errors) == 0, f"0 console errors (got {len(console_errors)}: {console_errors})")
        check(len(page_errors) == 0, f"0 page errors (got {len(page_errors)}: {page_errors})")

        browser.close()


server, http_url = start_server()
try:
    run_suite("HTTP", http_url, take_shots=True)
    file_url = (ROOT / "index.html").as_uri()
    run_suite("FILE", file_url, take_shots=False)
    print("\nALL PLAYWRIGHT VERIFICATION CHECKS PASSED!")
finally:
    server.shutdown()
