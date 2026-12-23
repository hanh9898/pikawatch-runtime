# Kiến trúc: package, deletion test, contract

*Tách từ `macro.md` Mục 4 ngày 21/12/2026. Đây là mô tả đích đến; repo chưa có code. Khi có code, tài liệu tham chiếu sẽ chuyển vào package sở hữu nó (R16).*

## Các package

Pi chia theo package, không theo tầng khái niệm. Mỗi package có một `package.json`, nên ranh giới do module system cưỡng chế, không chỉ là quy ước trên giấy. Repo Pi có 12 package (layout ở commit `9943277c`, đọc ngày 18/12/2026; phép đếm này chưa ghi trong [`pi-audit-report.md`](https://github.com/hanh9898/pikawatch/blob/main/docs/strategy/pi-audit-report.md), cần đo lại): `agent`, `ai`, `coding-agent`, `tui`, `evals`, `schema`, `env`, `mcp`, `durable`, `telemetry`, `chord`, `codemode`.

Pikawatch làm theo cách đó. Mỗi tính năng nằm trong đúng một package. Diagram và nhóm tính năng theo lớp ở [system-design.md](system-design.md). Core không biết mình được chạy từ đâu. Adapter cắm vào core qua contract. Shell quyết định cách chạy.

| Package | Chứa gì | Contract | Cưỡng chế |
|---|---|---|---|
| `core` | Reconciler theo head, kèm marker; evidence rule; Finding key; kiểu `Finding`, `Job`, `Plan`; port `ForgeReader`, `ForgeWriter`, `Engine`, `StateStore`, `Hooks` | `reconcile(MrEvent, Deps) → Outcome` | Chỉ import trong `core` và standard library thuần. Cấm `node:fs`, `node:http`, `process.env` |
| `schema` | Finding, Job, Plan, Settings dưới dạng JSON Schema | Máy đọc được | Không import gì. Tài liệu tham chiếu sinh từ đây |
| `ext` | Verify, dedupe và stale, cap, identity, gate, steward, nits | `Hooks`: `afterEngine`, `beforePublish` | Chỉ import `core` và `schema`. Không giữ trạng thái, không gọi mạng. Tắt hết vẫn qua property test |
| `adapters/trigger` | Webhook, CLI, CI runner, replay | Sinh `MrEvent` | Chỉ import `core`, `schema`. Không import `ext` hay `app` |
| `adapters/trigger` | `cli`, `ci`, `webhook`, `watch`, `replay`; mỗi file sinh `TriggerEvent` và nhận biến môi trường qua tham số từ `app` | `TriggerEvent` | Không đọc `process.env` |
| `adapters/engine` | Harness bọc coding agent có sẵn (Pi qua RPC hoặc print, Claude Code headless); fake engine (trên `pi-agent-core` với faux provider), malicious engine, broken engine. Mỗi adapter khai báo các config file mà engine tự nạp ([ADR-27](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0027-engine-config-from-default-branch.md)) | `Job → Finding[]`, hoặc `Patch` cho job Steward | Như trên. Không cầm forge token. Engine chạy ngoài process của core ([ADR-26](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0026-wrap-existing-coding-agents.md)) |
| `adapters/forge` | GitLab, GitHub, local-git, local-rules, fake forge; đọc diff/commit/file qua một `GitWorkspace` dùng chung | `ForgeReader`, `ForgeWriter` ([micro.md](https://github.com/hanh9898/pikawatch/blob/main/docs/strategy/micro.md#contract)) | Như trên. Token chỉ được nạp vào process của core qua adapter này |
| `adapters/store` | Cache trạng thái trên file | `StateStore` | Như trên. Không phải source of truth |
| `box` | Sandbox profile cho Linux, macOS, CI; circuit breaker cho process | argv, không dùng kiểu của core | Không import `core`. Chỉ nhận argv |
| `app` | `pikawatch review`, `watch`, `init`, `doctor`; run mode; webhook server; log; chọn provider và đăng nhập | — | Nơi duy nhất đọc config và biến môi trường |
| `prompts` | Prompt files gửi cho engine: nhiệm vụ, mục review, output schema mô tả bằng lời; mỗi mục review là một file | — | Không chứa logic |
| `dist` | Script cài, npm package, image, GitLab CI component, GitHub Action, skill cài đặt (xem [Release](https://github.com/hanh9898/pikawatch/blob/main/docs/strategy/micro.md#release)) | — | Không chứa logic |
| `examples` | `settings.json`, `AGENTS.md`, extension mẫu, engine mẫu | — | Dữ liệu, không có logic |
| `test` | Fixture, replay, property test, eval set | — | Import được mọi thứ. Sản phẩm không được import `test` |
| `docs` | Strategy, ADR, reference, explanation, tutorial, howto | — | Không có code. Reference sinh từ `schema` và `--help` |

Hai package đáng chú ý, vì Pi cũng làm vậy. `test` ngang hàng với sản phẩm, không phải phụ lục. `schema` là source of truth của contract, không phải tài liệu viết tay.

Ranh giới được cưỡng chế bằng ba thứ:
- subpath export trong `package.json`;
- một dependency check chạy trong CI;
- import graph budget cho mỗi entry (R10), cũng kiểm trong CI.

Số budget sẽ đặt khi có code, đo trên `core` và `ext`. Khi cần tách thành package thật thì tách sau, không cần làm trước 0.1.

Extension của người ngoài dùng đúng interface `Hook` như bản có sẵn. Extension được khai báo trong config và trỏ tới một package; không cần fork core. Hook chạy trong process của core, nên extension có quyền ngang core: đọc được diff, cầm được token, gọi thẳng forge được. Không milestone nào có sandbox cho extension, giống Pi (R17). Vì vậy closed verb list là design discipline, không phải security boundary ([ADR-20](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0020-extensions-are-trusted-code.md)). Cách kiểm soát:
- Chỉ operator cài extension, và phải pin version. Không bao giờ nạp extension từ repo đang được review (R7).
- Extension làm được mọi việc mà token cho phép. Operator chọn scope của token (R3'').
- Hướng dẫn cài nói rõ cả hai điều trên.

## Deletion test

Mỗi phần phải trả lời được: xóa nó đi thì hỏng gì. Phần nào không trả lời được thì không thuộc core.

| Phần trong core | Xóa đi thì | Vì sao vẫn ở core |
|---|---|---|
| Reconciler theo head, kèm marker | Duplicate event, late event hay crash sẽ sinh duplicate comment | Không phần nào khác giữ được tính đúng của chuỗi event ([ADR-22](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0022-core-test-and-marker.md)) |
| Forge writer | Không còn chỗ đăng, hoặc mỗi adapter tự gọi API ghi của forge | Gom mọi lệnh ghi về một chỗ có closed verb list ([ADR-18](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0018-closed-verb-list.md)) |
| Rule loader | MR sửa luật sẽ đổi được cách bot review chính MR đó | Luật từ default branch là invariant, không phải tùy chọn |
| Evidence rule | Finding thiếu bằng chứng vẫn đăng được, kể cả Finding từ extension | Phải kiểm sau mọi hook, nên không thể là hook |
| Finding contract | Mỗi engine và mỗi extension tự định nghĩa kiểu riêng | Là narrow waist duy nhất giữa engine, extension và forge |

Với extension thì deletion test đi theo chiều ngược lại. Xóa một extension chỉ được mất đúng tính năng đó, không được mất invariant nào. Ví dụ: xóa hook dedupe và stale thì comment stale không được đóng, nhưng 3 invariant của core vẫn giữ. Extension nào xóa đi mà kéo theo mất một invariant thì đang nằm sai chỗ.

## Kiểm lệch hướng khi có code

Các bất biến I1–I14 ở [macro.md](https://github.com/hanh9898/pikawatch/blob/main/docs/strategy/macro.md#bất-biến-kiểm-được) phần lớn chưa có công cụ kiểm. Dưới đây là mục tiêu, bật lên khi có code:

- **File bề mặt API**, học từ thư mục `api/` của Go: mỗi dòng là một tính năng API và trỏ về issue đề xuất đã chấp nhận nó (README của `golang/go/api`). File của Pikawatch liệt kê verb và đích ghi, port, trường của Finding, và từng option kèm mặc định và nơi đặt được. Mỗi dòng trỏ về một ADR. CI hỏng khi bề mặt đổi mà file không đổi. File này kiểm I2 và I6.
- **Báo cáo số dòng core trên mỗi PR.** Số tăng thì PR phải dẫn ADR. Báo cáo này kiểm I7.
- **Dependency check và import graph budget** như mục [Các package](#các-package): core không import extension hay adapter.
- **Contract test cho từng port và replay test**, kiểm I4, I5, I10 ([micro.md](https://github.com/hanh9898/pikawatch/blob/main/docs/strategy/micro.md#eval)).

## Contract freeze

Trường của từng contract ghi ở [micro.md](https://github.com/hanh9898/pikawatch/blob/main/docs/strategy/micro.md#contract). Bảng này chỉ ghi nơi giữ và thời điểm freeze.

| Contract | Nơi giữ | Freeze | Muốn đổi thì |
|---|---|---|---|
| `Finding` | `schema/finding.json` | trước 1.0 ([ADR-19](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0019-wider-finding-freeze-before-1-0.md)) | ADR mới, bump schema |
| `Job` | `schema/job.json` | 0.1 | ADR mới, bump schema |
| `Patch` | `schema/patch.json` | 0.1 | ADR mới, bump schema |
| `Hooks` | `core` (kiểu) | 0.1 | ADR mới |
| `ForgeReader`, `ForgeWriter` | `core` (port) | 0.1 | ADR mới |

Ba luật:
- `schema` là source of truth. Kiểu và tài liệu tham chiếu sinh từ đó, không viết tay hai lần.
- Đổi contract đã freeze thì phải có ADR mới.
- `exports` liệt kê tay từng entry, không dùng wildcard.

## Ghi chú của repo code

- `schema/` có `finding.json` (đã freeze ở v1), `job.json`, `patch.json` cho Patch của Steward, `plan.json`, `settings.json`, `surface.json` và `schema/engine/*.json`.
- `app/` có thêm `watch`, `webhook`, `replay`, `doctor`, `init`, `config`, `triage`, `autonomy`, `attest`, `secrets` và `extensions`.
- Tài liệu sinh tự động nằm ở [cli.md](cli.md), [config.md](config.md), [api-surface.md](api-surface.md).
