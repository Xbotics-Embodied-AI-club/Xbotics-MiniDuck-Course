"""Real Chromium E2E & SuperMimic NPZ compatibility verification for MiniDuck Dance Studio.

Serves `web_sim/dist/` via a plain static HTTP server (identical to GitHub Pages:
no COOP/COEP headers, no WebSocket relay) and verifies:
  1. Zero console errors, zero page errors, zero HTTP >= 400 requests.
  2. Demo choreography boots cleanly, renders 3D stage + waveform + blocks.
  3. Custom Pose Builder ("自捏姿势") updates live 3D pose with grounded feet and saves to timeline.
  4. Browser-exported `.npz` loads natively in Python `numpy.load()` and satisfies
     every SuperMimic `MotionLib` contract (6 fields, 50 Hz shapes, finite values, unit quats).
  5. The forward roll works both ways: handed to its own policy (default) and done by the tracker; the exported `.mdm`
     reads back with the desktop tool the way the firmware reads it.
  6. Screenshots are saved for visual inspection.
"""
from __future__ import annotations

import functools
import http.server
import json
import os
import socket
import sys
import threading
import time
from pathlib import Path

import numpy as np
from playwright.sync_api import sync_playwright

WEB_SIM_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(WEB_SIM_DIR.parent / "firmware" / "tools"))
from assets import read_motion_blob  # noqa: E402
DIST_DIR = WEB_SIM_DIR / "dist"
CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome")  # Playwright's own browser must match its exact version; any Chrome will do
DEFAULT_OUT = WEB_SIM_DIR.parent / "result/dance-studio-verify"
# Worst of 48 launches of the factory roll policy in this same physics.
# That policy is the roll accepted on the real robot.
MAX_ROLL_SWERVE_DEG = 8.5
MAX_ROLL_LEAN_DEG = 3.4
REQUIRED_FIELDS = {
    "root_pos": 3,
    "root_quat": 4,
    "root_lin_vel": 3,
    "root_ang_vel": 3,
    "joint_pos": 14,
    "joint_vel": 14,
}


def start_plain_static_server(directory: Path) -> tuple[http.server.ThreadingHTTPServer, int]:
    """Plain static server matching GitHub Pages (zero custom headers, zero relay)."""
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(directory))
    # Pick ephemeral port
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        port = int(s.getsockname()[1])

    class QuietServer(http.server.ThreadingHTTPServer):
        allow_reuse_address = True

    class QuietHandler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(directory), **kwargs)

        def log_message(self, format: str, *args) -> None:
            pass

    del handler
    srv = QuietServer(("127.0.0.1", port), QuietHandler)
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()
    return srv, port


def verify_npz_bytes(npz_path: Path) -> dict:
    with np.load(npz_path) as z:
        keys = sorted(z.files)
        for k, width in REQUIRED_FIELDS.items():
            assert k in z.files, f"Missing SuperMimic field: {k}"
            arr = z[k]
            assert arr.dtype == np.float32, f"{k} dtype {arr.dtype} != float32"
            assert arr.ndim == 2 and arr.shape[1] == width, f"{k} bad shape {arr.shape}"
            assert np.all(np.isfinite(arr)), f"{k} has NaN/Inf"
        n = int(z["joint_pos"].shape[0])
        assert n >= 100, f"Too few frames: {n}"
        for k in REQUIRED_FIELDS:
            assert z[k].shape[0] == n, f"Frame count mismatch on {k}"
        assert "beak_pos" in z.files and z["beak_pos"].shape == (n,)

        qnorm = np.linalg.norm(z["root_quat"], axis=-1)
        max_q_err = float(np.max(np.abs(qnorm - 1.0)))
        assert max_q_err < 1e-4, f"Non-unit quaternion: max error {max_q_err}"
        min_z = float(z["root_pos"][:, 2].min())
        max_z = float(z["root_pos"][:, 2].max())
        assert 0.03 <= min_z <= 0.25 and max_z <= 0.40, f"Root z out of plausible bounds: [{min_z}, {max_z}]"

        # Check planar continuity across frame transitions
        dxy = np.linalg.norm(np.diff(z["root_pos"][:, :2], axis=0), axis=-1)
        max_step_xy = float(dxy.max())
        assert max_step_xy < 0.04, f"Discontinuous planar jump: {max_step_xy:.4f} m/frame"

        # Regression guard: post-roulade settled window (12.2s..12.8s = frames 610..640) must keep head straight
        post_roll_yaw_deg = float(np.abs(np.rad2deg(z["joint_pos"][610:640, 7])).max())
        post_roll_roll_deg = float(np.abs(np.rad2deg(z["joint_pos"][610:640, 8])).max())
        assert post_roll_yaw_deg < 10.0, f"Post-roulade head yaw tilted: {post_roll_yaw_deg:.1f} deg"
        assert post_roll_roll_deg < 10.0, f"Post-roulade head roll tilted: {post_roll_roll_deg:.1f} deg"

        return {
            "keys": keys,
            "frames": n,
            "duration_s": round(n / 50.0, 2),
            "bytes": npz_path.stat().st_size,
            "max_quat_norm_err": float(f"{max_q_err:.3e}"),
            "root_z_range": [round(min_z, 4), round(max_z, 4)],
            "max_step_xy_m": round(max_step_xy, 4),
            "post_roulade_max_head_yaw_deg": round(post_roll_yaw_deg, 2),
            "post_roulade_max_head_roll_deg": round(post_roll_roll_deg, 2),
        }


def main() -> None:
    out_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_OUT
    out_dir.mkdir(parents=True, exist_ok=True)
    assert (DIST_DIR / "dance.html").is_file(), f"Missing {DIST_DIR / 'dance.html'}"

    srv, port = start_plain_static_server(DIST_DIR)
    url = f"http://127.0.0.1:{port}/dance.html"
    console_errors: list[str] = []
    page_errors: list[str] = []
    failed_requests: list[str] = []
    report: dict = {"url": url, "checks": {}}

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                headless=True,
                executable_path=CHROME if Path(CHROME).exists() else None,
                args=[
                    "--use-gl=angle",
                    "--use-angle=swiftshader",
                    "--enable-webgl",
                    "--ignore-gpu-blocklist",
                    "--autoplay-policy=no-user-gesture-required",
                ],
            )
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            # A full Chrome asks every site for an icon; the page has none, which is not an error of ours.
            ours = lambda url: not url.endswith("/favicon.ico")  # noqa: E731
            page.on("console", lambda m: console_errors.append(m.text)
                    if m.type == "error" and ours(m.location.get("url", "")) else None)
            page.on("pageerror", lambda e: page_errors.append(str(e)))
            page.on(
                "response",
                lambda r: failed_requests.append(f"{r.status} {r.url}") if r.status >= 400 and ours(r.url) else None,
            )

            all_urls: list[str] = []
            page.on("request", lambda r: all_urls.append(r.url))
            t0 = time.monotonic()
            page.goto(url, wait_until="domcontentloaded", timeout=30000)
            page.wait_for_selector("#boot-mask.hidden", state="attached", timeout=30000)
            boot_urls = list(all_urls)
            page.wait_for_timeout(400)
            report["boot_seconds"] = round(time.monotonic() - t0, 2)

            # Verify Stage-1 fast boot did NOT download heavy WASM/ONNX/STL payloads!
            heavy_at_boot = [
                u for u in boot_urls
                if u.endswith((".wasm", ".onnx", ".stl")) or "/col_meshes" in u
            ]
            assert not heavy_at_boot, f"Fast boot unexpectedly fetched heavy assets: {heavy_at_boot}"
            assert not page.evaluate("window.__MINIDUCK_DANCE__.isPhysicsReady()"), "Physics should lazy-load on demand"
            report["checks"]["fast_boot_requests"] = len(boot_urls)

            meta0 = page.evaluate("window.__MINIDUCK_DANCE__.getCompiledMeta()")
            assert meta0["fps"] == 50 and meta0["frames"] >= 500
            report["checks"]["initial_demo"] = meta0
            page.screenshot(path=str(out_dir / "01_dance_overview.png"))

            # Scrub into post-roulade settled landing (roulade runs 10.0..13.0s; 12.4s is landed upright)
            page.evaluate("window.__MINIDUCK_DANCE__.setPlayheadSec(12.4)")
            page.wait_for_timeout(250)
            page.screenshot(path=str(out_dir / "02_dance_roulade.png"))

            # Stage-2: lazy-load MuJoCo WASM + packed col_meshes.bin (zero individual .stl!) + bundled SuperMimic!
            # First the way the board plays it by default: the roll is handed to the factory roll policy and back.
            phys_skill = page.evaluate("window.__MINIDUCK_DANCE__.runPhysicsRollout(null, 0, 500)")  # lean: from the roll on
            report["checks"]["physics_electro_duck_dedicated"] = phys_skill
            page.wait_for_timeout(250)
            page.screenshot(path=str(out_dir / "08_physics_dedicated_end.png"))
            assert phys_skill["settled"] and phys_skill["fallFrames"] == 0, f"fell with the roll policy: {phys_skill}"
            assert [s["policy"] for s in phys_skill["skills"]] == ["roulade"], f"no hand-over: {phys_skill}"
            roll = phys_skill["skills"][0]
            assert 500 <= roll["fromFrame"] < roll["toFrame"] <= 625, f"hand-over outside the roll card: {roll}"
            assert abs(roll["turnedDeg"]) < MAX_ROLL_SWERVE_DEG, f"the roll policy turned the robot: {roll}"
            assert phys_skill["maxLeanErrDeg"] < MAX_ROLL_LEAN_DEG, f"the roll policy leaned sideways: {phys_skill}"
            mdm = read_motion_blob(bytes(page.evaluate("window.__MINIDUCK_DANCE__.exportMdmBytes()")))
            assert mdm["num_frames"] == 800 and mdm["skills"] == [(500, 625, "roulade")], f"exported .mdm: {mdm}"

            # From here on the tracker does everything itself, which is what these limits were set for.
            page.evaluate("window.__MINIDUCK_DANCE__.setSkillMode('tracker')")
            mdm = read_motion_blob(bytes(page.evaluate("window.__MINIDUCK_DANCE__.exportMdmBytes()")))
            assert mdm["num_frames"] == 800 and mdm["skills"] == [], f"exported tracker-only .mdm: {mdm}"
            # The spin and moonwalk before the roll may leave their own heading error; the roll must not add to it.
            before_roll = page.evaluate("window.__MINIDUCK_DANCE__.runPhysicsRollout(500, 0)")
            phys_roulade = page.evaluate("window.__MINIDUCK_DANCE__.runPhysicsRollout(630, 0, 500)")  # lean: the roll only
            model_info = page.evaluate("window.__MINIDUCK_DANCE__.getModelInfo()")
            assert model_info is not None, "Expected bundled SuperMimic default model to lazy-load!"
            assert model_info["format"] in ("onnx", "mdp") and model_info["obsDim"] == 430 and model_info["historyLen"] == 8, (
                f"Unexpected bundled SuperMimic model info: {model_info}"
            )
            stl_fetches = [u for u in all_urls if u.endswith(".stl")]
            assert not stl_fetches, f"Expected packed col_meshes.bin, not individual .stl fetches: {stl_fetches}"
            report["checks"]["bundled_supermimic"] = model_info
            page.wait_for_timeout(250)
            page.screenshot(path=str(out_dir / "05_physics_roulade_landed.png"))
            report["checks"]["physics_electro_duck_to_roulade"] = phys_roulade
            assert phys_roulade["fallFrames"] == 0, f"electro_duck fell before/during roulade: {phys_roulade}"
            assert phys_roulade["postRollMaxHeadYawDeg"] < 12.0, f"Post-roulade physical head yaw tilted: {phys_roulade}"
            assert phys_roulade["postRollMaxHeadRollDeg"] < 12.0, f"Post-roulade physical head roll tilted: {phys_roulade}"
            swerve = (phys_roulade["finalHeadingErrDeg"] - before_roll["finalHeadingErrDeg"] + 180.0) % 360.0 - 180.0
            report["checks"]["roulade_swerve_deg"] = round(swerve, 2)
            assert abs(swerve) < MAX_ROLL_SWERVE_DEG, f"roulade swerved {swerve:.1f} deg: {phys_roulade}"
            report["checks"]["roulade_lean_deg"] = phys_roulade["maxLeanErrDeg"]
            assert phys_roulade["maxLeanErrDeg"] < MAX_ROLL_LEAN_DEG, f"roulade leaned sideways: {phys_roulade}"

            phys_full = page.evaluate("window.__MINIDUCK_DANCE__.runPhysicsRollout()")
            page.wait_for_timeout(250)
            page.screenshot(path=str(out_dir / "06_physics_electro_duck_end.png"))
            report["checks"]["physics_electro_duck_full"] = phys_full
            assert phys_full["fallFrames"] == 0, f"electro_duck fell in full physics rollout: {phys_full}"
            assert phys_full["meanJointRmseDeg"] < 10.0, f"electro_duck physics RMSE too high: {phys_full}"

            # Also verify second demo preset (cute_meme_pack, with 3 custom poses) in 200 Hz physics!
            page.evaluate("window.__MINIDUCK_DANCE__.loadPreset('cute_meme_pack')")
            page.evaluate("window.__MINIDUCK_DANCE__.setSkillMode('tracker')")
            phys_meme = page.evaluate("window.__MINIDUCK_DANCE__.runPhysicsRollout()")
            page.wait_for_timeout(250)
            page.screenshot(path=str(out_dir / "07_physics_meme_pack_end.png"))
            report["checks"]["physics_cute_meme_pack"] = phys_meme
            assert phys_meme["fallFrames"] == 0, f"cute_meme_pack fell in physics rollout: {phys_meme}"
            assert phys_meme["meanJointRmseDeg"] < 15.0, f"cute_meme_pack physics RMSE too high: {phys_meme}"

            # Restore default preset before custom-pose UI & NPZ export check
            page.evaluate("window.__MINIDUCK_DANCE__.loadPreset('electro_duck')")
            page.evaluate("window.__MINIDUCK_DANCE__.setPreviewMode('kinematic')")

            # Switch to Custom Pose Builder ("自捏姿势"), pick flamingo preset, tweak sliders, screenshot
            page.click("#tab-pose")
            page.wait_for_timeout(250)
            page.evaluate("window.__MINIDUCK_DANCE__.applyPosePreset(2)")  # 金鸡独立
            page.wait_for_timeout(300)
            page.screenshot(path=str(out_dir / "03_pose_builder_flamingo.png"))

            # Save custom pose card to timeline and verify frame count increased
            page.fill("#pose-name", "金鸡炫舞")
            page.click("#btn-pose-save")
            page.wait_for_timeout(350)
            meta1 = page.evaluate("window.__MINIDUCK_DANCE__.getCompiledMeta()")
            assert meta1["frames"] > meta0["frames"], f"Expected frames to grow: {meta0} -> {meta1}"
            # Scrub to the newly added custom pose at the end
            page.evaluate(f"window.__MINIDUCK_DANCE__.setPlayheadSec({meta1['durationSec'] - 0.8})")
            page.wait_for_timeout(300)
            page.screenshot(path=str(out_dir / "04_custom_pose_timeline.png"))
            report["checks"]["after_custom_pose"] = meta1

            # Export .npz from browser and verify in real Python numpy
            npz_bytes = bytes(page.evaluate("window.__MINIDUCK_DANCE__.exportNpzBytes()"))
            npz_path = out_dir / "exported_dance_50hz.npz"
            npz_path.write_bytes(npz_bytes)
            report["checks"]["exported_npz"] = verify_npz_bytes(npz_path)

            # Verify simulator page link to dance.html exists and navigates cleanly
            page.goto(f"http://127.0.0.1:{port}/index.html", wait_until="domcontentloaded", timeout=30000)
            page.wait_for_selector("a[href='./dance.html']", timeout=10000)
            report["checks"]["index_nav_link"] = True

            browser.close()
    finally:
        srv.shutdown()

    report["console_errors"] = console_errors
    report["page_errors"] = page_errors
    report["failed_requests"] = failed_requests
    assert not console_errors, f"Console errors: {console_errors}"
    assert not page_errors, f"Page errors: {page_errors}"
    assert not failed_requests, f"Failed requests: {failed_requests}"

    (out_dir / "dance_verification.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
