"""导出训练好的策略供机器人使用，并验证导出结果与原策略一致。

    python -m deploy.export walk --checkpoint runs/walk/last.ckpt \\
        --out policies/2026-11-26-hd1910/velstand-slope

输出目录的上一级是硬件版本，目录名是固件识别的策略目录名（见 SHIPPED；SuperMimic 用 smimic 或自定义名称）。包含：

| 文件 | 用途 |
| --- | --- |
| `<名>.onnx` | 浏览器仿真、任何 ONNX 推理。归一化包含在计算图内，输入 obs，输出 actions |
| `<名>_int8.h` | 生成 `.mdp` 的数据：int8 权重、重量化参数、激活查表、测试向量 |
| `<名>_int8.npz` | Python：同一份 int8 参数 |
| `<槽>.mdp` | 机器人上的策略文件，由网页上传或写入出厂镜像 |
| `<槽>.json` | 固件与浏览器仿真共用的运行配置 |
| `MANIFEST.json` | 来源、文件摘要、下发参数、导出误差、评测结果 |

先做两项校验，不通过即报错：ONNX 与 PyTorch 一致；.mdp 按机器人的规则读回后，动作与导出前逐位相同。
再把 int8 版与浮点版各评测一次，结果写入 MANIFEST。
全部通过后才替换目录中的原策略，否则保持不变。

.ckpt 保留在训练目录中，MANIFEST 记录其位置与摘要。它包含全部网络与优化器状态，
继续训练（`training.train <动作> --out <目录> --resume`）都从它开始。
"""
import argparse
import hashlib
import json
import tempfile
from pathlib import Path

import numpy as np
import onnx
import onnxruntime
import torch
from assets import POLICY_HEADER_BYTES, convert_policy, read_policy_blob
from torch import nn

from deploy.int8 import OnGpu, policy_from_mdp, quantize_actor, refit, save_npz, write_c_header
from deploy.policy_config import config_from_policy_dir, write_policy_config
from miniduck_sim import DuckEnv
from training.evaluate import EXAMS, as_policy, examine, load, summary

FED_BACK = 2.5                                 # SuperMimic 的输出量程，正负弧度
LARGEST_BIAS = 0.01                            # int8 与浮点动作的平均偏差上限，弧度：腿部偏差 1° 时翻滚方向约偏 5°


def policy_network(model) -> nn.Module:
    """部署到机器人的部分：归一化与多层感知机，输入原始观测，输出动作。"""
    layers = [layer for layer in model.actor.modules() if isinstance(layer, nn.Linear | nn.ELU)]
    return nn.Sequential(model.actor_norm, *layers).cpu()


@torch.inference_mode()
def record(skill, model, steps=500, robots=128) -> tuple[np.ndarray, DuckEnv]:
    """在仿真中运行策略 10 秒并记录全部观测，用于确定 int8 量程与测试向量。"""
    env = DuckEnv(skill, num_envs=robots, seed=42)
    env.round = 10**6
    seen, policy = [], as_policy(model)
    watch = model.actor_norm.register_forward_pre_hook(lambda _, inputs: seen.append(inputs[0]))
    observation, _ = env.reset()
    started = torch.ones(env.num_envs, dtype=torch.bool, device=env.device)
    for _ in range(steps):
        observation, _, terminated, truncated, info = env.step(policy(observation, started))
        started = terminated | truncated
        seen[-1] = seen[-1][info["mine"]].cpu()                        # 排除由其他策略控制的步
    watch.remove()
    env.close()
    return torch.cat(seen).numpy(), env


def export_onnx(network: nn.Module, observations: np.ndarray, path: Path, notes: dict) -> float:
    """写出 ONNX，附关节名等说明，返回与 PyTorch 的最大偏差。"""
    torch.onnx.export(
        network,
        (torch.zeros(1, observations.shape[1]),),                     # 批大小固定为 1
        str(path),
        opset_version=18,
        input_names=["obs"],
        output_names=["actions"],
        dynamo=False,
    )
    graph = onnx.load(str(path))
    for name, value in notes.items():
        graph.metadata_props.add(key=name, value=",".join(map(str, value)) if isinstance(value, list) else str(value))
    onnx.save(graph, str(path))
    onnx.checker.check_model(graph)
    session = onnxruntime.InferenceSession(str(path), providers=["CPUExecutionProvider"])
    rows = observations[:2048]
    got = np.concatenate([session.run(["actions"], {"obs": row[None]})[0] for row in rows])
    with torch.no_grad():
        want = network(torch.from_numpy(rows)).numpy()
    worst, allowed = float(np.abs(got - want).max()), 1e-5 * max(1.0, float(np.abs(want).max()))
    if worst > allowed:
        raise RuntimeError(f"ONNX 与 PyTorch 差 {worst:.1e}，最多允许 {allowed:.1e}")
    return worst


def quantize(network: nn.Module, observations: np.ndarray, tracker: bool):
    """量化成 int8，返回（整数策略，与浮点的误差统计）。"""
    norm, layers = network[0], [layer for layer in network if isinstance(layer, nn.Linear)]
    weights = [layer.weight.detach().numpy() for layer in layers]
    biases = [layer.bias.detach().numpy() for layer in layers]
    options = {"lowest_activation": -6.0, "largest_output": FED_BACK} if tracker else {}
    policy = quantize_actor(weights, biases, norm.mean.numpy(), norm.var.numpy(), 0.01, observations, **options)
    if tracker:                                # 翻滚帧数量少且对偏差敏感，权重占一半
        rolling = observations[:, 34 * 7 + 5] > -0.5
        share = rolling.mean()
        even = np.full(len(rolling), 1.0)
        importance = np.where(rolling, 0.5 / share, 0.5 / (1 - share)) if 0 < share < 1 else even
        refit(policy, weights, biases, observations, importance / importance.sum())
    with torch.no_grad():
        want = network(torch.from_numpy(observations)).numpy()
    error = policy.forward(observations) - (want.clip(-FED_BACK, FED_BACK) if tracker else want)
    bias = float(np.abs(error.mean(axis=0)).max())
    if tracker and bias > LARGEST_BIAS:
        raise RuntimeError(f"int8 有个关节平均偏了 {bias:.3f} 弧度，最多允许 {LARGEST_BIAS}")
    size = np.abs(error)
    return policy, {"mean": float(size.mean()), "p99": float(np.percentile(size, 99)), "bias": bias}


def check_mdp(path: Path, policy, observations: np.ndarray) -> None:
    """按机器人的规则读回 .mdp，在真实观测上与导出前逐位比较。"""
    blob = path.read_bytes()
    back, tests, expected = policy_from_mdp(read_policy_blob(blob), blob[POLICY_HEADER_BYTES:])
    if not (np.array_equal(back.forward_q(tests), expected)
            and np.array_equal(back.forward_q(observations), policy.forward_q(observations))):
        raise RuntimeError(f"{path.name} 读回来以后算出的动作变了")


def export(skill: str, checkpoint: Path, out: Path) -> dict:
    """导出并校验，全部通过后才替换 out 中的原有内容。"""
    out = out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    old = out / "MANIFEST.json"
    replaced = json.loads(old.read_text(encoding="utf-8")).get("files", {}) if old.exists() else {}
    with tempfile.TemporaryDirectory(dir=out.parent, prefix=".") as place:
        folder = Path(place) / out.parent.name / out.name          # 上一级目录名是硬件版本，写文件时要用
        folder.mkdir(parents=True)
        manifest = build(skill, checkpoint, folder)
        for name in replaced:                  # 旧文件可能使用其他名称，一并移除，避免同时存在两份策略
            (out / name).unlink(missing_ok=True)
        for file in folder.iterdir():
            file.replace(out / file.name)
    return manifest


def build(skill: str, checkpoint: Path, out: Path) -> dict:
    """在空目录 out 中写出全部文件，逐项校验，返回清单。"""
    model = load(skill, checkpoint)
    tracker = skill == "supermimic"
    world = "track" if tracker else skill
    observations, env = record(world, model)
    if tracker:                                # 控制板以自身输出作为下一步输入，不会超出量程
        for beat in range(8):
            last = slice(34 * beat + 20, 34 * beat + 34) if beat < 7 else slice(34 * 7 + 34, 34 * 7 + 48)
            observations[:, last] = observations[:, last].clip(-FED_BACK, FED_BACK)
    network = policy_network(model)
    name = out.name.replace("-", "_")
    notes = {
        "joint_names": list(env.joints),
        "default_joint_pos": list(env.joints.values()),
        "action_scale": 1.0,
        "skill": skill,
    }
    onnx_error = export_onnx(network, observations, out / f"{name}.onnx", notes)

    policy, int8_error = quantize(network, observations, tracker)
    picked = observations[np.linspace(0, len(observations) - 1, 32).astype(int)]
    extremes = np.stack([np.zeros(observations.shape[1]), np.full(observations.shape[1], 50.0)])
    save_npz(policy, out / f"{name}_int8.npz")
    write_c_header(policy, out / f"{name}_int8.h", np.concatenate([picked, extremes]).astype(np.float32), skill, name)

    legs, head = env.lowpass
    manifest = {
        "skill": out.name,
        "hardware": out.parent.name,
        "trained_skill": skill,
        "checkpoint": str(checkpoint),
        "checkpoint_sha256": digest(checkpoint),
        "command_path": {"legs_alpha": legs, "head_alpha": head, "limit_joint_targets": True},
        "onnx": {"opset": 18, "max_abs_diff_vs_torch": onnx_error, "metadata": notes},
        "int8": {"open_loop_abs_err_vs_fp32": int8_error},
    }
    write_manifest(out, manifest)
    mdp = convert_policy(out)
    check_mdp(mdp, policy, observations[:4096])
    if not tracker:
        write_policy_config(*config_from_policy_dir(out))

    model = model.cuda()
    manifest["exam"] = {
        exam: {
            "float": summary(examine(exam, as_policy(model))),
            "int8": summary(examine(exam, as_policy(model, OnGpu(policy)))),
        }
        for exam in EXAMS.get(skill, (skill,))
    }
    manifest["files"] = {file.name: digest(file) for file in sorted(out.iterdir()) if file.name != "MANIFEST.json"}
    write_manifest(out, manifest)
    return manifest


def digest(path: Path) -> str:
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def write_manifest(folder: Path, manifest: dict) -> None:
    text = json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True)
    (folder / "MANIFEST.json").write_text(text + "\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description="导出训练好的策略供机器人使用")
    parser.add_argument("skill", help="动作：walk、standup、… 或 supermimic")
    parser.add_argument("--checkpoint", type=Path, required=True, help="训练保存的 .ckpt")
    parser.add_argument("--out", type=Path, required=True, help="policies/<硬件版本>/<策略目录名>")
    args = parser.parse_args()
    manifest = export(args.skill, args.checkpoint, args.out)
    print(json.dumps({key: manifest[key] for key in ("skill", "onnx", "int8", "exam")}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
