#!/usr/bin/env python3
"""
Two-way link between supabase/functions/ (GitHub) and the deployed Edge Functions (Supabase).
The database is NOT part of this link (migrations stay manual).

  python3 scripts/functions_sync.py check              # which uhm-* functions changed on Supabase?
  python3 scripts/functions_sync.py pull [slug ...]    # download changed (or the given) functions
  python3 scripts/functions_sync.py pull --force       # download every function
  python3 scripts/functions_sync.py guard slug ...     # before a deploy: fail if Supabase has
                                                       # changes GitHub has not pulled yet

State kept in the repository:
  supabase/functions.json        version of every function as of the last pull
  supabase/live/functions/       exact code that is deployed (what Supabase returns)
  supabase/functions/            the maintained source (what GitHub deploys)

What `pull` does with a downloaded function:
  * live/ is always replaced with the downloaded code.
  * If the source was identical to the previous live copy (GitHub and Supabase were "one"),
    a change made on Supabase is copied into supabase/functions/ as well  -> "mirrored".
  * If the downloaded code equals the source (e.g. right after a deploy from GitHub) -> "in-sync".
  * Otherwise GitHub has its own, different version (unreleased work, or a refactor), so
    the source is NOT overwritten -> "conflict". The parity test then fails until the Supabase
    change has been ported into supabase/functions/; nothing is lost on either side.
Slugs that end "in-sync" or "mirrored" are removed from tests/parity-pending.json.

Environment: SUPABASE_ACCESS_TOKEN or TOKEN_FILE (required for check/pull/guard), SUPABASE_PROJECT_REF,
GITHUB_OUTPUT / GITHUB_STEP_SUMMARY (optional, set by GitHub Actions).
"""
from __future__ import annotations

import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
SUPA = ROOT / "supabase"
SRC = SUPA / "functions"
LIVE = SUPA / "live" / "functions"
META = SUPA / "functions.json"
CONFIG = SUPA / "config.toml"
PENDING = ROOT / "tests" / "parity-pending.json"
PREFIX = "uhm-"
META_KEYS = ("slug", "name", "version", "status", "verify_jwt", "import_map", "entrypoint_path",
             "import_map_path", "created_at", "updated_at")
CODE_SUFFIXES = (".ts", ".tsx", ".js", ".mjs", ".jsx", ".json")


def log(msg: str) -> None:
    print(msg, flush=True)


# ----------------------------------------------------------------------------- repository state
def tree(path: pathlib.Path) -> dict[str, bytes]:
    """Every file below `path` (relative path -> bytes), ignoring dot files/dirs."""
    if not path.is_dir():
        return {}
    out = {}
    for p in sorted(path.rglob("*")):
        rel = p.relative_to(path)
        if p.is_file() and not any(part.startswith(".") for part in rel.parts):
            out[rel.as_posix()] = p.read_bytes()
    return out


def write_tree(path: pathlib.Path, files: dict[str, bytes]) -> None:
    shutil.rmtree(path, ignore_errors=True)
    for rel, data in files.items():
        target = path / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)


def load_meta() -> dict[str, dict]:
    if not META.exists():
        return {}
    return {f["slug"]: f for f in json.loads(META.read_text(encoding="utf-8"))}


def save_meta(meta: dict[str, dict]) -> None:
    rows = [meta[k] for k in sorted(meta)]
    META.write_text(json.dumps(rows, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def ensure_config(slug: str, verify_jwt: bool) -> bool:
    text = CONFIG.read_text(encoding="utf-8")
    section = f"[functions.{slug}]"
    if section in text:
        return False
    CONFIG.write_text(text.rstrip() + f"\n\n{section}\nverify_jwt = {str(bool(verify_jwt)).lower()}\n",
                      encoding="utf-8")
    return True


def drop_pending(slugs: list[str]) -> list[str]:
    if not PENDING.exists() or not slugs:
        return []
    pending = json.loads(PENDING.read_text(encoding="utf-8"))
    removed = [s for s in pending if s in slugs]
    if removed:
        PENDING.write_text(json.dumps([s for s in pending if s not in slugs], indent=2) + "\n", encoding="utf-8")
    return removed


# ----------------------------------------------------------------------------- core decision
def apply_download(slug: str, functions_dir: pathlib.Path) -> str:
    """
    Merge one downloaded function into the repository.
    `functions_dir` is the downloaded ".../supabase/functions" directory: it contains `<slug>/`
    and possibly shared folders such as `_shared/`. Returns in-sync | mirrored | conflict.
    """
    new = tree(functions_dir / slug)
    if not new:
        raise RuntimeError(f"{slug}: download contains no files")
    shared = {d.name: tree(d) for d in sorted(functions_dir.iterdir()) if d.is_dir() and d.name.startswith("_")}

    old_live, src = tree(LIVE / slug), tree(SRC / slug)
    shared_src = {name: {rel: data for rel, data in tree(SRC / name).items() if rel in files}
                  for name, files in shared.items()}
    shared_live = {name: {rel: data for rel, data in tree(LIVE / name).items() if rel in files}
                   for name, files in shared.items()}

    same_now = new == src and all(shared[n] == shared_src[n] for n in shared)
    was_one = old_live == src and all(shared_live[n] == shared_src[n] for n in shared)

    # live/ always mirrors Supabase exactly.
    write_tree(LIVE / slug, new)
    for name, files in shared.items():
        for rel, data in files.items():
            (LIVE / name / rel).parent.mkdir(parents=True, exist_ok=True)
            (LIVE / name / rel).write_bytes(data)

    if same_now:
        return "in-sync"
    if was_one:
        write_tree(SRC / slug, new)
        for name, files in shared.items():
            for rel, data in files.items():
                (SRC / name / rel).parent.mkdir(parents=True, exist_ok=True)
                (SRC / name / rel).write_bytes(data)
        return "mirrored"
    return "conflict"


# ----------------------------------------------------------------------------- Supabase access
def load_token() -> str:
    """SUPABASE_ACCESS_TOKEN, or the file written by the one-time device login (TOKEN_FILE)."""
    token = os.environ.get("SUPABASE_ACCESS_TOKEN", "").strip()
    path = os.environ.get("TOKEN_FILE", "")
    if not token and path and os.path.exists(path):
        token = pathlib.Path(path).read_text().strip()
        os.environ["SUPABASE_ACCESS_TOKEN"] = token  # the Supabase CLI reads it from here
    return token


def api(method: str, path: str):
    import sync_from_supabase as s  # shared HTTP helper with retries

    if not s.TOKEN:
        s.TOKEN = load_token()
    if not s.TOKEN:
        raise RuntimeError("SUPABASE_ACCESS_TOKEN is not set")
    return s.api(method, path)


def project_ref() -> str:
    return os.environ.get("SUPABASE_PROJECT_REF", "ewjvnqlqacljflvjbpbv").strip()


def live_functions() -> dict[str, dict]:
    items = api("GET", f"/projects/{project_ref()}/functions") or []
    return {f["slug"]: {k: f.get(k) for k in META_KEYS if k in f} for f in items if f["slug"].startswith(PREFIX)}


def changed_slugs(live: dict[str, dict], meta: dict[str, dict]) -> list[str]:
    return sorted(slug for slug, f in live.items()
                  if slug not in meta or meta[slug].get("version") != f.get("version")
                  or not (LIVE / slug).is_dir())


def download(slug: str, work: pathlib.Path) -> pathlib.Path:
    """Run `supabase functions download` in a scratch project; returns its supabase/functions dir."""
    (work / "supabase").mkdir(parents=True, exist_ok=True)
    shutil.copy(CONFIG, work / "supabase" / "config.toml")
    out = work / "supabase" / "functions"
    load_token()
    env = dict(os.environ)
    last = ""
    for extra in (["--use-api"], [], ["--legacy-bundle"]):
        shutil.rmtree(out, ignore_errors=True)
        cmd = ["supabase", "functions", "download", slug, "--project-ref", project_ref(), *extra]
        log("  $ " + " ".join(cmd))
        res = subprocess.run(cmd, cwd=work, env=env, capture_output=True, text=True,
                             stdin=subprocess.DEVNULL, timeout=600)
        if res.returncode == 0 and any(p.suffix in CODE_SUFFIXES for p in (out / slug).rglob("*")):
            return out
        last = (res.stderr or res.stdout).strip()[-400:]
        log("    -> failed: " + last)
    raise RuntimeError(f"could not download {slug}: {last}")


# ----------------------------------------------------------------------------- GitHub Actions I/O
def gh_output(**values: str) -> None:
    path = os.environ.get("GITHUB_OUTPUT")
    if path:
        with open(path, "a", encoding="utf-8") as f:
            for k, v in values.items():
                f.write(f"{k}={v}\n")


def gh_summary(lines: list[str]) -> None:
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path:
        with open(path, "a", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")


# ----------------------------------------------------------------------------- commands
def cmd_check() -> int:
    live, meta = live_functions(), load_meta()
    changed = changed_slugs(live, meta)
    for slug in changed:
        log(f"changed on Supabase: {slug} v{meta.get(slug, {}).get('version', '-')} -> v{live[slug].get('version')}")
    gone = sorted(set(meta) - set(live))
    for slug in gone:
        log(f"::warning::{slug} no longer exists on Supabase (kept in GitHub)")
    if not changed:
        log("GitHub already has the deployed version of every function.")
    gh_output(changed=" ".join(changed), any="true" if changed else "false")
    return 0


def cmd_pull(slugs: list[str], force: bool) -> int:
    live, meta = live_functions(), load_meta()
    targets = sorted(live) if force else (slugs or changed_slugs(live, meta))
    unknown = [s for s in targets if s not in live]
    if unknown:
        raise RuntimeError("not deployed on Supabase: " + ", ".join(unknown))
    results: dict[str, str] = {}
    failed: list[str] = []
    for slug in targets:
        try:
            with tempfile.TemporaryDirectory(prefix="uhm-dl-") as work:
                results[slug] = apply_download(slug, download(slug, pathlib.Path(work)))
            old = meta.get(slug, {}).get("version")
            meta[slug] = live[slug]  # record the version only after a successful download
            if ensure_config(slug, bool(live[slug].get("verify_jwt"))):
                log(f"  + [functions.{slug}] added to supabase/config.toml")
            log(f"  {slug}: v{old} -> v{live[slug].get('version')} ({results[slug]})")
        except Exception as exc:  # noqa: BLE001 - keep going, report at the end
            failed.append(slug)
            log(f"::error::{slug}: {exc}")
    save_meta(meta)
    removed = drop_pending([s for s, r in results.items() if r in ("in-sync", "mirrored")])
    if removed:
        log("  parity-pending cleared for: " + ", ".join(removed))

    conflicts = [s for s, r in results.items() if r == "conflict"]
    for slug in conflicts:
        log(f"::warning title={slug} changed on Supabase::GitHub has a different version of {slug}. "
            f"The deployed code is in supabase/live/functions/{slug}; port the change into "
            f"supabase/functions/{slug}. Deploys are blocked by the parity test until then.")
    gh_output(conflicts=" ".join(conflicts), pulled=" ".join(sorted(results)))
    if results or failed:
        gh_summary(["### Supabase → GitHub", "", "| Function | Version | Result |", "|---|---|---|",
                    *[f"| `{s}` | v{live[s].get('version')} | {r} |" for s, r in sorted(results.items())],
                    *[f"| `{s}` | v{live[s].get('version')} | ❌ download failed |" for s in failed], ""])
    return 1 if failed else 0


def cmd_guard(slugs: list[str]) -> int:
    live, meta = live_functions(), load_meta()
    blocked = []
    for slug in slugs:
        if slug not in live:
            log(f"  {slug}: new function (not on Supabase yet)")
            continue
        known, now = meta.get(slug, {}).get("version"), live[slug].get("version")
        if known != now:
            blocked.append(slug)
            log(f"::error title=Refusing to overwrite {slug}::{slug} was changed on Supabase "
                f"(v{known} in GitHub, v{now} live). Run the sync, port the change, then deploy again.")
        else:
            log(f"  {slug}: v{now} on Supabase = last pulled version, safe to deploy")
    return 1 if blocked else 0


def main(argv: list[str]) -> int:
    if not argv or argv[0] in ("-h", "--help"):
        print(__doc__)
        return 0
    cmd, rest = argv[0], argv[1:]
    force = "--force" in rest
    slugs = [a for a in rest if not a.startswith("--")]
    if cmd == "check":
        return cmd_check()
    if cmd == "pull":
        return cmd_pull(slugs, force)
    if cmd == "guard":
        return cmd_guard(slugs)
    print(f"unknown command {cmd!r}\n\n{__doc__}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
    try:
        sys.exit(main(sys.argv[1:]))
    except Exception as exc:  # noqa: BLE001
        log(f"ERROR: {exc}")
        sys.exit(1)
