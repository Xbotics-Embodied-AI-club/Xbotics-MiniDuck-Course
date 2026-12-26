"""和机上别的策略交接。

机器人身上同时有几份策略，固件按指令在它们之间切换。训练一份策略时，别的几份用出厂的 ONNX，冻结不更新：
归它们管的环境，`DuckEnv.step` 把动作换成它们的，这几步的数据标成 mine = False，不拿来训练。
这样站立策略练得到「走到一半松手」「刚坐完站起来」那一下，走路策略也要对停下来好不好接负责。
"""
import json
from dataclasses import dataclass
from pathlib import Path

import onnx
import torch
from mjlab.managers import CommandTerm, CommandTermCfg
from onnx import numpy_helper
from torch import nn

from miniduck_sim.servo import HARDWARE, HEAD

POLICIES = Path(__file__).resolve().parents[1] / "policies" / HARDWARE["id"]
SELF = 0                           # 正在训练的这份策略
# 固件下发站立策略的动作时乘 0.8：幅度小一点，真机上 4 Hz 的晃动就起不来。从地上爬起来时乘 1
STANDING_SCALE = 0.80
# 固件做这个动作时不听策略的那几路（动作的下标），一直让它回正：前滚翻收尾时策略会把头往右甩约 100°
MUTED = {"roulade": [7]}
# 每个动作现役的出厂策略在 policies/<硬件>/ 里的目录名
SHIPPED = {
    "standup": "standup-slope",
    "walk": "velstand-slope",
    "sitstand": "sitstand",
    "ground_pick": "ground-pick",
    "ball_kick": "ball-kick",
    "roulade": "roulade",
}


class FrozenPolicy(nn.Module):
    """某个动作的出厂策略：网络从 ONNX 读出，板上低通从同目录的运行配置读出。"""

    def __init__(self, skill: str):
        super().__init__()
        folder = POLICIES / SHIPPED[skill]
        config, = (file for file in folder.glob("*.json") if file.name != "MANIFEST.json")
        action = json.loads(config.read_text(encoding="utf-8"))["action"]
        self.lowpass = action["legs_alpha"], action["head_alpha"]          # 板上低通（腿、头）
        self.scale = STANDING_SCALE if skill == "standup" else 1.0         # 动作乘多少再加到站姿上
        self.muted = MUTED.get(skill, [])
        path, = folder.glob("*.onnx")
        graph = onnx.load(str(path)).graph
        value = {item.name: torch.tensor(numpy_helper.to_array(item)).float() for item in graph.initializer}
        self.register_buffer("mean", value[graph.node[0].input[1]].reshape(-1))
        self.register_buffer("std", value[graph.node[1].input[1]].reshape(-1))
        layers: list[nn.Module] = []
        for node in graph.node[2:]:
            if node.op_type == "Elu":
                layers.append(nn.ELU())
                continue
            weight, bias = value[node.input[1]], value[node.input[2]]
            linear = nn.Linear(weight.shape[1], weight.shape[0])
            linear.weight.data, linear.bias.data = weight, bias
            layers.append(linear)
        self.net = nn.Sequential(*layers)
        self.requires_grad_(False)

    def forward(self, observation: torch.Tensor) -> torch.Tensor:
        action = self.net((observation - self.mean) / self.std)
        action[:, self.muted] = 0.0
        return action


class Handover(CommandTerm):
    """每一拍定下归谁管、给它什么指令。走路与站立各写自己的剧本（`plan`）。"""

    skills: tuple[str, ...] = ()                # 用哪几个动作的出厂策略，编号从 1 起

    def __init__(self, cfg, env):
        super().__init__(cfg, env)
        self.robot = env.scene["robot"]
        self.partners = nn.ModuleList(FrozenPolicy(skill) for skill in self.skills).to(env.device)
        self.who = torch.zeros(self.num_envs, dtype=torch.long, device=self.device)
        self.ends = torch.full((self.num_envs,), float(env.cfg.episode_length_s), device=self.device)   # 剧本几秒演完
        self._command = torch.zeros(self.num_envs, 13, device=self.device)
        self.board = None

    @property
    def command(self) -> torch.Tensor:
        return self._command

    @property
    def clock(self) -> torch.Tensor:
        """这个回合走了多少秒。"""
        return self._env.episode_length_buf * self._env.step_dt

    def plan(self) -> tuple[torch.Tensor, torch.Tensor]:
        """返回（归谁管，13 个指令）。"""
        raise NotImplementedError

    def scale(self, who: torch.Tensor) -> torch.Tensor:
        """固件把这份策略的动作乘多少再下发。"""
        return self.scales[who]

    def forgets(self, before: torch.Tensor, after: torch.Tensor) -> torch.Tensor:  # noqa: ARG002
        """上一拍归 before 管、这一拍归 after 管，固件清不清低通历史与上一拍动作。站立与走路互切不清。"""
        return torch.zeros_like(before, dtype=torch.bool)

    def act(self, action: torch.Tensor, observation: torch.Tensor) -> torch.Tensor:
        """归别的策略管的环境，动作换成它们的。"""
        action = action.clone()
        for number, partner in enumerate(self.partners, start=1):
            rows = self.who == number
            if rows.any():
                action[rows] = partner(observation[rows])
        return action

    def _bind(self) -> None:
        """动作管理器比指令管理器晚建，第一次用到时才取板子。"""
        self.board = self._env.action_manager.get_term("joint_pos")
        head = torch.tensor([name in HEAD for name in self.board.target_names], device=self.device)
        partners = [torch.where(head, neck, legs) for legs, neck in (partner.lowpass for partner in self.partners)]
        self.alphas = torch.stack([self.board.alpha[0].clone(), *partners])
        self.scales = torch.tensor([1.0, *(partner.scale for partner in self.partners)], device=self.device)

    def _update_command(self) -> None:
        if self.board is None:
            self._bind()
        before = self.who
        self.who, self._command = self.plan()
        cleared = self.forgets(before, self.who) & (self.clock > 0)
        if cleared.any():
            self.board.forget(cleared.nonzero().flatten())
        self.board.obey(self.alphas[self.who], self.scale(self.who)[:, None])

    def _resample_command(self, env_ids) -> None:
        pass

    def _update_metrics(self) -> None:
        pass


@dataclass(kw_only=True)
class HandoverCfg(CommandTermCfg):
    script: type[Handover]
    exam: bool = False                          # 是否处于评测模式，由 env.py 填入
    resampling_time_range: tuple[float, float] = (1e9, 1e9)

    def build(self, env) -> Handover:
        return self.script(self, env)
