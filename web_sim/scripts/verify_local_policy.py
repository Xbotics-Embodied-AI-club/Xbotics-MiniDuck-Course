"""Real-browser check of trying one's own policy in the simulator: `.mdp` files dropped on the page or picked, and .onnx.

    CHROME=<browser> ANGLE=gl-egl uv run --with playwright python web_sim/scripts/verify_local_policy.py <output dir> [walk|moves|errors|onnx|layout …]

CHROME can be left out where Playwright has its own. ANGLE is what Chrome draws with: gl-egl or vulkan for a graphics
card. Without one leave it out; drawn in software the simulation runs at about a fifth of its speed, too slow for the
phone's commands to keep the duck going.
Runs on the built site (`npm run build`), served the way GitHub Pages does it (plain files under a sub-path) and by
`serve.py`. The files are the shipped ones in `policies/`; they are dropped with the browser's own drag events, so that
the page gets real files at a real place. What it checks:
  walk    The walking policy dropped beside the 3D view takes over walking and nothing else, and the page says so. The duck
          walks with it as it does with the shipped .onnx, the same policy before it was turned into int8: by keyboard on
          the plain site, and told to go 0.3 m/s by a phone with `serve.py`. Backward the keyboard goes slower.
  moves   All six files at once: every move is done by its file; one click brings the shipped policies back.
  errors  A file under a meaningless name is tried as a walk with a warning. What cannot run is refused with the reason,
          and the duck keeps what it had.
  onnx    An .onnx, alone or with its .json, still runs the whole duck, and gives way to an .mdp.
  layout  However long the file name and narrow the window: no button leaves the window or breaks into two lines, and the
          name stays within its frame.
"""
from __future__ import annotations

import json
import math
import os
import socket
import subprocess
import sys
import time
from collections.abc import Callable
from functools import partial
from pathlib import Path

from playwright.sync_api import Page, sync_playwright

from verify_dance_browser import CHROME, DIST_DIR, WEB_SIM_DIR, start_plain_static_server

POLICIES = WEB_SIM_DIR.parent / "policies" / "2026-11-26-hd1910"
WALK = POLICIES / "velstand-slope" / "velstand-flat.mdp"
SIX = {
    "standup": POLICIES / "standup-slope" / "standup.mdp",
    "velstand-flat": WALK,
    "sitstand": POLICIES / "sitstand" / "sitstand.mdp",
    "ground-pick": POLICIES / "ground-pick" / "ground-pick.mdp",
    "ball-kick": POLICIES / "ball-kick" / "ball-kick.mdp",
    "roulade": POLICIES / "roulade" / "roulade.mdp",
}
SIM = "window.__MINIDUCK_SIM__"
ANGLE = os.environ.get("ANGLE", "swiftshader")


class Simulator:
    """One open page of the simulator, and what went wrong in it."""

    def __init__(self, page: Page, url: str, out: Path):
        self.page, self.out = page, out
        self.problems: list[str] = []
        # The page asks the server whether it can relay a phone; "404" is how a plain site says no.
        expected = ("/favicon.ico", f"/{DIST_DIR.name}/api/sim/info?room=default")
        ours = lambda url: not url.endswith(expected)  # noqa: E731
        page.on("pageerror", lambda e: self.problems.append(str(e)))
        page.on("console", lambda m: self.problems.append(m.text) if m.type == "error" and ours(m.location.get("url", "")) else None)
        page.on("response", lambda r: self.problems.append(f"{r.status} {r.url}") if r.status >= 400 and ours(r.url) else None)
        page.goto(url, wait_until="domcontentloaded")
        page.wait_for_selector("#boot-mask.hidden", state="attached", timeout=60000)
        page.wait_for_function(f"{SIM}.getState()?.state === 'STANDING'", timeout=30000)
        self.url = page.url

    def state(self) -> dict:
        return self.page.evaluate(f"(() => {{ const s = {SIM}.getState(); return {{ time: s.time, state: s.state, slot: s.activeSlot, gz: s.projGravity[2], vx: s.cmdVel[0] }}; }})()")

    def until(self, condition: str, timeout_s: float = 90) -> None:
        """Wait for a condition on the state `s`."""
        self.page.wait_for_function(f"(() => {{ const s = {SIM}.getState(); return s && ({condition}); }})()", timeout=timeout_s * 1000)

    def let(self, seconds: float) -> None:
        self.until(f"s.time >= {self.state()['time'] + seconds}")

    def drag(self, files: list[Path], x: float, y: float) -> None:
        """Bring files from outside the browser over the page, without letting go."""
        self.cdp = self.page.context.new_cdp_session(self.page)
        self.held = {"x": x, "y": y, "data": {"items": [], "files": [str(f) for f in files], "dragOperationsMask": 1}}
        for step in ("dragEnter", "dragOver"):
            self.cdp.send("Input.dispatchDragEvent", {"type": step, **self.held})

    def drop(self) -> None:
        self.cdp.send("Input.dispatchDragEvent", {"type": "drop", **self.held})

    def pick(self, *files: Path) -> None:
        self.page.set_input_files("#file-picker", [str(f) for f in files])

    def chips(self) -> list[str]:
        return self.page.evaluate("[...document.querySelectorAll('.local-chip')].filter((e) => e.offsetWidth > 0).map((e) => e.textContent)")

    def lit(self) -> list[str]:
        return self.page.evaluate("[...document.querySelectorAll('.local-chip.on')].map((e) => e.textContent)")

    def toast(self, part: str) -> str:
        self.page.wait_for_function("(part) => { const t = document.getElementById('hud-toast'); return t.classList.contains('show') && t.textContent.includes(part); }", arg=part, timeout=20000)
        return self.page.inner_text("#hud-toast")

    def badge(self) -> str:
        return self.page.inner_text("#policy-badge")

    def shot(self, name: str) -> None:
        self.until("s.time >= 1")                                                  # the curves start afresh with every policy
        self.page.screenshot(path=str(self.out / f"{name}.png"))

    def watch(self) -> None:
        """Note down the walk as it goes on: where the duck is, and whether it stays on its feet."""
        self.page.evaluate(f"""() => {{
          window.__walk = [];
          window.__watch = setInterval(() => {{ const s = {SIM}.getState(), [x, y] = {SIM}.getTrunkPos();
            window.__walk.push([s.time, x, y, s.projGravity[2], s.state, s.cmdVel[0], s.eulerDeg[2]]); }}, 50);
        }}""")

    def walked(self) -> dict:
        track = self.page.evaluate("(() => { clearInterval(window.__watch); return window.__walk; })()")
        steady = [p for p in track if p[4] == "WALKING" and p[0] >= track[-1][0] - 4.0]     # before, it is still picking up speed
        seconds, dx, dy = (steady[-1][i] - steady[0][i] for i in range(3))                     # it sets off facing along x
        return {"asked_m_s": sorted({round(p[5], 3) for p in steady}), "went_m_s": round(math.copysign(math.hypot(dx, dy), dx) / seconds, 3),
                "turned_deg": round((track[-1][6] - track[0][6] + 180) % 360 - 180, 1), "seconds": round(seconds, 2),
                "worst_gz": round(max(p[3] for p in track), 3), "states": sorted({p[4] for p in track})}


def walked_well(asked: float, done: dict) -> dict:
    assert done["asked_m_s"] == [asked] and done["went_m_s"] * asked > 0, done
    assert done["worst_gz"] < -0.95 and set(done["states"]) <= {"STANDING", "WALKING"}, done
    assert abs(done["turned_deg"]) < math.degrees(0.5 / 1.5), done                  # beyond, heading hold steers no harder
    return done


def walked_alike(asked: float, shipped: dict, dropped: dict) -> dict:
    walked_well(asked, shipped)
    walked_well(asked, dropped)
    # Rounding to int8 changes the single step a little and the gait not at all: one walk differs by some 3 % from the next.
    assert abs(dropped["went_m_s"] / shipped["went_m_s"] - 1) < 0.1, (shipped, dropped)
    return {"shipped .onnx": shipped, "dropped .mdp": dropped}


def walk(plain: Simulator, served: Simulator) -> dict:
    def walk_for_a_while(sim: Simulator, vx: float, go: Callable, stop: Callable, shot: str = "") -> dict:
        sim.page.evaluate(f"{SIM}.reset('standing')")
        sim.watch()
        go()
        sim.until(f"s.state === 'WALKING' && Math.abs(s.cmdVel[0] - {vx}) < 0.005")
        sim.let(5.5)
        if shot:
            assert sim.lit() == ["行走：velstand-flat.mdp（int8）"] and "velstand-flat.mdp（int8）" in sim.badge(), sim.badge()
            sim.shot(shot)
        done = sim.walked()
        stop()
        sim.until("s.state === 'STANDING'")
        return done

    keys = plain.page.keyboard
    by_keyboard = partial(walk_for_a_while, plain, 0.35, lambda: keys.down("w"), lambda: keys.up("w"))
    served.page.evaluate("""() => {                                  // what the phone page sends while its stick is held
      window.__stick = 0;
      const ws = new WebSocket(location.origin.replace("http", "ws") + "/ws/remote?role=controller&room=default");
      ws.onopen = () => setInterval(() => ws.send(JSON.stringify({ type: "cmd", vx: window.__stick, vy: 0, wz: 0, headPitch: 0, headYaw: 0 })), 60);
    }""")
    by_phone = partial(walk_for_a_while, served, 0.3, lambda: served.page.evaluate("window.__stick = 0.3"), lambda: served.page.evaluate("window.__stick = 0"))

    keyboard_shipped = by_keyboard()
    # Dropped on the curves at the right: outside the 3D view, where the browser used to leave the page to open the file.
    plain.drag([WALK], 1150, 420)
    plain.page.wait_for_selector("#drop-overlay.show")
    assert ".mdp" in plain.page.inner_text("#drop-overlay") and ".onnx" in plain.page.inner_text("#drop-overlay")
    plain.shot("01_drop_velstand-flat")
    plain.drop()
    toast = plain.toast("「行走」换成了 velstand-flat.mdp")
    assert plain.page.url == plain.url and not plain.page.is_visible("#drop-overlay")
    assert plain.chips() == ["行走：velstand-flat.mdp（int8）"] and plain.lit() == [], plain.chips()
    assert plain.badge() == "当前策略：站立 / 起身", plain.badge()                  # standing is not its job
    plain.shot("02_loaded")

    keyboard = walked_alike(0.35, keyboard_shipped, by_keyboard("03_walking_by_keyboard"))
    keyboard["dropped .mdp, back"] = walked_well(-0.25, walk_for_a_while(plain, -0.25, lambda: keys.down("s"), lambda: keys.up("s")))

    phone_shipped = by_phone()
    served.pick(WALK)
    served.toast("「行走」换成了 velstand-flat.mdp")
    phone = walked_alike(0.3, phone_shipped, by_phone("04_walking_0.3"))
    return {"toast": toast, "keyboard": keyboard, "phone": phone}


def moves(sim: Simulator) -> dict:
    sim.pick(*SIX.values())
    sim.toast("换成了")
    assert len(sim.chips()) == 6, sim.chips()
    seen = {}

    def doing(slot: str) -> None:
        sim.until(f"s.activeSlot === '{slot}'")
        sim.page.wait_for_function("(file) => document.querySelector('.local-chip.on')?.textContent.includes(file)", arg=SIX[slot].name)
        seen[slot] = sim.badge()
        assert f"{SIX[slot].name}（int8）" in seen[slot], seen

    doing("standup")
    sim.shot("05_all_six")
    sim.page.keyboard.down("w")
    doing("velstand-flat")
    sim.page.keyboard.up("w")
    sim.until("s.state === 'STANDING'")
    sim.page.click("#btn-sit")
    doing("sitstand")
    sim.let(1.5)
    assert sim.state()["state"] == "SITTING"
    sim.page.click("#btn-stand")
    for button, slot in (("#btn-pick", "ground-pick"), ("#btn-kick", "ball-kick"), ("#btn-roll", "roulade")):
        sim.until("s.state === 'STANDING'")
        sim.let(1.2)                                                               # the board wants a second of standing first
        sim.page.click(button)
        doing(slot)
    sim.until("s.state === 'STANDING'")
    sim.let(1.0)
    after_roll = sim.state()
    assert after_roll["gz"] < -0.9, after_roll                                      # rolled over and up again

    sim.page.click("#btn-factory")
    sim.toast("出厂 6 技能")
    assert sim.chips() == [] and not sim.page.is_visible("#btn-factory")
    sim.until("s.state === 'STANDING'")
    sim.page.wait_for_function("document.getElementById('policy-badge').textContent === '当前策略：站立 / 起身'")
    return {"badges": seen}


def errors(sim: Simulator) -> dict:
    def refused(why: str, *files: Path) -> str:
        sim.pick(*files)
        text = sim.toast(why)
        assert sim.chips() == ["踢球：ball-kick.mdp（int8）"], sim.chips()          # what was loaded before stays
        return text

    sim.pick(SIX["ball-kick"])
    sim.toast("「踢球」换成了 ball-kick.mdp")
    flipped = bytearray(WALK.read_bytes())
    flipped[4000] ^= 1
    damaged = sim.out / "damaged.mdp"
    damaged.write_bytes(flipped)
    said = {
        "tracker": refused("舞蹈编舞台", POLICIES / "smimic" / "smimic.mdp"),
        "damaged": refused("CRC-32", damaged),
        "one of two damaged": refused("damaged.mdp", SIX["roulade"], damaged),
        "no policy": refused("请拖入 .mdp 或 .onnx", POLICIES / "ball-kick" / "ball-kick.json"),
    }
    sim.shot("06_refused")

    nameless = bytearray(WALK.read_bytes())
    nameless[40:56] = b"run07".ljust(16, b"\0")
    guess = sim.out / "run07.mdp"
    guess.write_bytes(nameless)
    sim.pick(guess)
    said["guess"] = sim.toast("看不出 run07.mdp 是哪个动作的策略，先当「行走」试")
    assert sim.chips() == ["踢球：ball-kick.mdp（int8）", "行走：run07.mdp（int8）"], sim.chips()
    sim.shot("07_guessed_as_walk")
    for made in (damaged, guess):
        made.unlink()
    return said


def onnx(sim: Simulator) -> dict:
    policy = next((POLICIES / "velstand-slope").glob("*.onnx"))
    said = {}
    sim.pick(SIX["ball-kick"])
    sim.toast("「踢球」换成了 ball-kick.mdp")
    sim.pick(policy, POLICIES / "velstand-slope" / "velstand-flat.json")
    said["with json"] = sim.toast("与配套 JSON 校验一致")
    assert sim.chips() == [f"全部动作：{policy.name}"] and sim.page.is_visible("#btn-factory"), sim.chips()
    sim.until("s.state === 'CUSTOM_POLICY'")
    sim.page.wait_for_function("document.getElementById('policy-badge').textContent.includes('自定义')")
    assert sim.lit() == sim.chips()
    sim.page.keyboard.down("w")
    sim.until("s.cmdVel[0] > 0.345")
    sim.let(1.5)
    assert sim.state()["gz"] < -0.95, sim.state()
    sim.shot("08_onnx_with_json")
    sim.page.keyboard.up("w")

    sim.pick(policy, POLICIES / "sitstand" / "sitstand.json")
    said["another's json"] = sim.toast("SHA-256")
    assert sim.state()["state"] == "CUSTOM_POLICY"
    sim.drag([policy], 400, 400)
    sim.page.wait_for_selector("#drop-overlay.show")
    sim.drop()
    said["alone"] = sim.toast("按出厂 velstand-flat 的 0.7 / 0.5 运行")          # what the file leaves out

    sim.pick(WALK)                                                                  # back to six moves, one of them ours
    sim.toast("「行走」换成了 velstand-flat.mdp")
    sim.until("s.state === 'STANDING'")
    assert sim.chips() == ["行走：velstand-flat.mdp（int8）"], sim.chips()
    return said


def layout(sim: Simulator) -> dict:
    def bar_heights() -> dict[int, int]:
        heights = {}
        for width in (1920, 1440, 1366, 1280, 1279, 1100, 800, 420):
            sim.page.set_viewport_size({"width": width, "height": 900})
            sim.page.wait_for_function(f"innerWidth === {width}")
            heights[width], wrong = sim.page.evaluate("""() => {
              const shown = (selector) => [...document.querySelectorAll(selector)].filter((e) => e.offsetWidth);
              const pane = document.querySelector('.viewport-pane').getBoundingClientRect().right;
              const bar = shown('.topbar span, .topbar button, .topbar a');
              return [document.querySelector('.topbar').offsetHeight, [
                ...bar.filter((e) => e.getBoundingClientRect().right > innerWidth), ...bar.filter((e) => e.offsetHeight > 32),
                ...shown('.local-chip, #btn-factory, #hud-toast').filter((e) => e.getBoundingClientRect().right > pane || e.scrollWidth > e.clientWidth),
              ].map((e) => e.textContent)];
            }""")
            assert wrong == [], (width, wrong)
        return heights

    shipped = bar_heights()
    long_name = sim.out / f"{'MiniDuck_Velocity_Flat_2026_12_24_' * 3}.mdp"          # nothing in it to break a line at
    long_name.write_bytes(WALK.read_bytes())
    sim.pick(long_name)
    sim.toast(long_name.name)
    long_name.unlink()
    sim.page.keyboard.down("w")
    sim.until("s.state === 'WALKING'")
    sim.page.wait_for_function("(name) => document.getElementById('policy-badge').textContent.includes(name)", arg=long_name.name)
    walking = bar_heights()
    assert walking == shipped, (shipped, walking)                                    # or the view would jump as the duck sets off
    return {"bar_height": walking}


def serve_py() -> tuple[subprocess.Popen, int]:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    server = subprocess.Popen([sys.executable, str(WEB_SIM_DIR / "scripts" / "serve.py"), "--host", "127.0.0.1", "--port", str(port), "--dist", str(DIST_DIR)],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(150):
        try:
            socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
            return server, port
        except OSError:
            time.sleep(0.2)
    raise RuntimeError("serve.py did not start")


def main() -> None:
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    wanted = sys.argv[2:] or ["walk", "moves", "errors", "onnx", "layout"]
    static, static_port = start_plain_static_server(DIST_DIR.parent)               # the site is at /dist/, as Pages has it at /<repo>/
    report: dict = {}
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROME if Path(CHROME).exists() else None,
                                    args=["--use-gl=angle", f"--use-angle={ANGLE}", "--enable-webgl", "--ignore-gpu-blocklist"])

        def simulator(url: str) -> Simulator:
            return Simulator(browser.new_context(viewport={"width": 1440, "height": 900}).new_page(), url, out)

        for name in wanted:
            started = time.monotonic()
            plain = simulator(f"http://127.0.0.1:{static_port}/{DIST_DIR.name}/index.html")
            opened = [plain]
            if name == "walk":
                server, port = serve_py()
                try:
                    opened.append(simulator(f"http://127.0.0.1:{port}/"))
                    report[name] = walk(*opened)
                finally:
                    server.terminate()
            else:
                report[name] = {"moves": moves, "errors": errors, "onnx": onnx, "layout": layout}[name](plain)
            for sim in opened:
                assert sim.problems == [], sim.problems
                sim.page.context.close()
            print(f"ok {name} ({time.monotonic() - started:.0f} s)", file=sys.stderr, flush=True)
        browser.close()
    static.shutdown()
    print(json.dumps(report, ensure_ascii=False, indent=2))
    (out / f"local_policy_{'_'.join(wanted)}.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
