#!/usr/bin/env python3
"""自動更新の時間上限の守り（見張り役と、スケジューラーの実時間での上限）のテスト。

- SWIM・GitHub には一切問い合わせない（偽のコマンドと一時フォルダだけを使う）。
- 実行: python3 -m unittest scripts/test_auto_update_watchdog.py
"""
import os
import signal
import subprocess
import sys
import tempfile
import textwrap
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import auto_update  # noqa: E402
import auto_update_scheduler as sched  # noqa: E402

SCRIPTS = str(ROOT / "scripts")


def _alive(pid):
    try:
        with open(f"/proc/{pid}/stat") as f:
            return f.read().rsplit(")", 1)[1].split()[0] != "Z"
    except OSError:
        return False


def _wait_dead(pid, seconds=10):
    end = time.time() + seconds
    while time.time() < end:
        if not _alive(pid):
            return True
        time.sleep(0.1)
    return not _alive(pid)


class WatchdogTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        d = self.tmp.name
        self.patches = [
            mock.patch.object(auto_update, "DATA", os.path.join(d, "data")),
            mock.patch.object(auto_update, "DATA_SNAPSHOT", os.path.join(d, "snap")),
            mock.patch.object(auto_update, "DATA_SNAPSHOT_MARK", os.path.join(d, "snap.killed")),
        ]
        for p in self.patches:
            p.start()
        os.makedirs(os.path.join(d, "data", "latest"))
        with open(os.path.join(d, "data", "latest", "manifest.json"), "w") as f:
            f.write('{"packId": "good"}')

    def tearDown(self):
        for p in self.patches:
            p.stop()
        self.tmp.cleanup()

    def run_child(self, body, timeout=40):
        code = "import os, sys, time, signal, subprocess\nsys.path.insert(0, %r)\nimport auto_update\n" % SCRIPTS
        code += "auto_update.DATA = %r\nauto_update.DATA_SNAPSHOT = %r\nauto_update.DATA_SNAPSHOT_MARK = %r\n" % (
            auto_update.DATA, auto_update.DATA_SNAPSHOT, auto_update.DATA_SNAPSHOT_MARK)
        code += textwrap.dedent(body)
        return subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=timeout)

    def test_watchdog_stops_run_even_if_chart_code_swallows_sigalrm(self):
        child_pid_file = os.path.join(self.tmp.name, "grandchild.pid")
        r = self.run_child(f'''
            # main と同じ設定: SIGALRM は HardTimeout、SIGTERM も HardTimeout
            def on_alarm(*_):
                raise auto_update.HardTimeout("alarm")
            def on_term(*_):
                raise auto_update.HardTimeout("term")
            signal.signal(signal.SIGALRM, on_alarm)
            signal.signal(signal.SIGTERM, on_term)
            signal.alarm(1)
            wd, _ = auto_update.start_watchdog(timeout_s=3, grace_s=5)
            auto_update._snapshot_data()
            # gh のアップロードのような子プロセス
            gc = subprocess.Popen(["sleep", "300"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            open({child_pid_file!r}, "w").write(str(gc.pid))
            # 作りかけのパック
            os.makedirs(os.path.join(auto_update.DATA, "packs", "partial"), exist_ok=True)
            # 図の処理と同じく例外を握りつぶす。except Exception だけでなく BaseException まで握りつぶす処理でも止まることを確かめる
            end = time.time() + 60
            while time.time() < end:
                try:
                    time.sleep(0.2)
                except BaseException:
                    pass
            print("NOT STOPPED")
        ''')
        self.assertNotIn("NOT STOPPED", r.stdout)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("見張り役が中断", r.stderr)
        gc = int(open(child_pid_file).read())
        self.assertTrue(_wait_dead(gc), "子プロセス（gh 相当）が残っている")
        # BaseException まで握りつぶすので SIGTERM でも終われず、SIGKILL。次の回で控えから戻す印が付く
        self.assertEqual(r.returncode, -signal.SIGKILL)
        self.assertTrue(os.path.exists(auto_update.DATA_SNAPSHOT_MARK))
        self.assertTrue(auto_update.restore_snapshot_after_kill())
        self.assertFalse(os.path.isdir(os.path.join(auto_update.DATA, "packs", "partial")))

    def test_sigalrm_alone_is_not_swallowed_by_except_exception(self):
        r = self.run_child('''
            def on_alarm(*_):
                raise auto_update.HardTimeout("alarm")
            signal.signal(signal.SIGALRM, on_alarm)
            signal.alarm(1)
            caught = False
            try:
                try:
                    time.sleep(5)
                except Exception:
                    caught = True
            except auto_update.HardTimeout:
                print("PROPAGATED")
            print("SWALLOWED" if caught else "NOT SWALLOWED")
        ''')
        self.assertIn("NOT SWALLOWED", r.stdout)
        self.assertIn("PROPAGATED", r.stdout)

    def test_sigkill_when_sigterm_cannot_finish_then_next_run_restores_data(self):
        r = self.run_child('''
            signal.signal(signal.SIGTERM, signal.SIG_IGN)   # 後始末して終われない場合
            def on_alarm(*_):
                raise auto_update.HardTimeout("alarm")
            signal.signal(signal.SIGALRM, on_alarm)
            wd, _ = auto_update.start_watchdog(timeout_s=2, grace_s=1)
            auto_update._snapshot_data()
            with open(os.path.join(auto_update.DATA, "latest", "manifest.json"), "w") as f:
                f.write('{"packId": "half')   # 途中で壊れた状態を模す
            end = time.time() + 60
            while time.time() < end:
                try:
                    time.sleep(0.2)
                except Exception:
                    pass
            print("NOT STOPPED")
        ''')
        self.assertNotIn("NOT STOPPED", r.stdout)
        self.assertEqual(r.returncode, -signal.SIGKILL)
        self.assertTrue(os.path.exists(auto_update.DATA_SNAPSHOT_MARK))
        self.assertTrue(auto_update.restore_snapshot_after_kill())
        with open(os.path.join(auto_update.DATA, "latest", "manifest.json")) as f:
            self.assertEqual(f.read(), '{"packId": "good"}')
        self.assertFalse(os.path.exists(auto_update.DATA_SNAPSHOT_MARK))

    def test_normal_finish_leaves_watchdog_quiet_and_lock_free(self):
        lock = os.path.join(self.tmp.name, "lock")
        r = self.run_child(f'''
            import fcntl
            wd, wpid = auto_update.start_watchdog(timeout_s=3, grace_s=1)
            lf = open({lock!r}, "w")
            fcntl.flock(lf, fcntl.LOCK_EX | fcntl.LOCK_NB)
            auto_update.stop_watchdog(wd)
            print("WD", wpid)
        ''')
        self.assertEqual(r.returncode, 0, r.stderr)
        wpid = int(r.stdout.split()[1])
        self.assertTrue(_wait_dead(wpid), "終わった回の見張り役が残っている")
        time.sleep(3.5)   # 期限を過ぎても何も起きない
        import fcntl
        with open(lock, "w") as lf:
            fcntl.flock(lf, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_sigterm_lets_run_clean_up_when_only_except_exception_swallows(self):
        r = self.run_child('''
            def on_alarm(*_):
                raise auto_update.HardTimeout("alarm")
            def on_term(*_):
                raise auto_update.HardTimeout("term")
            signal.signal(signal.SIGALRM, on_alarm)
            signal.signal(signal.SIGTERM, on_term)
            signal.signal(signal.SIGALRM, signal.SIG_IGN)   # SIGALRM が効かない場合を模す
            wd, _ = auto_update.start_watchdog(timeout_s=2, grace_s=5)
            auto_update._snapshot_data()
            partial = os.path.join(auto_update.DATA, "packs", "partial")
            try:
                os.makedirs(partial, exist_ok=True)
                end = time.time() + 60
                while time.time() < end:
                    try:
                        time.sleep(0.2)
                    except Exception:
                        pass
                print("NOT STOPPED")
            except auto_update.HardTimeout:
                import shutil
                shutil.rmtree(partial, ignore_errors=True)   # build_pack の except BaseException と同じ後始末
                auto_update._discard_snapshot()
                print("CLEANED")
                sys.exit(1)
        ''')
        self.assertIn("CLEANED", r.stdout)
        self.assertEqual(r.returncode, 1)
        self.assertIn("見張り役が中断", r.stderr)
        self.assertFalse(os.path.isdir(os.path.join(auto_update.DATA, "packs", "partial")))
        self.assertFalse(os.path.exists(auto_update.DATA_SNAPSHOT_MARK))


class SchedulerWallTimeoutTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dirp = mock.patch.object(sched, "STATE_DIR", self.tmp.name)
        self.dirp.start()

    def tearDown(self):
        self.dirp.stop()
        self.tmp.cleanup()

    def test_limit_counts_paused_time(self):
        # パソコンの一時停止を模す: 実時間の時計（wall_clock）だけが 1 回の確認ごとに 400 秒進む。
        # time.monotonic（subprocess の timeout が使う時計）はほとんど進まない。
        real = sched.wall_clock
        start = real()
        calls = {"n": 0}

        def fake_wall():
            calls["n"] += 1
            return real() + 400.0 * max(0, calls["n"] - 1)

        pidfile = os.path.join(self.tmp.name, "child.pid")
        script = os.path.join(self.tmp.name, "hang.py")
        with open(script, "w") as f:
            f.write(textwrap.dedent(f'''
                import os, signal, sys, time
                open({pidfile!r}, "w").write(str(os.getpid()))
                gc = os.fork()
                if gc == 0:
                    time.sleep(300)
                    os._exit(0)
                print("started", flush=True)
                time.sleep(300)
            '''))
        mono0 = time.monotonic()
        with mock.patch.object(sched, "wall_clock", fake_wall), \
                mock.patch.object(sched, "TERM_GRACE_S", 3):
            rc, out, timed_out = sched.run_with_wall_timeout([sys.executable, script], 1200, dict(os.environ))
        self.assertTrue(timed_out)
        self.assertIsNone(rc)
        self.assertIn("打ち切り", out.decode())
        self.assertIn("started", out.decode())
        self.assertLess(time.monotonic() - mono0, 60, "monotonic では 1200 秒たっていないのに打ち切られるはず")
        pid = int(open(pidfile).read())
        self.assertTrue(_wait_dead(pid))

    def test_normal_command_returns_output(self):
        rc, out, timed_out = sched.run_with_wall_timeout(
            [sys.executable, "-c", "import sys; print('FLIGHT-BUDDY OK pack=x'); print('e', file=sys.stderr)"], 60, dict(os.environ))
        self.assertEqual(rc, 0)
        self.assertFalse(timed_out)
        self.assertIn(b"FLIGHT-BUDDY OK", out)
        self.assertIn(b"e", out)

    def test_values_unchanged(self):
        self.assertEqual(sched.RUN_TIMEOUT_S, 1200)
        self.assertEqual(auto_update.HARD_TIMEOUT_S, 540)


if __name__ == "__main__":
    unittest.main()
