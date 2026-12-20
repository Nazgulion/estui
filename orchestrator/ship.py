#!/usr/bin/env python3
"""
ship.py - spec -> failing tests -> Claude implements -> tests -> Codex review -> PR

The plumbing (branches, counters, gates, commits, PRs) is plain code.
The models only do judgment work: write tests, implement, review.

Usage:
  python3 orchestrator/ship.py specs/001-feature.md      # one spec
  python3 orchestrator/ship.py specs/a.md specs/b.md     # several, in order
  python3 orchestrator/ship.py --all-ready               # every spec with `status: ready`
  python3 orchestrator/ship.py --status                  # show run states

Exit codes: 0 all done, 2 at least one run escalated to a human, 1 setup error.
"""
import argparse
import fcntl
import json
import os
import re
import subprocess
import sys
import time
from datetime import datetime, timezone
from fnmatch import fnmatch
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROGRESS_FILE = ".agent-progress.md"


class Escalate(Exception):
    """Stop this run and hand it to a human."""


class SetupError(Exception):
    """Something is misconfigured; nothing ran."""


# ---------------------------------------------------------------- helpers

def sh(cmd, cwd=None, check=True, input=None, timeout=None, env=None):
    r = subprocess.run(
        cmd, cwd=cwd, input=input, text=True, capture_output=True,
        timeout=timeout, shell=isinstance(cmd, str), env=env,
    )
    if check and r.returncode != 0:
        raise RuntimeError(
            f"command failed ({r.returncode}): {cmd}\n"
            f"{r.stdout[-2000:]}\n{r.stderr[-2000:]}"
        )
    return r


def now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def tail(text, lines=60):
    return "\n".join(text.strip().splitlines()[-lines:])


def signature(text):
    """Normalize test output so 'same failure twice' can be detected."""
    t = tail(text, 40)
    t = re.sub(r"\d+(\.\d+)?\s*(ms|s|sec|seconds)\b", "", t)  # timings
    t = re.sub(r"0x[0-9a-f]+", "", t)                          # addresses
    t = re.sub(r"\s+", " ", t)
    return t.strip()


def render(name, **values):
    text = (HERE / "prompts" / name).read_text()
    for key, val in values.items():
        text = text.replace("{{" + key + "}}", str(val))
    return text


def path_matches(path, patterns):
    for pat in patterns:
        if pat.endswith("/"):
            if path.startswith(pat) or path + "/" == pat:
                return True
        elif fnmatch(path, pat) or path == pat:
            return True
    return False


def claude_deny_rule(pat):
    """Turn a protected path into a Claude Code Edit deny rule (anchored at the worktree)."""
    if pat.endswith("/"):
        return f"Edit(/{pat}**)"
    return f"Edit(/{pat})"


def extract_json(text):
    """Last JSON object in free text that looks like a review verdict."""
    dec = json.JSONDecoder()
    found = None
    for i, ch in enumerate(text):
        if ch != "{":
            continue
        try:
            obj, _ = dec.raw_decode(text[i:])
        except ValueError:
            continue
        if isinstance(obj, dict) and "approved" in obj:
            found = obj
    return found


# ---------------------------------------------------------------- spec contract

def check_contract(spec_text):
    """The edge into the graph fails in code if the spec has no finish line."""
    m = re.search(r"^##\s*done_when\s*$(.*?)(^##\s|\Z)", spec_text, re.M | re.S | re.I)
    if not m:
        raise SetupError("spec has no '## done_when' section")
    items = [l for l in m.group(1).splitlines() if re.match(r"\s*[-*]\s+\S", l)]
    if not items:
        raise SetupError("spec '## done_when' section has no bullet items")
    return items


def spec_status(spec_text):
    m = re.search(r"^status:\s*(\S+)", spec_text, re.M)
    return m.group(1).strip() if m else None


def spec_title(spec_text, fallback):
    m = re.search(r"^#\s+(.+)$", spec_text, re.M)
    return m.group(1).strip() if m else fallback


def in_short(verdict, review_round):
    """The reviewer's plain-language summary as the PR's opening section, or ''."""
    p = (verdict or {}).get("plain_summary") or {}
    if not p:
        return ""
    return ("## In short\n\n"
            f"**The problem:** {p.get('problem', '')}\n\n"
            f"**The fix:** {p.get('fix', '')}\n\n"
            f"**Also in it:** {p.get('also', '')}\n\n"
            f"**Checks:** the full test suite is green on this branch and the reviewer approved it "
            f"in round {review_round}. CI runs on this PR.\n\n")


def in_short_text(verdict):
    """The same summary as plain lines, for the terminal and notify_cmd."""
    p = (verdict or {}).get("plain_summary") or {}
    if not p:
        return ""
    return (f"\n  Problem: {p.get('problem', '')}"
            f"\n  Fix:     {p.get('fix', '')}"
            f"\n  Also:    {p.get('also', '')}")


# ---------------------------------------------------------------- one run

class Run:
    def __init__(self, repo, cfg, spec_rel):
        self.repo = repo
        self.cfg = cfg
        self.spec_rel = spec_rel
        self.slug = Path(spec_rel).stem
        self.state_dir = repo / ".orchestrator" / "runs" / self.slug
        self.state_dir.mkdir(parents=True, exist_ok=True)
        self.state_path = self.state_dir / "state.json"
        if self.state_path.exists():
            self.state = json.loads(self.state_path.read_text())
        else:
            self.state = {
                "spec": spec_rel,
                "slug": self.slug,
                "branch": f"{cfg.get('branch_prefix', 'agent/')}{self.slug}",
                "worktree": str((repo / cfg["worktree_dir"] / self.slug).resolve()),
                "phase": "setup",
                "status": "running",
                "tests_commit": None,
                "review_round": 0,
                "claude_cost_usd": 0.0,
                "last_verdict": None,
                "history": [],
                "active": None,
                "started": now(),
            }
        self.wt = Path(self.state["worktree"])

    # -- state

    def save(self):
        self.state_path.write_text(json.dumps(self.state, indent=2))

    def log(self, event, **kw):
        entry = {"t": now(), "event": event, **kw}
        self.state["history"].append(entry)
        self.save()
        detail = " ".join(f"{k}={v}" for k, v in kw.items() if k != "detail")
        print(f"[{self.slug}] {event} {detail}".rstrip(), flush=True)

    def set_phase(self, phase):
        self.state["phase"] = phase
        self.log("phase", phase=phase)

    def busy(self, who, role, label):
        """Record which actor is working right now (read by dashboard.py)."""
        self.state["active"] = {"who": who, "role": role, "label": label, "since": now()}
        self.save()

    def idle(self):
        self.state["active"] = None
        self.save()

    def progress(self, text):
        with open(self.wt / PROGRESS_FILE, "a") as f:
            f.write(f"\n### {now()} (orchestrator)\n{text.strip()}\n")

    # -- git

    def git(self, *args, check=True, cwd=None):
        return sh(["git", *args], cwd=cwd or self.wt, check=check)

    def changed_paths(self):
        out = self.git("status", "--porcelain=v1", "-uall").stdout
        paths = []
        for line in out.splitlines():
            code, rest = line[:2], line[3:]
            if " -> " in rest:
                old, new = rest.split(" -> ", 1)
                paths += [(code, old.strip('"')), (code, new.strip('"'))]
            else:
                paths.append((code, rest.strip('"')))
        return paths

    def revert_paths(self, entries):
        tracked = [p for c, p in entries if c != "??"]
        untracked = [p for c, p in entries if c == "??"]
        if tracked:
            self.git("restore", "--source=HEAD", "--staged", "--worktree", "--", *tracked, check=False)
        for p in untracked:
            fp = self.wt / p
            if fp.is_file() or fp.is_symlink():
                fp.unlink()

    def commit(self, message):
        self.git("add", "-A")
        if self.git("diff", "--cached", "--quiet", check=False).returncode == 0:
            return False
        self.git("commit", "-m", message)
        return True

    # -- walls

    def enforce_walls(self, allowed_only=None):
        """Revert any change the actor wasn't allowed to make. Returns a note or ''."""
        protected = self.cfg["protected_paths"]
        bad = []
        for code, p in self.changed_paths():
            if p == PROGRESS_FILE:
                continue
            if allowed_only is not None:
                if not path_matches(p, allowed_only):
                    bad.append((code, p))
            elif path_matches(p, protected):
                bad.append((code, p))
        if bad:
            self.revert_paths(bad)
            names = ", ".join(p for _, p in bad)
            self.log("wall_reverted", paths=names)
            return f"These changes were outside what you may touch and were reverted: {names}"
        return ""

    # -- checks (code, not the model, decides)

    def run_tests(self, label):
        self.busy("tests", "test suite", label)
        try:
            r = sh(self.cfg["test_cmd"], cwd=self.wt, check=False,
                   timeout=self.cfg.get("test_timeout_sec", 900))
        finally:
            self.idle()
        out = (r.stdout or "") + "\n" + (r.stderr or "")
        (self.state_dir / f"tests-{label}.log").write_text(out)
        ok = r.returncode == 0
        self.log("tests", label=label, passed=ok)
        return ok, out

    # -- agents

    def run_claude(self, prompt, label):
        c = self.cfg["implementer"]
        deny = [claude_deny_rule(p) for p in self.cfg["protected_paths"]]
        deny += ["Bash(git commit *)", "Bash(git push *)", "Bash(git reset *)",
                 "Bash(git checkout *)", "Bash(gh *)"]
        cmd = [
            "claude", "-p",
            "--output-format", "json",
            "--permission-mode", "acceptEdits",
            "--allowedTools", ",".join(c["allowed_tools"]),
            "--disallowedTools", ",".join(deny),
        ]
        if c.get("model"):
            cmd += ["--model", c["model"]]
        if c.get("max_budget_usd"):
            cmd += ["--max-budget-usd", str(c["max_budget_usd"])]
        # Prompt goes in on stdin: no argv size limits, no flag parsing surprises.
        self.busy("claude", "implementer", label)
        try:
            r = sh(cmd, cwd=self.wt, input=prompt, check=False,
                   timeout=self.cfg.get("agent_timeout_sec", 3600))
        finally:
            self.idle()
        (self.state_dir / f"claude-{label}.json").write_text(r.stdout or "")
        try:
            data = json.loads(r.stdout)
        except ValueError:
            raise Escalate(f"claude returned no JSON (exit {r.returncode}): {tail(r.stderr, 10)}")
        self.state["claude_cost_usd"] += float(data.get("total_cost_usd") or 0)
        self.save()
        if data.get("is_error") or r.returncode != 0:
            raise Escalate(f"claude run failed: {str(data.get('result'))[:500]}")
        return data.get("result", "")

    def run_codex_write(self, prompt, label):
        cmd = ["codex", "exec", "--sandbox", "workspace-write"]
        if self.cfg["codex"].get("model"):
            cmd += ["-m", self.cfg["codex"]["model"]]
        cmd.append(prompt)
        self.busy("codex", "test writer", label)
        try:
            r = sh(cmd, cwd=self.wt, input="", check=False,
                   timeout=self.cfg.get("agent_timeout_sec", 3600))
        finally:
            self.idle()
        (self.state_dir / f"codex-{label}.log").write_text((r.stdout or "") + "\n" + (r.stderr or ""))
        if r.returncode != 0:
            raise Escalate(f"codex test-writer failed (exit {r.returncode}): {tail(r.stderr, 10)}")

    def run_review(self, reviewer, rnd):
        prompt = render(
            "review.md", SPEC_PATH=self.spec_rel, BASE=self.cfg["base_branch"],
            TEST_CMD=self.cfg["test_cmd"],
        )
        label = f"review-{rnd}-{reviewer}"
        if reviewer == "codex":
            out = self.state_dir / f"{label}.json"
            cmd = ["codex", "exec", "--sandbox", "read-only",
                   "--output-schema", str(HERE / "review-schema.json"),
                   "-o", str(out)]
            if self.cfg["codex"].get("model"):
                cmd += ["-m", self.cfg["codex"]["model"]]
            cmd.append(prompt)
            self.busy("codex", "reviewer", label)
            try:
                r = sh(cmd, cwd=self.wt, input="", check=False,
                       timeout=self.cfg.get("agent_timeout_sec", 3600))
            finally:
                self.idle()
            (self.state_dir / f"{label}.log").write_text((r.stdout or "") + "\n" + (r.stderr or ""))
            try:
                verdict = json.loads(out.read_text())
            except (OSError, ValueError):
                raise Escalate(f"codex review gave no valid JSON (exit {r.returncode})")
        elif reviewer == "opencode":
            schema = (HERE / "review-schema.json").read_text()
            full = prompt + "\n\nReturn ONLY a JSON object matching this schema:\n" + schema
            cmd = ["opencode", "run", "--agent", "plan"]
            if self.cfg["opencode"].get("model"):
                cmd += ["-m", self.cfg["opencode"]["model"]]
            cmd.append(full)
            self.busy("deepseek", "reviewer", label)
            try:
                r = sh(cmd, cwd=self.wt, input="", check=False,
                       timeout=self.cfg.get("agent_timeout_sec", 3600))
            finally:
                self.idle()
            (self.state_dir / f"{label}.log").write_text((r.stdout or "") + "\n" + (r.stderr or ""))
            verdict = extract_json(r.stdout or "")
            if not verdict:
                raise Escalate(f"opencode review gave no JSON verdict (exit {r.returncode})")
            (self.state_dir / f"{label}.json").write_text(json.dumps(verdict, indent=2))
        else:
            raise SetupError(f"unknown reviewer: {reviewer}")
        # Any edits a reviewer made are thrown away: the judge doesn't write code.
        stray = self.changed_paths()
        stray = [(c, p) for c, p in stray if p != PROGRESS_FILE]
        if stray:
            self.revert_paths(stray)
            self.log("reviewer_edits_reverted", count=len(stray))
        return verdict

    # -- graph nodes

    def node_setup(self):
        spec_text = (self.repo / self.spec_rel).read_text()
        check_contract(spec_text)
        base = self.cfg["base_branch"]
        if sh(["git", "cat-file", "-e", f"{base}:{self.spec_rel}"], cwd=self.repo, check=False).returncode != 0:
            raise SetupError(f"commit {self.spec_rel} to '{base}' first; the worktree starts from '{base}'")
        if not self.wt.exists():
            self.wt.parent.mkdir(parents=True, exist_ok=True)
            branch = self.state["branch"]
            exists = sh(["git", "rev-parse", "--verify", "--quiet", branch], cwd=self.repo, check=False).returncode == 0
            if exists:
                sh(["git", "worktree", "add", str(self.wt), branch], cwd=self.repo)
            else:
                sh(["git", "worktree", "add", "-b", branch, str(self.wt), base], cwd=self.repo)
            # untracked local files the tests need (.env etc.) aren't in a fresh worktree
            for rel in self.cfg.get("copy_into_worktree", []):
                src, dst = self.repo / rel, self.wt / rel
                if src.is_file():
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    dst.write_bytes(src.read_bytes())
            if self.cfg.get("setup_cmd"):
                self.busy("tests", "setup", "setup")
                try:
                    r = sh(self.cfg["setup_cmd"], cwd=self.wt, check=False,
                           timeout=self.cfg.get("test_timeout_sec", 900))
                finally:
                    self.idle()
                (self.state_dir / "setup.log").write_text((r.stdout or "") + "\n" + (r.stderr or ""))
                if r.returncode != 0:
                    raise SetupError(f"setup_cmd failed in the worktree, see {self.state_dir / 'setup.log'}")
        pf = self.wt / PROGRESS_FILE
        if not pf.exists():
            pf.write_text(
                f"# Progress: {self.spec_rel}\n\n"
                "Agents: read this first. Append what you tried, what you saw, and dead ends.\n"
            )
        self.log("worktree_ready", path=str(self.wt))
        self.set_phase("tests")

    def node_tests(self):
        mode = self.cfg.get("write_tests_with", "codex")
        if mode == "codex":
            prompt = render(
                "write-tests.md", SPEC_PATH=self.spec_rel,
                TEST_PATHS=", ".join(self.cfg["test_paths"]), TEST_CMD=self.cfg["test_cmd"],
            )
            self.run_codex_write(prompt, "write-tests")
            self.enforce_walls(allowed_only=self.cfg["test_paths"])
        elif mode != "none":
            raise SetupError(f"write_tests_with must be 'codex' or 'none', got {mode}")
        ok, out = self.run_tests("red")
        if ok:
            raise Escalate(
                "the tests pass on the current code, so they prove nothing. "
                "Fix the spec or tests so at least one fails before the change."
            )
        self.progress("Tests written from the spec. They fail on current code (expected).\n"
                      "Failure tail:\n```\n" + tail(out, 25) + "\n```")
        self.commit(f"test({self.slug}): failing tests from spec")
        self.state["tests_commit"] = self.git("rev-parse", "HEAD").stdout.strip()
        self.set_phase("implement")

    def implement_loop(self, feedback, template, label):
        """L1 verify loop: act -> run tests -> feedback. Exits: success, budget, stall."""
        prev_sig = None
        attempts = self.cfg.get("max_implement_attempts", 3)
        for attempt in range(1, attempts + 1):
            fb = f"## Feedback\n\n{feedback}" if feedback else ""
            prompt = render(
                template, SPEC_PATH=self.spec_rel, TEST_CMD=self.cfg["test_cmd"],
                PROTECTED=", ".join(self.cfg["protected_paths"]),
                ATTEMPT=attempt, MAX_ATTEMPTS=attempts, FEEDBACK=fb,
            )
            self.log("implement", label=label, attempt=attempt)
            self.run_claude(prompt, f"{label}-{attempt}")
            wall_note = self.enforce_walls()
            ok, out = self.run_tests(f"{label}-{attempt}")
            if ok:
                self.progress(f"{label} attempt {attempt}: full suite green.")
                return
            sig = signature(out)
            if sig == prev_sig:
                self.progress(f"{label} attempt {attempt}: same failure as last attempt. Stopped.")
                raise Escalate(f"stall in {label}: same test failure twice in a row")
            prev_sig = sig
            feedback = ("The full test suite still fails. You are not done.\n"
                        f"Output tail:\n```\n{tail(out)}\n```\n"
                        "Do not repeat an approach already listed as a dead end in .agent-progress.md.")
            if wall_note:
                feedback += "\n\n" + wall_note
            self.progress(f"{label} attempt {attempt}: tests still red.\n```\n{tail(out, 20)}\n```")
        raise Escalate(f"budget used in {label}: {attempts} attempts without a green suite")

    def node_implement(self):
        self.implement_loop(None, "implement.md", "implement")
        self.commit(f"feat({self.slug}): implement spec")
        self.set_phase("review")

    def node_review(self):
        # On resume, uncommitted work (a human's or an interrupted fix) gets checked and committed
        # first, because the reviewer only sees commits and stray edits are reverted after review.
        if [p for _, p in self.changed_paths() if p != PROGRESS_FILE]:
            ok, out = self.run_tests("resume")
            if not ok:
                self.implement_loop(
                    "Work was resumed with uncommitted changes and the suite is red.\n"
                    f"```\n{tail(out)}\n```", "fix.md", "resume-fix")
            self.commit(f"chore({self.slug}): changes made before review")
        reviewers = self.cfg.get("reviewers", ["codex"])
        max_rounds = self.cfg.get("max_review_rounds", 2)
        prev_sig = None
        while True:
            rnd = self.state["review_round"] + 1
            self.state["review_round"] = rnd
            reviewer = reviewers[(rnd - 1) % len(reviewers)]
            verdict = self.run_review(reviewer, rnd)
            self.state["last_verdict"] = verdict
            findings = verdict.get("findings", [])
            serious = [f for f in findings if f.get("severity") in ("blocker", "major")]
            unmet = [d for d in verdict.get("done_when", []) if not d.get("met")]
            passed = bool(verdict.get("approved")) and not serious and not unmet
            self.log("review", round=rnd, reviewer=reviewer, passed=passed,
                     serious=len(serious), unmet=len(unmet))
            if passed:
                self.set_phase("pr")
                return
            if rnd > max_rounds:
                raise Escalate(f"review budget used: {max_rounds} fix rounds and still not approved")
            sig = sorted((f.get("file", ""), f.get("title", "").lower()) for f in serious) + \
                  sorted(d.get("item", "") for d in unmet)
            if sig == prev_sig:
                raise Escalate("stall in review: same findings twice in a row")
            prev_sig = sig
            lines = []
            for d in unmet:
                lines.append(f"- UNMET done_when: {d.get('item')} ({d.get('evidence')})")
            for f in serious:
                lines.append(f"- [{f['severity']}] {f.get('file')}:{f.get('line')} {f.get('title')}\n"
                             f"  {f.get('detail')}\n  Suggested: {f.get('suggested_fix')}")
            feedback = (f"An independent reviewer ({reviewer}) rejected the change.\n"
                        "Fix exactly these points, keep the full suite green, change nothing else:\n"
                        + "\n".join(lines))
            self.progress(f"Review round {rnd} ({reviewer}) rejected:\n" + "\n".join(lines))
            self.implement_loop(feedback, "fix.md", f"fix-r{rnd}")
            self.commit(f"fix({self.slug}): address review round {rnd}")
            self.save()

    def node_pr(self):
        if not self.cfg.get("open_pr", True):
            self.log("pr_skipped")
            self.set_phase("done")
            return
        spec_text = (self.wt / self.spec_rel).read_text()
        title = spec_title(spec_text, self.slug)
        v = self.state.get("last_verdict") or {}
        rows = "\n".join(f"| {d.get('item')} | {'yes' if d.get('met') else 'no'} | {d.get('evidence')} |"
                         for d in v.get("done_when", []))
        minors = "\n".join(f"- {f.get('file')}:{f.get('line')} {f.get('title')}"
                           for f in v.get("findings", []) if f.get("severity") == "minor") or "- none"
        body = (
            in_short(v, self.state["review_round"]) +
            f"Automated run for `{self.spec_rel}`.\n\n"
            f"**Reviewer summary:** {v.get('summary', '')}\n\n"
            f"| done_when | met | evidence |\n|---|---|---|\n{rows}\n\n"
            f"**Minor findings (not fixed):**\n{minors}\n\n"
            f"Review rounds: {self.state['review_round']} · "
            f"Claude cost (estimate): ${self.state['claude_cost_usd']:.2f}\n\n"
            "Merge is a human decision. Check risky paths (auth, schemas, data) yourself."
        )
        body_file = self.state_dir / "pr-body.md"
        body_file.write_text(body)
        branch = self.state["branch"]
        self.git("push", "-u", self.cfg.get("remote", "origin"), branch)
        existing = sh(["gh", "pr", "view", branch, "--json", "url", "-q", ".url"],
                      cwd=self.wt, check=False)
        if existing.returncode == 0 and existing.stdout.strip():
            url = existing.stdout.strip()  # side effect is idempotent on resume
        else:
            cmd = ["gh", "pr", "create", "--base", self.cfg["base_branch"], "--head", branch,
                   "--title", f"{title}", "--body-file", str(body_file)]
            if self.cfg.get("draft_pr"):
                cmd.append("--draft")
            url = sh(cmd, cwd=self.wt).stdout.strip()
        self.state["pr_url"] = url
        self.log("pr_opened", url=url)
        self.set_phase("done")

    # -- driver

    def go(self):
        nodes = {
            "setup": self.node_setup,
            "tests": self.node_tests,
            "implement": self.node_implement,
            "review": self.node_review,
            "pr": self.node_pr,
        }
        if self.state["status"] == "escalated":
            # A human re-ran it after looking: give the review a fresh budget.
            self.state["review_round"] = 0
            self.log("resumed_by_human", phase=self.state["phase"])
        self.state["status"] = "running"
        self.save()
        while self.state["phase"] != "done":
            nodes[self.state["phase"]]()
        self.state["status"] = "done"
        self.state["finished"] = now()
        self.save()
        if self.cfg.get("remove_worktree_when_done", True):
            sh(["git", "worktree", "remove", "--force", str(self.wt)], cwd=self.repo, check=False)
        return self.state.get("pr_url", "")


# ---------------------------------------------------------------- main

def notify(cfg, message):
    cmd = cfg.get("notify_cmd")
    print(message, flush=True)
    if cmd:
        env = dict(os.environ, MSG=message)
        sh(cmd, check=False, env=env, timeout=30)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("specs", nargs="*", help="spec files, relative to repo root")
    ap.add_argument("--all-ready", action="store_true", help="run every spec with 'status: ready' not yet done")
    ap.add_argument("--status", action="store_true", help="print the state of every run")
    args = ap.parse_args()

    try:
        repo = Path(sh(["git", "rev-parse", "--show-toplevel"]).stdout.strip())
    except RuntimeError:
        print("run this inside your git repository", file=sys.stderr)
        return 1
    cfg = json.loads((HERE / "config.json").read_text())

    runs_dir = repo / ".orchestrator" / "runs"
    if args.status:
        for sp in sorted(runs_dir.glob("*/state.json")):
            s = json.loads(sp.read_text())
            print(f"{s['slug']:30} {s['status']:10} phase={s['phase']:10} "
                  f"{s.get('pr_url') or s.get('escalation') or ''}")
        return 0

    # keep run state and the progress file out of git
    common = Path(sh(["git", "rev-parse", "--git-common-dir"], cwd=repo).stdout.strip())
    if not common.is_absolute():
        common = (repo / common).resolve()
    excl = common / "info" / "exclude"
    excl.parent.mkdir(parents=True, exist_ok=True)
    current = excl.read_text() if excl.exists() else ""
    add = [p for p in (".orchestrator/", PROGRESS_FILE) if p not in current.split()]
    if add:
        with open(excl, "a") as f:
            f.write("\n" + "\n".join(add) + "\n")

    # one orchestrator at a time (cron can overlap)
    (repo / ".orchestrator").mkdir(exist_ok=True)
    lock = open(repo / ".orchestrator" / "lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print("another ship.py run is active; exiting", file=sys.stderr)
        return 0

    specs = list(args.specs)
    if args.all_ready:
        for p in sorted((repo / "specs").glob("*.md")):
            if p.name.upper().startswith("TEMPLATE"):
                continue
            if spec_status(p.read_text()) != "ready":
                continue
            sp = runs_dir / p.stem / "state.json"
            if sp.exists() and json.loads(sp.read_text())["status"] in ("done", "escalated", "setup_error"):
                continue  # escalated runs wait for a human to re-run them by name
            specs.append(str(p.relative_to(repo)))
    if not specs:
        print("nothing to do")
        return 0

    escalated = False
    for spec in specs:
        spec = str(Path(spec))
        run = Run(repo, cfg, spec)
        try:
            url = run.go()
            notify(cfg, f"[ship] {run.slug}: PR ready for review {url}".strip()
                   + in_short_text(run.state.get("last_verdict")))
        except Escalate as e:
            escalated = True
            run.state["status"] = "escalated"
            run.state["escalation"] = str(e)
            run.log("escalated", reason=str(e))
            notify(cfg, f"[ship] {run.slug} needs you (phase {run.state['phase']}): {e}\n"
                        f"worktree: {run.wt}\nnotes: {run.wt / PROGRESS_FILE}")
        except SetupError as e:
            print(f"[{run.slug}] setup error: {e}", file=sys.stderr)
            run.state["status"] = "setup_error"
            run.state["escalation"] = str(e)
            run.save()
            escalated = True
    return 2 if escalated else 0


if __name__ == "__main__":
    sys.exit(main())
