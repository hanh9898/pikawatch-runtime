---
description: Review, commit, open the pull request, and follow it to merge
argument-hint: "[issue number]"
---

Ship the current branch.

1. `bun run check` must be green. If not, stop and say what fails.
2. Run `reviewer` on origin/main...HEAD. Add `security-reviewer` when `box/`, `adapters/engine/`, `app/autonomy.ts` or `.github/` changed. Fix the findings that are right, name the ones you reject and why, then run the check again.
3. Commit only your own changes. English subject, no Signed-off-by, `Co-Authored-By` and `Agent-Session` trailers.
4. Push and open the pull request ready for review, with a `Serves:` line and, when an issue was given ("$1"), `Closes #$1`. Turn on `gh pr merge --auto --merge`. A pull request that touches gate files waits for the owner.
5. Run `gh pr checks --watch` in the background. On red, read `gh run view --log-failed`, fix the cause, and push. Never weaken a check. The same gate red three times in a row: stop and open an `escalation` issue with `severity:medium` in hanh9898/pikawatch.
6. After the merge, remove your `pw-*` checkouts.
