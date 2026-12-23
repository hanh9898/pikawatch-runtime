# Repository Guidelines

## Project Overview
Pikawatch is a self-hosted merge request (MR) review runtime: an orchestrator that keeps each MR in the desired state (reviewed at the right head, stale comments resolved, gate accurate) by dispatching jobs to a swappable coding-agent engine in a sandbox and publishing only the delta through one forge writer. Core is 5 fixed responsibilities (C1–C5): reconciler + marker, forge writer with a closed verb list, rule loader from the default branch, evidence rule ("no evidence, no post"), Finding contract. Everything else (verify, dedupe, cap, identity, gate, steward, risk) is a replaceable extension.

This repository holds the code. Strategy, ADRs and plans live in [hanh9898/pikawatch](https://github.com/hanh9898/pikawatch); contract fields are specified in [micro.md](https://github.com/hanh9898/pikawatch/blob/main/docs/strategy/micro.md#contract) and product decisions in [docs/adr](https://github.com/hanh9898/pikawatch/tree/main/docs/adr). Escalation issues for both repositories are opened in `hanh9898/pikawatch`.

## Architecture & Data Flow
Packages are a single npm package with subpath exports: `core` (reconciler, evidence rule, Finding key, types/ports), `schema` (JSON Schema source of truth), `ext` (stateless extensions), `adapters/{trigger,engine,forge,store}`, `box` (sandbox profiles, egress proxy, circuit breaker), `app` (CLI, run modes, webhook server, JSONL log, credentials), `dist` (installer and packaging, no logic). The layer import table is enforced by `scripts/check_code.py`. Data flow: ingest event → drop stale-head events → re-read forge comments/markers → dispatch token-free `Job` → run verify and the sandboxed engine → `afterEngine` hooks → build `Plan` → `beforePublish` hooks → re-check evidence rule → forge writer closed verbs → state cache → append-only JSONL audit log. The sandbox is the security boundary: engines get no forge token and no forge network.

## Key Directories
- `core/` — contract types, reconciler, marker, evidence rule, rule loader, diff parser.
- `schema/` — JSON Schema source of truth for findings, jobs, patches, plans, settings, engine outputs and the API surface.
- `ext/` — stateless extensions and built-in hooks.
- `adapters/` — forge, engine, store and trigger adapters; `adapters/types.ts` holds the shared adapter interfaces.
- `box/` — egress proxy, sandbox profiles and circuit breaker.
- `app/` — CLI, config, features, run modes, shell components, audit log, credentials.
- `prompts/` — prompt files sent to engines.
- `scripts/` — `check_code.py`, `check_docs.py`, `gen-reference.ts`.
- `test/` — contract, boundary, property, replay, shell, autonomy, stewardship, team, eval and e2e suites.
- `docs/reference/` — generated reference docs (`cli.md`, `config.md`, `api-surface.md`).
- `dist/` — CI templates, image, installer, hooks and skills.

## Development Commands
```bash
bun install --frozen-lockfile --ignore-scripts
bun run check      # typecheck, lint, test, check_code.py
bun run gen        # regenerate docs/reference from --help and schema
bun run eval --engine fake
bun run e2e --forge github
bun test test/boundary
python3 scripts/check_code.py --root .
python3 scripts/check_docs.py --root .
```
omp loads `.omp/commands/*.md` from the open folder. Run them with `omp --cwd /Users/hanhnt2/pikawatch-runtime`:
- `/pw-feature <issue>` takes one issue from reading to green local checks.
- `/pw-ship [issue]` reviews, commits, opens the pull request and follows it to merge.
Use `/pw-feature` then `/pw-ship` for small work. Work that needs several pull requests gets `/plan` first, and the plan lives in `docs/plans/active/` of the docs repository.

CI runs `ci` (ubuntu-latest) and `ci-macos` (macos-latest): install, typecheck, lint, test, generated reference check, both Python gates. `review` and `cross-engine` are required when their secrets exist.

## Code Conventions & Common Patterns
- TypeScript on Bun 1.4.5, tabs, line width 140, Biome recommended rules.
- `core` imports only itself and `node:crypto`; `schema` imports nothing; `ext` imports `core`, `schema` and `node:crypto`; `adapters` imports `core`, `schema`, itself, `node:*` and `ajv`; `box` imports itself and `node:*`; `app` imports anything but `test`.
- Only `app/` and `adapters/engine/fake/` read `process.env`. `core` and `ext` contain no `Bun.`, `fetch(` or `process.`.
- Contract fields live in the docs repository `micro.md#contract`. Product decisions live in ADRs there. Coding, test, tooling and environment decisions live in this file, never in an ADR.
- New options have a safe default and carry `description`, `default`, `x-adr` and `x-layer` in `schema/settings.json`. Options without their own ADR cite ADR-31.
- Features are behind `features.<name>` at stage `experimental`, off by default.
- Commits: English subject, no emojis, no `Signed-off-by`, end with `Co-Authored-By:` and `Agent-Session:`. Pull request descriptions carry a `Serves:` line with macro codes.
- Formatting: UTF-8, LF, final newline, trim trailing whitespace; 2 spaces for `*.md`, `*.yml`, `*.yaml`, `*.json`.

## Important Files
- `core/types.ts` — contract types shared by engines, hooks and forges.
- `core/reconcile.ts` — the only place that holds the three core invariants.
- `core/evidence.ts`, `core/marker.ts`, `core/rules.ts`, `core/diff.ts`.
- `schema/settings.json`, `schema/surface.json` — option and API surface with ADR numbers.
- `adapters/types.ts` — `GitSource`, `EngineAdapter`, `TriggerEvent` and friends.
- `box/` — security boundary; changes here must run `test/boundary` on macOS and Linux.
- `app/features.ts` — feature stage and switches.
- `scripts/check_code.py` — import layers, process.env, exports, schema ADRs, core line budget.
- `docs/reference/` — generated; run `bun run gen` after changing `--help` or the schema.

## Runtime/Tooling Preferences
- Bun 1.4.5, Python 3 standard library only, `git`, Docker for Linux sandbox checks.
- Dependencies are pinned exactly in `package.json`; `ajv` is the only runtime dependency. `bun install --ignore-scripts` always.
- Engine versions that passed the replay suite live in `adapters/engine/verified.json`; other versions run in draft mode.
- The fake engine and fake forge are dev-only and are excluded from the published package.

## Testing & QA
- `bun run check` must pass before every commit; it prints `problems: 0` and the core line count.
- `test/property` and `test/replay` hold the core invariants: no duplicate comment, no stale comment, no re-post after a human closes, including a crash followed by a different paraphrase with an empty cache.
- `test/contract` runs one suite per port against every adapter; `test/boundary` runs the malicious engine under the real sandbox.
- `test/autonomy`, `test/stewardship`, `test/team` cover the milestone guarantees.
- `bun run eval --engine fake` runs the 30-case eval set; real engine results live in `test/eval/results/`.
- Product verification tiers: Tier 0 no-token checks on every change, Tier 1 eval set on prompt/rule/model/engine changes, Tier 2 sparse real end-to-end runs.

## Macro check
The product intent is in `docs/strategy/macro.md` of the docs repository (`C`, `P`, `D`, `T`, `N`, `I`). When reviewing a pull request, flag it if:

- `core` grows lines without naming the product ADR it serves (I7).
- An extension has to edit `core`.
- It adds a verb, a write target, a port, an option that loosens a boundary or changes a frozen contract without an ADR in the docs repository.
- A boundary test is loosened or deleted.
- `process.env` leaks outside `app/`.
- A workflow sets `allowed_bots` on an event other than `pull_request`, or drops the fork refusal step.
- It adds an ADR about coding, tests, tooling, environment or repository process. `docs/adr/README.md` says where that goes.
