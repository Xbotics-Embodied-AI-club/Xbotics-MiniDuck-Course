# 本机仿真板

不使用浏览器，用 `pyduck` 连接一块在电脑 CPU 上运行的仿真板：MuJoCo 物理仿真与出厂策略，协议与真机相同，只监听 `127.0.0.1`。
需要查看画面时，使用[网页仿真台](../../web_sim/README.md)：`uv run python web_sim/scripts/serve.py`，再 `Duck.connect("sim")`。

## 启动

仿真板按机器人上的名称查找策略，需要先按这些名称准备一份，只做一次。在仓库根目录运行：

```sh
for pair in standup:standup-slope velstand-flat:velstand-slope sitstand:sitstand ground-pick:ground-pick ball-kick:ball-kick roulade:roulade; do
  name=${pair%:*} from=policies/2026-11-26-hd1910/${pair#*:} to=runs/board/2026-11-26-hd1910/$name
  mkdir -p $to && cp $from/$name.mdp $from/MANIFEST.json $to/
done
```

启动之后，显示 `READY` 说明运行正常：

```sh
sudo "$(uv run python -c 'import sys; print(sys.executable)')" sdk/sim_board/server.py runs/board/2026-11-26-hd1910
```

SDK 默认使用 88 端口读取状态、发送动作，使用 80 端口传输文件，在 Linux 上监听这两个端口需要 `sudo`。不使用 `sudo` 时，换成两个较大的端口：

```sh
uv run python sdk/sim_board/server.py runs/board/2026-11-26-hd1910 --ws-port 18088 --files-port 18083
```

## 连接

使用默认端口时，直接运行例程，机器人走到挡板前停止并转向：

```sh
uv run python sdk/pyduck/examples/02_drive_and_avoid.py --ip 127.0.0.1
```

更换端口时，在自己的代码中指定：

```python
from pyduck import Duck

with Duck.connect("127.0.0.1", ws_port=18088, web_ports={"files": 18083}) as duck:
    st = duck.state.get()
    print(st.state_cn, st.tof_mm, st.loop_hz)       # 刚启动、还没有起立时，状态是「待机」
```

## 支持的功能

支持读取状态与事件，站立、坐下、卸力，行走、转向与三个一次性动作，以及 `.mdp` 的上传、载入、运行、停止和删除；只有待机或卸力时才能传输文件，退出之后清空。
挡板在机器人前方 0.60 米，测距读数是脸部传感器到挡板的距离，没有回波时是 `-1`。场景中没有球，踢球只执行动作；电压是标称值；不接收舞蹈和配乐。
