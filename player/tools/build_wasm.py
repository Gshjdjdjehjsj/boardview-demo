"""Optional compiler. python -m pip install ziglang==0.13.0, then python tools/build_wasm.py"""

from pathlib import Path
import subprocess, sys

root = Path(__file__).resolve().parents[1]
subprocess.run(
    [
        sys.executable,
        "-m",
        "ziglang",
        "cc",
        "--target=wasm32-freestanding",
        "-O3",
        "-fno-builtin",
        "-nostdlib",
        "-Wl,--no-entry",
        "-rdynamic",
        "-s",
        str(root / "core/board.c"),
        "-o",
        str(root / "assets/board.wasm"),
    ],
    check=True,
)
