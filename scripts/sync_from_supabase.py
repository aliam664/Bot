#!/usr/bin/env python3
"""
Pull an exact copy of the live Supabase project into this repository.

What it writes (all paths relative to the repo root):
  supabase/live/functions/<slug>/...    exact source of every DEPLOYED Edge Function (read-only
                                        reference used by tests/parity_test.ts; never edited by hand)
  supabase/functions.json               function metadata (name, version, verify_jwt, ...)

The maintained source code lives in supabase/functions/ and is never touched by this script.
  supabase/migrations/<ver>_<name>.sql  every migration recorded in supabase_migrations.schema_migrations
  supabase/seed/*.sql                   non-personal reference/content data (dictionaries, quiz bank, config)
  supabase/snapshots/*                  cron jobs, secret *names*, extensions, schema dump (if possible)
  supabase/SNAPSHOT.md                  summary of the last sync

Required environment:
  SUPABASE_ACCESS_TOKEN   Supabase personal access token (https://supabase.com/dashboard/account/tokens)
  SUPABASE_PROJECT_REF    project ref (defaults to the UHM Launcher project)
Optional:
  SUPABASE_DB_PASSWORD    database password; only used for the full `supabase db dump` snapshot
  SKIP_SEED=1             do not export seed data
  SKIP_FUNCTIONS=1        do not download Edge Functions

Scope: ONLY the Telegram bot is exported.
  * Edge Functions whose slug starts with "uhm-" (the UHM Launcher's `api` and
    `update-key-broker` are skipped).
  * Migrations that only touch the launcher schema `uhm.` are replaced by a one-line
    placeholder so the migration history stays aligned with the live database.
  * No user data: tables with messages, members, bookings, scores, analytics... are never
    exported. Only reference/content tables listed in SEED_TABLES are.
No secret values are ever written to disk: only secret names.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import pathlib
import re
import shutil
import subprocess
import tempfile
import sys
import time
import urllib.error
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
SUPA = ROOT / "supabase"
LIVE = SUPA / "live" / "functions"  # deployed code (reference); supabase/functions = maintained source
API = "https://api.supabase.com/v1"
TOKEN = os.environ.get("SUPABASE_ACCESS_TOKEN", "").strip()
REF = os.environ.get("SUPABASE_PROJECT_REF", "ewjvnqlqacljflvjbpbv").strip()

BOT_FUNCTION_PREFIX = "uhm-"
BOT_SECRET_PREFIXES = ("TELEGRAM_", "UHM_JOB_SECRET", "UHM_FUN_", "SUPABASE_")

# Tables that contain user data and must never be exported (safety net).
NEVER_EXPORT = re.compile(
    r"(message|member|session|booking|analytics|activity|guess|vote|point|score_events|"
    r"progress|duel|rounds|turns|matches|players|idle|cleanup|outbox|admins|rank_|seen|custom|meta)"
)

# Reference / content tables that are safe to version (no personal data).
# (table, page size)
SEED_TABLES = [
    ("uhm_config", 1000),
    ("uhm_score_config", 1000),
    ("uhm_channels", 1000),
    ("uhm_questions", 1000),
    ("uhm_weekly", 1000),
    ("uhm_fun_bank", 500),
    ("uhm_wd_words", 2000),
    ("uhm_wd_stop", 5000),
    ("uhm_wd_dict", 5000),
    ("uhm_chain_dictionary", 5000),
]


def log(msg: str) -> None:
    print(msg, flush=True)


def api(method: str, path: str, body: object | None = None, retries: int = 6):
    data = None if body is None else json.dumps(body).encode()
    for attempt in range(retries):
        req = urllib.request.Request(
            API + path,
            data=data,
            method=method,
            headers={
                "Authorization": f"Bearer {TOKEN}",
                "Content-Type": "application/json",
                "Accept": "application/json",
                "User-Agent": "uhm-bot-sync/1.0",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                raw = r.read().decode()
                return json.loads(raw) if raw else None
        except urllib.error.HTTPError as e:
            text = e.read().decode(errors="replace")[:500]
            if e.code in (429, 500, 502, 503, 504) and attempt < retries - 1:
                wait = 5 * (attempt + 1)
                log(f"  ! {method} {path} -> {e.code}, retry in {wait}s")
                time.sleep(wait)
                continue
            raise RuntimeError(f"{method} {path} failed: {e.code} {text}") from None
        except urllib.error.URLError as e:
            if attempt < retries - 1:
                time.sleep(5 * (attempt + 1))
                continue
            raise RuntimeError(f"{method} {path} failed: {e}") from None


def sql(query: str):
    return api("POST", f"/projects/{REF}/database/query", {"query": query})


def write(path: pathlib.Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


# --------------------------------------------------------------------------- functions
def sync_functions() -> list[dict]:
    log("== Edge Functions")
    items = api("GET", f"/projects/{REF}/functions") or []
    skipped = sorted(f["slug"] for f in items if not f["slug"].startswith(BOT_FUNCTION_PREFIX))
    if skipped:
        log("  skipping non-bot functions: " + ", ".join(skipped))
        for slug in skipped:
            shutil.rmtree(LIVE / slug, ignore_errors=True)
    items = [f for f in items if f["slug"].startswith(BOT_FUNCTION_PREFIX)]
    meta = []
    for f in sorted(items, key=lambda x: x["slug"]):
        meta.append(
            {
                k: f.get(k)
                for k in (
                    "slug",
                    "name",
                    "version",
                    "status",
                    "verify_jwt",
                    "import_map",
                    "entrypoint_path",
                    "import_map_path",
                    "created_at",
                    "updated_at",
                )
                if k in f
            }
        )
    write(SUPA / "functions.json", json.dumps(meta, ensure_ascii=False, indent=2) + "\n")

    if os.environ.get("SKIP_FUNCTIONS") == "1":
        return meta

    env = dict(os.environ, SUPABASE_ACCESS_TOKEN=TOKEN)
    LIVE.mkdir(parents=True, exist_ok=True)
    failed = []
    for f in meta:
        slug = f["slug"]
        target = LIVE / slug
        ok = False
        # `supabase functions download` always writes to ./supabase/functions/<slug>, so it runs
        # in a scratch directory and the result is moved into supabase/live/functions/.
        with tempfile.TemporaryDirectory(prefix="uhm-dl-") as work:
            work_path = pathlib.Path(work)
            (work_path / "supabase").mkdir()
            shutil.copy(SUPA / "config.toml", work_path / "supabase" / "config.toml")
            downloaded = work_path / "supabase" / "functions" / slug
            for extra in (["--use-api"], [], ["--legacy-bundle"]):
                shutil.rmtree(work_path / "supabase" / "functions", ignore_errors=True)
                cmd = ["supabase", "functions", "download", slug, "--project-ref", REF, *extra]
                log("  $ " + " ".join(cmd))
                res = subprocess.run(cmd, cwd=work_path, env=env, capture_output=True, text=True,
                                     stdin=subprocess.DEVNULL, timeout=600)
                has_code = downloaded.exists() and any(
                    p.suffix in (".ts", ".tsx", ".js", ".mjs") for p in downloaded.rglob("*")
                )
                if res.returncode == 0 and has_code:
                    ok = True
                    break
                log("    -> failed: " + (res.stderr or res.stdout).strip()[-400:])
            if ok:
                shutil.rmtree(target, ignore_errors=True)
                shutil.move(str(downloaded), str(target))
                # Shared modules imported by the deployed code (e.g. _shared/) come along.
                for extra_dir in (work_path / "supabase" / "functions").iterdir():
                    if extra_dir.is_dir() and extra_dir.name.startswith("_"):
                        shutil.copytree(extra_dir, LIVE / extra_dir.name, dirs_exist_ok=True)
                log(f"  ✓ {slug} v{f.get('version')}")
            else:
                failed.append(slug)  # the previous copy in supabase/live/ is kept
    if failed:
        raise RuntimeError("could not download functions: " + ", ".join(failed))
    return meta


# --------------------------------------------------------------------------- migrations
def sync_migrations() -> list[dict]:
    log("== Migrations")
    rows = sql(
        "select version, coalesce(name,'') as name, statements "
        "from supabase_migrations.schema_migrations order by version"
    )
    mdir = SUPA / "migrations"
    if mdir.exists():
        for p in mdir.glob("*.sql"):
            p.unlink()
    launcher = 0
    for r in rows:
        stmts = r.get("statements") or []
        body = ";\n\n".join(s.rstrip().rstrip(";") for s in stmts if s and s.strip())
        if body and not body.endswith(";"):
            body += ";"
        name = r["name"] or "migration"
        if re.search(r"\buhm\.", body) and not re.search(r"uhm_", body):
            launcher += 1
            r["launcher"] = True
            body = (
                "-- UHM Launcher migration (schema `uhm`), not part of the Telegram bot.\n"
                "-- Intentionally omitted from this repository; it is already applied on the\n"
                "-- live database and this placeholder only keeps the migration history aligned.\n"
                "select 1"
            ) + ";"
        write(mdir / f"{r['version']}_{name}.sql", body + "\n")
    log(f"  ✓ {len(rows)} migrations ({launcher} launcher placeholders)")
    return rows


# --------------------------------------------------------------------------- snapshots
def sync_snapshots() -> dict:
    log("== Snapshots")
    snap = SUPA / "snapshots"
    out: dict = {}

    jobs = sql(
        "select jobid, jobname, schedule, active, command from cron.job "
        "where command !~ '\\muhm\\.' order by jobid"
    )
    lines = [
        "-- pg_cron jobs exported from the live project (re-create with cron.schedule).",
        "-- Secrets are read from Vault at run time; no secret values are stored here.",
        "",
    ]
    for j in jobs:
        lines.append(f"-- job {j['jobid']} active={j['active']}")
        lines.append(
            "select cron.schedule({name}, {sched}, $cron${cmd}$cron$);".format(
                name="'" + j["jobname"].replace("'", "''") + "'",
                sched="'" + j["schedule"].replace("'", "''") + "'",
                cmd=j["command"].strip(),
            )
        )
        lines.append("")
    write(snap / "cron_jobs.sql", "\n".join(lines))
    out["cron_jobs"] = len(jobs)

    ext = sql("select extname, extversion from pg_extension order by extname")
    vault = sql("select name from vault.secrets order by name")
    try:
        secrets = sorted(
            s["name"]
            for s in (api("GET", f"/projects/{REF}/secrets") or [])
            if s["name"].startswith(BOT_SECRET_PREFIXES)
        )
    except Exception as e:  # noqa: BLE001
        log(f"  ! secrets list failed: {e}")
        secrets = []
    tables = sql(
        "select n.nspname as schema, c.relname as table, c.relrowsecurity as rls "
        "from pg_class c join pg_namespace n on n.oid=c.relnamespace "
        "where c.relkind in ('r','p') and n.nspname='public' and c.relname like 'uhm\\_%' order by 1,2"
    )
    fns = sql(
        "select n.nspname as schema, p.proname as name, pg_get_function_identity_arguments(p.oid) as args, "
        "p.prosecdef as security_definer from pg_proc p join pg_namespace n on n.oid=p.pronamespace "
        "where n.nspname='public' and p.proname like 'uhm\\_%' order by 1,2,3"
    )
    write(
        snap / "project.json",
        json.dumps(
            {
                "project_ref": REF,
                "extensions": ext,
                "vault_secret_names": [v["name"] for v in vault],
                "edge_function_secret_names": secrets,
                "tables": tables,
                "functions": fns,
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
    )
    out.update(tables=len(tables), sql_functions=len(fns), secrets=len(secrets))

    # Full schema dump (optional, needs docker + CLI DB access).
    try:
        env = dict(os.environ, SUPABASE_ACCESS_TOKEN=TOKEN)
        link = ["supabase", "link", "--project-ref", REF]
        if os.environ.get("SUPABASE_DB_PASSWORD"):
            link += ["--password", os.environ["SUPABASE_DB_PASSWORD"]]
        subprocess.run(link, cwd=ROOT, env=env, check=True, capture_output=True, text=True,
                       stdin=subprocess.DEVNULL, timeout=300)
        dump = [
            "supabase", "db", "dump", "--linked", "--schema", "public",
            "-f", str(snap / "schema.sql"),
        ]
        if os.environ.get("SUPABASE_DB_PASSWORD"):
            dump += ["--password", os.environ["SUPABASE_DB_PASSWORD"]]
        subprocess.run(dump, cwd=ROOT, env=env, check=True, capture_output=True, text=True,
                       stdin=subprocess.DEVNULL, timeout=600)
        out["schema_dump"] = True
        log("  ✓ schema.sql")
    except Exception as e:  # noqa: BLE001
        msg = getattr(e, "stderr", "") or str(e)
        log(f"  ! schema dump skipped: {str(msg).strip()[-300:]}")
        out["schema_dump"] = False
    return out


# --------------------------------------------------------------------------- seed data
def sync_seed() -> dict:
    log("== Seed data")
    sdir = SUPA / "seed"
    counts = {}
    for table, page in SEED_TABLES:
        assert not NEVER_EXPORT.search(table), f"refusing to export user-data table {table}"
        exists = sql(f"select to_regclass('public.{table}') is not null as ok")[0]["ok"]
        if not exists:
            continue
        total = int(sql(f"select count(*)::bigint as n from public.{table}")[0]["n"])
        parts = [
            f"-- Seed data for public.{table} ({total} rows) exported from the live project.",
            f"-- Re-import: psql \"$DB_URL\" -f supabase/seed/{table}.sql",
            "",
        ]
        offset = 0
        while offset < total:
            r = sql(
                f"with t as (select * from public.{table} order by row_to_json({table})::text "
                f"limit {page} offset {offset}) "
                f"select format('insert into public.%I select * from json_populate_recordset(null::public.%I, %L) on conflict do nothing;', "
                f"'{table}', '{table}', coalesce(json_agg(t), '[]'::json)) as stmt from t"
            )
            parts.append(r[0]["stmt"])
            offset += page
        write(sdir / f"{table}.sql", "\n".join(parts) + "\n")
        counts[table] = total
        log(f"  ✓ {table}: {total}")
    return counts


def main() -> int:
    global TOKEN
    if not TOKEN and os.environ.get("TOKEN_FILE") and os.path.exists(os.environ["TOKEN_FILE"]):
        TOKEN = pathlib.Path(os.environ["TOKEN_FILE"]).read_text().strip()
        os.environ["SUPABASE_ACCESS_TOKEN"] = TOKEN
    if not TOKEN:
        log("SUPABASE_ACCESS_TOKEN is not set. Add it as a GitHub Actions secret and re-run.")
        return 2
    project = api("GET", f"/projects/{REF}")
    log(f"Project: {project.get('name')} ({REF}) region={project.get('region')}")

    fmeta = sync_functions()
    migs = sync_migrations()
    snaps = sync_snapshots()
    seed = {} if os.environ.get("SKIP_SEED") == "1" else sync_seed()

    now = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    lines = [
        "# Last sync from Supabase",
        "",
        f"- Time: {now}",
        f"- Project: {project.get('name')} (`{REF}`), region `{project.get('region')}`",
        f"- Postgres: {project.get('database', {}).get('version', '?')}",
        f"- Edge Functions: {len(fmeta)} (deployed code in `supabase/live/functions/`)",
        f"- Migrations: {len(migs)} (latest `{migs[-1]['version']}_{migs[-1]['name']}`)" if migs else "- Migrations: 0",
        f"- Scope: Telegram bot only (functions `uhm-*`, schema `public.uhm_*`); "
        f"{sum(1 for m in migs if m.get('launcher'))} launcher migrations kept as placeholders",
        f"- Tables (public.uhm_*): {snaps.get('tables')} | SQL functions: {snaps.get('sql_functions')} | cron jobs: {snaps.get('cron_jobs')}",
        f"- Full schema dump: {'yes' if snaps.get('schema_dump') else 'no (see workflow log)'}",
        "",
        "| Function | Version | verify_jwt |",
        "|---|---|---|",
        *[f"| `{f['slug']}` | {f.get('version')} | {f.get('verify_jwt')} |" for f in fmeta],
        "",
        "| Seed table | Rows |",
        "|---|---|",
        *[f"| `{k}` | {v} |" for k, v in seed.items()],
        "",
    ]
    write(SUPA / "SNAPSHOT.md", "\n".join(lines))
    log("Done.")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:  # noqa: BLE001
        log(f"ERROR: {exc}")
        sys.exit(1)
