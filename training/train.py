"""训练入口：一条命令训练一个动作。

    python -m training.train walk --out runs/walk               从零训练走路
    python -m training.train walk --out runs/walk --resume      从上次的存档继续训练
    python -m training.train supermimic --out runs/mimic        一份策略跟踪所有动作

动作有 walk、standup、sitstand、ground_pick、ball_kick、roulade、supermimic。
输出目录包含训练曲线 metrics.csv 与权重：last.ckpt 是最新的一份，
另外每 250 轮保存一份，第 250 轮的文件名是 epoch=249.ckpt。
"""
import argparse
from pathlib import Path

import lightning as L
import torch
from lightning.pytorch.callbacks import ModelCheckpoint
from lightning.pytorch.loggers import CSVLogger, WandbLogger

from miniduck_sim import DuckEnv
from training.callbacks import (
    AdaptiveLearningRate,
    EntropySchedule,
    EpisodeLog,
    Examine,
    Symmetry,
    WidenRandomization,
)
from training.evaluate import load
from training.ppo import PPOModule, RolloutData
from training.supermimic import ReplayData, SuperMimicModule

# 每个动作的训练轮数与附加功能
RECIPES = {
    "walk": (6000, [
        Symmetry(
            weight=1.0,                        # 左右对称
            max_tilt_deg=35,                   # 只在未摔倒时生效
        ),
        EntropySchedule({4500: 0.002}),        # 最后四分之一减小探索，动作更精细
    ]),
    "standup": (12000, []),
    "sitstand": (3500, []),
    "ground_pick": (3500, []),
    "ball_kick": (2500, []),
    "roulade": (7000, [Symmetry(weight=0.5)]),
    "supermimic": (30000, []),
}


def parse():
    parser = argparse.ArgumentParser(description="训练小鸭子的一个动作")
    add = parser.add_argument
    add("skill", choices=RECIPES, help="要训练的动作")
    add("--out", type=Path, required=True, help="权重与曲线的输出目录")
    add("--num-envs", type=int, default=4096, help="并行仿真的机器人台数")
    add("--rounds", type=int, help="训练轮数，默认取该动作的设定")
    add("--seed", type=int, default=1, help="随机数种子")
    add("--save-every", type=int, default=250, help="保存权重的间隔（轮）")
    add("--exam-every", type=int, default=500, help="评测间隔（轮）")
    add("--resume", action="store_true", help="从 last.ckpt 继续训练")
    add("--init", type=Path, help="以这份权重为起点训练，轮数从 0 计")
    # 以下三个参数只用于 supermimic
    add("--dance", type=Path, help="加入自编舞蹈 .npz")
    add("--dreams", type=int, default=4096, help="每轮推演多少段")
    add("--world-first", type=int, default=0, help="前若干轮只训练世界模型")
    return parser.parse_args()


def main():
    args = parse()
    if (args.out / "last.ckpt").exists() and not args.resume:
        raise SystemExit(f"{args.out} 里已有训练结果：加 --resume 继续，或更换目录")
    rounds, extras = RECIPES[args.skill]
    L.seed_everything(args.seed)
    torch.set_float32_matmul_precision("high")

    if args.skill == "supermimic":
        env = DuckEnv(
            "track",                           # 跟踪参考动作
            num_envs=args.num_envs,            # 并行仿真的机器人台数
            seed=args.seed,                    # 随机数种子
            dance=args.dance,                  # 自编舞蹈及其左右镜像
        )
        model = SuperMimicModule(env.context_size, world_first=args.world_first)
        data = ReplayData(env, model, dreams=args.dreams)
    else:
        env = DuckEnv(
            args.skill,                        # 要训练的动作
            num_envs=args.num_envs,            # 并行仿真的机器人台数
            seed=args.seed,                    # 随机数种子
        )
        model = PPOModule()
        data = RolloutData(env, model)
        extras = [
            WidenRandomization(),              # 随机化范围由小到大
            AdaptiveLearningRate(),            # 按策略的变化幅度调整学习率
            *extras,
        ]
    if args.init:
        model.load_state_dict(load(args.skill, args.init).state_dict())
        env.round = 10**6                      # 已掌握基本动作，难度直接取最高
    env.stagger_episodes()
    curve = args.out / "metrics.csv"
    if args.resume and curve.exists():         # 曲线文件会重写，旧文件先改名保留
        curve.rename(args.out / f"metrics.{curve.stat().st_mtime:.0f}.csv")

    trainer = L.Trainer(
        max_epochs=args.rounds or rounds,      # 训练轮数
        reload_dataloaders_every_n_epochs=1,   # 每一轮都重新采集数据
        log_every_n_steps=1,                   # 每轮约 20 批，默认间隔 50 过大
        logger=[
            CSVLogger(
                args.out,                      # 曲线写入 metrics.csv
                name=None,                     # 直接放在输出目录里
                version="",                    # 不另建 version_0 子目录
            ),
            WandbLogger(
                save_dir=args.out,             # 日志目录
                name=args.skill,               # 本次训练的名称
                offline=True,                  # 离线记录，之后用 wandb sync 上传
                settings={"silent": True},     # 不在终端输出
            ),
        ],
        callbacks=[
            EpisodeLog(),                      # 记录各项奖励与终止原因
            Examine(args.skill, every=args.exam_every),    # 定期评测
            *extras,                           # 该动作的附加功能
            ModelCheckpoint(
                dirpath=args.out,              # 权重目录
                filename="{epoch}",            # 按轮数命名
                every_n_epochs=args.save_every,    # 保存间隔（轮）
                save_top_k=-1,                 # 全部保留
                save_last=True,                # 最新的另存为 last.ckpt
                enable_version_counter=False,  # 同名文件直接覆盖
            ),
        ],
        enable_progress_bar=False,             # 曲线见 metrics.csv
        enable_model_summary=False,
    )
    trainer.fit(
        model,
        data,
        ckpt_path=args.out / "last.ckpt" if args.resume else None,
    )


if __name__ == "__main__":
    main()
