---
description: Take one issue from reading to green local checks
argument-hint: "<issue number>"
---

Work on issue://hanh9898/pikawatch-runtime/$1. Do not push.

1. Read the issue, AGENTS.md, and the matching section of https://github.com/hanh9898/pikawatch/blob/main/docs/strategy/micro.md. Assign the issue to yourself.
2. Does it change product direction: a new verb, write target or port, a frozen contract, a boundary-loosening option, a forge, engine or run mode? Without an ADR, stop and open an issue in hanh9898/pikawatch labelled `escalation` and `severity:high`. Coding, test and tooling choices never need an ADR; record them in AGENTS.md.
3. Branch `feat/$1-<slug>` from origin/main.
4. Contract first: types, schema, and tests that fail for the right reason.
5. Two or more parts that touch different files: one `ovnfs new --name pw-<part>` checkout and one `task` subagent per part, then `ovnfs land pw-<part> --rebase`. One part: do it directly. Never delegate `core/`, `box/` or `app/autonomy.ts`.
6. Run `bun run check`. When `box/` or `adapters/engine/` changed, also run `bun test test/boundary`.
7. Report the behavior that changed, the commands you ran, and their results.
