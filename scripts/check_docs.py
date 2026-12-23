#!/usr/bin/env python3
"""Machine gate for this documentation repository (CONTRIBUTING.md).

Checks:
- relative links and anchors in Markdown files resolve;
- Markdown tables have the same number of columns on every row;
- ADRs numbered 42 or later carry a Rollback label (ADR-42);
- AGENTS.md stays a short map (agentsMaxLines in the swarm config);
- plans in docs/plans/completed/ have every step done;
with --base and --head, also:
- CHANGELOG.md changes when documentation changes;
- every commit carries a human Signed-off-by or agent provenance trailers;
- plan steps (steps.json) are never removed or reworded, only marked done;
with --breaker REF, also:
- the circuit breaker: too many reverts in the last merges of REF stop new merges;
with --pause-check, also:
- an open escalation labelled severity:critical pauses every merge;
with the PR_BODY environment variable set, also:
- the pull request description names the codes it serves (a "Serves:" line).

Standard library only. Exit code 1 when any check fails.
"""
import argparse
import json
import os
import re
import subprocess
import sys
import urllib.request


def slug(heading):
    heading = heading.strip().lower()
    heading = re.sub(r"[^\w\- ]", "", heading, flags=re.UNICODE)
    return heading.replace(" ", "-")


def markdown_files(root):
    found = []
    for directory, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in (".git", "node_modules", "fixtures", "set", "out")]
        for name in files:
            if name.endswith(".md"):
                found.append(os.path.join(directory, name))
    return sorted(found)


def strip_code(text):
    return re.sub(r"```.*?```", "", text, flags=re.S)


def collect_anchors(files):
    anchors = {}
    for path in files:
        names = set()
        in_code = False
        with open(path, encoding="utf-8") as handle:
            for line in handle:
                if line.startswith("```"):
                    in_code = not in_code
                if not in_code and line.startswith("#"):
                    names.add(slug(line.lstrip("#")))
        anchors[os.path.abspath(path)] = names
    return anchors


def table_columns(row):
    row = re.sub(r"`[^`]*`", "", row)
    return row.strip().strip("|").count("|") + 1


def check_files(root, config):
    problems = []
    agents = os.path.join(root, "AGENTS.md")
    limit = config.get("agentsMaxLines")
    if limit and os.path.exists(agents):
        with open(agents, encoding="utf-8") as handle:
            count = sum(1 for _ in handle)
        if count > limit:
            problems.append(f"AGENTS.md has {count} lines; keep it a map of at most {limit} (CONTRIBUTING.md)")
    completed = os.path.join(root, "docs", "plans", "completed")
    for plan, steps in plan_steps(completed).items():
        open_steps = [step.get("id") for step in steps if not step.get("done")]
        if open_steps:
            problems.append(f"completed plan {plan} has open steps: {', '.join(map(str, open_steps))}")
    files = markdown_files(root)
    anchors = collect_anchors(files)
    for path in files:
        with open(path, encoding="utf-8") as handle:
            text = strip_code(handle.read())
        for match in re.finditer(r"\]\(([^)\s]+)\)", text):
            link = match.group(1)
            if re.match(r"^[a-z]+:", link):
                continue
            target_path, _, fragment = link.partition("#")
            if target_path:
                target = os.path.abspath(os.path.join(os.path.dirname(path), target_path))
            else:
                target = os.path.abspath(path)
            if not os.path.exists(target):
                problems.append(f"broken link in {path}: {link}")
                continue
            if fragment and target.endswith(".md") and fragment not in anchors.get(target, set()):
                problems.append(f"missing anchor in {path}: {link}")
        rows = []
        for line in text.splitlines() + [""]:
            if line.strip().startswith("|"):
                rows.append(line)
                continue
            if rows and len({table_columns(r) for r in rows}) > 1:
                problems.append(f"uneven table in {path}: {rows[0][:60]}")
            rows = []
    adr_dir = os.path.join(root, "docs", "adr")
    if os.path.isdir(adr_dir):
        for name in sorted(os.listdir(adr_dir)):
            number = re.match(r"^(\d{4})-.*\.md$", name)
            if number and int(number.group(1)) >= 42:
                with open(os.path.join(adr_dir, name), encoding="utf-8") as handle:
                    if "*Rollback*" not in handle.read():
                        problems.append(f"ADR without a Rollback label: docs/adr/{name}")
    return problems


def load_steps(text, where):
    data = json.loads(text)
    steps = data.get("steps") if isinstance(data, dict) else None
    if not isinstance(steps, list):
        raise ValueError(f"{where}: expected an object with a 'steps' list")
    return steps


def plan_steps(directory):
    found = {}
    if not os.path.isdir(directory):
        return found
    for name in sorted(os.listdir(directory)):
        path = os.path.join(directory, name, "steps.json")
        if os.path.exists(path):
            with open(path, encoding="utf-8") as handle:
                found[name] = load_steps(handle.read(), path)
    return found


def git(*args):
    return subprocess.run(["git", *args], check=True, capture_output=True, text=True).stdout


def check_range(base, head):
    problems = []
    changed = [f for f in git("diff", "--name-only", "--no-renames", f"{base}...{head}").splitlines() if f]
    docs_changed = [f for f in changed if f.endswith(".md") and f != "CHANGELOG.md"]
    if docs_changed and "CHANGELOG.md" not in changed:
        problems.append("documentation changed but CHANGELOG.md did not")
    problems += check_plan_steps(base, head)
    shas = git("rev-list", "--no-merges", f"{base}..{head}").split()
    for sha in shas:
        message = git("log", "-1", "--format=%B", sha)
        human = re.search(r"^Signed-off-by: .+", message, re.M)
        agent = re.search(r"^Co-Authored-By: .+", message, re.M) and re.search(
            r"^[A-Za-z]+-Session: .+", message, re.M
        )
        if not human and not agent:
            problems.append(
                f"commit {sha[:12]} has neither Signed-off-by nor agent trailers "
                "(Co-Authored-By and a *-Session trailer)"
            )
    return problems


def plans_at(ref):
    plans = {}
    listing = git("ls-tree", "-r", "--name-only", ref, "--", "docs/plans")
    for path in listing.splitlines():
        match = re.match(r"^docs/plans/(active|completed)/([^/]+)/steps\.json$", path)
        if match:
            plans[match.group(2)] = (path, load_steps(git("show", f"{ref}:{path}"), f"{ref}:{path}"))
    return plans


def check_plan_steps(base, head):
    problems = []
    before, after = plans_at(base), plans_at(head)
    for plan, (path, old_steps) in before.items():
        if plan not in after:
            problems.append(f"plan {plan} was removed; move it to docs/plans/completed/ instead")
            continue
        new = {step.get("id"): step for step in after[plan][1]}
        for step in old_steps:
            current = new.get(step.get("id"))
            if current is None:
                problems.append(f"plan {plan}: step {step.get('id')} was removed")
            elif {k: v for k, v in current.items() if k != "done"} != {k: v for k, v in step.items() if k != "done"}:
                problems.append(f"plan {plan}: step {step.get('id')} was reworded; only 'done' may change")
            elif step.get("done") and not current.get("done"):
                problems.append(f"plan {plan}: step {step.get('id')} went from done back to open")
    return problems


def count_reverts(ref, breaker):
    """Reverts among the last `window` first-parent commits of ref, stopping at resetAfter."""
    subjects = []
    reset = breaker.get("resetAfter")
    for line in git("log", "--first-parent", f"-n{breaker['window']}", "--format=%H %s", ref).splitlines():
        sha, _, subject = line.partition(" ")
        if reset and sha.startswith(reset):
            break
        subjects.append(subject)
    return sum(1 for subject in subjects if subject.startswith('Revert "')), len(subjects)


def check_breaker(ref, config, base, head):
    breaker = config.get("breaker") or {}
    window, limit = breaker.get("window"), breaker.get("maxReverts")
    if not window or not limit:
        return []
    reverts, scanned = count_reverts(ref, breaker)
    if reverts < limit:
        return []
    if base and head:
        own = git("log", "--no-merges", "--format=%s", f"{base}..{head}").splitlines()
        if own and all(subject.startswith('Revert "') for subject in own):
            return []
        if is_reset_only(base, head, ref, limit):
            return []
    return [
        f"circuit breaker open: {reverts} reverts in the last {scanned} merges of {ref} "
        f"(limit {limit}). Only revert pull requests merge until the owner sets breaker.resetAfter "
        "in .github/swarm.json (CONTRIBUTING.md)"
    ]


def is_reset_only(base, head, ref, limit):
    """True when the pull request only changes breaker.resetAfter in .github/swarm.json.

    Such a pull request still needs the owner's approval through CODEOWNERS.
    """
    path = ".github/swarm.json"
    changed = [f for f in git("diff", "--name-only", "--no-renames", f"{base}...{head}").splitlines() if f]
    if changed != [path]:
        return False
    try:
        before = json.loads(git("show", f"{base}:{path}"))
        after = json.loads(git("show", f"{head}:{path}"))
    except (subprocess.CalledProcessError, ValueError):
        return False
    for config in (before, after):
        if not isinstance(config.get("breaker"), dict):
            return False
    reset = after["breaker"].get("resetAfter")
    if reset == before["breaker"].get("resetAfter") or not valid_reset(reset, base):
        return False
    # The new cutoff must actually close the breaker on the scanned history.
    trial = dict(after["breaker"], window=after["breaker"].get("window") or before["breaker"].get("window"))
    if not trial.get("window") or count_reverts(ref, trial)[0] >= limit:
        return False
    for config in (before, after):
        config["breaker"].pop("resetAfter", None)
    return before == after


def valid_reset(reset, base):
    """A reset must name a commit, by at least 7 hex digits, that the base branch already contains."""
    if not isinstance(reset, str) or not re.fullmatch(r"[0-9a-f]{7,40}", reset):
        return False
    try:
        full = git("rev-parse", "--verify", "--quiet", f"{reset}^{{commit}}").strip()
        subprocess.run(["git", "merge-base", "--is-ancestor", full, base], check=True, capture_output=True)
    except subprocess.CalledProcessError:
        return False
    return True


def check_pause():
    token = os.environ.get("GITHUB_TOKEN")
    repo = os.environ.get("GITHUB_REPOSITORY")
    if not token or not repo:
        return ["--pause-check needs GITHUB_TOKEN and GITHUB_REPOSITORY; failing closed"]
    api = os.environ.get("GITHUB_API_URL", "https://api.github.com")
    request = urllib.request.Request(
        f"{api}/repos/{repo}/issues?state=open&labels=escalation,severity:critical&per_page=10",
        headers={"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            issues = json.load(response)
    except Exception as error:  # fail closed on any API error
        return [f"could not read escalations ({error}); failing closed"]
    numbers = [f"#{issue['number']}" for issue in issues if "pull_request" not in issue]
    if numbers:
        return [f"swarm paused: open critical escalation {', '.join(numbers)}. The owner closes it to resume (CONTRIBUTING.md)"]
    return []


def check_body(body):
    if re.search(r"^[\s>*_-]*Serves[*_]*\s*:[*_]*\s*\S", body, re.M | re.I):
        return []
    return ["pull request description has no 'Serves:' line naming macro codes"]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", default=".")
    parser.add_argument("--base")
    parser.add_argument("--head")
    parser.add_argument("--config", help="swarm config; defaults to .github/swarm.json under --root")
    parser.add_argument("--breaker", metavar="REF", help="branch whose recent merges feed the circuit breaker")
    parser.add_argument("--pause-check", action="store_true", help="fail while a critical escalation is open")
    args = parser.parse_args()
    config_path = args.config or os.path.join(args.root, ".github", "swarm.json")
    config = {}
    if os.path.exists(config_path):
        with open(config_path, encoding="utf-8") as handle:
            config = json.load(handle)
    problems = check_files(args.root, config)
    if args.base and args.head:
        problems += check_range(args.base, args.head)
    if args.breaker:
        problems += check_breaker(args.breaker, config, args.base, args.head)
    if args.pause_check:
        problems += check_pause()
    body = os.environ.get("PR_BODY")
    if body is not None:
        problems += check_body(body)
    for problem in problems:
        print(problem)
    print(f"problems: {len(problems)}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
