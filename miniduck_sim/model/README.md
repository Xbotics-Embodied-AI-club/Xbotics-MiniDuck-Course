# 机器人模型

硬件版本 `2026-11-26-hd1910`：高约 25 厘米、重约 0.79 千克，14 个可控运动关节使用飞特 HD-1910 舵机，体板 6 V 稳压供电。

| 文件 | 内容 | 说明 |
| --- | --- | --- |
| `robot.xml` | 15 个刚体、14 个关节及齿隙模型（`passive_*_backlash`） | 在上游 `microduck_rl` 结构基础上替换电池盒与支架并校准质量 |
| `assets/` | 38 个 STL 网格 | 36 个来自上游 Apache-2.0 提交 + 2 个自设计电池件，详见 [LICENSE-MODELS.md](../../LICENSE-MODELS.md) |
| `ball.xml` | 踢球任务用球（直径 70 mm，15 g） | 供 `ball_kick` 任务使用 |
| `mass.json` | 各刚体实称质量、重心与惯量 | 单腿 119 g、躯干含电池 331 g、头部 223 g，与 `robot.xml` 保持一致 |
| `servo_hd1910_m6.json` | HD-1910 的 BAM M6 舵机参数 | 来自 `LuwuDynamics/xgoduck_rl`（Apache-2.0，原文见 `LICENSE-servo_hd1910_m6`） |
| `hardware.json` | 硬件版本号、舵机刚度、刻度与供电参数 | 仿真训练与导出配置均从此文件读取 |

碰撞几何体名称以 `_collision` 结尾，仿真环境按该后缀配置接触属性；新增碰撞零件需保持相同命名。
