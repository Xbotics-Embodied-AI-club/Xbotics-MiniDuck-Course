# 更新日志

每次发布对应 [Releases](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/releases) 中的同名版本标签。

## v1.0.0-alpha.3（2026-12-28）

### 15 讲视频链接与在线播放齐备

- **全部 15 讲 B 站视频链接上线**：补齐主线 M06–M10 与选修 S01–S05 全部 1.0 新版视频链接，仓库 README 课程表新增各讲在线手册入口与 B 站直达链接。
- **在线手册嵌入直接播放**：[在线使用手册](https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/course/index.html) 15 个课程页全部内置 B 站播放器与 B 站观看链接，网页内即可边看视频边翻课件。

## v1.0.0-alpha.2（2026-12-26）

### 编舞台新增预设舞

- **新年快乐鸭 · 恭喜发财版（`happy_new_year`）**：配乐采用刘德华《恭喜发财》尾段双副歌（41.0 秒、130 BPM），包含踏步、斜滑步、踢腿、深蹲、陀螺转、太空步、招牌前滚翻与三段式拜年鞠躬。打开 [在线编舞台（新年快乐鸭）](https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/dance.html?preset=happy_new_year) 即可试跳或一键导出 `.mdm` 与 `.wav` 上传小鸭子。

## v1.0.0-alpha.1（2026-12-26）

MiniDuck 1.0 首个公开预发布版本：统一训练代码、固件、网页仿真台、舞蹈编舞台与 15 讲课程资料。

### 训练与课程代码

- **三包分层架构**：`miniduck_sim/`（仿真环境 `DuckEnv`）、`training/`（PPO 与 SuperMimic 算法）、`deploy/`（导出与查看），单向依赖，详见 [ARCHITECTURE.md](ARCHITECTURE.md)。
- **TorchRL + PyTorch Lightning 训练接口**：七个动作统一入口（如 `uv run python -m training.train walk --out runs/walk`），共用 `miniduck_sim/randomization.py` 中的 19 项物理随机化与 4 项传感器噪声。
- **SuperMimic 通用动作跟踪**：公开完整训练、评测与导出代码，352 段参考动作库随 [Release `v1.0.0-alpha.1`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/releases/tag/v1.0.0-alpha.1) 发布。
- **15 讲课程与动手 notebook**：包含主线 10 讲与选修 5 讲，全部按 1.0 代码重写，新增《SuperMimic 通用动作跟踪》。

### 固件 `1.0.0-alpha.1`

- **舞蹈配乐同步**：动作 `<名>.mdm` 与同名配乐 `<名>.wav` 一起上传，起跳与音乐同步开始，停止、摔倒或卸力时立即停止；文件页支持直接拖入 MP3 / WAV / M4A / OGG 自动转码（最长约 64 秒）。
- **行走与站立优化**：更新走路与踢球策略；统一遥控、键盘与 `pyduck` 速度上限（前进 0.35 米/秒、后退 0.25 米/秒）；站立缩放默认 0.80，倒地起身保持完整幅度。
- **音频压缩**：27 段出厂叫声改用 4 位 IMA ADPCM，为舞蹈配乐释放约 390 KB 空间。

### 网页仿真台与编舞台

- **本地策略试跑**：支持在浏览器中直接拖入 `.mdp` 或 `.onnx` 试跑并对比实测波形。
- **舞蹈编舞台**：支持本地歌曲或内置节拍、动作卡片与自捏姿势编排、物理试跳，以及一键导出 `.mdm` + `.wav` 到小鸭子。
- **多端与上位机联控**：支持手机/平板触摸操作、扫码手机遥控以及 `pyduck` Python SDK 直连。
