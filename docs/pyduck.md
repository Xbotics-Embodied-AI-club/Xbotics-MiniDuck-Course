# 用 Python 控制（pyduck）

遥控页上的操作都可以写成 Python 程序，使用的接口叫 `pyduck`。先控制仿真台中的小鸭子，再修改一行地址，同一份代码就能控制真机。

## 第一个程序

1. [安装课程环境](course/01-miniduck.md#安装课程环境)，其中已经包含 `pyduck`，不需要显卡。
2. 在学员仓根目录启动本机仿真台，用浏览器打开 `http://127.0.0.1:4173/`，等小鸭子站稳：

   ```{code-block} bash
   :class: duck-wrap-code

   uv run python web_sim/scripts/serve.py
   ```

3. 把下面的代码保存成 `first.py`，在另一个终端中运行 `uv run python first.py`：

   ```{code-block} python
   import time

   from pyduck import Duck

   TARGET = "sim"                      # 本机仿真台；连接真机时改成 "192.168.4.1"

   with Duck.connect(TARGET, timeout=5.0) as duck:
       st = duck.state.get()
       print(f"{st.state_cn}，电池 {st.battery_v:.2f} V，控制频率 {st.loop_hz:.0f} Hz")
       with duck.motion.drive() as d:
           d.twist(vx=0.2)             # 前进，0.2 米/秒
           time.sleep(2)               # 走 2 秒；离开 with 时用半秒减速到 0
   ```

页面顶部的「pyduck 接口」变成「pyduck 已连 (1)」，小鸭子向前走两秒，说明连接成功。前进最快 0.35 米/秒，后退最快 0.25 米/秒，与真机相同；指令超过上限时，按上限执行。

<figure>
  <img src="_static/deck/web-sim-pyduck.webp" width="1440" height="900" loading="lazy" alt="pyduck 连接网页仿真台，页面顶部显示 pyduck 已连 (1)，小鸭子正在前进">
  <figcaption>程序发送速度指令，小鸭子随之行走，右侧显示指令速度与实际速度。</figcaption>
</figure>

完整的练习在课程[用 Python 指挥小鸭子](course/09-pyduck-sdk.md)中：读取状态、控制行走、遇到障碍时停止、调整参数、运行自己的策略、上传配乐。全部接口见 [API.md](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/sdk/pyduck/API.md)。

## 连接真机

把小鸭子放在平地上，按[基础使用](basic-use.md#启动与卸力)启动，手在旁边保护。电脑连接小鸭子的热点 `Xbotics-MiniDuck-XXXX`，把 `TARGET` 改成 `"192.168.4.1"`，其他代码不需要修改。

`sdk/pyduck/examples/` 中还有五个命令行例程，用 `--ip` 指定地址：

```{code-block} bash
:class: duck-wrap-code

# 先在仿真台中运行
uv run python sdk/pyduck/examples/01_state_and_sensors.py --ip sim
# 再连接真机
uv run python sdk/pyduck/examples/01_state_and_sensors.py --ip 192.168.4.1
```

## 仿真与真机的差别

| 功能 | 仿真台 | 真机 |
| --- | --- | --- |
| 读取状态、惯性测量单元、测距、15 个舵机 | 支持 | 支持 |
| 行走、转向、坐立、三个动作、卸力、叫声 | 支持 | 支持 |
| 调整参数，参数与默认值不同时提示 | 支持 | 支持 |
| 上传、载入、运行自己的 `.mdp` | 支持 | 支持 |
| 上传配乐 | 只接收文件，不播放 | 支持 |
| 跳舞 | 在[编舞台](dance.md)中试跳 | 支持 |
| 配置网络、标定、上电记录 | 不支持，调用时会提示 | 支持 |

## 按名称运行自己的策略

捡东西、踢球、翻滚这类执行一次就结束的动作，可以使用新的名称，与出厂策略同时保存，再用 `pyduck` 按名称运行。导出目录的最后一级就是策略的名称，以自己训练的捡东西为例：

```{code-block} bash
:class: duck-wrap-code

uv run python -m deploy.export ground_pick --checkpoint runs/ground_pick/last.ckpt \
  --out runs/ground_pick/2026-11-26-hd1910/mypick
uv run python sdk/pyduck/examples/03_custom_policy.py --ip sim \
  --mdp runs/ground_pick/2026-11-26-hd1910/mypick/mypick.mdp
```

名称使用 2–15 个字母、数字、`_` 或 `-`，不能与出厂策略重名。先在仿真台中点「卸力」再运行；确认没有问题之后，把 `--ip sim` 换成 `--ip 192.168.4.1`。

## 不使用浏览器的仿真板

在没有图形界面的电脑上，可以用一块在 CPU 上运行的仿真板代替网页，协议与真机相同，启动方法见 [`sdk/sim_board/`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/tree/main/sdk/sim_board)。
