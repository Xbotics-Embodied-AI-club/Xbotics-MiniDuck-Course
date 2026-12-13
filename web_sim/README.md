# MiniDuck 网页实时仿真器（`web_sim/`）

面向 MiniDuck 的纯浏览器端实时仿真与可视化调试工具：打开网页即用，物理动力学、默认策略、状态机与鸭叫声全部对齐真机固件。

## 核心能力

- **1:1 物理与伺服动力学**：MuJoCo WebAssembly（200 Hz）+ 完整飞特 HD-1910 直流电机电压/反电动势/负载压降与 M6 动态摩擦模型，与 `training/run_policy_viewer.py` 逐拍对齐。
- **真机固件同源状态机**：内置真机出厂 6 技能（站立/起身、行走、坐下/起立、地面捡取、踢球、前滚翻），完整复现站走迟滞切换、倾倒软瘫自动起身、一次性动作时序、嘴部开合控制与 27 段出厂鸭叫音频。
- **统一策略配置 JSON（v1）**：由 `training/policy_config.py` 与 `training/export_policy.py` 生成的 `<slot>.json` 同时服务网页仿真与真机固件；支持直接拖入本地自训 `.onnx`（可附带 `.json`，单 `.onnx` 自动解析内嵌元数据兜底）。
- **IMU 与 61 维观测实时示波器**：内置三轴角速度（$\omega_x,\omega_y,\omega_z$）、重力投影（$g_x,g_y,g_z$ 与 $g_z=-0.5$ 倾倒门限）、期望/实测速度、关节目标/实测跟踪曲线、61 维观测实时条形图（全部数学符号本地 KaTeX 渲染）以及三维坐标轴/重力/速度矢量叠加。
- **真机同款手机遥控（`remote.html`）**：1:1 复刻真机固件 `page_remote.h` 的手机双摇杆、平移条、技能/坐立/张嘴/卸力/急停与 7 组鸭叫界面；桌面端点击「手机遥控」生成扫码链接，经 `/ws/remote` WebSocket 房间中继实时联控仿真台。
- **`pyduck` Python 上位机无感直连（`/ws/pyduck`）**：实现与 ESP32 固件逐字节一致的二进制协议（`STAT/DCMD/CCMD/TGET/TCMD/DGET/EGET/PCMD/TIME`）与 HTTP REST（`/fs`、`/fs/upload`、`/status`、`/play`、`/reboot`），并在浏览器内直接运行 `.mdp` int8 量化策略（含 CRC-32 与自检向量核对）。学员只需把 `Duck.connect("192.168.4.1")` 改成 `Duck.connect("sim")`（或仿真台页面 URL），即可用同一套代码实时控制网页仿真台。
- **零外部依赖静态与中继服务**：单线程 WebAssembly 推理，无需 COOP/COEP 响应头；纯静态场景可直接托管 `dist/`，需手机联控或 `pyduck` 直连时运行 `node scripts/serve.mjs` 同时提供静态页面、`/ws/remote` 与 `/ws/pyduck` 中继。
## 本地开发与构建（在计算节点执行）

```bash
# 1. 从本仓模型、策略与出厂音频生成静态浏览器资产
python3 web_sim/scripts/prepare_assets.py

# 2. 安装前端依赖、运行单元测试与静态构建（产出 dist/index.html 与 dist/remote.html）
cd web_sim
npm install
npm test
npm run build

# 3. 启动静态页面 + 手机遥控 + pyduck 桥接中继服务（二选一，免管理员提权）
uv run python web_sim/scripts/serve.py --host 0.0.0.0 --port 4173 --dist web_sim/dist
# 或使用零依赖 Node.js 版本：
node web_sim/scripts/serve.mjs --host 0.0.0.0 --port 4173 --dist web_sim/dist
```
## 浏览器端到端与桌面数值对齐验证

```bash
python3 web_sim/scripts/verify_browser.py
```
