"""Offline tests for scripts/functions_sync.py (no Supabase access, no CLI).

    python3 -m unittest discover -s scripts/tests -v
"""
from __future__ import annotations

import io
import json
import pathlib
import sys
import tempfile
import unittest
from contextlib import redirect_stdout

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
import functions_sync as fs  # noqa: E402


class Repo:
    """A throw-away repository layout with the module paths pointed at it."""

    def __init__(self, tmp: pathlib.Path):
        self.root = tmp
        supa = tmp / "supabase"
        (supa / "functions").mkdir(parents=True)
        (supa / "live" / "functions").mkdir(parents=True)
        (tmp / "tests").mkdir()
        (supa / "config.toml").write_text('project_id = "x"\n\n[functions.uhm-a]\nverify_jwt = false\n')
        (tmp / "tests" / "parity-pending.json").write_text("[]\n")
        fs.ROOT, fs.SUPA = tmp, supa
        fs.SRC, fs.LIVE = supa / "functions", supa / "live" / "functions"
        fs.META, fs.CONFIG = supa / "functions.json", supa / "config.toml"
        fs.PENDING = tmp / "tests" / "parity-pending.json"

    def put(self, base: pathlib.Path, files: dict[str, str]):
        for rel, text in files.items():
            (base / rel).parent.mkdir(parents=True, exist_ok=True)
            (base / rel).write_text(text)

    def src(self, files):
        self.put(fs.SRC, files)

    def live(self, files):
        self.put(fs.LIVE, files)

    def read(self, base: pathlib.Path, rel: str) -> str:
        return (base / rel).read_text()


def downloaded(tmp: pathlib.Path, files: dict[str, str]) -> pathlib.Path:
    out = tmp / "dl" / "supabase" / "functions"
    for rel, text in files.items():
        (out / rel).parent.mkdir(parents=True, exist_ok=True)
        (out / rel).write_text(text)
    return out


class ApplyDownload(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = pathlib.Path(self._tmp.name)
        self.repo = Repo(self.tmp)

    def tearDown(self):
        self._tmp.cleanup()

    def test_after_github_deploy_is_in_sync(self):
        self.repo.src({"uhm-a/index.ts": "v2", "_shared/x.ts": "s"})
        self.repo.live({"uhm-a/index.ts": "v1"})
        dl = downloaded(self.tmp, {"uhm-a/index.ts": "v2", "_shared/x.ts": "s"})
        self.assertEqual(fs.apply_download("uhm-a", dl), "in-sync")
        self.assertEqual(self.repo.read(fs.LIVE, "uhm-a/index.ts"), "v2")
        self.assertEqual(self.repo.read(fs.LIVE, "_shared/x.ts"), "s")

    def test_supabase_edit_is_mirrored_when_they_were_one(self):
        self.repo.src({"uhm-a/index.ts": "v1", "uhm-a/old.ts": "o", "_shared/x.ts": "s1", "_shared/y.ts": "keep"})
        self.repo.live({"uhm-a/index.ts": "v1", "uhm-a/old.ts": "o", "_shared/x.ts": "s1"})
        dl = downloaded(self.tmp, {"uhm-a/index.ts": "dashboard edit", "_shared/x.ts": "s2"})
        self.assertEqual(fs.apply_download("uhm-a", dl), "mirrored")
        self.assertEqual(self.repo.read(fs.SRC, "uhm-a/index.ts"), "dashboard edit")
        self.assertFalse((fs.SRC / "uhm-a" / "old.ts").exists(), "files removed on Supabase are removed")
        self.assertEqual(self.repo.read(fs.SRC, "_shared/x.ts"), "s2")
        self.assertEqual(self.repo.read(fs.SRC, "_shared/y.ts"), "keep", "unrelated shared files untouched")

    def test_conflict_keeps_github_source(self):
        # Today's uhm-wordle: GitHub has the refactored modules, Supabase got a new single file.
        self.repo.src({"uhm-a/index.ts": "modular", "uhm-a/router.ts": "r"})
        self.repo.live({"uhm-a/index.ts": "minified v5"})
        dl = downloaded(self.tmp, {"uhm-a/index.ts": "minified v6"})
        self.assertEqual(fs.apply_download("uhm-a", dl), "conflict")
        self.assertEqual(self.repo.read(fs.SRC, "uhm-a/index.ts"), "modular")
        self.assertEqual(self.repo.read(fs.LIVE, "uhm-a/index.ts"), "minified v6")

    def test_conflict_when_only_shared_differs(self):
        self.repo.src({"uhm-a/index.ts": "a", "_shared/x.ts": "github change"})
        self.repo.live({"uhm-a/index.ts": "a", "_shared/x.ts": "old"})
        dl = downloaded(self.tmp, {"uhm-a/index.ts": "a2", "_shared/x.ts": "supabase change"})
        self.assertEqual(fs.apply_download("uhm-a", dl), "conflict")
        self.assertEqual(self.repo.read(fs.SRC, "_shared/x.ts"), "github change")

    def test_new_function_created_on_supabase(self):
        dl = downloaded(self.tmp, {"uhm-new/index.ts": "hello"})
        self.assertEqual(fs.apply_download("uhm-new", dl), "mirrored")
        self.assertEqual(self.repo.read(fs.SRC, "uhm-new/index.ts"), "hello")

    def test_empty_download_is_an_error(self):
        dl = downloaded(self.tmp, {"_shared/x.ts": "s"})
        with self.assertRaises(RuntimeError):
            fs.apply_download("uhm-a", dl)


class Commands(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = pathlib.Path(self._tmp.name)
        self.repo = Repo(self.tmp)
        self.live = {
            "uhm-a": {"slug": "uhm-a", "version": 3, "verify_jwt": False},
            "uhm-b": {"slug": "uhm-b", "version": 1, "verify_jwt": False},
        }
        fs.META.write_text(json.dumps([{"slug": "uhm-a", "version": 2}, {"slug": "uhm-b", "version": 1}]))
        self.repo.src({"uhm-a/index.ts": "a2", "uhm-b/index.ts": "b"})
        self.repo.live({"uhm-a/index.ts": "a2", "uhm-b/index.ts": "b"})
        self.code = {"uhm-a": {"uhm-a/index.ts": "a3"}, "uhm-b": {"uhm-b/index.ts": "b"}}
        self._orig = (fs.live_functions, fs.download)
        fs.live_functions = lambda: json.loads(json.dumps(self.live))

        def fake_download(slug, work):
            if slug not in self.code:
                raise RuntimeError("boom")
            return downloaded(work, self.code[slug])

        fs.download = fake_download

    def tearDown(self):
        fs.live_functions, fs.download = self._orig
        self._tmp.cleanup()

    def run_quiet(self, fn, *args):
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = fn(*args)
        return code, buf.getvalue()

    def versions(self):
        return {s: m["version"] for s, m in fs.load_meta().items()}

    def test_check_lists_only_changed(self):
        code, out = self.run_quiet(fs.cmd_check)
        self.assertEqual(code, 0)
        self.assertIn("uhm-a v2 -> v3", out)
        self.assertNotIn("uhm-b", out)

    def test_pull_changed_mirrors_and_records_version(self):
        fs.PENDING.write_text('["uhm-a", "uhm-x"]')
        code, _ = self.run_quiet(fs.cmd_pull, [], False)
        self.assertEqual(code, 0)
        self.assertEqual(self.repo.read(fs.SRC, "uhm-a/index.ts"), "a3")
        self.assertEqual(self.versions(), {"uhm-a": 3, "uhm-b": 1})
        self.assertEqual(json.loads(fs.PENDING.read_text()), ["uhm-x"])

    def test_failed_download_keeps_old_version(self):
        del self.code["uhm-a"]
        code, out = self.run_quiet(fs.cmd_pull, [], False)
        self.assertEqual(code, 1)
        self.assertIn("::error::uhm-a", out)
        self.assertEqual(self.versions()["uhm-a"], 2, "a failed pull must not look up to date")
        self.assertEqual(self.repo.read(fs.LIVE, "uhm-a/index.ts"), "a2")

    def test_new_supabase_function_gets_config_entry(self):
        self.live["uhm-new"] = {"slug": "uhm-new", "version": 1, "verify_jwt": False}
        self.code["uhm-new"] = {"uhm-new/index.ts": "n"}
        code, _ = self.run_quiet(fs.cmd_pull, [], False)
        self.assertEqual(code, 0)
        self.assertIn("[functions.uhm-new]\nverify_jwt = false", fs.CONFIG.read_text())
        self.assertEqual(self.repo.read(fs.SRC, "uhm-new/index.ts"), "n")

    def test_guard_blocks_unpulled_supabase_change(self):
        code, out = self.run_quiet(fs.cmd_guard, ["uhm-a", "uhm-b", "uhm-brand-new"])
        self.assertEqual(code, 1)
        self.assertIn("Refusing to overwrite uhm-a", out)
        self.assertIn("uhm-b: v1 on Supabase = last pulled version", out)
        self.assertIn("uhm-brand-new: new function", out)

    def test_guard_passes_after_pull(self):
        self.run_quiet(fs.cmd_pull, [], False)
        code, _ = self.run_quiet(fs.cmd_guard, ["uhm-a", "uhm-b"])
        self.assertEqual(code, 0)


if __name__ == "__main__":
    unittest.main()
