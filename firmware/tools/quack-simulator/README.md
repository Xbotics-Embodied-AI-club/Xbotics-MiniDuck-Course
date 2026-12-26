# 鸭叫合成器（Quack Simulator）

MiniDuck 叫声合成引擎的桌面版（Python）与零依赖网页版，可实时调节参数试听并一键导出可直接上传小鸭子的 27 段叫声 WAV。

## 运行方式

### 1. 网页版（推荐，零依赖）

直接用浏览器双击打开 `web/index.html` 即可使用，无需构建或后端服务：支持 7 种叫声、21 项音色与包络参数、随机个性、48 kHz / 16 kHz 单段导出，以及一键打包下载板上 27 段叫声（`.zip`）。

### 2. Python 桌面版

```bash
cd firmware/tools/quack-simulator
uv run quack_sim.py                                      # 启动桌面 GUI
uv run quack_sim.py --selftest                           # 无界面自检
uv run quack_sim.py --export-board out/board --seed 244  # 导出 27 段板上命名 WAV
```

## 替换机器人叫声

小鸭子开机从文件区读取 27 段叫声（16 kHz 单声道 WAV，16 位 PCM 或 4 位 IMA ADPCM），文件名对应 `alarm_0.wav` … `wheee_end_2.wav`：

1. 在网页版点击「导出板上叫声（zip）」解压，或运行桌面版 `--export-board out/board`。
2. 连接小鸭子热点并先在遥控页点「卸力」，在文件页 `http://192.168.4.1/files` 拖入上传（或用命令行批量上传）：

```bash
uv run firmware/tools/assets.py upload out/board/*.wav --reboot
```

如需节省板载空间，可先转为 4 位 IMA ADPCM（体积缩小约 4 倍）：

```bash
uv run firmware/tools/assets.py audio out/board/greet_0.wav --as greet_0 --adpcm -o out/adpcm
```

## 常用参数

| 类别 | 参数 | 说明 |
| --- | --- | --- |
| 音高与滑音 | `pitch_hz`、`glide_semitones`、`vibrato_hz`、`vibrato_depth` | 基频、滑音幅度、颤音速率与深度 |
| 音色与共振峰 | `f1_hz`、`f2_hz`、`nasality`、`brightness`、`breathiness` | 嘴腔共振峰、鼻音、明亮度与气声 |
| 鸭嗓调制 | `quackiness`、`am_rate_hz`、`am_depth`、`warble_hz` | 门控振幅调制与啭音特征 |
| 节奏与包络 | `attack_sharpness`、`speed` | 起音锐度与全局语速倍率 |
