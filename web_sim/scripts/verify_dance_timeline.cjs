// Edits the Dance Studio timeline with a real mouse in headless Chrome and checks what is on screen
// while the button is still down, not only after it is released.
//
//   NODE_PATH=<folder holding puppeteer-core> node scripts/verify_dance_timeline.cjs <dist folder or page URL> <output folder> [scenario,...]
//
// Positions are read back from the rendered blocks, so a block that stays put during a drag, covers
// its neighbour or jumps on release fails here even if the project data is right. Every scenario gets
// a browser of its own and all run side by side. Screenshots and report.json go to the output folder;
// whether it looks good still has to be judged from the pictures.
"use strict";
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const puppeteer = require("puppeteer-core");

const [, , site, outDir, only] = process.argv;
if (!site || !outDir) {
  console.error("ERROR usage: node verify_dance_timeline.cjs <dist folder or page URL> <output folder> [scenario,...]");
  process.exit(2);
}
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const PX_PER_SEC = 78; // the studio's initial zoom
/** A held block may trail the pointer by up to 4 px while a magnet holds it; half a pixel more for rounding. */
const TRAIL_PX = 4.5;
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".wasm": "application/wasm",
};

/** Plain static server without special headers, like GitHub Pages. */
function serve(root) {
  const server = http.createServer((req, res) => {
    const file = path.join(root, decodeURIComponent(new URL(req.url, "http://x").pathname));
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const near = (a, b, tolerance = 0.6) => Math.abs(a - b) <= tolerance;

/** Mouse, keyboard and eyes on one open studio page. */
class Studio {
  constructor(page) {
    this.page = page;
    this.checks = [];
    this.problems = [];
  }

  check(name, ok, detail) {
    this.checks.push({ name, ok: Boolean(ok), detail });
  }

  shot(name) {
    return this.page.screenshot({ path: path.join(outDir, `${name}.png`) });
  }

  drawing(on) {
    return this.page.evaluate((nothing) => { window.__drawNothing = nothing; }, !on);
  }

  frame() {
    return this.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  }

  /** Wait until blocks have finished gliding, however slowly this machine renders. */
  settled() {
    return this.page.waitForFunction(() => {
      const wrap = document.querySelector(".tl-canvas-wrap");
      return !wrap.classList.contains("tl-settling") && wrap.getAnimations({ subtree: true }).length === 0;
    });
  }

  /** Visible blocks of a lane, left to right, in viewport pixels. */
  lane(name) {
    return this.page.evaluate((n) => {
      const blocks = [...document.querySelectorAll(`.tl-lane-${n} .tl-block:not([hidden])`)];
      return blocks
        .map((e) => {
          const r = e.getBoundingClientRect();
          return { title: e.querySelector(".tl-block-title").textContent, left: r.left, right: r.right, top: r.top, bottom: r.bottom, y: r.top + r.height / 2 };
        })
        .sort((a, b) => a.left - b.left);
    }, name);
  }

  async block(title) {
    for (const n of ["body", "emotion", "sound"]) {
      const found = (await this.lane(n)).find((b) => b.title === title);
      if (found) return found;
    }
    throw new Error(`no block ${title}`);
  }

  async order() {
    return (await this.lane("body")).map((b) => b.title).join(" ");
  }

  /** Pairs of blocks drawn on top of each other. */
  async overlaps() {
    const found = [];
    for (const n of ["body", "emotion", "sound"]) {
      const row = await this.lane(n);
      row.forEach((b, i) => {
        for (const a of row.slice(0, i)) {
          if (b.left < a.right - 0.6 && b.top < a.bottom - 0.6 && a.top < b.bottom - 0.6) found.push(`${a.title}/${b.title}`);
        }
      });
    }
    return found;
  }

  /** A point on a library card, away from its buttons. */
  card(title) {
    return this.page.evaluate((t) => {
      const el = [...document.querySelectorAll(".move-card")].find((c) => c.textContent.includes(t));
      const r = el.getBoundingClientRect();
      return { x: r.left + 30, y: r.top + 40 };
    }, title);
  }

  guides() {
    return this.page.evaluate(() =>
      [...document.querySelectorAll(".tl-guide:not([hidden])")].map((g) => ({
        kind: g.dataset.kind, label: g.textContent, x: g.getBoundingClientRect().left + 1,
      })),
    );
  }

  tip() {
    return this.page.evaluate(() => [...document.querySelectorAll(".tl-tip:not([hidden]) div")].map((d) => d.textContent));
  }

  /** Start and end of a block in the project data, in seconds. */
  seconds(title) {
    return this.page.evaluate((t) => {
      const p = window.__MINIDUCK_DANCE__.getProject();
      const b = [...p.bodyBlocks, ...p.overlayBlocks].find((x) => x.label === t);
      return [b.startSec, b.startSec + b.durationSec].map((v) => Math.round(v * 1000) / 1000);
    }, title);
  }

  /** The whole dance as one comparable string. */
  layout() {
    return this.page.evaluate(() => {
      const p = window.__MINIDUCK_DANCE__.getProject();
      const all = [...p.bodyBlocks, ...p.overlayBlocks];
      return all.map((b) => `${b.label}@${b.startSec.toFixed(3)}+${b.durationSec.toFixed(3)}`).sort().join();
    });
  }

  async reset() {
    await this.page.evaluate(() => {
      window.__MINIDUCK_DANCE__.loadPreset("electro_duck");
      document.querySelector(".tl-scroll").scrollLeft = 0;
    });
    await this.settled();
  }

  /** Press at (x, y) and move by dx in 2 px steps, holding on; `probe` runs after every rendered step. */
  async drag(x, y, dx, probe = null) {
    const { mouse } = this.page;
    await mouse.move(x, y);
    await mouse.down();
    const steps = Math.max(1, Math.round(Math.abs(dx) / 2));
    for (let i = 1; i <= steps; i++) {
      await mouse.move(x + (dx * i) / steps, y);
      if (!probe) continue;
      await this.frame();
      await probe((dx * i) / steps);
    }
    await this.frame();
  }

  async release() {
    await this.page.mouse.up();
    await this.frame();
    await this.settled();
  }

  async press(key, ...modifiers) {
    for (const m of modifiers) await this.page.keyboard.down(m);
    await this.page.keyboard.press(key);
    for (const m of [...modifiers].reverse()) await this.page.keyboard.up(m);
    await this.frame();
    await this.settled();
  }

  /** Pick a saved dance in the page's file dialog. */
  openDance(text) {
    return this.page.evaluate((t) => {
      const files = new DataTransfer();
      files.items.add(new File([t], "dance.json", { type: "application/json" }));
      const input = document.getElementById("json-picker");
      input.files = files.files;
      input.dispatchEvent(new Event("change"));
    }, text);
  }

  /** Pick a song in the page's file dialog: a short WAV with a click on every beat. */
  openSong(name, seconds, bpm) {
    return this.page.evaluate((name, seconds, bpm) => {
      const rate = 16000, pcm = new Int16Array(rate * seconds), beat = (60 / bpm) * rate;
      for (let i = 0; i < pcm.length; i++) pcm[i] = 20000 * Math.exp(-(i % beat) / 400) * Math.sin(i * 0.4);
      const head = new DataView(new ArrayBuffer(44));
      const text = (at, s) => [...s].forEach((c, i) => head.setUint8(at + i, c.charCodeAt(0)));
      text(0, "RIFF"); head.setUint32(4, 36 + pcm.byteLength, true); text(8, "WAVEfmt "); head.setUint32(16, 16, true);
      head.setUint16(20, 1, true); head.setUint16(22, 1, true); head.setUint32(24, rate, true); head.setUint32(28, rate * 2, true);
      head.setUint16(32, 2, true); head.setUint16(34, 16, true); text(36, "data"); head.setUint32(40, pcm.byteLength, true);
      const files = new DataTransfer();
      files.items.add(new File([head.buffer, pcm.buffer], name, { type: "audio/wav" }));
      const input = document.getElementById("music-picker");
      input.files = files.files;
      input.dispatchEvent(new Event("change"));
    }, name, seconds, bpm);
  }

  clocks() {
    return this.page.evaluate(() => window.__MINIDUCK_DANCE__.getClocks());
  }

  text(id) {
    return this.page.evaluate((i) => document.getElementById(i).textContent.trim(), id);
  }

  /** Controls lying on top of each other, and controls no swipe or scroll brings onto the screen. */
  controls() {
    return this.page.evaluate(() => {
      const all = [...document.querySelectorAll(".dance-topbar button, .dance-topbar select, .stage-pane button, .tl-toolbar button, .tl-toolbar input, .side-tabs button")]
        .filter((e) => e.offsetWidth > 0 && e.offsetHeight > 0);
      const unreachable = all.filter((e) => {
        e.scrollIntoView({ block: "nearest", inline: "center" });
        const r = e.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !hit || !(e.contains(hit) || hit.contains(e));
      });
      for (const strip of document.querySelectorAll(".dance-topbar, .stage-hud-tl, .tl-toolbar")) strip.scrollLeft = 0;
      return unreachable.map((e) => e.id || e.textContent.trim());
    });
  }

  async click(selector) {
    await this.page.click(selector);
    await this.frame();
    await this.settled();
  }
}

const SCENARIOS = {
  async move(s) {
    await s.shot("01-overview");
    const untouched = await s.layout();
    s.check("the default dance has no overlapping blocks", (await s.overlaps()).length === 0);

    const roll = await s.block("招牌前滚翻");
    let trail = 0;
    let covered = 0;
    await s.drag(roll.left + 60, roll.y, 78, async (px) => {
      if (px >= 4) trail = Math.max(trail, Math.abs((await s.block("招牌前滚翻")).left - roll.left - px));
      covered = Math.max(covered, (await s.overlaps()).length);
    });
    s.check("a held block follows the pointer at every step", trail < TRAIL_PX, { trailPx: +trail.toFixed(1) });
    s.check("the block behind is pushed along, never covered", covered === 0);
    const [guide] = await s.guides();
    s.check("a beat line lights up where it will land", guide?.kind === "beat" && guide.label === "第 6 小节 · 3 拍", guide);
    const tip = await s.tip();
    s.check("start, end, length and beats are shown live", /11\.00 → 14\.00 s.*第 6 小节 · 3 拍/.test(tip[0]) && /时长 3\.00 s（6 拍）.*后面 1 个跟着推后 1\.00 s/.test(tip[1]), tip);
    await s.shot("02-move-held-beat-line");
    const held = await s.block("招牌前滚翻");
    await s.release();
    const by = (await s.block("招牌前滚翻")).left - held.left;
    s.check("nothing jumps on release", Math.abs(by) < TRAIL_PX, { by });
    s.check("the roll now starts at 11 s and the bow follows it", (await s.seconds("招牌前滚翻"))[0] === 11 && (await s.seconds("礼貌鞠躬"))[0] === 14);
    s.check("sounds and emotions rode along with their moves", (await s.seconds("起飞"))[0] === 11.2 && (await s.seconds("狂点脑袋"))[0] === 14.5);

    await s.drag(held.left + 60, held.y, -73);
    const [edge] = await s.guides();
    s.check("near a neighbour its edge takes over", edge?.kind === "block" && edge.label === "紧接「蓄力稳站」", edge);
    const gap = (await s.block("招牌前滚翻")).left - (await s.block("蓄力稳站")).right;
    s.check("the magnet closes the last pixels", Math.abs(gap) < TRAIL_PX, { gapPx: +gap.toFixed(1) });
    await s.shot("03-move-held-neighbour-magnet");
    await s.release();
    s.check("released back to back", (await s.seconds("招牌前滚翻"))[0] === 10);

    await s.press("KeyZ", "Control");
    s.check("undo brings back the previous step", (await s.seconds("招牌前滚翻"))[0] === 11 && (await s.seconds("起飞"))[0] === 11.2);
    await s.press("KeyZ", "Control");
    s.check("undo takes back everything one gesture did", (await s.layout()) === untouched);
    await s.press("KeyZ", "Control", "Shift");
    s.check("redo repeats it", (await s.seconds("招牌前滚翻"))[0] === 11 && (await s.seconds("礼貌鞠躬"))[0] === 14);
  },

  /** The owner's example: let the duck stand a little longer before the roll. */
  async stretch(s) {
    const hold = await s.block("蓄力稳站");
    let detached = 0;
    await s.drag(hold.right - 4, hold.y, 78, async () => {
      detached = Math.max(detached, Math.abs((await s.block("招牌前滚翻")).left - (await s.block("蓄力稳站")).right));
    });
    s.check("the roll stays attached to the edge being dragged", detached < 0.6, { worstGapPx: +detached.toFixed(2) });
    s.check("the hold is twice as long while the button is down", near((await s.block("蓄力稳站")).right, hold.right + 78, TRAIL_PX));
    await s.shot("04-stretch-held");
    await s.release();
    const now = [await s.seconds("蓄力稳站"), await s.seconds("招牌前滚翻"), await s.seconds("礼貌鞠躬")];
    s.check("hold 9-11 s, roll 11-14 s, bow 14-17 s", JSON.stringify(now) === "[[9,11],[11,14],[14,17]]", now);
    s.check("no overlap after stretching", (await s.overlaps()).length === 0);
    await s.shot("05-stretch-released");

    const meta = await s.page.evaluate(() => window.__MINIDUCK_DANCE__.getCompiledMeta());
    const files = await s.page.evaluate(() => {
      const mdm = new Uint8Array(window.__MINIDUCK_DANCE__.exportMdmBytes());
      const npz = new TextDecoder("latin1").decode(new Uint8Array(window.__MINIDUCK_DANCE__.exportNpzBytes()));
      return { mdmFrames: new DataView(mdm.buffer).getUint32(32, true), npzFrames: Number(/\((\d+), 14\)/.exec(npz)[1]) };
    });
    s.check("preview, .mdm and .npz all carry the edited 17 s", [meta.frames, files.mdmFrames, files.npzFrames].every((n) => n === 850), { ...meta, ...files });
    await s.page.evaluate(() => window.__MINIDUCK_DANCE__.setPlayheadSec(10.8));
    await s.page.click("#btn-play");
    const clock = await s.page.waitForFunction(() => {
      const text = document.getElementById("transport-time").textContent;
      return parseFloat(text.split(":")[1]) > 11 && text;
    }, { timeout: 15000 }).then((seen) => seen.jsonValue(), () => "");
    await s.shot("06-playing-edited-dance");
    if ((await s.clocks()).playing) await s.page.click("#btn-play"); // a slow machine is through with the dance by now
    s.check("playback runs through the edited part", clock !== "", { clock });

    // Growing too far is taken back by dragging the same edge the other way.
    const long = await s.block("蓄力稳站");
    await s.drag(long.right - 4, long.y, -39);
    await s.release();
    s.check("shrinking pulls the attached blocks back", (await s.seconds("招牌前滚翻"))[0] === 10.5 && (await s.overlaps()).length === 0);

    await s.reset();
    const bow = await s.block("礼貌鞠躬");
    await s.drag(bow.left + 4, bow.y, 78);
    const trimmed = await s.block("礼貌鞠躬");
    s.check("the left edge can be dragged too, the right one stays", near(trimmed.left, bow.left + 78, TRAIL_PX) && near(trimmed.right, bow.right));
    await s.shot("07-trim-left-held");
    await s.page.mouse.move(bow.left - 60, bow.y);
    await s.frame();
    s.check("the left edge stops at the previous block", near((await s.block("礼貌鞠躬")).left, bow.left) && (await s.overlaps()).length === 0);
    await s.release();

    // The roll plays at its recorded speed: no handles, so its edge moves the block instead of doing nothing.
    const roll = await s.block("招牌前滚翻");
    const grips = await s.page.evaluate(() => {
      const el = [...document.querySelectorAll(".tl-block")].find((b) => b.textContent.includes("招牌前滚翻"));
      return [...el.querySelectorAll(".tl-grip")].filter((g) => g.offsetWidth > 0).length;
    });
    await s.drag(roll.right - 4, roll.y, 39);
    s.check("a fixed-length move has no handles and simply moves", grips === 0 && near((await s.block("招牌前滚翻")).left, roll.left + 39, TRAIL_PX));
    await s.release();
  },

  async rearrange(s) {
    const untouched = await s.layout();
    const roll = await s.block("招牌前滚翻");
    const hold = await s.block("蓄力稳站");
    await s.drag(roll.left + 60, roll.y, 130);
    await s.settled();
    s.check("the landing slot is drawn before release", await s.page.evaluate(() => document.querySelector(".tl-slot") !== null), await s.tip());
    await s.shot("08-reorder-held");
    await s.release();
    s.check("roll and bow changed places without a hole", /蓄力稳站 礼貌鞠躬 招牌前滚翻$/.test(await s.order()) && (await s.seconds("招牌前滚翻"))[1] === 16, { order: await s.order() });
    await s.reset();

    const card = await s.card("活力深蹲");
    await s.page.mouse.move(card.x, card.y);
    await s.page.mouse.down();
    await s.page.mouse.move(500, 500, { steps: 8 });
    await s.frame();
    await s.shot("09-card-on-the-way");
    await s.page.mouse.move(roll.left + 26, roll.y, { steps: 20 });
    await s.frame();
    await s.settled();
    s.check("a dragged card shows where it lands and makes room", (await s.order()).includes("蓄力稳站 活力深蹲 招牌前滚翻"), await s.tip());
    await s.shot("10-card-insert-held");
    await s.release();
    const placed = [await s.seconds("活力深蹲"), await s.seconds("招牌前滚翻")];
    s.check("the card is inserted without overlap", JSON.stringify(placed) === "[[10,12],[12,15]]" && (await s.overlaps()).length === 0, { placed, overlaps: await s.overlaps() });
    await s.press("KeyZ", "Control");
    s.check("inserting is one undo step", (await s.layout()) === untouched);

    await s.page.mouse.click(hold.left + 30, hold.y);
    await s.frame();
    const selected = await s.page.evaluate(() => document.querySelector(".tl-block.selected .tl-block-title").textContent);
    s.check("a click only selects", (await s.layout()) === untouched && selected === "蓄力稳站");
    await s.click("#insp-dup");
    s.check("a duplicate goes behind the original", (await s.order()).includes("蓄力稳站 蓄力稳站 招牌前滚翻") && (await s.overlaps()).length === 0);
    await s.click("#insp-del");
    s.check("deleting closes the hole", (await s.layout()) === untouched);

    await s.drag(roll.left + 60, roll.y, 60);
    await s.press("Escape");
    await s.page.mouse.up();
    s.check("Escape puts everything back", (await s.layout()) === untouched && near((await s.block("招牌前滚翻")).left, roll.left));
    await s.click("#btn-clear-all");
    const cleared = (await s.lane("body")).length;
    await s.click("#btn-undo");
    s.check("even clearing everything can be undone", cleared === 0 && (await s.layout()) === untouched);
  },

  async borders(s) {
    const first = await s.block("原地踏步");
    await s.drag(first.left + 60, first.y, -100);
    s.check("no block goes left of zero", near((await s.block("原地踏步")).left, first.left) && (await s.guides())[0].label === "对齐开头");
    await s.release();

    const greet = await s.block("问候");
    await s.drag(greet.left + 25, greet.y, -90);
    await s.shot("11-sound-held");
    await s.release();
    const [greetAt, joyAt] = [await s.seconds("问候"), await s.seconds("兴奋雀跃")];
    s.check("a quack may sound during an emotion", greetAt[0] < joyAt[1] && joyAt[0] === 0.2 && (await s.overlaps()).length === 0, { greetAt, joyAt });

    const takeOff = await s.block("起飞");
    await s.drag(takeOff.left + 25, takeOff.y, (greetAt[0] + 0.25 - 10.2) * PX_PER_SEC);
    await pause(200);
    s.check("two sounds at once share the lane instead of covering each other", (await s.overlaps()).length === 0);
    await s.shot("17-sounds-together-held");
    await s.release();
    const together = [await s.seconds("问候"), await s.seconds("起飞")];
    s.check("and neither moves the other", JSON.stringify(together[0]) === JSON.stringify(greetAt) && together[1][0] === greetAt[0] + 0.25 && (await s.overlaps()).length === 0, together);

    const spin = await s.block("炫酷陀螺转");
    await s.drag(spin.left + 60, spin.y, 24);
    await s.page.setViewport({ width: 1300, height: 900 });
    await pause(300);
    const resized = await s.block("炫酷陀螺转");
    await s.page.setViewport({ width: 1440, height: 900 });
    await pause(300);
    s.check("resizing the window does not drop the block in hand", near(resized.left, spin.left + 24, TRAIL_PX), { movedPx: +(resized.left - spin.left).toFixed(1) });
    await s.press("Escape");
    await s.page.mouse.up();

    const last = await s.block("礼貌鞠躬");
    await s.page.mouse.move(last.left + 60, last.y);
    await s.page.mouse.down();
    await s.page.mouse.move(1436, last.y, { steps: 15 });
    await pause(900);
    const scrolled = await s.page.evaluate(() => document.querySelector(".tl-scroll").scrollLeft);
    await s.page.mouse.move(1200, last.y);
    await s.frame();
    await s.shot("12-dragged-beyond-the-end");
    await s.release();
    const at = await s.seconds("礼貌鞠躬");
    s.check("dragging against the right border scrolls and extends", scrolled > 200 && at[0] > 18, { scrolled, at });

    const before = await s.page.evaluate(() => document.querySelector(".tl-scroll").scrollLeft);
    await s.page.mouse.move(700, last.y);
    await s.page.mouse.wheel({ deltaY: -200 });
    await pause(200);
    const after = await s.page.evaluate(() => document.querySelector(".tl-scroll").scrollLeft);
    s.check("the wheel scrolls through time", before - after === 200, { before, after });
  },

  /** Magnet on the playhead, scrolling with a block in hand, and dances coming from files. */
  async helpers(s) {
    await s.page.evaluate(() => window.__MINIDUCK_DANCE__.setPlayheadSec(11.13));
    const quack = await s.block("起飞");
    await s.drag(quack.left + 25, quack.y, 74);
    const [line] = await s.guides();
    s.check("a resting playhead is a magnet too", line?.kind === "playhead" && line.label === "对齐播放头", line);
    await s.shot("15-playhead-magnet");
    await s.release();
    s.check("released exactly on the playhead", (await s.seconds("起飞"))[0] === 11.13, await s.seconds("起飞"));
    await s.page.evaluate(() => window.__MINIDUCK_DANCE__.setPlayheadSec(0));
    await s.reset();

    const roll = await s.block("招牌前滚翻");
    await s.drag(roll.left + 60, roll.y, 20);
    await s.page.mouse.wheel({ deltaY: 312 }); // 4 s of timeline at the initial zoom
    await pause(200);
    await s.frame();
    const now = await s.block("招牌前滚翻");
    s.check("scrolling with a block in hand keeps it under the pointer", near(now.left, roll.left + 20, 2 * TRAIL_PX), { movedPx: +(now.left - roll.left - 20).toFixed(1) });
    await s.release();
    s.check("and carries it through time", (await s.seconds("招牌前滚翻"))[0] === 14.25, await s.seconds("招牌前滚翻"));
    await s.reset();

    const toast = () => s.page.evaluate(() => document.getElementById("stage-toast").textContent);
    const saved = await s.page.evaluate(() => {
      const p = structuredClone(window.__MINIDUCK_DANCE__.getProject());
      p.title = "旧舞谱";
      p.bodyBlocks.find((b) => b.label === "蓄力稳站").durationSec = 2; // covers the first second of the roll
      const accent = { emoji: "", color: "#c2410c" };
      p.overlayBlocks.push({ ...accent, id: "m", kind: "mouth", refId: "open", label: "张嘴大唱", startSec: 6, durationSec: 2 });
      p.overlayBlocks.push({ ...accent, id: "q", kind: "quack", refId: "chirp", label: "短鸣", startSec: 6.5, durationSec: 0.8 });
      return JSON.stringify(p);
    });
    await s.openDance(saved);
    await s.page.waitForFunction(() => window.__MINIDUCK_DANCE__.getProject().title === "旧舞谱");
    await s.settled();
    s.check("an old dance with covered moves opens untangled and says so", (await s.overlaps()).length === 0 && (await s.seconds("招牌前滚翻"))[0] === 11 && (await s.seconds("起飞"))[0] === 11.2 && (await toast()).includes("依次排开"), { toast: await toast() });
    s.check("sounds saved on top of each other keep their times", (await s.seconds("张嘴大唱"))[0] === 6 && (await s.seconds("短鸣"))[0] === 6.5);
    const opened = await s.layout();
    await s.openDance('{"version":1,"bodyBlocks":[]}');
    await pause(200);
    s.check("a broken file is refused and changes nothing", (await toast()).includes("舞谱加载失败") && (await s.layout()) === opened, { toast: await toast() });
  },

  /** A finger instead of a mouse: swiping scrolls the library, resting on a card picks it up. */
  async touch(s) {
    const { touchscreen } = s.page;
    const swipe = async (from, to, restMs) => {
      await touchscreen.touchStart(from.x, from.y);
      await pause(restMs);
      for (let i = 1; i <= 12; i++) {
        await touchscreen.touchMove(from.x + ((to.x - from.x) * i) / 12, from.y + ((to.y - from.y) * i) / 12);
        await pause(12);
      }
      await s.frame();
      await s.settled();
    };
    const untouched = await s.layout();
    const scrolled = () => s.page.evaluate(() => document.getElementById("pane-library").scrollTop);
    const card = await s.card("活力深蹲");
    await swipe(card, { x: card.x, y: card.y - 150 }, 0);
    await touchscreen.touchEnd();
    await pause(300);
    s.check("swiping over the cards scrolls the library and adds nothing", (await scrolled()) > 40 && (await s.layout()) === untouched, { scrollTop: await scrolled() });
    await s.page.evaluate(() => { document.getElementById("pane-library").scrollTop = 0; });

    const roll = await s.block("招牌前滚翻");
    await swipe(card, { x: roll.left + 26, y: roll.y }, 400);
    s.check("a card held for a moment follows the finger onto the lane", (await s.order()).includes("蓄力稳站 活力深蹲 招牌前滚翻") && (await scrolled()) === 0, { order: await s.order() });
    await s.shot("16-touch-card-held");
    await touchscreen.touchEnd();
    await s.frame();
    await s.settled();
    s.check("and is inserted where it was let go", (await s.seconds("活力深蹲"))[0] === 10 && (await s.seconds("招牌前滚翻"))[0] === 12);
    await s.reset();

    const hold = await s.block("蓄力稳站");
    await swipe({ x: hold.right - 4, y: hold.y }, { x: hold.right + 74, y: hold.y }, 0);
    await touchscreen.touchEnd();
    await s.frame();
    await s.settled();
    s.check("a finger stretches a block like the mouse does", (await s.seconds("蓄力稳站"))[1] === 11 && (await s.seconds("招牌前滚翻"))[0] === 11);
  },

  /** Dance, physics, song and duck calls keep together, whatever happens to the page. */
  async playing(s) {
    const apart = async () => {
      let worst = 0;
      for (let i = 0; i < 12; i++) {
        const c = await s.clocks();
        if (c.song !== null) worst = Math.max(worst, Math.abs(c.physics - c.song));
        await pause(30);
      }
      return +worst.toFixed(3);
    };
    // Nothing has made a sound on this page yet: a call right at the start must not get lost while the sound card wakes up.
    const greet = await s.block("问候");
    await s.drag(greet.left + 25, greet.y, -200);
    await s.release();
    await s.page.click("#btn-play");
    const greeted = await s.page.waitForFunction(() => window.__MINIDUCK_DANCE__.getClocks().calling, { timeout: 1500 }).then(() => true, () => false);
    s.check("a call in the first moment of the very first run is heard", greeted && (await s.seconds("问候"))[0] < 0.2, { at: await s.seconds("问候"), ...(await s.clocks()) });
    await s.page.click("#btn-play");
    await s.click("#btn-undo");
    await s.page.click("#btn-rewind");

    await s.page.evaluate(() => window.__MINIDUCK_DANCE__.setPreviewMode("physics"));
    await s.page.click("#btn-play");
    await s.page.waitForFunction(() => window.__MINIDUCK_DANCE__.getClocks().dance > 1);
    const calm = await apart();
    s.check("the physics try-out keeps time with the song", calm < 0.2, { worstSec: calm });
    await s.page.evaluate(() => { const t = performance.now(); while (performance.now() - t < 700); });
    await pause(900);
    const after = await apart();
    s.check("and has caught up again after the page hung for 0.7 s", after < 0.2, { worstSec: after, ...(await s.clocks()) });
    await s.page.evaluate(() => window.__MINIDUCK_DANCE__.setPreviewMode("kinematic"));
    const c = await s.clocks();
    s.check("changing the preview while it plays goes on from the same moment", c.playing && c.song !== null && Math.abs(c.dance - c.song) < 0.15, c);
    await s.page.click("#btn-play");

    // A "wheee" lasts seven seconds: it must not go on after a pause, a jump or once muted.
    const upToCall = async () => {
      await s.page.evaluate(() => window.__MINIDUCK_DANCE__.setPlayheadSec(10.1));
      await s.page.click("#btn-play");
      await s.page.waitForFunction(() => window.__MINIDUCK_DANCE__.getClocks().calling);
    };
    await upToCall();
    await s.page.click("#btn-play");
    const paused = await s.clocks();
    await upToCall();
    await s.page.click("#btn-mute");
    const muted = await s.clocks();
    await s.page.click("#btn-mute");
    await s.page.click("#btn-rewind");
    s.check("pausing and muting cut off a call that is sounding", !paused.calling && !paused.playing && !muted.calling && muted.playing, { paused, muted });

    // The play button still has the focus: the space bar must not press it a second time.
    await s.page.click("#btn-play");
    await s.page.keyboard.press("Space");
    await pause(100);
    const stopped = !(await s.clocks()).playing;
    await s.page.keyboard.down("Space");
    await s.page.keyboard.down("Space");
    await s.page.keyboard.down("Space");
    await s.page.keyboard.up("Space");
    await pause(100);
    s.check("one press of the space bar is one change, however long it is held", stopped && (await s.clocks()).playing);
    await s.page.evaluate(() => {
      Object.defineProperty(document, "hidden", { value: true, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
      delete document.hidden;
    });
    const hidden = await s.clocks();
    s.check("a page sent to the background pauses, music included", !hidden.playing && hidden.song === null, hidden);

    // The last click counts, even if the engine asked for by the one before arrives later.
    await s.page.evaluate(() => { void window.__MINIDUCK_DANCE__.setPreviewMode("physics"); void window.__MINIDUCK_DANCE__.setPreviewMode("kinematic"); });
    await pause(300);
    s.check("the preview clicked last wins", await s.page.evaluate(() => document.getElementById("btn-mode-kin").classList.contains("active")));

    await s.openDance(await s.page.evaluate(() => {
      const p = structuredClone(window.__MINIDUCK_DANCE__.getProject());
      Object.assign(p.bodyBlocks.at(-1), { durationSec: 30, loop: true });
      return JSON.stringify({ ...p, title: "长舞" });
    }));
    await s.page.waitForFunction(() => window.__MINIDUCK_DANCE__.getProject().title === "长舞");
    await s.page.evaluate(() => window.__MINIDUCK_DANCE__.setPlayheadSec(16.3));
    await s.page.click("#btn-play");
    await pause(1500);
    const view = await s.page.evaluate(() => {
      const box = document.querySelector(".tl-scroll").getBoundingClientRect(), x = document.querySelector(".tl-playhead").getBoundingClientRect().left;
      return { scrolled: document.querySelector(".tl-scroll").scrollLeft, inSight: x >= box.left && x <= box.right };
    });
    s.check("the timeline turns the page when the playhead runs out of it", view.scrolled > 0 && view.inSight, view);
    await s.page.click("#btn-play");
  },

  /** The song belongs to the dance: undone, redone, exchanged and missed together with it. */
  async songs(s) {
    const bpm = () => s.page.evaluate(() => Number(document.getElementById("bpm-input").value));
    const dropShown = () => s.page.evaluate(() => document.getElementById("btn-drop-song").offsetWidth > 0);
    const chip = () => s.text("music-chip");
    await s.openSong("夜曲.wav", 8, 100);
    await s.page.waitForFunction(() => window.__MINIDUCK_DANCE__.getProject().song === "夜曲.wav");
    const opened = { chip: await chip(), bpm: await bpm(), drop: await dropShown() };
    s.check("a song replaces the built-in groove and sets the tempo", opened.chip === "夜曲.wav (8s)" && near(opened.bpm, 100, 2) && opened.drop, opened);
    await s.click("#btn-undo");
    const undone = { chip: await chip(), bpm: await bpm(), drop: await dropShown() };
    s.check("undo brings the groove back, at its tempo", undone.chip === "内置电子节拍 (120 BPM)" && undone.bpm === 120 && !undone.drop, undone);
    await s.click("#btn-redo");
    s.check("redo brings the song back without its file", (await chip()) === "夜曲.wav (8s)" && near(await bpm(), 100, 2));

    await s.page.click("#btn-play");
    await pause(400);
    await s.page.click("#btn-drop-song");
    await pause(400);
    const c = await s.clocks();
    s.check("a song can be dropped while it plays; the groove goes on from there", (await chip()).startsWith("内置电子节拍") && c.playing && c.song !== null && Math.abs(c.dance - c.song) < 0.15, c);
    await s.page.click("#btn-play");
    await s.click("#btn-undo");
    await s.page.evaluate(() => window.__MINIDUCK_DANCE__.loadPreset("cute_meme_pack"));
    const example = await chip();
    await s.click("#btn-undo");
    s.check("an example comes with the groove it was made for, and undo returns to dance and song", example === "内置电子节拍 (110 BPM)" && (await chip()) === "夜曲.wav (8s)", { example });

    await s.openDance(await s.page.evaluate(() => JSON.stringify({ ...window.__MINIDUCK_DANCE__.getProject(), title: "存过的舞", song: "晨光.wav", bpm: 97 })));
    await s.page.waitForFunction(() => window.__MINIDUCK_DANCE__.getProject().title === "存过的舞");
    const missing = { chip: await chip(), toast: await s.text("stage-toast") };
    s.check("a saved dance asks for the song it was made to", missing.chip === "缺「晨光.wav」" && missing.toast.includes("选回来"), missing);
    await s.shot("19-song-missing");
    await s.openSong("晨光.wav", 6, 140);
    await s.page.waitForFunction(() => document.getElementById("music-chip").textContent.startsWith("晨光.wav"));
    s.check("and keeps the tempo it was saved with", (await bpm()) === 97, { bpm: await bpm() });

    const tap = await s.page.$("#btn-tap-bpm");
    for (let i = 0; i < 5; i++) {
      await tap.click();
      await pause(400 - 12);
    }
    await pause(1100);
    const tapped = await bpm();
    await s.click("#btn-undo");
    s.check("tapping along sets the tempo in one step", near(tapped, 150, 9) && (await bpm()) === 97, { tapped, undone: await bpm() });

    await s.openDance(await s.page.evaluate(() => {
      const { song: _none, ...p } = structuredClone(window.__MINIDUCK_DANCE__.getProject());
      const last = p.bodyBlocks.at(-1);
      Object.assign(last, { durationSec: 40 - last.startSec, loop: true });
      return JSON.stringify({ ...p, title: "四十秒的舞", bpm: 120 });
    }));
    await s.page.waitForFunction(() => window.__MINIDUCK_DANCE__.getProject().title === "四十秒的舞");
    await s.page.evaluate(() => window.__MINIDUCK_DANCE__.setPlayheadSec(30));
    await s.page.click("#btn-play");
    await pause(400);
    const late = await s.clocks();
    await s.page.click("#btn-play");
    await s.shot("20-groove-of-a-long-dance");
    await s.page.click("#btn-export");
    await s.page.waitForFunction(() => /\d 秒/.test(document.querySelector("#export-music-file span").textContent));
    const grooveRow = (await s.text("export-music-file")).replace(/\s+/g, " ").trim();
    s.check("the groove lasts as long as the dance, here and in the exported file", late.song !== null && near(late.song, late.dance, 0.15) && / 40\.0 秒 · \d+ KB$/.test(grooveRow), { ...late, grooveRow });
    await s.press("Escape");

    await s.reset();
    await s.click("#btn-clear-all");
    const cleared = await s.page.evaluate(() => ({ title: window.__MINIDUCK_DANCE__.getProject().title, select: document.getElementById("preset-select").selectedOptions[0].textContent }));
    await s.page.click("#btn-export");
    const dialog = await s.page.evaluate(() => ({ name: document.getElementById("export-name").value, row: document.getElementById("export-motion-file").textContent.trim(), off: document.getElementById("export-both").disabled }));
    s.check("an emptied example is a dance of its own, and an empty one is not exported", cleared.title === "我的舞" && cleared.select.startsWith("选一支") && dialog.name === "dance_01" && dialog.row.includes("时间轴还是空的") && dialog.off, { ...cleared, ...dialog });
    await s.press("Escape");
  },

  /** Held upright, on its side, and a tablet: everything can be reached, and a swipe is not a drag. */
  async phone(s) {
    const { touchscreen } = s.page;
    const swipe = async (from, dx, dy, restMs) => {
      await touchscreen.touchStart(from.x, from.y);
      await pause(restMs);
      for (let i = 1; i <= 12; i++) {
        await touchscreen.touchMove(from.x + (dx * i) / 12, from.y + (dy * i) / 12);
        await pause(12);
      }
      await s.frame();
    };
    for (const [name, width, height] of [["upright", 390, 844], ["on its side", 844, 390], ["a small one", 360, 640], ["a tablet", 820, 1180]]) {
      await s.page.setViewport({ width, height, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
      await pause(300);
      const lost = await s.controls();
      await s.page.evaluate(() => window.__MINIDUCK_DANCE__.setSideTab("pose"));
      await pause(100);
      const lostPosing = await s.controls();
      await s.page.evaluate(() => window.__MINIDUCK_DANCE__.setSideTab("library"));
      const raster = await s.page.evaluate(() => [document.querySelector(".tl-grid").clientHeight, ...[...document.querySelectorAll(".tl-grid canvas")].map((c) => c.clientHeight)]);
      s.check(`${name}: every control can be reached`, lost.length + lostPosing.length === 0, { lost, lostPosing });
      s.check(`${name}: the beat raster fits the rows`, new Set(raster).size === 1, raster);
    }
    await s.page.setViewport({ width: 390, height: 844, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    await pause(300);
    const untouched = await s.layout();
    const scrolled = () => s.page.evaluate(() => document.querySelector(".tl-scroll").scrollLeft);
    const step = await s.block("原地踏步");
    await swipe({ x: step.left + 150, y: step.y }, -120, 0, 0);
    await touchscreen.touchEnd();
    await pause(400);
    s.check("a swipe across the blocks scrolls the timeline and moves nothing", (await scrolled()) > 60 && (await s.layout()) === untouched, { scrollLeft: await scrolled() });
    await s.page.evaluate(() => { document.querySelector(".tl-scroll").scrollLeft = 0; });
    const tilt = await s.block("歪头杀");
    await swipe({ x: tilt.left + 30, y: tilt.y }, 60, 0, 400);
    await touchscreen.touchEnd();
    await s.frame();
    await s.settled();
    s.check("a finger that rests on a block picks it up", (await s.layout()) !== untouched && (await scrolled()) === 0, { at: await s.seconds("歪头杀") });
    await s.reset();
    const card = await s.card("稳稳站姿");
    await swipe(card, 200 - card.x, step.y - card.y, 400);
    await touchscreen.touchEnd();
    await s.frame();
    await s.settled();
    s.check("a card is carried up from the library onto its lane", (await s.order()).includes("稳稳站姿"), { order: await s.order() });
  },

  zoomIn: (s) => dragZoomed(s, "in", -4),
  zoomOut: (s) => dragZoomed(s, "out", 5),

  /** The other demo: 110 BPM, blocks off the beat raster, and a stop at the physics engine. */
  async physics(s) {
    await s.page.evaluate(() => window.__MINIDUCK_DANCE__.loadPreset("cute_meme_pack"));
    await s.settled();
    const squat = await s.block("活力深蹲");
    await s.drag(squat.right - 4, squat.y, 60);
    await s.shot("14-110-bpm-stretch-held");
    await s.release();
    s.check("other tempo: stretched without overlap", (await s.overlaps()).length === 0, await s.seconds("活力深蹲"));
    const meta = await s.page.evaluate(() => window.__MINIDUCK_DANCE__.getCompiledMeta());
    await s.page.evaluate(() => window.__MINIDUCK_DANCE__.setPreviewMode("physics"));
    const roll = await s.page.evaluate(() => window.__MINIDUCK_DANCE__.runPhysicsRollout());
    s.check("the physics try-out plays the edited dance to its end", roll.framesStepped === meta.frames, { framesStepped: roll.framesStepped, meanJointRmseDeg: roll.meanJointRmseDeg, fallFrames: roll.fallFrames });
    const kick = await s.block("霸气踢腿");
    await s.drag(kick.left + 60, kick.y, 40);
    await s.release();
    const pill = await s.page.evaluate(() => document.getElementById("stage-info-pill").textContent);
    s.check("an edit in physics mode restarts from the new dance", pill.includes("就绪"), { pill });
  },

  /** The roll is done by its own policy or by the tracker: part of the dance, obeyed by the try-out and the .mdm alike. */
  async skillMode(s) {
    const text = (id) => s.page.evaluate((i) => document.getElementById(i).textContent, id);
    const pill = (part) => s.page.waitForFunction((t) => document.getElementById("stage-info-pill").textContent.includes(t), { timeout: 60000, polling: 30 }, part);
    const badge = () => s.page.evaluate(() => [...document.querySelectorAll(".tl-lane-body .tl-block")].find((e) => e.textContent.includes("招牌前滚翻")).textContent);
    const mdm = () => s.page.evaluate(() => {
      const d = new DataView(new Uint8Array(window.__MINIDUCK_DANCE__.exportMdmBytes()).buffer);
      const frames = d.getUint32(32, true), version = d.getUint16(4, true), at = 64 + frames * 48;
      if (d.byteLength === at) return { version, bytes: 0 };
      const name = String.fromCharCode(...new Uint8Array(d.buffer, at + 8, 16)).replace(/\0+$/, "");
      return { version, bytes: d.byteLength - at, start: d.getUint32(at, true), end: d.getUint32(at + 4, true), name };
    });
    const isDefault = async () => (await text("btn-skill-mode")) === "高难动作：专用策略" && (await badge()).includes("专用策略");

    s.check("a dance with a roll leaves it to the roll's own policy", await isDefault());
    const own = await mdm();
    s.check("the .mdm names the policy and both hand-over frames", own.version === 2 && own.bytes === 32 && own.name === "roulade" && own.start === 500 && own.end === 625, own);

    await s.click("#btn-skill-mode");
    s.check("one click gives the roll to the tracker", (await text("btn-skill-mode")) === "高难动作：SuperMimic" && (await badge()).includes("原速"));
    const plain = await mdm();
    s.check("the .mdm then hands nothing over", plain.version === 2 && plain.bytes === 0, plain);
    await s.press("KeyZ", "Control");
    s.check("undo brings the policy back", await isDefault());

    await s.page.evaluate(() => window.__MINIDUCK_DANCE__.setPreviewMode("physics"));
    await s.page.evaluate(() => window.__MINIDUCK_DANCE__.setPlayheadSec(11.5));
    // The dance runs in real time while this script is waiting for an answer, so the page notes down every picture itself.
    await s.drawing(false);
    await s.page.evaluate(() => {
      const [clock, pill] = ["transport-time", "stage-info-pill"].map((id) => document.getElementById(id));
      window.__pictures = [];
      new MutationObserver(() => window.__pictures.push([parseFloat(clock.textContent.split(":")[1]), pill.textContent]))
        .observe(clock, { childList: true });
    });
    await s.page.click("#btn-play");
    await pill("专用策略 roulade 控制中");
    await pill("SuperMimic 200 Hz");
    const { begun, before, taken, back } = await s.page.evaluate(() => {
      const seen = window.__pictures, skill = seen.findIndex(([, who]) => who.includes("专用策略 roulade 控制中"));
      return { begun: seen[0][0], before: seen[Math.max(0, skill - 1)][0], taken: seen[skill][0], back: seen.slice(skill).find(([, who]) => who.startsWith("SuperMimic 200 Hz"))[0] };
    });
    s.check("played from the middle of the roll, the move starts from its beginning", begun >= 10 && begun < 10.6, { begun });
    // Nothing is known of the time between two pictures: the policy took over after `before` and no later than `taken`.
    s.check("played live, the policy takes over at the roll and hands back before the bow", taken >= 10 && taken < 11 && back > before + 1 && back <= 12.6, { before, taken, back });
    await s.drawing(true);
    await s.page.evaluate(() => window.__MINIDUCK_DANCE__.setPlayheadSec(10));
    await s.page.click("#btn-play");
    await pill("专用策略 roulade 控制中");
    await s.shot("16-roll-by-its-own-policy");
    const whole = await s.page.evaluate(() => window.__MINIDUCK_DANCE__.runPhysicsRollout());
    s.check("the whole dance stays on its feet, with one hand-over each way", whole.settled && whole.fallFrames === 0 && whole.framesStepped === 800 && whole.skills.length === 1 && whole.skills[0].toFrame <= 625, whole);

    const motionFile = async () => (await text("export-motion-file")).replace(/\s+/g, " ").trim();
    await s.page.click("#btn-export");
    s.check("the export dialog says that a dedicated policy does part of the dance", /16\.0 秒 · \d+ KB · 1 段由专用策略做$/.test(await motionFile()), { row: await motionFile() });
    await s.press("Escape");

    await s.openDance(await s.page.evaluate(() => {
      const p = structuredClone(window.__MINIDUCK_DANCE__.getProject());
      Object.assign(p.bodyBlocks.at(-1), { durationSec: 120, loop: true });
      return JSON.stringify({ ...p, title: "很长的舞" });
    }));
    await s.page.waitForFunction(() => window.__MINIDUCK_DANCE__.getProject().title === "很长的舞");
    await s.page.click("#btn-export");
    s.check("also when the dance is too long and gets cut", /120\.0 秒 · \d+ KB · 1 段由专用策略做 ?一支舞最长 120 秒，后面 13\.0 秒放不进去$/.test(await motionFile()), { row: await motionFile() });
    await s.shot("18-export-too-long");
    await s.press("Escape");

    await s.reset();
    const roll = await s.block("招牌前滚翻");
    await s.page.mouse.click(roll.left + 60, roll.y);
    await s.press("Delete");
    s.check("a dance without such a move does not ask", await s.page.evaluate(() => document.getElementById("btn-skill-mode").getBoundingClientRect().width === 0));
  },

  /** Screen refreshes while the mouse is moved without a break. */
  async smoothness(s) {
    const roll = await s.block("招牌前滚翻");
    await s.page.mouse.move(roll.left + 60, roll.y);
    await s.page.mouse.down();
    await s.page.evaluate(() => {
      window.__frames = [];
      const tick = (t) => {
        window.__frames.push(t);
        window.__raf = requestAnimationFrame(tick);
      };
      window.__raf = requestAnimationFrame(tick);
    });
    for (let i = 0; i < 240; i++) await s.page.mouse.move(roll.left + 60 + 100 * Math.sin(i / 20), roll.y);
    const pace = await s.page.evaluate(() => {
      cancelAnimationFrame(window.__raf);
      const gaps = window.__frames.slice(1).map((t, i) => t - window.__frames[i]).sort((a, b) => a - b);
      return { frames: gaps.length, medianMs: +gaps[gaps.length >> 1].toFixed(1), p95Ms: +gaps[Math.floor(gaps.length * 0.95)].toFixed(1) };
    });
    await s.release();
    s.check("dragging keeps up with a 60 Hz screen", pace.medianMs < 17.5 && pace.p95Ms < 34, pace);
    const commitMs = await s.page.evaluate(() => {
      const t0 = performance.now();
      window.__MINIDUCK_DANCE__.loadPreset("electro_duck");
      return Math.round(performance.now() - t0);
    });
    s.check("recompiling after a gesture is not noticeable", commitMs < 100, { commitMs });
  },
};

async function dragZoomed(s, name, notches) {
  const target = await s.block("蓄力稳站");
  await s.page.mouse.move(target.left, target.y);
  await s.page.keyboard.down("Control");
  for (let i = 0; i < Math.abs(notches); i++) await s.page.mouse.wheel({ deltaY: Math.sign(notches) * 100 });
  await s.page.keyboard.up("Control");
  await pause(200);
  const zoomed = await s.block("蓄力稳站");
  const pxPerSec = Math.round(zoomed.right - zoomed.left); // the hold is one second long
  // Whole-pixel scroll positions cost up to half a pixel per notch. Zoomed out, the start of the
  // timeline is a hard stop for scrolling, so only zooming in can hold the point.
  if (name === "in") s.check("zooming holds the time under the pointer", near(zoomed.left, target.left, 3), { movedPx: +(zoomed.left - target.left).toFixed(1) });

  const roll = await s.block("招牌前滚翻");
  let trail = 0;
  await s.drag(roll.left + 20, roll.y, 44, async (px) => {
    if (px >= 4) trail = Math.max(trail, Math.abs((await s.block("招牌前滚翻")).left - roll.left - px));
  });
  s.check(`zoomed ${name}: a held block follows the pointer`, trail < TRAIL_PX && (await s.overlaps()).length === 0, { trailPx: +trail.toFixed(1), pxPerSec });
  await s.shot(`13-zoom-${name}-held`);
  await s.release();
  s.check(`zoomed ${name}: no overlap after release`, (await s.overlaps()).length === 0 && pxPerSec !== PX_PER_SEC);
}

/**
 * Lets a scenario skip the actual 3D drawing by setting `window.__drawNothing`. Without a graphics card one frame takes so long that a quick swipe
 * reaches the page more than a second late and looks like a finger resting on a card, and that
 * clocks read between two frames seem to be apart.
 */
function skipDrawing(fromTheStart) {
  window.__drawNothing = fromTheStart;
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (kind, ...rest) {
    const context = getContext.call(this, kind, ...rest);
    if (!context || !/webgl/.test(kind)) return context;
    for (const draw of ["drawElements", "drawArrays", "clear"]) {
      const real = context[draw];
      context[draw] = (...args) => { if (!window.__drawNothing) real.apply(context, args); };
    }
    return context;
  };
}

async function play(name, url) {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--mute-audio"],
  });
  const page = await browser.newPage();
  const studio = new Studio(page);
  try {
    const finger = name === "touch" || name === "phone";
    await page.setViewport({ width: 1440, height: 900, hasTouch: finger });
    await page.evaluateOnNewDocument(skipDrawing, finger || name === "playing" || name === "songs");
    const ours = (address) => !address?.endsWith("/favicon.ico");
    page.on("console", (m) => { if (m.type() === "error" && ours(m.location().url)) studio.problems.push(m.text()); });
    page.on("pageerror", (e) => studio.problems.push(String(e)));
    page.on("response", (r) => { if (r.status() >= 400 && ours(r.url())) studio.problems.push(`${r.status()} ${r.url()}`); });
    await page.goto(url);
    await page.waitForSelector("#boot-mask.hidden", { timeout: 60000 });
    await studio.frame();
    await SCENARIOS[name](studio);
  } catch (error) {
    studio.check(`scenario ran to its end`, false, String(error));
    await studio.shot(`error-${name}`).catch(() => {});
  } finally {
    await browser.close();
  }
  studio.check("no console errors, page errors or failed requests", studio.problems.length === 0, studio.problems);
  return studio.checks.map((c) => ({ scenario: name, ...c }));
}

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const server = /^https?:/.test(site) ? null : await serve(path.resolve(site));
  const url = server ? `http://127.0.0.1:${server.address().port}/dance.html` : site;
  const wanted = only ? only.split(",") : Object.keys(SCENARIOS);
  // The frame-rate reading comes last, on an otherwise idle machine.
  const checks = (await Promise.all(wanted.filter((n) => n !== "smoothness").map((name) => play(name, url)))).flat();
  if (wanted.includes("smoothness")) checks.push(...(await play("smoothness", url)));
  server?.close();

  fs.writeFileSync(path.join(outDir, "report.json"), `${JSON.stringify({ url: server ? site : url, checks }, null, 2)}\n`);
  for (const c of checks) console.log(`${c.ok ? "ok   " : "ERROR"} ${c.scenario}: ${c.name}  ${JSON.stringify(c.detail) ?? ""}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} checks passed`);
  process.exit(failed > 0 ? 1 : 0);
})().catch((error) => {
  console.error("ERROR", error);
  process.exit(1);
});
