"""评测：在固定测试场景中运行一份策略，与出厂策略逐台比较，并录制视频。

    python -m training.evaluate walk --checkpoint runs/walk/last.ckpt --out exam

测试场景固定：随机生成 256 台机器人，难度取最高，两份策略的机器人与初始状态相同。
验收标准：成功台数不显著少于出厂策略。站立评测两个场景，第二个从仰躺在光滑地面开始。
输出目录包含结果 json、录像 mp4 与缩略图 png。
"""
import argparse
import json
import math
import subprocess
from dataclasses import dataclass
from pathlib import Path

import torch
from PIL import Image, ImageDraw

from miniduck_sim import DuckEnv
from miniduck_sim.handover import SHIPPED, FrozenPolicy
from training.ppo import PPOModule
from training.supermimic import SuperMimicModule, player

ROBOTS = 256                                   # 评测的机器人台数
# 各动作的评测场景，未列出的只评测自身场景
EXAMS = {
    "standup": ("standup", "standup_face_up"),
    "supermimic": ("track",),
}


@dataclass
class Result:
    """每台机器人一个数值。"""

    achieved: torch.Tensor                     # 是否成功
    fell: torch.Tensor                         # 是否摔倒
    reward: torch.Tensor                       # 每秒奖励


class Film:
    """录像：逐帧送入显卡编码，不在内存中累积；另存 24 张缩略图拼成一张总览图。"""

    def __init__(self, path, steps):
        self.path, self.every, self.pictures = Path(path), max(1, steps // 24), []
        self.path.parent.mkdir(parents=True, exist_ok=True)
        frames = "-f rawvideo -pix_fmt rgb24 -s 1280x960 -r 50 -i -"
        coding = "-c:v h264_nvenc -pix_fmt yuv420p"        # 显卡编码
        self.encoder = subprocess.Popen(
            [*f"ffmpeg -y -v error {frames} {coding}".split(), f"{path}.mp4"],
            stdin=subprocess.PIPE,
        )

    def add(self, step, frame):
        self.encoder.stdin.write(frame.tobytes())
        if step % self.every == 0 and len(self.pictures) < 24:
            picture = Image.fromarray(frame).resize((400, 300))
            label = f"{step / 50:.1f} s"
            pen = ImageDraw.Draw(picture)
            pen.text((10, 8), label, fill="black", font_size=20)
            self.pictures.append(picture)

    def close(self):
        self.encoder.stdin.close()
        if self.encoder.wait():
            raise RuntimeError("ffmpeg 没能写出录像，看上面它报的错")
        sheet = Image.new("RGB", (6 * 400, 4 * 300), "white")
        for i, picture in enumerate(self.pictures):
            sheet.paste(picture, (i % 6 * 400, i // 6 * 300))
        sheet.save(f"{self.path}.png")


@torch.inference_mode()
@torch.random.fork_rng()                       # 评测的随机种子独立，不影响训练
def examine(skill, policy, film=None, dance=None, level=None):
    """评测一个场景，返回每台的结果。film 是录像路径，录制第一台；dance 是自编舞蹈。

    level 指定按训练第几轮的难度评测，默认取最高难度。未完成训练的策略应指定它：
    这类策略没有接触过最高难度的指令。
    """
    env = DuckEnv(
        skill,
        num_envs=ROBOTS,
        seed=7,                                # 种子固定，机器人参数相同
        exam=True,                             # 最高难度，参考动作取训练时未使用的
        dance=dance,                           # 指定自编舞蹈时全部跟踪它
        render_mode="rgb_array" if film else None,
    )
    if level is not None:
        env.round = level
    observation, _ = env.reset()
    film = Film(film, env.exam_steps) if film else None
    zeros = torch.zeros(env.num_envs, device=env.device)
    result, seconds = Result(achieved=zeros, fell=zeros, reward=zeros), zeros
    started, over = zeros == 0, zeros > 0
    for step in range(env.exam_steps):
        if film:
            film.add(step, env.render())
        action = policy(observation, started)
        observation, reward, terminated, truncated, info = env.step(action)
        # 每台只统计第一个回合
        result.achieved = torch.where(over, result.achieved, info["achieved"])
        result.fell = torch.where(over, result.fell, info["fell"])
        result.reward = result.reward + ~over * reward
        seconds = seconds + ~over * env.step_s
        started = terminated | truncated
        over = over | started
    if film:
        film.close()
    env.close()
    result.achieved = result.achieved * (1 - result.fell)      # 摔倒即视为未成功
    result.reward = result.reward / seconds
    return result


def load(skill, checkpoint):
    """读取训练保存的模型。"""
    module = SuperMimicModule if skill == "supermimic" else PPOModule
    return module.load_from_checkpoint(checkpoint, map_location="cuda").eval()


def as_policy(model, network=None):
    """模型 → 评测使用的策略：（观测，哪些机器人刚开始回合）→ 动作。

    network 可替换为导出后的网络，此时评测的是导出结果。
    """
    network = network or model
    if isinstance(model, SuperMimicModule):
        return player(network)                 # 需要保存最近 8 步的读数
    return lambda observation, _: network(observation["observation"])


def compare(new, shipped):
    """逐台比较：同一台机器人、相同初始状态下，两份策略是否成功。"""
    won = int((new.achieved > shipped.achieved).sum())
    lost = int((new.achieved < shipped.achieved).sum())
    # 符号检验：假设两份策略水平相同，随机波动造成这一差距的概率
    ways = sum(math.comb(won + lost, k) for k in range(min(won, lost) + 1))
    chance = min(1.0, 2 * ways / 2 ** (won + lost))
    return {
        "won": won,                            # 出厂策略失败、本策略成功
        "lost": lost,                          # 出厂策略成功、本策略失败
        "chance": chance,
        "passed": won >= lost or chance >= 0.05,
    }


def summary(result):
    return {
        "count": len(result.achieved),
        "achieved": int(result.achieved.sum()),
        "fell": int(result.fell.sum()),
        "reward_per_s": float(result.reward.mean()),
    }


def main():
    parser = argparse.ArgumentParser(description="评测一份策略")
    parser.add_argument("skill", help="动作：walk、standup、… 或 supermimic")
    parser.add_argument("--checkpoint", type=Path, help="权重；默认只评测出厂策略")
    parser.add_argument("--out", type=Path, required=True, help="结果与录像的目录")
    parser.add_argument("--dance", type=Path, help="supermimic：评测自编舞蹈")
    args = parser.parse_args()

    model = load(args.skill, args.checkpoint) if args.checkpoint else None
    frozen = FrozenPolicy(args.skill).cuda() if args.skill in SHIPPED else None
    reports = {}
    for exam in EXAMS.get(args.skill, (args.skill,)):
        report, shipped, new = reports.setdefault(exam, {}), None, None
        if frozen:
            shipped = examine(exam, as_policy(frozen))
            report["shipped"] = summary(shipped)
        if model:
            film = args.out / exam
            new = examine(exam, as_policy(model), film=film, dance=args.dance)
            report["new"] = summary(new)
        if shipped and new:
            report["compare"] = compare(new, shipped)
    args.out.mkdir(parents=True, exist_ok=True)
    text = json.dumps(reports, ensure_ascii=False, indent=2)
    (args.out / f"{args.skill}.json").write_text(text + "\n", encoding="utf-8")
    print(text)
    if any(not r["compare"]["passed"] for r in reports.values() if "compare" in r):
        raise SystemExit("未通过验收：成功台数显著少于出厂策略")


if __name__ == "__main__":
    main()
