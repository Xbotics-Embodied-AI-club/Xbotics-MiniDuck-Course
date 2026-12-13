# 主线 09 · 用 Python 控制小鸭子（`pyduck` + 网页仿真工作台）

本目录提供一份可直接运行的 Jupyter Notebook Demo：[`m09_pyduck_web_sim_demo.ipynb`](m09_pyduck_web_sim_demo.ipynb)。

同一份业务代码，只需改一行连接目标即可在**浏览器实时仿真工作台**与**真机**之间切换：

```python
from pyduck import Duck

# 连本机浏览器实时仿真台（先打开 http://127.0.0.1:4173/）
duck = Duck.connect("sim")

# 切回真机，只改这一行：
# duck = Duck.connect("192.168.4.1")
```

## 快速开始

在课程仓库根目录执行：

```bash
uv sync

# 终端 1：启动本机网页仿真服务（纯 Python，无需 Node.js，无需管理员权限）
uv run python web_sim/scripts/serve.py
# 用浏览器打开 http://127.0.0.1:4173/

# 终端 2：启动 JupyterLab 并运行本目录的 Demo
uv run jupyter lab notebooks/M09-pyduck-sdk/m09_pyduck_web_sim_demo.ipynb
```

> 如果只想直接启动 JupyterLab，Notebook 第 1 个代码格也会自动检测 `127.0.0.1:4173`，未启动时会自动在后台拉起 `serve.py` 并打印浏览器打开链接。

## Demo 涵盖内容

1. 自动检测 / 启动本机网页仿真服务（`web_sim/scripts/serve.py`）
2. `Duck.connect("sim")` 建连，读取状态、双 IMU、ToF 测距与 `duck.capabilities`
3. 读取 15 路舵机实时角度、目标值与健康诊断
4. 运动控制：`drive()` 连续行走 + 自动 0.5 s 匀减速、转向、坐下、起立、叫声
5. ToF 测距与避障闭环模板（配合网页仿真台「放球到脚前」按钮实时测试）
6. 在线调参（`duck.tune`）与 `tune_deviated` 偏离告警检测、恢复默认
7. 自定义 `.mdp`（int8 策略）完整流程：卸力 → `upload` → `load` → 站稳 1 s → `run` → 事件回看
8. 仿真/真机能力边界演示：硬件专属接口在仿真模式会明确报错 `DuckCommandError`
