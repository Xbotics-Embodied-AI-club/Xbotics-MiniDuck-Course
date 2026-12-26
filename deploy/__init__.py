"""上机器人：导出策略、在仿真里看策略、在电脑上跑机器人上的那份文件。"""
import sys
from pathlib import Path

# 机器人上的文件格式只写在固件工具 firmware/tools/assets.py 这一处，让它能被导入
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "firmware" / "tools"))
