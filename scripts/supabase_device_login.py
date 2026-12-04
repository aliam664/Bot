#!/usr/bin/env python3
"""
One-time Supabase login from inside a GitHub Actions runner, without ever putting
a token in the repository, the chat, or the workflow logs.

It re-implements the browser login flow used by `supabase login`:
  1. The runner generates an ephemeral P-256 key pair (private key stays in memory).
  2. A login link containing only the *public* key is posted as a comment on an issue.
  3. The repository owner opens the link, approves it in the Supabase dashboard and
     gets a short verification code.
  4. The code is delivered either as a comment by the owner on the same issue or by
     committing it to `.github/supabase-login-code` on the branch.
  5. The runner exchanges session id + code for the access token, which Supabase returns
     encrypted to the runner's public key (ECDH + AES-GCM). Only this runner can decrypt it.

The decrypted token is written to $TOKEN_OUT (mode 600) and never printed.
"""
from __future__ import annotations

import base64
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
import uuid

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

GH_API = "https://api.github.com"
SB_API = "https://api.supabase.com"
DASHBOARD = "https://supabase.com/dashboard"

REPO = os.environ["GITHUB_REPOSITORY"]
GH_TOKEN = os.environ["GITHUB_TOKEN"]
OWNER = os.environ.get("REPO_OWNER", REPO.split("/")[0])
ISSUE = os.environ["LOGIN_ISSUE"]
BRANCH = os.environ.get("GITHUB_REF_NAME", "main")
CODE_PATH = ".github/supabase-login-code"
TOKEN_OUT = os.environ.get("TOKEN_OUT", "/tmp/sb_token")
WAIT_MINUTES = int(os.environ.get("LOGIN_WAIT_MINUTES", "40"))
CODE_RE = re.compile(r"^\s*(?:code\s*[:=]\s*)?([A-Za-z0-9-]{4,32})\s*$", re.I)


def log(m: str) -> None:
    print(m, flush=True)


def http(method: str, url: str, body=None, headers=None, ok404=False):
    data = None if body is None else json.dumps(body).encode()
    h = {"Accept": "application/json", "Content-Type": "application/json"}
    h.update(headers or {})
    req = urllib.request.Request(url, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read().decode()
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read().decode(errors="replace")
        if ok404 and e.code == 404:
            return 404, None
        return e.code, raw[:300]


def gh(method: str, path: str, body=None, ok404=False):
    return http(
        method,
        GH_API + path,
        body,
        {"Authorization": f"Bearer {GH_TOKEN}", "X-GitHub-Api-Version": "2022-11-28"},
        ok404,
    )


def initial_code_file() -> str | None:
    st, data = gh("GET", f"/repos/{REPO}/contents/{CODE_PATH}?ref={BRANCH}", ok404=True)
    if st == 200 and isinstance(data, dict):
        return data.get("sha")
    return None


def find_code(since_iso: str, old_sha: str | None) -> str | None:
    # 1) comment by the owner on the login issue
    st, comments = gh("GET", f"/repos/{REPO}/issues/{ISSUE}/comments?since={since_iso}&per_page=100")
    if st == 200 and isinstance(comments, list):
        for c in reversed(comments):
            if c.get("created_at", "") < since_iso:
                continue
            login = (c.get("user") or {}).get("login", "")
            assoc = c.get("author_association", "")
            if login.lower() != OWNER.lower() and assoc not in ("OWNER", "MEMBER", "COLLABORATOR"):
                continue
            m = CODE_RE.match(c.get("body") or "")
            if m:
                return m.group(1)
    # 2) committed file on the branch (only people with push access can do this)
    st, data = gh("GET", f"/repos/{REPO}/contents/{CODE_PATH}?ref={BRANCH}", ok404=True)
    if st == 200 and isinstance(data, dict) and data.get("sha") != old_sha:
        text = base64.b64decode(data.get("content", "")).decode().strip()
        for line in text.splitlines():
            if line.strip().startswith("#"):
                continue
            m = CODE_RE.match(line)
            if m:
                return m.group(1)
    return None


def main() -> int:
    priv = ec.generate_private_key(ec.SECP256R1())
    pub_hex = priv.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    ).hex()
    session = str(uuid.uuid4())
    token_name = f"github_bot_sync_{os.environ.get('GITHUB_RUN_ID', int(time.time()))}"
    url = (
        f"{DASHBOARD}/cli/login?session_id={session}"
        f"&token_name={token_name}&public_key={pub_hex}"
    )

    old_sha = initial_code_file()
    st, c = gh(
        "POST",
        f"/repos/{REPO}/issues/{ISSUE}/comments",
        {
            "body": (
                "🔐 **Supabase login link** (run "
                f"`{os.environ.get('GITHUB_RUN_ID', '')}`)\n\n"
                f"{url}\n\n"
                "Open it, approve, then reply here with only the verification code "
                f"(or commit it to `{CODE_PATH}` on `{BRANCH}`). "
                f"This link expires when the workflow stops waiting (~{WAIT_MINUTES} min)."
            )
        },
    )
    if st not in (200, 201):
        log(f"could not post login comment: {st} {c}")
        return 1
    since = c["created_at"]
    log(f"LOGIN_URL={url}")
    log(f"Posted login link to issue #{ISSUE}. Waiting for the verification code…")

    deadline = time.time() + WAIT_MINUTES * 60
    code = None
    while time.time() < deadline:
        code = find_code(since, old_sha)
        if code:
            break
        time.sleep(10)
    if not code:
        log("Timed out waiting for the verification code.")
        return 3
    log("Verification code received. Exchanging for an access token…")
    gh("POST", f"/repos/{REPO}/issues/{ISSUE}/comments",
       {"body": f"⏳ Code `{code}` received, contacting Supabase…"})

    poll_until = time.time() + 300
    resp = None
    seen: list[str] = []
    while time.time() < poll_until:
        st, data = http(
            "GET",
            f"{SB_API}/platform/cli/login/{session}?device_code={code}",
            headers={"User-Agent": "SupabaseCLI/2.0.0"},
            ok404=True,
        )
        if st == 200 and isinstance(data, dict) and data.get("access_token"):
            resp = data
            break
        note = f"{st}: {str(data)[:160]}"
        if note not in seen:
            seen.append(note)
            log(f"  login poll returned {note}")
        time.sleep(3)
    if not resp:
        log("Could not obtain the login session (wrong/expired code?).")
        gh(
            "POST",
            f"/repos/{REPO}/issues/{ISSUE}/comments",
            {"body": "❌ Login failed: code `" + code + "` was not accepted.\n\nSupabase responses:\n```\n"
             + "\n".join(seen[:10]) + "\n```"},
        )
        return 4

    remote = ec.EllipticCurvePublicKey.from_encoded_point(
        ec.SECP256R1(), bytes.fromhex(resp["public_key"])
    )
    shared = priv.exchange(ec.ECDH(), remote)
    token = AESGCM(shared).decrypt(
        bytes.fromhex(resp["nonce"]), bytes.fromhex(resp["access_token"]), None
    ).decode()
    fd = os.open(TOKEN_OUT, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(token)
    gh(
        "POST",
        f"/repos/{REPO}/issues/{ISSUE}/comments",
        {"body": f"✅ Login succeeded (token `{token_name}`). Sync is running…"},
    )
    log("Login succeeded.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
