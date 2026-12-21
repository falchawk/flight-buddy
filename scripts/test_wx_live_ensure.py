#!/usr/bin/env python3
"""wx_live_ensure（LIVE 中継ポラーの起動確認）のテスト。模擬のプロセスと模擬の起動スクリプトだけを使い、SWIM にも Cloudflare にも出ない。"""
import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import wx_live_ensure as e  # noqa: E402


class TestEnsure(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        d = self.td.name
        self.pidfile = os.path.join(d, "wx-live.pid")
        self.started = os.path.join(d, "started.txt")
        self.fake_poller = os.path.join(d, "wx_live_poller.py")
        Path(self.fake_poller).write_text("import time\ntime.sleep(300)\n")
        self.start = os.path.join(d, "start.sh")
        Path(self.start).write_text(
            "#!/bin/bash\n"
            f"python3 {self.fake_poller} --loop >/dev/null 2>&1 &\n"
            f"echo $! > {self.pidfile}\n"
            f"echo started >> {self.started}\n"
            "echo started pid=$!\n")
        self.orig = (e.PIDFILE, e.START, e.LOCK)
        e.PIDFILE, e.START, e.LOCK = self.pidfile, self.start, os.path.join(d, "ensure.lock")
        self.procs = []
        # 本番で動いているポラーは見ない（このテストが作った模擬ポラーだけ数える）
        self.orig_pids = e.poller_pids
        fake = self.fake_poller
        e.poller_pids = lambda: [pid for pid in self.orig_pids() if fake in e._cmdline(pid)]

    def tearDown(self):
        for p in self.procs:
            try:
                p.kill()
                p.wait(5)
            except Exception:
                pass
        for pid in e.poller_pids():
            # このテストが作った模擬ポラーだけ止める
            if self.fake_poller in e._cmdline(pid):
                try:
                    os.kill(pid, signal.SIGKILL)
                except OSError:
                    pass
        e.PIDFILE, e.START, e.LOCK = self.orig
        e.poller_pids = self.orig_pids
        self.td.cleanup()

    def spawn_fake(self):
        p = subprocess.Popen([sys.executable, self.fake_poller, "--loop"])
        self.procs.append(p)
        time.sleep(0.3)
        return p

    def starts(self):
        return Path(self.started).read_text().count("started") if os.path.exists(self.started) else 0

    def test_running_poller_is_left_alone(self):
        p = self.spawn_fake()
        Path(self.pidfile).write_text(str(p.pid))
        self.assertEqual(e.ensure_running(), f"running pid={p.pid}")
        self.assertEqual(self.starts(), 0)

    def test_missing_pidfile_but_poller_alive_does_not_start_second(self):
        p = self.spawn_fake()
        r = e.ensure_running()
        self.assertIn("running", r)
        self.assertIn(str(p.pid), r)
        self.assertEqual(self.starts(), 0)

    def test_pid_reused_by_other_process_counts_as_stopped(self):
        other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(300)"])
        self.procs.append(other)
        Path(self.pidfile).write_text(str(other.pid))
        r = e.ensure_running()
        self.assertTrue(r.startswith("start rc=0"), r)
        self.assertEqual(self.starts(), 1)

    def test_killed_poller_is_restarted_once(self):
        p = self.spawn_fake()
        Path(self.pidfile).write_text(str(p.pid))
        self.assertEqual(e.ensure_running(), f"running pid={p.pid}")
        p.kill()
        p.wait(5)
        r = e.ensure_running()
        self.assertTrue(r.startswith("start rc=0"), r)
        self.assertEqual(self.starts(), 1)
        time.sleep(0.3)
        newpid = int(Path(self.pidfile).read_text().strip())
        self.assertNotEqual(newpid, p.pid)
        self.assertTrue(e._alive(newpid))
        # もう一度呼んでも二重に起動しない
        self.assertEqual(e.ensure_running(), f"running pid={newpid}")
        self.assertEqual(self.starts(), 1)

    def test_stale_pidfile_of_dead_process_restarts(self):
        p = self.spawn_fake()
        Path(self.pidfile).write_text(str(p.pid))
        p.kill()
        p.wait(5)
        r = e.ensure_running()
        self.assertTrue(r.startswith("start rc=0"), r)
        self.assertEqual(self.starts(), 1)

    def test_auto_update_calls_ensure(self):
        src = (ROOT / "scripts" / "auto_update.py").read_text()
        self.assertIn("wx_live_ensure.ensure_running()", src)

    def test_ensure_never_calls_swim(self):
        src = (ROOT / "scripts" / "wx_live_ensure.py").read_text()
        self.assertNotIn("swim.mlit", src)
        self.assertNotIn("run.js", src)


if __name__ == "__main__":
    unittest.main()
