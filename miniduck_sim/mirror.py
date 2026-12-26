"""左右镜像。小鸭子左右对称：把看到的左右翻过来，该做的动作也正好左右翻过来。

腿换边并反号（两条腿的关节轴是镜像装的）；颈俯仰、头俯仰不变，头偏航、头横滚反号。
前后、左右、上下三个分量里只有左右反号；绕这三个轴的转动反过来，只有俯仰不变。

一段数据由若干块依次拼成，每块写成（取第几个数，乘 1 还是 −1）。
"""
from functools import cache

import torch

DIRECTION = ((0, 1), (1, -1), (2, 1))              # 速度、重力方向：前后、左右、上下
ROTATION = ((0, -1), (1, 1), (2, -1))              # 角速度：横滚、俯仰、偏航
JOINTS = (
    (9, -1), (10, -1), (11, -1), (12, -1), (13, -1),        # 左腿取右腿的
    (5, 1), (6, 1), (7, -1), (8, -1),                       # 颈俯仰、头俯仰、头偏航、头横滚
    (0, -1), (1, -1), (2, -1), (3, -1), (4, -1),            # 右腿取左腿的
)
COMMAND = (
    (0, 1), (1, -1), (2, -1),                               # 前进、侧移、转向
    (3, 1), (4, 1), (5, -1), (6, -1),                       # 头部姿态
    (7, 1), (8, -1), (9, 1), (10, -1), (11, 1), (12, -1),   # 身体前后、左右、高低、横滚、俯仰、偏航
)
SENSED = (ROTATION, DIRECTION, JOINTS, JOINTS, JOINTS)      # 角速度、重力、关节角、关节速度、上一拍动作
POLICY_VIEW = (*SENSED, COMMAND)                            # 策略看到的 61 个数
# 参考动作的一帧：关节角、重力方向、高度、朝向变化、速度、转向
REFERENCE_FRAME = (JOINTS, DIRECTION, ((0, 1),), ((0, 1), (1, -1)), DIRECTION, ((0, -1),))


@cache
def _table(blocks: tuple, device: torch.device) -> tuple[torch.Tensor, torch.Tensor]:
    take, sign = [], []
    for block in blocks:
        start = len(take)
        take += [start + source for source, _ in block]
        sign += [flip for _, flip in block]
    with torch.inference_mode(False):              # 首次使用时可能处于评测模式；这两张表后续训练仍需使用
        return torch.tensor(take, device=device), torch.tensor(sign, device=device, dtype=torch.float32)


def mirror(values: torch.Tensor, *blocks: tuple) -> torch.Tensor:
    """把最后一维左右翻过来；blocks 说明它由哪几块依次拼成。"""
    take, sign = _table(blocks, values.device)
    return values[..., take] * sign
