#!/usr/bin/env python3
"""
dashboard.py - live board of the agent pipeline (read-only).

  python3 orchestrator/dashboard.py              # http://127.0.0.1:8765
  python3 orchestrator/dashboard.py --port 9000
  python3 orchestrator/dashboard.py --host 0.0.0.0   # reachable from your phone on the same network

It only reads files (specs/, .orchestrator/runs/, worktrees). It never starts or changes runs.
Anyone who can reach the port can read your specs, logs and code diffs in the logs,
so only use --host 0.0.0.0 on a network you trust, or put it behind a VPN / SSH tunnel.
"""
import argparse
import fcntl
import json
import re
import subprocess
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

HERE = Path(__file__).resolve().parent
PROGRESS_FILE = ".agent-progress.md"
SLUG_RE = re.compile(r"^[A-Za-z0-9._-]+$")


def repo_root():
    out = subprocess.run(["git", "rev-parse", "--show-toplevel"], cwd=HERE,
                         capture_output=True, text=True, check=True)
    return Path(out.stdout.strip())


REPO = repo_root()
RUNS = REPO / ".orchestrator" / "runs"


def now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def read_json(path, default=None):
    try:
        return json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return default


def tail(path, max_bytes=20000):
    try:
        data = Path(path).read_bytes()
    except OSError:
        return ""
    return data[-max_bytes:].decode("utf-8", "replace")


def orchestrator_running():
    """ship.py holds an exclusive lock while it runs. If we can take it, nothing is running."""
    lock = REPO / ".orchestrator" / "lock"
    if not lock.exists():
        return False
    with open(lock, "a") as f:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return True
        fcntl.flock(f, fcntl.LOCK_UN)
        return False


def spec_meta(path):
    try:
        text = path.read_text()
    except OSError:
        return None
    status = re.search(r"^status:\s*(\S+)", text, re.M)
    title = re.search(r"^#\s+(.+)$", text, re.M)
    done_when = 0
    m = re.search(r"^##\s*done_when\s*$(.*?)(^##\s|\Z)", text, re.M | re.S | re.I)
    if m:
        done_when = len([l for l in m.group(1).splitlines() if re.match(r"\s*[-*]\s+\S", l)])
    return {
        "status": status.group(1) if status else None,
        "title": title.group(1).strip() if title else path.stem,
        "done_when_count": done_when,
    }


def column_for(state, running):
    status, phase = state.get("status"), state.get("phase")
    if status in ("escalated", "setup_error"):
        return "needs_you"
    if status == "done":
        return "pr"
    if phase in ("setup", "tests"):
        return "tests"
    if phase == "implement":
        return "implement"
    return "review"  # review, pr (pushing)


def summarize(state, cfg, running):
    hist = state.get("history", [])
    attempt, attempt_label = None, None
    for e in reversed(hist):
        if e.get("event") == "implement":
            attempt, attempt_label = e.get("attempt"), e.get("label")
            break
    col = column_for(state, running)
    stopped = state.get("status") == "running" and not running
    spec_path = REPO / state.get("spec", "")
    meta = spec_meta(spec_path) or {"title": state.get("slug"), "done_when_count": 0}
    return {
        "slug": state.get("slug"),
        "spec": state.get("spec"),
        "title": meta["title"],
        "column": col,
        "status": "stopped" if stopped else state.get("status"),
        "phase": state.get("phase"),
        "active": None if stopped else state.get("active"),
        "attempt": attempt,
        "attempt_label": attempt_label,
        "max_attempts": cfg.get("max_implement_attempts", 3),
        "review_round": state.get("review_round", 0),
        "max_review_rounds": cfg.get("max_review_rounds", 2),
        "cost_usd": round(state.get("claude_cost_usd", 0.0), 2),
        "pr_url": state.get("pr_url"),
        "plain_summary": (state.get("last_verdict") or {}).get("plain_summary"),
        "escalation": state.get("escalation"),
        "started": state.get("started") or (hist[0]["t"] if hist else None),
        "updated": hist[-1]["t"] if hist else None,
        "finished": state.get("finished"),
        "branch": state.get("branch"),
        "last_event": hist[-1] if hist else None,
    }


def build_state():
    cfg = read_json(HERE / "config.json", {})
    running = orchestrator_running()
    tasks, seen, events = [], set(), []
    if RUNS.exists():
        for sp in sorted(RUNS.glob("*/state.json")):
            st = read_json(sp)
            if not st:
                continue
            seen.add(st.get("slug"))
            tasks.append(summarize(st, cfg, running))
            for e in st.get("history", []):
                who = {"implement": "claude", "tests": "tests"}.get(e.get("event"))
                if e.get("event") == "review":
                    who = "deepseek" if e.get("reviewer") == "opencode" else "codex"
                if who:
                    events.append({"who": who, "slug": st.get("slug"), **e})
    specs_dir = REPO / "specs"
    if specs_dir.exists():
        for p in sorted(specs_dir.glob("*.md")):
            if p.name.upper().startswith("TEMPLATE") or p.stem in seen:
                continue
            meta = spec_meta(p)
            if not meta or meta["status"] not in ("ready", "draft"):
                continue
            tasks.append({
                "slug": p.stem, "spec": str(p.relative_to(REPO)), "title": meta["title"],
                "column": "queue", "status": meta["status"], "phase": None, "active": None,
                "done_when_count": meta["done_when_count"],
            })

    reviewers = cfg.get("reviewers", ["codex"])
    agents = [
        {"id": "claude", "name": "Claude", "role": "implementer"},
        {"id": "codex", "name": "Codex", "role": "tests + review" if "codex" in reviewers else "test writer"},
    ]
    if "opencode" in reviewers or any((t.get("active") or {}).get("who") == "deepseek" for t in tasks):
        agents.append({"id": "deepseek", "name": "DeepSeek", "role": "reviewer"})
    agents.append({"id": "tests", "name": "Test suite", "role": cfg.get("test_cmd", "")})
    events.sort(key=lambda e: e.get("t", ""))
    for a in agents:
        mine = [e for e in events if e["who"] == a["id"]]
        a["last"] = mine[-1] if mine else None
        a["busy"] = [
            {"slug": t["slug"], "title": t["title"], **t["active"]}
            for t in tasks if (t.get("active") or {}).get("who") == a["id"]
        ]
    you = [t for t in tasks if t["column"] == "needs_you"] + [t for t in tasks if t["column"] == "pr"]
    agents.append({"id": "you", "name": "You", "role": "specs, decisions, merges",
                   "busy": [{"slug": t["slug"], "title": t["title"],
                             "label": "decide" if t["column"] == "needs_you" else "review PR"} for t in you]})
    return {
        "repo": REPO.name,
        "generated": now(),
        "orchestrator_running": running,
        "config": {k: cfg.get(k) for k in ("max_implement_attempts", "max_review_rounds",
                                           "reviewers", "test_cmd", "base_branch")},
        "agents": agents,
        "tasks": tasks,
    }


def build_task(slug):
    if not SLUG_RE.match(slug):
        return None
    d = RUNS / slug
    st = read_json(d / "state.json")
    cfg = read_json(HERE / "config.json", {})
    if st is None:
        spec = REPO / "specs" / f"{slug}.md"
        if not spec.exists():
            return None
        return {"slug": slug, "queued": True, "spec_text": tail(spec)}
    wt = Path(st.get("worktree", ""))
    progress = tail(wt / PROGRESS_FILE) if wt.exists() else ""
    logs = []
    for f in sorted(d.iterdir(), key=lambda p: p.stat().st_mtime):
        if f.name in ("state.json",):
            continue
        logs.append({"name": f.name, "size": f.stat().st_size, "mtime": f.stat().st_mtime})
    return {
        "slug": slug,
        "summary": summarize(st, cfg, orchestrator_running()),
        "history": st.get("history", []),
        "verdict": st.get("last_verdict"),
        "progress": progress,
        "spec_text": tail(REPO / st.get("spec", "")),
        "logs": logs,
        "worktree": str(wt),
    }


class Handler(BaseHTTPRequestHandler):
    def send(self, code, body, ctype="application/json"):
        data = body.encode() if isinstance(body, str) else body
        self.send_response(code)
        self.send_header("Content-Type", ctype + "; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        path = unquote(urlparse(self.path).path)
        try:
            if path in ("/", "/index.html"):
                return self.send(200, (HERE / "dashboard.html").read_bytes(), "text/html")
            if path == "/api/state":
                return self.send(200, json.dumps(build_state()))
            m = re.match(r"^/api/task/([^/]+)$", path)
            if m:
                t = build_task(m.group(1))
                return self.send(200, json.dumps(t)) if t else self.send(404, '{"error":"not found"}')
            m = re.match(r"^/api/log/([^/]+)/([^/]+)$", path)
            if m:
                slug, name = m.groups()
                if not (SLUG_RE.match(slug) and SLUG_RE.match(name)):
                    return self.send(400, "bad name", "text/plain")
                f = RUNS / slug / name
                if not f.is_file():
                    return self.send(404, "not found", "text/plain")
                return self.send(200, tail(f, 200000), "text/plain")
            return self.send(404, '{"error":"not found"}')
        except Exception as e:  # keep the board up even if one file is half-written
            return self.send(500, json.dumps({"error": str(e)}))

    def log_message(self, *args):
        pass


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    args = ap.parse_args()
    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"dashboard for {REPO.name}: http://{args.host}:{args.port}  (Ctrl+C to stop)")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
