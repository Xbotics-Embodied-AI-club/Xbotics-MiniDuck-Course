"""Real-browser check of 导出到小鸭子 in the Dance Studio: import a song, name the dance, save its motion file and its music.

    CHROME=<chrome> uv run --with playwright --with numpy python web_sim/scripts/verify_dance_export.py <output dir>

Runs on the built site (`npm run build`) and takes about a minute. Songs are made with ffmpeg. What it checks:
  1. The dialog offers a name, refuses a Chinese one with a reason and a one-click replacement, and warns when a name is
     used again for a different dance.
  2. Both files come out under that name and pass the desktop tool's checks, which follow the firmware's rules.
  3. The music file is the song: decoded the way the board does it, it lines up with the original within 1 ms, for MP3,
     M4A, OGG and WAV; it is as long as the dance and fades out where it is cut.
  4. A muted studio exports the motion alone; a song longer than the board takes says how much stays silent.
"""
from __future__ import annotations

import json
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
from playwright.sync_api import Page, sync_playwright

from verify_dance_browser import CHROME, DIST_DIR, WEB_SIM_DIR, start_plain_static_server

sys.path.insert(0, str(WEB_SIM_DIR.parent / "firmware" / "tools"))
import assets as board  # noqa: E402

RATE = board.AUDIO_RATE
SONG_SEC = 30
#: A new pair of notes every quarter second, so that a shifted or stretched copy no longer matches.
MELODY = ("0.32*sin(2*PI*t*(220+110*mod(floor(t*4)*7\\,5)))+0.18*sin(2*PI*t*(660+55*mod(floor(t*4)*3\\,7)))")


def make_songs(out: Path) -> dict[str, Path]:
    def ffmpeg(*args: str) -> None:
        subprocess.run(["ffmpeg", "-nostdin", "-y", "-loglevel", "error", *args], check=True)

    original = out / "song.wav"
    ffmpeg("-f", "lavfi", "-i", f"aevalsrc={MELODY}|{MELODY}:s=44100:d={SONG_SEC}", "-c:a", "pcm_s16le", str(original))
    songs = {"wav": original}
    for name, codec in {"mp3": ["libmp3lame", "-b:a", "192k"], "m4a": ["aac", "-b:a", "192k"], "ogg": ["libvorbis", "-q:a", "5"]}.items():
        songs[name] = out / f"夜曲.{name}"
        ffmpeg("-i", str(original), "-c:a", *codec, str(songs[name]))
    long_song = out / "long.ogg"
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=100", "-c:a", "libvorbis", str(long_song))
    return songs | {"long": long_song}


def original_at_board_rate(song: Path) -> np.ndarray:
    raw = subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-i", str(song), "-ac", "1", "-ar", str(RATE), "-f", "s16le", "-"],
                         check=True, capture_output=True).stdout
    return np.frombuffer(raw, "<i2").astype(np.float64)


def board_pcm(path: Path) -> np.ndarray:
    raw = path.read_bytes()
    assert board.board_music_problem(raw) is None, board.board_music_problem(raw)
    return np.array(board.board_wav_samples(raw), dtype=np.float64)


def lag_and_match(got: np.ndarray, want: np.ndarray, start: float, end: float) -> tuple[int, float]:
    """How many samples `got` is late against `want` between two times (s), and how well the two match there (1 = same shape)."""
    a, b, reach = int(start * RATE), int(end * RATE), RATE // 10
    x, around = got[a:b], want[a - reach:b + reach]                    # tried at every shift of up to 0.1 s, all at once
    size = len(around) + len(x)
    products = np.fft.irfft(np.fft.rfft(around, size) * np.conj(np.fft.rfft(x, size)), size)[:2 * reach + 1]
    energy = np.concatenate([[0.0], np.cumsum(around ** 2)])
    scores = products / np.sqrt(np.sum(x ** 2) * (energy[len(x):] - energy[:-len(x)]))
    best = int(np.argmax(scores))
    return reach - best, float(scores[best])


def export(page: Page, out: Path, button: str, count: int) -> list[Path]:
    """Click one of the dialog's buttons and keep the files the browser saves."""
    saved = []

    def keep(download) -> None:
        saved.append(download)

    page.on("download", keep)                                          # before the click: two may come at once
    page.click(button)
    deadline = time.monotonic() + 30
    while len(saved) < count and time.monotonic() < deadline:
        page.wait_for_timeout(50)
    page.remove_listener("download", keep)
    assert len(saved) == count, f"{button} saved {[d.suggested_filename for d in saved]}"
    files = []
    for d in saved:
        files.append(out / d.suggested_filename)
        d.save_as(files[-1])
    page.wait_for_selector(".export-dialog:not([open])", state="attached")
    return files


def main() -> None:
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    songs = make_songs(out)
    want = original_at_board_rate(songs["wav"])
    report: dict = {}
    errors: list[str] = []
    srv, port = start_plain_static_server(DIST_DIR)
    started = time.monotonic()

    def done(what: str) -> None:
        print(f"[{time.monotonic() - started:5.1f} s] {what}", file=sys.stderr, flush=True)

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROME if Path(CHROME).exists() else None,
                                    args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"])
        page = browser.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True).new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" and "favicon" not in m.location.get("url", "") else None)
        page.goto(f"http://127.0.0.1:{port}/dance.html", wait_until="domcontentloaded")
        page.wait_for_selector("#boot-mask.hidden", state="attached", timeout=30000)
        text = lambda selector: page.inner_text(selector).strip()  # noqa: E731
        done("studio is up")

        # The demo dance: built-in groove and two duck calls, 16 s.
        page.click("#btn-export")
        page.wait_for_function("document.querySelector('#export-music-file span').textContent.includes('16.0 秒')")
        assert page.input_value("#export-name") == "electro_duck"
        page.wait_for_timeout(200)
        page.screenshot(path=str(out / "export_dialog.png"))
        report["dialog"] = {s: text(s) for s in ("#export-name-note", "#export-motion-file", "#export-music-file", "#export-howto")}

        # A Chinese name is refused on the spot, with the reason and a way out.
        page.fill("#export-name", "机器鸭之舞")
        assert "中文" in text("#export-name-note") and page.is_disabled("#export-both") and page.is_disabled("#export-music")
        page.screenshot(path=str(out / "export_dialog_chinese_name.png"))
        page.click("#export-name-note button")
        assert page.input_value("#export-name") == "dance_01", page.input_value("#export-name")
        page.fill("#export-name", "duck_moon")
        mdm, wav = export(page, out, "#export-both", 2)
        assert (mdm.name, wav.name) == ("duck_moon.mdm", "duck_moon.wav")
        assert (board.upload_name(mdm), board.upload_name(wav)) == (mdm.name, wav.name)
        motion = board.read_motion_blob(mdm.read_bytes())
        assert motion["name"] == "duck_moon" and motion["num_frames"] == 800, motion
        assert len(board_pcm(wav)) == 16 * RATE
        report["groove"] = {"mdm_bytes": mdm.stat().st_size, "wav_bytes": wav.stat().st_size}
        done("demo dance exported")

        # The same name for another version of the dance: say so before it replaces the one on the robot.
        page.evaluate("window.__MINIDUCK_DANCE__.setSkillMode('tracker')")
        page.click("#btn-export")
        page.wait_for_timeout(200)
        assert "另一版舞" in text("#export-name-note"), text("#export-name-note")
        page.screenshot(path=str(out / "export_dialog_name_reused.png"))
        page.click("#export-name-note button")
        assert page.input_value("#export-name") == "duck_moon_2"
        page.keyboard.press("Escape")

        # Loading another dance and taking that back: each dance keeps its own name.
        def name_in_dialog() -> str:
            page.click("#btn-export")
            name = page.input_value("#export-name")
            page.keyboard.press("Escape")
            return name

        page.select_option("#preset-select", "cute_meme_pack")
        assert name_in_dialog() == "cute_meme_pack"
        page.click("#btn-undo")
        assert name_in_dialog() == "duck_moon_2", name_in_dialog()
        page.click("#btn-redo")
        assert name_in_dialog() == "cute_meme_pack"
        page.click("#btn-undo")
        # A dance saved earlier and made from the same example has the same title, and still a name of its own.
        saved = json.loads(page.evaluate("JSON.stringify(window.__MINIDUCK_DANCE__.getProject())")) | {"boardName": "party"}
        (out / "party.json").write_text(json.dumps(saved), encoding="utf-8")
        page.set_input_files("#json-picker", str(out / "party.json"))
        page.wait_for_function("window.__MINIDUCK_DANCE__.getProject().boardName === 'party'")
        assert name_in_dialog() == "party"
        page.click("#btn-undo")
        assert name_in_dialog() == "duck_moon_2"
        for button, want_name in (("#btn-save-json", "duck_moon_2.dance.json"), ("#btn-export-npz", "duck_moon_2_50hz.npz")):
            with page.expect_download() as download:
                page.click(button)
            assert download.value.suggested_filename == want_name, download.value.suggested_filename
        done("names follow their dances through undo and redo, and every file goes by them")

        # A duck call that did not arrive is missed aloud, and fetched again the next time.
        poor = browser.new_context(viewport={"width": 1000, "height": 640}).new_page()
        poor.route("**/miniduck/audio/greet_*.wav", lambda route: route.abort())
        poor.goto(f"http://127.0.0.1:{port}/dance.html", wait_until="domcontentloaded")
        poor.wait_for_selector("#boot-mask.hidden", state="attached", timeout=30000)
        poor.click("#btn-export")
        poor.wait_for_function("document.querySelector('#export-music-file em').textContent.includes('1 声鸭叫没下载下来')")
        assert "+ 1 声鸭叫" in poor.inner_text("#export-music-file"), poor.inner_text("#export-music-file")
        poor.unroute("**/miniduck/audio/greet_*.wav")
        poor.keyboard.press("Escape")
        poor.click("#btn-export")
        poor.wait_for_function("document.querySelector('#export-music-file span').textContent.includes('+ 2 声鸭叫')")
        poor.context.close()
        done("missing duck calls are announced")

        # Songs in every format: the exported file is the song, in time, cut to the dance.
        page.set_viewport_size({"width": 1000, "height": 640})         # the stage is drawn in software here: keep it small
        report["songs"] = {}
        for kind in ("mp3", "m4a", "ogg", "wav"):
            page.set_input_files("#music-picker", str(songs[kind]))
            page.wait_for_function(f"document.querySelector('#music-chip')?.textContent.startsWith({json.dumps(songs[kind].stem)})")
            page.click("#btn-export")
            page.fill("#export-name", f"song_{kind}")
            page.wait_for_function("document.querySelector('#export-music-file span').textContent.includes('16.0 秒')")
            if kind == "mp3":
                page.wait_for_timeout(200)
                page.screenshot(path=str(out / "export_dialog_song.png"))
            (wav,) = export(page, out, "#export-music", 1)
            pcm = board_pcm(wav)
            assert wav.name == f"song_{kind}.wav" and len(pcm) == 16 * RATE
            lag, match = lag_and_match(pcm, want, 5.0, 9.0)            # no duck calls in here
            fade = np.abs(pcm[-RATE // 100:]).max() / np.abs(pcm).max()
            report["songs"][kind] = {"lag_ms": lag * 1000 / RATE, "match": round(match, 4), "end_level": round(float(fade), 3),
                                     "peak": round(float(np.abs(pcm).max() / 32767), 3), "kb": wav.stat().st_size // 1024}
            assert abs(lag) <= RATE // 1000 and match > 0.98, report["songs"][kind]
            assert fade < 0.05, report["songs"][kind]
            done(f"{kind}: {report['songs'][kind]}")

        # Longer than the board takes: a 90 s dance with a 100 s song.
        page.set_input_files("#music-picker", str(songs["long"]))
        page.wait_for_function("document.querySelector('#music-chip')?.textContent.startsWith('long')")
        dance = json.loads(page.evaluate("JSON.stringify(window.__MINIDUCK_DANCE__.getProject())"))
        dance["bodyBlocks"] = [dance["bodyBlocks"][0] | {"id": f"long{i}", "startSec": i * 3, "durationSec": 3} for i in range(30)]
        dance["overlayBlocks"] = []
        (out / "long_dance.json").write_text(json.dumps(dance), encoding="utf-8")
        page.set_input_files("#json-picker", str(out / "long_dance.json"))
        page.wait_for_function("window.__MINIDUCK_DANCE__.getCompiledMeta().durationSec > 80")
        page.click("#btn-export")
        page.fill("#export-name", "long_dance")
        page.wait_for_timeout(200)
        report["long"] = text("#export-music-file")
        assert "没有声音" in report["long"], report["long"]
        page.screenshot(path=str(out / "export_dialog_long.png"))
        (wav,) = export(page, out, "#export-music", 1)
        assert wav.stat().st_size <= board.MUSIC_MAX_BYTES and board.board_music_problem(wav.read_bytes()) is None

        done("long dance exported")

        # Muted: the motion alone.
        page.click("#btn-mute")
        page.click("#btn-export")
        page.wait_for_timeout(200)
        assert "静音" in text("#export-music-file") and not page.is_visible("#export-music")
        page.screenshot(path=str(out / "export_dialog_muted.png"))
        (mdm,) = export(page, out, "#export-both", 1)
        assert mdm.name == "long_dance.mdm"
        browser.close()
    srv.shutdown()
    report["seconds"] = round(time.monotonic() - started, 1)
    assert not errors, errors
    (out / "export_verification.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
