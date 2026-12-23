# Quickstart

Run pikawatch on a local diff with the fake engine, then point it at a real forge.

```bash
bun install --frozen-lockfile --ignore-scripts
bun app/cli.ts review --diff test/fixtures/pr13306/diff_01_3a132b05a82851da90b9f88723675d40e99279ed.patch --engine fake --format json
bun app/cli.ts review --worktree --engine fake --format text
bun app/cli.ts init --dry-run
bun app/cli.ts config
bun app/cli.ts doctor
```

With a forge token in `~/.config/pikawatch/auth.json`:

```bash
bun app/cli.ts review https://github.com/owner/repo/pull/1
bun app/cli.ts review owner/repo#1
bun app/cli.ts review group/project!1
```
