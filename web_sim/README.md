# MiniDuck 网页仿真台与舞蹈编舞台（`web_sim/`）

打开浏览器即可运行的纯前端 MuJoCo 仿真与编舞工具，物理动力学、出厂策略、状态机与叫声均与真机固件一致。

- **在线仿真台**：<https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/index.html>
- **在线舞蹈编舞台**：<https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/dance.html>

![MiniDuck 浏览器在线仿真台](../docs/images/web-sim.png)

## 主要功能

### 1. 实时物理仿真台（`index.html`）

- **真机对齐仿真**：MuJoCo WebAssembly（200 Hz）+ 飞特 HD-1910 电机与摩擦模型，内置 6 项出厂动作（站立起身、行走、坐站、捡取、踢球、前滚翻）与 27 段叫声。
- **拖入本地策略试跑**：将自己训练导出的 `.mdp` 或 `.onnx` 直接拖入页面即可替换对应动作试跑，支持一键切回出厂策略。
- **实时示波器**：显示三轴角速度、重力投影、期望/实测速度、关节跟踪曲线与 61 维观测实时条形图。
- **手机遥控与 `pyduck` 直连**：点击「手机遥控」生成 `remote.html` 扫码链接；本地启动服务后可直接用 `pyduck.Duck.connect("sim")` 控制仿真机器人。

### 2. 舞蹈编舞台（`dance.html`）

![MiniDuck 舞蹈编舞台](../docs/images/dance-studio.png)

- **时间轴编舞**：20 个动作卡片、9 种头颈表情/叫声叠轨与自捏姿势滑块，支持节拍吸附、撤销/重做与手机/平板触屏操作。
- **物理试跳与导出**：内置 SuperMimic 通用跟踪策略进行实时物理试跳（支持切换「专用策略 / SuperMimic」高难动作模式），点击「导出到小鸭子」即可同时生成可直接上传真机的 `<名>.mdm` 与 `<名>.wav`，也支持导出 50 Hz `.npz` 参考轨迹。
- **内置示例舞链接**：通过 `?preset=<id>` 直接打开指定示例舞并自动加载配乐，例如 `dance.html?preset=happy_new_year`（新年快乐鸭）或 `dance.html?preset=merry_christmas`（圣诞快乐鸭）。

## 本地运行与构建

### 直接运行（无需构建）

`web_sim/dist/` 已包含构建好的静态网页，在仓库根目录直接启动即可（同时提供静态页面、手机遥控与 `pyduck` 中继）：

```bash
uv run python web_sim/scripts/serve.py --host 0.0.0.0 --port 4173 --dist web_sim/dist
# 或使用零依赖 Node.js 版：
node web_sim/scripts/serve.mjs --host 0.0.0.0 --port 4173 --dist web_sim/dist
```

启动后在浏览器访问 `http://127.0.0.1:4173/`（仿真台）或 `http://127.0.0.1:4173/dance.html`（编舞台）。

### 修改前端或资产后重新构建

```bash
# 1. 如改动了机器人模型、策略或音频，先重新生成浏览器静态资产
source .envrc
uv run python web_sim/scripts/prepare_assets.py

# 2. 安装前端依赖、运行单元测试并构建 dist/
cd web_sim
npm install
npm test
npm run build
```
