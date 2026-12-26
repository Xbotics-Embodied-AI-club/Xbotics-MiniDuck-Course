"""Real Chromium browser E2E & desktop numerical parity verification for MiniDuck web_sim."""
from __future__ import annotations

import json
import logging
import os
import socket
import subprocess
import sys
import time
from pathlib import Path

import mujoco
from playwright.sync_api import sync_playwright

from deploy.cpu_duck import Observer, build_simulation, load_policy
from miniduck_sim.handover import POLICIES

WEB_SIM_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = WEB_SIM_DIR.parent
DIST_DIR = WEB_SIM_DIR / "dist"
SERVE_MJS = WEB_SIM_DIR / "scripts/serve.mjs"
SERVE_PY = WEB_SIM_DIR / "scripts/serve.py"
DEFAULT_OUT = REPO_ROOT / "result/web-sim-verify"
CHROME = os.environ.get("CHROME", "")  # another Chromium than the one this Playwright comes with


def _pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def start_relay_server(directory: Path, backend: str = "node") -> tuple[subprocess.Popen[str], int]:
    port = _pick_free_port()
    if backend == "py":
        cmd = [sys.executable, str(SERVE_PY), "--host", "127.0.0.1", "--port", str(port), "--dist", str(directory)]
    else:
        cmd = ["node", str(SERVE_MJS), "--host", "127.0.0.1", "--port", str(port), "--dist", str(directory)]
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    deadline = time.monotonic() + 8.0
    while time.monotonic() < deadline:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                return proc, port
        except OSError:
            time.sleep(0.05)
    proc.terminate()
    raise RuntimeError(f"relay server ({backend}) failed to start on port {port}")


def run_desktop_reference(steps: int) -> list[dict]:
    """Run exact desktop MuJoCo + Python BAM + standup ONNX for N control steps."""
    spec = mujoco.MjSpec.from_file(str(WEB_SIM_DIR / "public/miniduck/robot_physics.xml"))
    policy = load_policy(next((POLICIES / "standup-slope").glob("*.onnx")))
    duck = Observer(*build_simulation(policy.joint_names, spec), policy)
    trace = []
    for i in range(steps):
        seen, _ = duck.step()
        trace.append({
            "step": i,
            "obs": seen.tolist(),
            "jointPos": duck.data.qpos[duck.qpos_indices].tolist(),
            "jointTarget": duck.controller.q_target.tolist(),
            "trunkPos": duck.data.xpos[duck.trunk].tolist(),
        })
    return trace


def main() -> None:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    backend = "py" if "--py-server" in sys.argv[1:] else "node"
    out_dir = Path(args[0]) if args else DEFAULT_OUT
    out_dir.mkdir(parents=True, exist_ok=True)
    assert (DIST_DIR / "index.html").is_file(), f"Missing {DIST_DIR / 'index.html'}"

    # Desktop numerical reference (30 control steps = 0.6s = 120 physics substeps)
    desktop_trace = run_desktop_reference(30)

    server_proc, port = start_relay_server(DIST_DIR, backend=backend)
    url = f"http://127.0.0.1:{port}/"
    console_errors: list[str] = []
    page_errors: list[str] = []
    failed_requests: list[str] = []
    report: dict = {"url": url, "relay_backend": backend, "checks": {}}
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                headless=True,
                executable_path=CHROME or None,
                args=[
                    "--use-gl=angle",
                    "--use-angle=swiftshader",
                    "--enable-webgl",
                    "--ignore-gpu-blocklist",
                    "--autoplay-policy=no-user-gesture-required",
                ],
            )
            context = browser.new_context(viewport={"width": 1440, "height": 900})
            page = context.new_page()
            # A full Chrome asks every site for an icon; the page has none, which is not an error of ours.
            ours = lambda url: not url.endswith("/favicon.ico")  # noqa: E731
            page.on(
                "console",
                lambda msg: console_errors.append(msg.text)
                if msg.type == "error" and ours(msg.location.get("url", ""))
                else None,
            )
            page.on("pageerror", lambda err: page_errors.append(str(err)))
            page.on(
                "response",
                lambda r: failed_requests.append(f"{r.status} {r.url}")
                if r.status >= 400 and ours(r.url)
                else None,
            )

            t0 = time.monotonic()
            page.goto(url, wait_until="domcontentloaded", timeout=30000)
            page.wait_for_selector("#boot-mask.hidden", state="attached", timeout=30000)
            report["boot_seconds"] = round(time.monotonic() - t0, 2)

            # 1. Step-by-step numerical parity vs desktop MuJoCo + Python BAM
            web_trace = page.evaluate("window.__MINIDUCK_SIM__.runDeterministicCheck(30)")
            assert len(web_trace) == len(desktop_trace) == 30
            max_obs_diff = 0.0
            max_tgt_diff = 0.0
            max_trunk_z_diff = 0.0
            step0_obs_diff = 0.0
            step0_tgt_diff = 0.0
            for i, (wt, dt) in enumerate(zip(web_trace, desktop_trace, strict=True)):
                od = max(abs(a - b) for a, b in zip(wt["obs"], dt["obs"], strict=True))
                td = max(abs(a - b) for a, b in zip(wt["jointTarget"], dt["jointTarget"], strict=True))
                zd = abs(wt["trunkPos"][2] - dt["trunkPos"][2])
                if i == 0:
                    step0_obs_diff = od
                    step0_tgt_diff = td
                max_obs_diff = max(max_obs_diff, od)
                max_tgt_diff = max(max_tgt_diff, td)
                max_trunk_z_diff = max(max_trunk_z_diff, zd)
            report["checks"]["desktop_parity_30steps"] = {
                "step0_max_obs_diff": float(f"{step0_obs_diff:.3e}"),
                "step0_max_target_diff": float(f"{step0_tgt_diff:.3e}"),
                "steps30_max_obs_diff": float(f"{max_obs_diff:.3e}"),
                "steps30_max_target_diff": float(f"{max_tgt_diff:.3e}"),
                "steps30_max_trunk_z_diff_m": float(f"{max_trunk_z_diff:.3e}"),
            }
            assert step0_obs_diff < 1e-5, f"Step 0 obs mismatch: {step0_obs_diff}"
            assert step0_tgt_diff < 1e-4, f"Step 0 target mismatch: {step0_tgt_diff}"
            assert max_trunk_z_diff < 2e-3, f"30-step trunk z drift too large: {max_trunk_z_diff}"

            # 2. Standing stability + screenshot
            page.wait_for_function("window.__MINIDUCK_SIM__.getState()?.time >= 1.0", timeout=15000)
            st_stand = page.evaluate("window.__MINIDUCK_SIM__.getState()")
            assert st_stand["state"] == "STANDING"
            assert st_stand["projGravity"][2] < -0.92
            assert 5.5 <= st_stand["busVoltage"] <= 6.2
            # Verify all canvases (3D + 4 uPlots + obs-bars) exist and are non-empty
            canvas_check = page.evaluate(
                """() => {
                    const cs = Array.from(document.querySelectorAll('canvas'));
                    return cs.map(c => ({ w: c.width, h: c.height }));
                }"""
            )
            assert len(canvas_check) >= 6
            assert all(c["w"] > 100 and c["h"] > 40 for c in canvas_check)
            report["checks"]["standing"] = {
                "state": st_stand["state"],
                "activeSlot": st_stand["activeSlot"],
                "gz": round(st_stand["projGravity"][2], 4),
                "busVoltage": round(st_stand["busVoltage"], 3),
                "canvases": len(canvas_check),
            }
            page.screenshot(path=str(out_dir / "01_standing_imu.png"))

            # 3. Keyboard W -> WALKING -> release -> STANDING
            page.keyboard.down("w")
            page.wait_for_function(
                "window.__MINIDUCK_SIM__.getState()?.state === 'WALKING' && window.__MINIDUCK_SIM__.getState()?.cmdVel[0] >= 0.25",
                timeout=15000,
            )
            st_walk = page.evaluate("window.__MINIDUCK_SIM__.getState()")
            page.screenshot(path=str(out_dir / "02_walking_imu.png"))
            page.keyboard.up("w")
            assert st_walk["activeSlot"] == "velstand-flat"
            assert st_walk["projGravity"][2] < -0.8
            page.wait_for_function(
                "window.__MINIDUCK_SIM__.getState()?.state === 'STANDING'",
                timeout=15000,
            )
            st_stop = page.evaluate("window.__MINIDUCK_SIM__.getState()")
            report["checks"]["walk_and_stop"] = {
                "walk_cmdVx": round(st_walk["cmdVel"][0], 3),
                "walk_actVx": round(st_walk["actualVel"][0], 3),
                "walk_gz": round(st_walk["projGravity"][2], 4),
                "stopped_state": st_stop["state"],
            }

            # 4. Sit -> Rise -> STANDING
            page.click("#btn-sit")
            page.wait_for_function("window.__MINIDUCK_SIM__.getState()?.state === 'SITTING'", timeout=10000)
            t_sit = page.evaluate("window.__MINIDUCK_SIM__.getState().time")
            page.wait_for_function(f"window.__MINIDUCK_SIM__.getState().time >= {t_sit + 1.0}", timeout=10000)
            st_sit = page.evaluate("window.__MINIDUCK_SIM__.getState()")
            page.screenshot(path=str(out_dir / "03_sitting.png"))
            page.click("#btn-stand")
            page.wait_for_function("window.__MINIDUCK_SIM__.getState()?.state === 'STANDING'", timeout=15000)
            report["checks"]["sitstand"] = {
                "sat_slot": st_sit["activeSlot"],
                "risen": True,
            }

            # 5. Ball-kick skill (wait for SKILL_MIN_STAND_MS = 1.0 s after rising)
            t_stand = page.evaluate("window.__MINIDUCK_SIM__.getState().time")
            page.wait_for_function(f"window.__MINIDUCK_SIM__.getState().time >= {t_stand + 1.1}", timeout=15000)
            page.click("#btn-kick")
            page.wait_for_function("window.__MINIDUCK_SIM__.getState()?.state === 'SKILL'", timeout=10000)
            st_kick = page.evaluate("window.__MINIDUCK_SIM__.getState()")
            assert st_kick["activeSlot"] == "ball-kick"
            report["checks"]["ball_kick"] = {"state": st_kick["state"], "slot": st_kick["activeSlot"]}

            # 6. Prone fall -> auto recovery -> STANDING
            page.click("#btn-prone")
            page.wait_for_function("window.__MINIDUCK_SIM__.getState()?.state === 'FALLEN'", timeout=10000)
            page.wait_for_function("window.__MINIDUCK_SIM__.getState()?.state === 'RECOVERING'", timeout=15000)
            page.wait_for_function("window.__MINIDUCK_SIM__.getState()?.state === 'STANDING'", timeout=25000)
            st_rec = page.evaluate("window.__MINIDUCK_SIM__.getState()")
            report["checks"]["prone_recovery"] = {
                "recovered_state": st_rec["state"],
                "gz": round(st_rec["projGravity"][2], 4),
            }

            # 7. Phone remote (remote.html) WebSocket control E2E (factory 6 skills active)
            page.click("#btn-reset")
            page.wait_for_function("window.__MINIDUCK_SIM__.getState()?.state === 'STANDING'", timeout=10000)
            phone_ctx = browser.new_context(viewport={"width": 390, "height": 844}, has_touch=True)
            phone = phone_ctx.new_page()
            phone.on(
                "console",
                lambda msg: console_errors.append(f"[phone] {msg.text}")
                if msg.type == "error"
                else None,
            )
            phone.on("pageerror", lambda err: page_errors.append(f"[phone] {err}"))
            phone.goto(f"http://127.0.0.1:{port}/remote.html", wait_until="domcontentloaded")
            phone.wait_for_function(
                "document.getElementById('stxt')?.textContent?.includes('站立')",
                timeout=10000,
            )
            phone_status_text = phone.text_content("#stxt") or ""
            desktop_phone_btn = page.text_content("#btn-phone") or ""
            assert "手机已连" in desktop_phone_btn, f"Desktop did not show phone connected: {desktop_phone_btn}"
            phone.screenshot(path=str(out_dir / "04_phone_remote.png"))
            phone.click("#sit")
            page.wait_for_function(
                "window.__MINIDUCK_SIM__.getState()?.state === 'SITTING'",
                timeout=10000,
            )
            phone.click("#stand")
            page.wait_for_function(
                "window.__MINIDUCK_SIM__.getState()?.state === 'STANDING'",
                timeout=10000,
            )
            phone_ctx.close()
            report["checks"]["phone_remote_ws"] = {
                "desktop_badge": desktop_phone_btn,
                "phone_status": phone_status_text,
                "sit_and_stand_ok": True,
            }

            # 8. Mouth open visual screenshot + Sound button click + KaTeX math legend check
            page.click("#btn-mouth")
            page.wait_for_function("window.__MINIDUCK_SIM__.getState()?.mouthOpen === true", timeout=5000)
            page.wait_for_timeout(450)
            page.screenshot(path=str(out_dir / "05_mouth_open.png"))
            page.click("#btn-mouth")
            page.wait_for_function("window.__MINIDUCK_SIM__.getState()?.mouthOpen === false", timeout=5000)
            page.click("#sound-pad button:first-child")
            page.wait_for_timeout(150)
            katex_count = page.evaluate("document.querySelectorAll('.katex').length")
            assert katex_count >= 15, f"Expected KaTeX math elements >= 15, got {katex_count}"
            report["checks"]["katex_math_elements"] = katex_count
            # 9. Custom ONNX + JSON load, hash mismatch rejection, and bare ONNX fallback
            custom_res = page.evaluate(
                """async () => {
                    const [onnxResp, jsonResp] = await Promise.all([
                        fetch('./miniduck/policies/velstand-flat.onnx'),
                        fetch('./miniduck/policies/velstand-flat.json'),
                    ]);
                    const bytes = new Uint8Array(await onnxResp.arrayBuffer());
                    const jsonText = await jsonResp.text();

                    const r1 = await window.__MINIDUCK_SIM__.loadCustomPolicy(bytes, 'velstand-flat.onnx', jsonText);
                    const bad = JSON.parse(jsonText);
                    bad.hashes.onnx_sha256 = '0'.repeat(64);
                    let hashErr = null;
                    try {
                        await window.__MINIDUCK_SIM__.loadCustomPolicy(bytes, 'velstand-flat.onnx', JSON.stringify(bad));
                    } catch (e) {
                        hashErr = e.message;
                    }
                    const r3 = await window.__MINIDUCK_SIM__.loadCustomPolicy(bytes, 'bare_walk.onnx');
                    return {
                        pairedName: r1.config.name,
                        pairedWarnings: r1.warnings,
                        hashErr,
                        bareSkill: r3.config.skill,
                        bareLowpass: [r3.config.action.legs_alpha, r3.config.action.head_alpha],
                        bareWarnings: r3.warnings,
                    };
                }"""
            )
            assert custom_res["hashErr"]
            assert "SHA-256" in custom_res["hashErr"]
            assert custom_res["bareSkill"] == "walk"
            assert custom_res["bareLowpass"] == [0.7, 0.5]                    # as the .json says, which was not given
            report["checks"]["custom_onnx"] = custom_res

            # 10. Real `pyduck` SDK end-to-end control over /ws/pyduck + HTTP RPC
            page.evaluate("window.__MINIDUCK_SIM__.useFactoryPolicies()")
            page.click("#btn-reset")
            page.wait_for_function(
                "window.__MINIDUCK_SIM__.getState()?.state === 'STANDING' && window.__MINIDUCK_SIM__.getState()?.time >= 1.2",
                timeout=15000,
            )
            sdk_src = REPO_ROOT / "sdk" / "pyduck" / "src"
            if str(sdk_src) not in sys.path:
                sys.path.insert(0, str(sdk_src))
            import pyduck
            from pyduck.errors import DuckCommandError

            with pyduck.Duck.connect(f"http://127.0.0.1:{port}/", timeout=5.0) as duck:
                assert duck.is_sim is True
                assert duck.mode == "sim"
                page.wait_for_function(
                    "document.getElementById('btn-pyduck')?.textContent?.includes('pyduck 已连')",
                    timeout=5000,
                )
                pyduck_badge = page.text_content("#btn-pyduck") or ""

                st0 = duck.state.get()
                assert st0.state_name == "STANDING", f"Unexpected state: {st0.state_name}"
                assert st0.hardware_id == "2026-11-26-hd1910"
                assert st0.firmware_text == "1.0.0"
                assert st0.loop_hz == 50.0
                assert st0.battery_v is not None and 5.5 <= st0.battery_v <= 6.2
                assert st0.gravity[2] < -0.9
                assert st0.head_gravity is not None
                head_g_mag = sum(v * v for v in st0.head_gravity) ** 0.5
                assert 800.0 <= head_g_mag <= 1200.0

                # Servos snapshot + diagnostics + raw positions
                snap = duck.servos.snapshot()
                assert len(snap) == 15
                diag = duck.servos.diagnostics()
                assert diag.servo_count == 15 and diag.fault_total == 0
                raw_pos = duck.servos.raw_positions()
                assert all(raw_pos[sid] is not None for sid in range(1, 16))

                # Drive forward -> WALKING -> auto-ramp back to STANDING
                with duck.motion.drive() as drv:
                    drv.twist(vx=0.25)
                    st_walk = duck.state.wait_for(
                        lambda s: s.state_name == "WALKING" and s.command[0] >= 0.12,
                        timeout=8.0,
                        interval=0.1,
                    )
                    assert st_walk.command[0] >= 0.12
                    page.screenshot(path=str(out_dir / "06_pyduck_connected.png"))
                st_back = duck.state.wait_for(
                    lambda s: s.state_name == "STANDING", timeout=8.0, interval=0.1,
                )
                assert st_back.state_name == "STANDING"

                # Sit & stand via pyduck
                duck.motion.sit()
                duck.state.wait_for(lambda s: s.state_name == "SITTING", timeout=8.0)
                duck.motion.stand()
                duck.state.wait_for(lambda s: s.state_name == "STANDING", timeout=8.0)

                # Limp & stand via pyduck
                duck.motion.limp()
                st_limp = duck.state.wait_for(lambda s: s.state_name == "LIMP", timeout=5.0)
                assert st_limp.writable is True
                duck.motion.stand()
                duck.state.wait_for(lambda s: s.state_name == "STANDING", timeout=8.0)

                # ToF reads ball after spawning it in front of duck
                page.click("#btn-ball")
                page.wait_for_timeout(150)
                st_tof = duck.state.get()
                assert st_tof.tof_valid is True and st_tof.tof_mm is not None and 60 <= st_tof.tof_mm <= 400

                # Tune get/set + tune_deviated bit
                tune0 = duck.tune.get()
                orig_ws = tune0["walk_scale"]
                duck.tune.set(walk_scale=0.35)
                assert abs(duck.tune.get()["walk_scale"] - 0.35) < 1e-4
                assert duck.state.get().tune_deviated is True
                duck.tune.set(walk_scale=orig_ws)
                assert duck.state.get().tune_deviated is False

                # Sounds HTTP RPC
                snd_status = duck.sounds.status()
                assert snd_status.get("ready") is True
                assert duck.sounds.play("chirp").get("ok") is True

                # Real .mdp upload -> load -> list -> run -> event log verification
                src_mdp = REPO_ROOT / "policies/2026-11-26-hd1910/standup-slope/standup.mdp"
                assert src_mdp.is_file(), f"Missing {src_mdp}"
                mdp_bytes = bytearray(src_mdp.read_bytes())
                mdp_bytes[40:56] = b"simtest".ljust(16, b"\0")
                tmp_mdp = out_dir / "simtest.mdp"
                tmp_mdp.write_bytes(bytes(mdp_bytes))
                up_res = duck.policy.upload(tmp_mdp)
                assert up_res.get("ok") is True
                duck.policy.load("simtest")
                plist = duck.policy.list()
                assert any(p.name == "simtest" and p.source == 1 for p in plist)
                # Wait >=1s settled standing before PCMD RUN
                time.sleep(1.2)
                end_st = duck.policy.run("simtest", seconds=1.5, scale=1.0)
                assert end_st.state_name == "STANDING"
                hist_kinds = {e["kind"] for e in duck.state.history(20)}
                assert 14 in hist_kinds and 15 in hist_kinds, f"Missing POLICY_RUN/STOP in {hist_kinds}"
                tmp_mdp.unlink(missing_ok=True)

                # Hardware-only boundary guards raise clear Chinese DuckCommandError
                guarded = []
                for label, call in (
                    ("wifi", lambda: duck.wifi.status()),
                    ("records", lambda: duck.records.sessions()),
                    ("calib", lambda: duck.servos.enter_passive()),
                ):
                    try:
                        call()
                    except DuckCommandError as exc:
                        assert "网页仿真器" in exc.reason
                        guarded.append(label)
                assert guarded == ["wifi", "records", "calib"]

                report["checks"]["pyduck_bridge_e2e"] = {
                    "badge": pyduck_badge,
                    "hardware_id": st0.hardware_id,
                    "firmware": st0.firmware_text,
                    "tof_mm_with_ball": st_tof.tof_mm,
                    "mdp_loaded_and_ran": "simtest",
                    "events_recorded": sorted(hist_kinds),
                    "guarded_hw_only": guarded,
                }

            browser.close()
    finally:
        server_proc.terminate()
        server_proc.wait(timeout=5)
    report["console_errors"] = console_errors
    report["page_errors"] = page_errors
    report["failed_requests"] = failed_requests

    assert not console_errors, f"Console errors: {console_errors}"
    assert not page_errors, f"Page errors: {page_errors}"
    assert not failed_requests, f"Failed requests: {failed_requests}"

    out_json = out_dir / "browser_verification.json"
    out_json.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    logging.info("%s", json.dumps(report, ensure_ascii=False, indent=2))

if __name__ == "__main__":
    main()
