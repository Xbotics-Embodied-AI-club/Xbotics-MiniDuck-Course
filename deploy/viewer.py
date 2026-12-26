"""看一份策略在仿真里怎么动。

    python -m deploy.viewer walk                                        出厂策略
    python -m deploy.viewer walk --policy runs/walk/last.ckpt           训练存下的权重
    python -m deploy.viewer walk --policy walk.onnx                     导出的 ONNX
    python -m deploy.viewer walk --policy velstand-flat.mdp             机器人上的那份文件
    python -m deploy.viewer supermimic --policy last.ckpt --dance my_dance.npz

有显示器就开 MuJoCo 窗口，没有就在浏览器里看（终端会打印网址）；加 --browser 总用浏览器，
走路时那里有滑块可以给速度指令。
"""
import argparse
import os
from pathlib import Path

import onnxruntime
import torch
from assets import POLICY_HEADER_BYTES, read_policy_blob
from mjlab.viewer import NativeMujocoViewer, ViserPlayViewer

from deploy.int8 import OnGpu, policy_from_mdp
from miniduck_sim import DuckEnv
from miniduck_sim.handover import SHIPPED, FrozenPolicy
from training.evaluate import load
from training.supermimic import player


class Onnx:
    """导出的 ONNX，一次只算一条。"""

    def __init__(self, path: Path):
        self.session = onnxruntime.InferenceSession(str(path), providers=["CPUExecutionProvider"])

    def __call__(self, seen: torch.Tensor) -> torch.Tensor:
        rows = [self.session.run(["actions"], {"obs": row[None]})[0] for row in seen.cpu().numpy()]
        return torch.cat([torch.from_numpy(row) for row in rows]).to(seen.device)


def read_network(skill: str, path: Path | None, device: str):
    """按文件后缀读出策略网络：观测 → 动作。"""
    if path is None:
        if skill not in SHIPPED:
            raise SystemExit(f"{skill} 没有出厂的 ONNX，用 --policy 指定一份")
        return FrozenPolicy(skill).to(device)
    if path.suffix == ".mdp":
        blob = path.read_bytes()
        return OnGpu(policy_from_mdp(read_policy_blob(blob), blob[POLICY_HEADER_BYTES:])[0], device)
    if path.suffix == ".onnx":
        return Onnx(path)
    return load(skill, path).to(device)


class Stage:
    """把 DuckEnv 接到 mjlab 的查看器上。"""

    def __init__(self, env: DuckEnv, policy):
        self.env, self.policy = env, policy
        self.num_envs, self.device = env.num_envs, env.device
        self.unwrapped, self.cfg = env.world, env.world.cfg
        self.started = torch.ones(env.num_envs, dtype=torch.bool, device=env.device)

    def get_observations(self):
        return self.env.observation

    def step(self, action):
        result = self.env.step(action)
        self.started = result[2] | result[3]
        return result

    def reset(self):
        self.started = torch.ones_like(self.started)
        return self.env.reset()

    def close(self):
        self.env.close()

    @torch.inference_mode()
    def act(self, observation):
        return self.policy(observation, self.started)


def main():
    parser = argparse.ArgumentParser(description="看一份策略在仿真里怎么动")
    parser.add_argument("skill", help="动作：walk、standup、… 或 supermimic")
    parser.add_argument("--policy", type=Path, help=".ckpt、.onnx 或 .mdp；不给就看出厂策略")
    parser.add_argument("--dance", type=Path, help="supermimic：跳自己编的舞")
    parser.add_argument("--robots", type=int, default=1, help="同时放几只，各是不同的机器人")
    parser.add_argument("--browser", action="store_true", help="在浏览器里看")
    args = parser.parse_args()

    device = "cuda:0" if torch.cuda.is_available() else "cpu"
    network = read_network(args.skill, args.policy, device)
    tracker = args.skill == "supermimic"
    env = DuckEnv(
        "track" if tracker else args.skill,
        num_envs=args.robots,
        device=device,
        exam=True,
        dance=args.dance,
    )
    policy = player(network) if tracker else lambda seen, _: network(seen["observation"])
    stage = Stage(env, policy)
    stage.reset()
    window = bool(os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY") or os.name == "nt")
    viewer = NativeMujocoViewer if window and not args.browser else ViserPlayViewer
    viewer(stage, stage.act).run()


if __name__ == "__main__":
    main()
