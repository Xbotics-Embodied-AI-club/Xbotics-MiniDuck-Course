# 许可与来源说明

本仓代码使用 **Apache-2.0**（见 [LICENSE](LICENSE)）。以下是本仓及发布包中用到的模型、参数与素材来源。

## 仿真模型与舵机参数

| 项目 | 位置 | 来源与许可 |
| --- | --- | --- |
| 机器人仿真网格（36 个 STL） | `miniduck_sim/model/assets/` | [pollen-robotics/microduck_rl](https://github.com/pollen-robotics/microduck_rl) 提交 [`1a9063fbd3d9371a64f8a0abff128f0bd8027053`](https://github.com/pollen-robotics/microduck_rl/tree/1a9063fbd3d9371a64f8a0abff128f0bd8027053)（该提交使用 **Apache-2.0**；上游后续提交更改了网格许可） |
| 电池盒与支架网格（2 个 STL） | `miniduck_sim/model/assets/battery_*.stl` | Xbotics 自设计（**Apache-2.0**） |
| 飞特 HD-1910 舵机参数 | `miniduck_sim/model/servo_hd1910_m6.json` | [LuwuDynamics/xgoduck_rl](https://github.com/LuwuDynamics/xgoduck_rl)（**Apache-2.0**，原文见 `miniduck_sim/model/LICENSE-servo_hd1910_m6`） |
| 使用手册文字与图片 | `docs/github-pages` | Xbotics（**CC BY-NC-SA 4.0**） |

## SuperMimic 参考动作库（`supermimic-ref-motions-v1.0-alpha.tar.gz`）

发布包包含 352 段 MuJoCo 仿真录制的运动学轨迹（`.npz`）与索引，不含第三方神经网络权重，包内附完整署名清单 `ref-motions/ATTRIBUTION.md`。

### Xbotics 自有生成（176 段，Apache-2.0）

本地 HD-1910 策略录制 100 段 + Hermite 拼接序列 76 段。

### Apache-2.0 社区来源（9 个 HuggingFace 仓，共 154 段，含镜像）

| 仓库 | 作者 | 段数 |
| --- | --- | ---: |
| `pollen-robotics/microduck-policies` | Pollen Robotics | 98 |
| `HannesVonEssen/microduck-backwards-scoot` | HannesVonEssen | 18 |
| `apirrone/microduck-footsteps` | apirrone | 10 |
| `GinDuck/microduck-trick-pack` | GinDuck | 8 |
| `AlainSIA/microduck-kniebeuge` | AlainSIA | 4 |
| `RemiFabre/microduck-flamingo-cycle` | RemiFabre | 4 |
| `duckyduck369/microduck-hd1910-flamingo-djbob` | duckyduck369 | 4 |
| `witcheer/microduck-walk-recover` | witcheer | 4 |
| `tfrere/microduck-move-hen-pecking-seeds` | tfrere | 4 |

### 其他社区来源（4 个未在原仓库填写 license 字段的 HuggingFace 仓，共 22 段，含镜像）

| 仓库 | 作者 | 段数 |
| --- | --- | ---: |
| `youttiao/microduck-spin-flat-hd1910` | youttiao | 8 |
| `fffiloni/microduck-moonwalk-backward-55e6af` | fffiloni | 6 |
| `Swenlon/microduck-spin` | Swenlon | 4 |
| `fffiloni/microduck-polite-bow-b1d864` | fffiloni | 4 |

## 编舞台内置配乐

| 文件 | 曲目与演唱 | 来源与处理 |
| --- | --- | --- |
| `web_sim/public/presets/merry_christmas.mp3` | *We Wish You a Merry Christmas*（合唱版，First EPC Choir, Kokomo, Indiana，专辑 *Christmas 2016*） | Internet Archive [`06WeWishYouAMerryChristmas`](https://archive.org/details/06WeWishYouAMerryChristmas)；截取前 41.5 秒，转为 44.1 kHz 单声道 96 kbps MP3 并淡出 |
| `web_sim/public/presets/happy_new_year.mp3` | 《恭喜发财》（刘德华） | Internet Archive [`andy-lau-70-classic-collection`](https://archive.org/details/andy-lau-70-classic-collection)；截取尾段双副歌 41.0 秒，转为 44.1 kHz 单声道 96 kbps MP3 并淡入淡出 |
