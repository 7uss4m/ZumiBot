"""The Kokoro worker's memory settings: CPU-only torch without a GPU, MALLOC_ARENA_MAX.

Run: <voice venv python> -m unittest discover -s voice-engine/tests
"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import setup_local  # noqa: E402
from engine.voice import worker_env  # noqa: E402

CPU = ["--index-url", setup_local.TORCH_CPU_INDEX]


class TorchPlanTest(unittest.TestCase):
    def test_no_gpu_swaps_cuda_build_for_same_cpu_version(self) -> None:
        self.assertEqual(setup_local.torch_plan(("2.15.0", True), gpu=False), CPU + ["torch==2.15.0+cpu"])

    def test_no_gpu_fresh_install_gets_cpu_wheel(self) -> None:
        self.assertEqual(setup_local.torch_plan(None, gpu=False), CPU + ["torch"])

    def test_no_gpu_cpu_build_is_left_alone(self) -> None:
        self.assertIsNone(setup_local.torch_plan(("2.15.0", False), gpu=False))

    def test_gpu_keeps_whatever_is_there_and_installs_default_wheel(self) -> None:
        self.assertIsNone(setup_local.torch_plan(("2.15.0", True), gpu=True))
        self.assertIsNone(setup_local.torch_plan(("2.15.0", False), gpu=True))
        self.assertEqual(setup_local.torch_plan(None, gpu=True), ["torch"])


class WorkerEnvTest(unittest.TestCase):
    def test_caps_malloc_arenas_and_stays_offline(self) -> None:
        env = worker_env({"PATH": "/usr/bin"})
        self.assertEqual(env["MALLOC_ARENA_MAX"], "2")
        self.assertEqual(env["HF_HUB_OFFLINE"], "1")
        self.assertEqual(env["PATH"], "/usr/bin")

    def test_user_value_wins(self) -> None:
        self.assertEqual(worker_env({"MALLOC_ARENA_MAX": "4"})["MALLOC_ARENA_MAX"], "4")


if __name__ == "__main__":
    unittest.main()
