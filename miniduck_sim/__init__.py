"""小鸭子的仿真。对外只有环境 `DuckEnv` 和动作名称表 `SKILLS`，其余模块是它的内部实现。"""
import contextlib
import io
import logging

# 上游的任务包一导入就往屏幕上打印它给仿真器打了哪些补丁，收进调试日志
with contextlib.redirect_stdout(io.StringIO()) as _printed:
    from miniduck_sim.env import SKILLS, DuckEnv

logging.getLogger(__name__).debug("%s", _printed.getvalue())
__all__ = ["SKILLS", "DuckEnv"]
