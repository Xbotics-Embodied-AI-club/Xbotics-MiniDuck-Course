"""小鸭子 MiniDuck 使用手册的 Sphinx 配置。版本信息只从 main 分支的 versions.toml 读（发布时取到 _main/）。"""

import tomllib
from pathlib import Path

BASE = "https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course"
versions = tomllib.loads((Path(__file__).parent / "_main/versions.toml").read_text(encoding="utf-8"))


def asset(entry: dict, file: str) -> str:
    """Release 附件的链接，写成文件名。"""
    return f"[`{entry[file]}`]({BASE}/releases/download/{entry['release']}/{entry[file]})"


project = "小鸭子 MiniDuck 使用手册"
author = "Xbotics 具身智能社区"
language = "zh_CN"
root_doc = "index"
source_suffix = {".md": "markdown"}

extensions = ["myst_parser", "sphinx_copybutton"]
exclude_patterns = ["_build", "_main", "_slides"]

myst_enable_extensions = ["attrs_inline", "colon_fence", "html_image", "substitution"]
myst_heading_anchors = 3
hardware, firmware = versions["hardware"], versions["firmware"]
myst_substitutions = {
    "course_version": versions["course"]["version"],
    "hardware": f"`{hardware['id']}`",
    "hardware_json": f"[`miniduck_sim/model/hardware.json`]({BASE}/blob/main/miniduck_sim/model/hardware.json)",
    "servo": " ".join(f"[{word}]{{.duck-nowrap}}" for word in hardware["servo"].split()),  # 型号不在连字符处断开
    "board": hardware["board"],
    "firmware": firmware["version"],
    "firmware_link": f"[`{firmware['dir']}/`]({BASE}/tree/main/{firmware['dir']})",
    "firmware_dir": f"`{firmware['dir']}/`",
    "tool_link": asset(versions["flash_tool"], "file"),
    "policy_dir": f"[`policies/{hardware['id']}/`]({BASE}/tree/main/policies/{hardware['id']})",
    "policy_upload_example": (
        "```{code-block} bash\n:class: duck-wrap-code\n\n"
        f"uv run firmware/tools/assets.py upload policies/{hardware['id']}/velstand-slope/velstand-flat.mdp --reboot\n"
        "```"
    ),
    "firmware_upload_example": (
        "```{code-block} bash\n:class: duck-wrap-code\n\n"
        f"uv run firmware/tools/assets.py upload-fw {firmware['dir']}/0x10000_firmware.bin\n"
        "# 等待它重启并重新连接热点，再运行第二条\n"
        f"uv run firmware/tools/assets.py upload-assets {firmware['dir']}/0xa70000_assets.bin\n"
        "```"
    ),
    "motions_link": asset(versions["supermimic"], "motions"),
}
copybutton_prompt_text = "$ "

html_theme = "sphinx_book_theme"
html_title = project
html_favicon = "_static/favicon.png"
html_static_path = ["_static"]
html_css_files = ["site.css"]
html_js_files = ["zh-search.js", "handbook.js"]
html_context = {"default_mode": "auto"}
html_theme_options = {
    "repository_url": BASE,
    "repository_branch": "docs/github-pages",
    "path_to_docs": "docs",
    "use_repository_button": True,
    "use_edit_page_button": True,
    "logo": {"text": project, "image_light": "_static/favicon.png", "image_dark": "_static/favicon.png", "alt_text": ""},
    "pygments_light_style": "vs",
    "pygments_dark_style": "github-dark",
    # Keep only the book theme's article toolbar. PyData binds the first
    # sidebar toggle, even when its inherited navbar is hidden on phones.
    "navbar_persistent": [],
    "show_toc_level": 2,
    "show_navbar_depth": 0,  # 左侧目录的六组都能折叠，只展开当前页所在的一组
}


def cut_page_turns(app, pagename, templatename, context, doctree):
    """翻页照左侧目录的顺序，只有两处不接：首页由读者自己选路线；选修学完与固件更新之间没有先后。"""
    if pagename in {"index", "course/s05-trpo-ppo"}:
        context["next"] = None
    if pagename == "firmware":
        context["prev"] = None


def setup(app):
    app.connect("html-page-context", cut_page_turns)
