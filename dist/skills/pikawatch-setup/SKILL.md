---
name: pikawatch-setup
description: Install and configure pikawatch on a repository
---

1. Run `dist/install.sh`.
2. Run `pikawatch init --ci` and review `~/.config/pikawatch/settings.json`.
3. Put a forge token in `~/.config/pikawatch/auth.json` with mode 600.
4. Add the GitHub Action from `dist/ci/github-action/action.yml` or the GitLab template from `dist/ci/gitlab-component/templates/review.yml`.
5. Run `pikawatch doctor` and fix anything it reports.
