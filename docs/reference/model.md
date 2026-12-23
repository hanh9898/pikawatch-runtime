# Object model và cây thư mục

*Tách từ `macro.md`. Đây là mô tả đích đến, không phải trạng thái hiện tại.*

> **Cây đích.** Repo hiện chỉ có tài liệu. Mọi thư mục code dưới đây là thiết kế cho 0.1.

## D.1. Object lúc chạy

| Nhóm | Object | Trường hoặc method | Package |
|---|---|---|---|
| Dữ liệu | `MrEvent` | `repo, mr, head, base` | `core` |
| Dữ liệu | `Job` | trường ở [micro.md](https://github.com/hanh9898/pikawatch/blob/main/docs/strategy/micro.md#contract); không có token | `core` |
| Dữ liệu | `Finding` | trường ở [micro.md](https://github.com/hanh9898/pikawatch/blob/main/docs/strategy/micro.md#contract); freeze trước 1.0 ([ADR-19](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0019-wider-finding-freeze-before-1-0.md)) | `core` |
| Dữ liệu | `FindingKey` | 16 ký tự đầu sha256(path, range, body) | `core` |
| Dữ liệu | `Published` | `key, commentId, head, finding, open` | `core` |
| Dữ liệu | `MrState` | `lastHead, published[]`; là cache, forge là source of truth | `core` |
| Dữ liệu | `Plan` | `post[], resolve[], status?` | `core` |
| Dữ liệu | `Outcome` | `posted, resolved` hoặc `skipped` | `core` |
| Dữ liệu | `Deps` | `reader, writer, store, engine, hooks, resources, rulesPath, marker`; shell dựng | `core` nhận, `app` dựng |
| Dữ liệu | `Settings`, `Identity` | luật, threshold, bật/tắt extension; `account, publish, prefix, footer, trailers, marker` | `schema` |
| Dữ liệu | `RunMode`, `TrustLevel` | `local, watch, ci, webhook`; `operator, external` ([ADR-15](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0015-two-trust-levels.md)) | `app` |
| Dữ liệu | `BoxProfile`, `EngineSpec` | quyền theo loại job; `cmd, wrap, timeoutMs` | `box` |
| Hàm core | `reconcile` | `(MrEvent, Deps) → Outcome` | `core` |
| Hàm core | `hasEvidence`, `keyOf` | evidence rule; identity của Finding | `core` |
| Hàm adapter | `runEngine` | chạy engine trong process riêng, env rỗng, có timeout | `adapters/engine` |
| Contract | `Trigger` | source → luồng `MrEvent` | `adapters/trigger` |
| Contract | `Engine` | `Job → Finding[]`, hoặc `Patch` cho job Steward; process riêng; chi tiết ở [micro.md](https://github.com/hanh9898/pikawatch/blob/main/docs/strategy/micro.md#contract) | `adapters/engine` |
| Contract | `ForgeReader` | method và capability khai báo ở [micro.md](https://github.com/hanh9898/pikawatch/blob/main/docs/strategy/micro.md#contract) | `adapters/forge` |
| Contract | `ForgeWriter` | closed verb list ([ADR-18](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0018-closed-verb-list.md)), ở [micro.md](https://github.com/hanh9898/pikawatch/blob/main/docs/strategy/micro.md#contract) | `adapters/forge`; token chỉ nằm trong process của core |
| Contract | `Hooks`, `HookCtx` | hook point và context ở [micro.md](https://github.com/hanh9898/pikawatch/blob/main/docs/strategy/micro.md#contract) | `core` định nghĩa, `ext` cài đặt |
| Extension | `verify, dedupe, cap, identity, nits` | bật mặc định | `ext` |
| Extension | `gate, steward` | tắt mặc định | `ext` |

## D.2. Loại file trong repo

| Loại | Object | Freeze ở 0.1? |
|---|---|---|
| Code core | `core/` | Chỉ kiểu public |
| Code biên | `adapters/`, `ext/` | Giữ interface, implementation đổi được |
| Code shell | `app/` | Không |
| Contract máy đọc | `schema/` (Finding, Job, Settings) | **Có**, trừ Finding: freeze trước 1.0 ([ADR-19](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0019-wider-finding-freeze-before-1-0.md)) |
| Tài liệu contract | `docs/reference/contract/` | **Có** |
| Tài liệu reference | `docs/reference/` (lệnh, config, biến môi trường, key `ext`, marker, log, sandbox profile) | Không; phần lệnh và config sinh từ code và schema |
| Tài liệu explanation | `docs/explanation/` (cách chạy, security model, dữ liệu đi đâu, giới hạn) | Không |
| Tài liệu tutorial | `docs/tutorial/` (3 nấc) | Không |
| Tài liệu how-to | `docs/howto/` (forge, engine, viết luật, viết extension, viết adapter, thử luật, nâng cấp, xử lý sự cố) | Không |
| Tài liệu quyết định | `docs/strategy/` (macro, micro, glossary), `docs/adr/` | ADR chỉ thêm |
| Tài liệu dự án | `README`, `CONTRIBUTING.md`, `SECURITY.md`, `CHANGELOG.md` | CHANGELOG chỉ thêm |
| File cho agent | `llms.txt`, `AGENTS.md`, `CLAUDE.md`, `.agents/skills/`, `dist/skills/pikawatch-setup/` (xem D.4) | Không |
| Config mẫu | `examples/settings.json`, `examples/AGENTS.md`, `box/` | Không |
| Mẫu đóng gói | `dist/` | Không |
| Example | `examples/ext/`, `examples/engine/` | Không |
| Verification | `test/` | Dữ liệu đã ghi chỉ thêm |

`schema/` là source of truth của contract: `core/` kiểm theo schema, `docs/reference/contract/` dẫn tới schema. Mỗi chỗ code lệch khỏi Pi đều trỏ tới một ADR.

Tài liệu chia theo 4 loại của Diátaxis (tutorial, how-to, reference, explanation), khoảng 30 file. Riêng `packages/coding-agent/docs` của Pi đã có 45 file (đếm ở commit `9943277c`), phần lớn cho TUI, theme, phím tắt và provider. Sản phẩm này không có các phần đó nên ít file hơn. Ba luật giữ tài liệu không lệch khỏi code:
- `reference/cli.md` sinh từ `pikawatch --help`; `reference/config.md` sinh từ `schema/settings.json`. Không viết tay.
- Mỗi đoạn lệnh trong `tutorial/` chạy được ở Tier 0 với fake engine và fake forge.
- Kiểm link nội bộ trong CI của repo.

| File | Tương đương ở Pi | Vì sao cần |
|---|---|---|
| `explanation/how-it-works.md` | `how-pi-works.md` | Các package và vòng reconcile |
| `explanation/security-model.md` | `security.md` | Sandbox, draft mode, giới hạn của những gì được bảo đảm |
| `explanation/data-flow.md` | không có | Diff đi tới đâu, cái gì lưu ở đâu. Người tự host hỏi điều này đầu tiên |
| `explanation/limitations.md` | rải trong `security.md` | Không hứa chặn injection; các trade-off |
| `tutorial/quickstart.md`, `first-ci.md`, `webhook.md` | `quickstart.md` | 3 nấc |
| `howto/forge-gitlab.md`, `forge-github.md` | không có | Token quyền tối thiểu, webhook, fork |
| `howto/engines.md` | `providers.md`, `models.md` | Chọn engine, model nội bộ, pin version |
| `howto/writing-rules.md` | `skills.md`, `prompt-templates.md` | Giá trị nằm ở luật; viết luật có bằng chứng |
| `howto/testing-rules.md` | không có | `--rules`, replay, eval |
| `howto/writing-extensions.md` | `extensions.md` | Hook, ví dụ |
| `howto/writing-adapters.md` | `custom-provider.md`, `sdk.md` | Port Trigger, Engine, Forge |
| `howto/upgrading.md` | `CHANGELOG.md` | Breaking change, nâng engine |
| `howto/troubleshooting.md` | không có | `pikawatch doctor`, lỗi thường gặp |
| `reference/cli.md`, `config.md`, `env-vars.md` | `cli.md`, `settings.md`, `environment-variables.md` | Sinh tự động |
| `reference/contract/*` | `session-format.md`, `rpc.md` | Contract đã freeze |
| `reference/ext-keys.md`, `marker.md`, `log-format.md`, `box-profiles.md` | `json.md`, `containerization.md` | Quy ước và định dạng |

## D.3. Cây thư mục

```
pikawatch/
├─ core/            reconcile, evidence, key, types, cổng (port)
├─ schema/          finding.json, job.json, settings.json
├─ adapters/
│  ├─ trigger/      webhook, cli, ci, replay
│  ├─ engine/       native-pi, harness-claude-code, fake, run-engine
│  ├─ forge/        gitlab, github, local-git, local-rules, fake
│  └─ store/        file-cache
├─ ext/             verify, dedupe, cap, identity, nits, gate, steward
├─ app/             cli (review, init, doctor), webhook-server, run-mode, log
├─ box/             linux-container, macos-sandbox, ci
├─ dist/            image/, ci/gitlab-component/, ci/github-action/, skills/pikawatch-setup/
├─ examples/        settings.json, AGENTS.md, ext/, engine/
├─ test/            fixtures/, replay/, property/, eval/
├─ README.md, LICENSE, CONTRIBUTING.md, SECURITY.md, CHANGELOG.md
├─ llms.txt, AGENTS.md, CLAUDE.md
├─ package.json, lockfile, tsconfig.json, biome.json, .editorconfig, .gitignore, .gitattributes
├─ .github/
│  ├─ workflows/    ci.yml, release.yml, review.yml (dogfood), pr-gate.yml
│  ├─ ISSUE_TEMPLATE/  bug.yml, feature.yml, config.yml
│  ├─ PULL_REQUEST_TEMPLATE.md, CODEOWNERS, dependabot.yml
├─ .gitlab-ci.yml   chỉ cho bản mirror trên GitLab demo (dogfood forge thứ hai)
├─ .agents/skills/  add-forge-adapter, add-engine, release
├─ .pikawatch/             settings.json để bot tự review repo này
└─ docs/
   ├─ index.md
   ├─ strategy/     macro, micro, glossary, pi-audit-report
   ├─ adr/          README, 0001…0010
   ├─ explanation/  how-it-works, security-model, data-flow, limitations
   ├─ tutorial/     quickstart, first-ci, webhook
   ├─ howto/        forge-gitlab, forge-github, engines, writing-rules, testing-rules,
   │                writing-extensions, writing-adapters, upgrading, troubleshooting
   └─ reference/    cli*, config*, env-vars, ext-keys, marker, log-format, box-profiles,
                    contract/ (finding, job, hooks, forge-verbs)        * sinh tự động
```

## D.4. File cho agent

Có hai nhóm agent đọc tài liệu: agent **sửa repo này** (người đóng góp dùng coding agent) và agent **cài bot vào repo khác** (người dùng nhờ agent cài hộ). Mỗi nhóm có một entry point riêng. Không chép nội dung giữa các file.

| File | Agent nào đọc | Nội dung | Tương đương ở Pi (`9943277c`) |
|---|---|---|---|
| `llms.txt` | Mọi agent, kể cả agent không clone repo | Mô tả 2 dòng, rồi danh sách link: quickstart, config, contract, viết luật, security model, skill cài đặt. Theo chuẩn llmstxt.org | Không có |
| `AGENTS.md` | Agent sửa repo này | Hiện tại: quy ước tài liệu, kiểm link, ADR chỉ thêm, CHANGELOG. Khi có code ở 0.1 thì thêm lệnh build, test và luật package (sửa `core` phải có số đo và ADR; extension không sửa core). **Cũng là luật review khi bot tự review repo này** | `AGENTS.md` ở gốc |
| `CLAUDE.md` | Claude Code | Một dòng `@AGENTS.md` để nạp lại, không chép | Không có |
| `.agents/skills/*/SKILL.md` | Agent sửa repo này | Quy trình lặp lại: thêm forge adapter, thêm engine, release | `.pi/skills/` (`add-llm-provider.md`…) |
| `dist/skills/pikawatch-setup/` | Agent cài bot vào repo khác | `SKILL.md` ngắn + `scripts/` + `references/`. Các bước: `pikawatch init --dry-run` → giữ CI và config sẵn có → `pikawatch init` → `pikawatch doctor` → `pikawatch review` một MR ở draft mode. Release cùng package, theo chuẩn Agent Skills | Không có |
| `.pikawatch/settings.json` | Chính bot | Bot review MR của repo này bằng `AGENTS.md` ở default branch | `.pi/` (Pi dùng chính Pi khi phát triển) |
| `examples/AGENTS.md` | Người dùng | Luật review mẫu cho repo đích | Không có |

Trùng tên là có chủ ý. Ở repo đích, bot đọc luật review từ `AGENTS.md` (đổi được bằng `rulesPath`). Tức là bot dùng lại file người dùng đã viết cho coding agent. Nhờ vậy luật code và luật review nằm cùng một chỗ. Muốn tách thì trỏ `rulesPath` sang file khác.

## D.5. Chuẩn repo open source và dogfood

Đối chiếu với bộ file cộng đồng của GitHub và với repo Pi (`9943277c`). Cột thứ hai là đích của 0.1. Repo hiện chưa có CI và chưa có code. Repo chỉ có hai workflow Claude Code Action (`claude-review.yml`, `claude.yml`), dùng tạm để review cho tới khi pikawatch tự review được.

| Hạng mục | Đích của pikawatch | Pi | Ghi chú |
|---|---|---|---|
| `README`, `LICENSE`, `CONTRIBUTING`, `SECURITY` | Có | Có (MIT) | License mặc định MIT như Pi; Apache-2.0 nếu muốn có điều khoản về bằng sáng chế. **hanh chốt.** |
| `CODE_OF_CONDUCT`, `SUPPORT` | Thêm khi có người đóng góp bên ngoài | Không có | Một người làm thì chưa cần |
| Mẫu issue và PR, `CODEOWNERS` | Có | Có mẫu issue | |
| CI của chính repo | `ci.yml`: typecheck, lint, Tier 0, kiểm link docs, sinh lại `reference/` và báo lệch | `ci.yml` | Khác `dist/ci/`: `dist/ci/` là mẫu cho người dùng |
| Lọc người đóng góp | `pr-gate.yml` chỉ đọc API, không checkout code của PR | `pr-gate.yml`, `APPROVED_CONTRIBUTORS` | |
| Release | Tag semver, CHANGELOG, npm package có provenance, image được ký và có SBOM | Có release workflow | Sản phẩm an toàn tự host nên supply chain phải kiểm được |
| Cập nhật dependency | `dependabot.yml`; engine pin version, nâng version qua replay | `npm-audit.yml` | |
| Một package hay nhiều package | **Một package** với subpath export (`pikawatch/core`, `pikawatch/ext`, `pikawatch/adapters`) | Monorepo `packages/*` | Pi có 12 thư mục trong `packages/` vì có nhiều sản phẩm. Tách khi có người cần cài riêng core |

**Dogfood**: repo tự review PR của chính nó bằng `.github/workflows/review.yml` và `.pikawatch/settings.json`.
- **Chạy bản đã release, không chạy code của PR.** Workflow gọi action hoặc image theo tag đã release, không gọi `./dist/...` từ nhánh PR. Nếu không, một PR sửa chính bot sẽ tự đổi được người review mình. Code của PR được kiểm bằng Tier 0 trong `ci.yml`.
- **Luật từ default branch**: `AGENTS.md` của repo, đúng ADR-3.
- **PR từ fork**: CI của GitHub chỉ cấp token read-only và không có secret ([micro](https://github.com/hanh9898/pikawatch/blob/main/docs/strategy/micro.md)). Tức là cũng không có API key của model, nên bot không chạy trong CI cho fork. Maintainer chạy nấc 0 (`pikawatch review <link PR>`, ra bản nháp) hoặc nấc 2 (webhook trên máy chủ riêng). Không dùng event chạy với quyền của repo gốc trên code của fork.
- **Forge thứ hai**: mirror sang GitLab demo; `.gitlab-ci.yml` chạy cùng image để dogfood GitLab adapter.
- **Số đo dogfood**: tỉ lệ comment được sửa theo, tỉ lệ comment bị đóng mà không sửa, số duplicate comment. Đây là nguồn trace thật đầu tiên cho Tier 1.
