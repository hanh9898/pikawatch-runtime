# Thiết kế hệ thống: nhóm tính năng và đối chiếu với hệ sinh thái Pi

*Mô tả đích đến; repo chưa có code. Tài liệu này không chứa quyết định mới. Mỗi quyết định đã có ADR riêng, được dẫn ở từng chỗ.*

Tài liệu này trả lời ba câu hỏi:
1. Hệ sinh thái Pi hiện vận hành thế nào.
2. Pikawatch dựng theo cùng hình dạng đó ra sao, và lệch ở đâu, vì sao.
3. 58 tính năng đã chọn ([macro.md](https://github.com/hanh9898/pikawatch/blob/main/docs/strategy/macro.md)) gom thành nhóm nào, mỗi nhóm nằm ở lớp nào.

Nguồn về Pi: README của repo `earendil-works/pi` và các trang `packages/coding-agent/docs/` (`how-pi-works.md`, `packages.md`, `extensions.md`, `configuration.md`, `sessions.md`, `cli.md`, `skills.md`), nhánh `main`, đọc 21/12/2026. Chi tiết package và contract của Pikawatch ở [architecture.md](architecture.md) và [micro.md](https://github.com/hanh9898/pikawatch/blob/main/docs/strategy/micro.md).

## 1. Hệ sinh thái Pi hiện tại

Pi tự gọi mình là "minimal, extensible agent harness". README nêu cách mở rộng: thêm extension, skill, prompt template, theme, rồi đóng gói thành Pi package, chia sẻ qua npm hoặc git. Pi cố ý không có sub-agent và plan mode. Người dùng nhờ Pi tự viết, hoặc cài một package làm việc đó.

```mermaid
flowchart LR
  subgraph LIB["Thư viện (README liệt kê 7 package)"]
    AI["pi-ai<br/>LLM API nhiều provider"]
    CORE["pi-agent-core<br/>agent loop, tool calling, state"]
    CA["pi-coding-agent<br/>CLI"]
    TUI["pi-tui<br/>terminal UI"]
    TEL["pi-telemetry"]
    DUR["pi-durable"]
    CHORD["chord"]
    AI --> CORE --> CA
    TUI --> CA
  end

  subgraph RES["Resource"]
    EXT["Extension<br/>TypeScript, chạy trong process Pi"]
    SK["Skill<br/>SKILL.md, nạp khi cần"]
    PT["Prompt template"]
    TH["Theme"]
    CTX["Context file<br/>AGENTS.md, CLAUDE.md"]
  end

  PKG["Pi package<br/>npm, git, local; pin version"]
  PKG -->|pi install| RES
  RES --> CA

  subgraph SET["Settings"]
    G["~/.pi/agent/settings.json<br/>cấp người dùng"]
    P[".pi/settings.json<br/>cấp project, sau project trust"]
  end
  SET --> CA

  subgraph IF["Giao diện, cùng agent và session"]
    I1["Interactive"]
    I2["Print"]
    I3["JSON event stream"]
    I4["RPC qua stdin, stdout"]
    I5["TypeScript SDK"]
  end
  CA --> IF

  SES["Session JSONL dạng cây<br/>fork, clone, export HTML"]
  CA --> SES

  subgraph APPS["Tích hợp bên ngoài"]
    OC["OpenClaw"]
    CHAT["pi-chat<br/>Slack"]
    PW["Pikawatch<br/>dùng Pi làm engine"]
  end
  IF -.-> OC
  I4 --> PW
  I2 --> PW
  CA -.-> CHAT
```

Những điều Pi làm, theo docs:
- **Agent loop**: mỗi turn gửi một request tới model, chạy các tool call, ghi kết quả. Còn việc thì chạy turn tiếp (`how-pi-works.md`).
- **Một cơ chế, nhiều giao diện**: "All interfaces use the same agent and session mechanisms."
- **Extension móc vào event**: `input`, `before_agent_start`, `turn_start`, `tool_call` (chặn được), `tool_result`, `agent_end`, `agent_settled`… Extension đăng ký tool, lệnh, shortcut, provider và renderer (`extensions.md`).
- **Session là file**: JSONL dạng cây. Mỗi entry trỏ về entry cha. Compaction thêm entry tóm tắt, entry gốc vẫn còn. `pi --export` xuất ra HTML.
- **Settings hai cấp**: cấp người dùng ở `~/.pi/agent`, cấp project ở `.pi`. Cấp project chỉ được nạp sau project trust.
- **Không có permission system**: tool và extension chạy với quyền của process Pi. Muốn ranh giới chặt hơn thì chạy Pi trong container hoặc sandbox (Gondolin, Docker, OpenShell).

## 2. Pikawatch dựng theo cùng hình dạng

Pikawatch là một tích hợp trong hệ sinh thái Pi: nó gọi Pi qua RPC hoặc print. Bên trong, nó lặp lại hình dạng của Pi: một core nhỏ, adapter cho nhà cung cấp, resource dạng file, extension móc vào event, package pin version, nhiều cách chạy trên cùng một core.

```mermaid
flowchart LR
  subgraph CORELAYER["core (như pi-agent-core): nhỏ, đọc hết được"]
    REC["Reconciler theo head<br/>kèm marker"]
    RL["Rule loader<br/>chỉ đọc default branch"]
    EV["Evidence rule"]
    FW["Forge writer<br/>5 verb: comment, resolve,<br/>status, description, label"]
    FC["Finding contract"]
  end

  subgraph ADP["adapters (như pi-ai): một interface, nhiều nhà cung cấp"]
    TR["Trigger<br/>CLI, watch, CI, webhook, replay"]
    EN["Engine<br/>Pi qua RPC hoặc print,<br/>Claude Code headless"]
    FG["Forge<br/>GitLab, GitHub, Local Git"]
    ST["Store<br/>cache trên file"]
  end

  subgraph EXTL["ext (như extension của Pi): móc vào hook"]
    H1["afterEngine"]
    H2["beforePublish"]
  end

  subgraph RESL["Resource dạng file"]
    AG["AGENTS.md theo thư mục"]
    PR["Prompt file của mục review"]
    PI["Hướng dẫn theo lệnh, theo glob"]
    RP["Shared rule pack"]
  end

  PKGP["Package extension và rule pack<br/>operator cài, pin version"]
  PKGP --> EXTL
  PKGP --> RESL

  subgraph APPL["app (như pi-coding-agent): nơi duy nhất đọc config"]
    RM["Run mode<br/>local, watch, ci, webhook"]
    CMD["Lệnh: review, watch, doctor,<br/>rules mine, init"]
    LOG["Log JSONL append-only<br/>tham chiếu session engine"]
    CFG["Config nhiều lớp<br/>auth.json, settings.json"]
  end

  BOX["box: sandbox<br/>engine, lệnh verify, test tái hiện,<br/>mutation, merge thử"]

  TR --> REC
  RESL --> RL --> REC
  REC --> EN
  EN --> BOX
  REC --> H1 --> H2 --> EV --> FW --> FG
  REC --> ST
  APPL --> REC
  REC --> LOG
  FC -.-> EN
  FC -.-> EXTL
  FC -.-> FW
```

### Bảng đối chiếu

"Giống" nghĩa là làm như Pi. "Lệch" nghĩa là cố ý làm khác, và có ADR giải thích.

| Pi | Pikawatch | Giống hay lệch |
|---|---|---|
| `pi-agent-core`: agent loop nhỏ | `core`: reconciler, rule loader, evidence rule, forge writer, Finding contract | Giống. Deletion test cho từng phần ở [architecture.md](architecture.md#deletion-test) |
| `pi-ai`: một API cho nhiều provider | Port `Engine`, `Forge`, `Trigger` với nhiều adapter | Giống |
| Coding agent tự viết agent loop | Không tự viết agent. Bọc coding agent có sẵn, chạy ngoài process ([ADR-26](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0026-wrap-existing-coding-agents.md)) | Lệch: Pikawatch không phải harness |
| Năm giao diện trên cùng agent và session | Bốn run mode cộng replay trên cùng core | Giống |
| Extension đăng ký tool mới | Extension không thêm được verb. Closed verb list ([ADR-18](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0018-closed-verb-list.md)) | Lệch: mỗi verb là một quyền ghi lên forge |
| Event `tool_call` chặn được tool | Hook `beforePublish` sửa hoặc bỏ được plan; evidence rule chạy lại sau hook | Giống về hình dạng. Lệch ở chỗ evidence rule nằm ngoài hook |
| Extension chạy trong process, quyền ngang Pi | Extension chạy trong process core, quyền ngang core ([ADR-20](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0020-extensions-are-trusted-code.md)) | Giống |
| Skill, prompt template | Prompt file của mục review, `commands.<lệnh>.instructions`, `review.pathInstructions`. Skill của đội chạy trong engine | Giống |
| Context file `AGENTS.md`, tìm từ thư mục làm việc | Rule loader gộp `AGENTS.md` theo thư mục, nhưng chỉ từ default branch ([ADR-27](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0027-engine-config-from-default-branch.md)) | Lệch: MR không được sửa luật review chính nó |
| Pi package, `pi install`, pin version | Extension và rule pack là package do operator cài và pin ([ADR-20](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0020-extensions-are-trusted-code.md)) | Giống |
| Settings cấp người dùng và cấp project, project trust | Config operator → tổ chức → project → thư mục. Hai trust level ([ADR-15](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0015-two-trust-levels.md)). Option nới ranh giới chỉ đặt ở config operator ([ADR-31](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0031-many-options-safe-defaults.md)) | Giống về lớp. Lệch ở chỗ repo không bao giờ nới được ranh giới |
| Config tối thiểu | Nhiều option, mặc định an toàn ([ADR-31](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0031-many-options-safe-defaults.md)) | Lệch có chủ ý (Tenet 4) |
| Session JSONL dạng cây, fork, export HTML | Log JSONL append-only, tham chiếu session, mở lại bằng `--fork`, transcript HTML ([ADR-30](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0030-engine-session-in-log.md), [ADR-41](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0041-creative-features-51-60.md)) | Giống |
| `pi-telemetry` | `otel.exporter` dựng từ log ([ADR-35](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0035-next-ten-pr-agent-features.md)) | Giống |
| Không có permission system; muốn chặt thì tự container hóa | Engine luôn chạy trong sandbox, không giữ token forge. Mặc định không có verb merge, approve, push. Chế độ autonomy bật được ba verb này sau các cổng máy [ADR-43](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0043-autonomy-mode.md) | Lệch: ranh giới là một phần của sản phẩm (T1). Autonomy kéo Pikawatch lại gần Pi về quyền, nhưng giữ sandbox và fail closed |
| Không có sub-agent, plan mode; nhờ Pi tự viết hoặc cài package | Phản biện, triage, mutation… là extension hoặc adapter, mặc định tắt. Core không có framework multi-agent | Giống |
| Không có memory ẩn; mọi thứ là file | Học từ phản hồi bằng Patch sửa `AGENTS.md` mà người merge ([ADR-39](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0039-features-41-50.md)) | Giống |

## 3. Một run đi qua các lớp

Luồng này tương ứng với agent loop của Pi. Khác biệt: Pikawatch không chạy tool call. Nó chỉ nhận Finding từ engine, lọc qua hook và evidence rule, rồi ghi bằng 5 verb.

```mermaid
sequenceDiagram
  autonumber
  participant T as Trigger
  participant C as Core reconciler
  participant F as Forge reader
  participant R as Rule loader
  participant S as Shell và box
  participant E as Engine trong sandbox
  participant X as Extension
  participant W as Forge writer
  participant L as Log JSONL

  T->>C: MrEvent
  C->>F: headOf, diff, ownComments
  C->>C: Bỏ head cũ, đọc lại marker
  C->>R: Luật từ default branch
  C->>S: Job, không kèm token
  S->>S: Lệnh verify, test tái hiện, mutation
  S->>E: Job và output do shell ghi
  E-->>S: Finding hoặc Patch, tham chiếu session
  S-->>C: Kết quả
  C->>X: afterEngine
  X-->>C: Finding đã lọc
  C->>X: beforePublish
  X-->>C: Plan
  C->>C: Evidence rule chạy lại
  C->>W: comment, resolve, status, description, label
  C->>L: Đầu vào, đầu ra, quyết định, chi phí
```

## 4. Ranh giới tin cậy

Pi chạy với quyền của process và để người dùng tự container hóa. Pikawatch đặt sẵn ranh giới: ai cầm token, ai chạy code của MR, ai có mạng.

```mermaid
flowchart TB
  subgraph OP["Máy hoặc runner của operator"]
    subgraph CP["Process core: cầm forge token"]
      CORE2["Core"]
      EXT2["Extension<br/>quyền ngang core"]
    end
    subgraph SH["Shell (app)"]
      CFG2["Config, auth.json,<br/>secret provider"]
      LOG2["Log, transcript"]
    end
    subgraph SB["Sandbox (box): không token forge,<br/>không secret, không mạng mặc định"]
      ENG["Engine"]
      RUN["Lệnh verify, test tái hiện,<br/>mutation, merge thử"]
    end
  end

  FORGE["GitLab, GitHub"]
  CI["Log và artifact CI"]
  BL["Backlog.com"]
  NT["Kênh thông báo, OTel"]

  CORE2 <-->|"5 verb ghi, đọc"| FORGE
  SH -->|"đọc"| CI
  SH -->|"API key hoặc OAuth2"| BL
  SH --> NT
  SH -->|"Job không kèm token"| SB
  SB -->|"Finding, Patch"| SH
  SH --> CP
```

Ba luật đọc từ hình:
- Engine không bao giờ cầm token forge hay credential Backlog.com.
- Code của MR chỉ chạy trong sandbox, và chỉ khi `authorCanPush` ([ADR-28](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0028-steward-author-filter.md), [ADR-29](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0029-verify-by-running-commands.md)).
- Extension có quyền ngang core. Vì vậy chỉ operator cài extension.

## 5. Config và luật xếp lớp

Pi có settings cấp người dùng và cấp project. Pikawatch thêm hai lớp, tổ chức và thư mục, và đọc luật chỉ từ default branch.

```mermaid
flowchart TB
  subgraph PIL["Pi"]
    PG["~/.pi/agent/settings.json"] --> PP[".pi/settings.json<br/>sau project trust"]
    PC["AGENTS.md theo thư mục"]
  end

  subgraph PWC["Pikawatch: config, gộp theo thứ tự"]
    C1["Config global của operator<br/>chỗ duy nhất nới ranh giới"] --> C2["Repo settings tổ chức (0.3)"] --> C3["Config project"] --> C4[".pikawatch/settings.json<br/>theo thư mục (0.3)"]
  end

  subgraph PWR["Pikawatch: luật, chỉ từ default branch"]
    R1["Shared rule pack"] --> R2["AGENTS.md của repo tổ chức (0.3)"] --> R3["AGENTS.md ở gốc"] --> R4["AGENTS.md trong thư mục"]
  end

  PG -.->|"tương ứng"| C1
  PP -.->|"tương ứng"| C3
  PC -.->|"tương ứng"| R3
```

Khi luật mâu thuẫn, file gần hơn thắng. Lệnh `config` in mỗi key kèm nguồn của nó ([ADR-37](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0037-pr-agent-features-21-30.md)).

## 6. Vòng học: không có memory ẩn

Pi không có memory ẩn. Muốn đổi hành vi thì sửa file. Pikawatch học theo cùng cách: mọi thay đổi luật là một Patch merge vào default branch. Người merge, hoặc khi bật `autonomy.rules: gated`, cổng máy merge: preview luật không xấu đi và engine thứ hai đồng ý [ADR-43](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0043-autonomy-mode.md).

```mermaid
flowchart LR
  MR["MR"] --> FD["Finding"]
  FD --> FB["Phản hồi: reaction,<br/>reply sai, resolve không sửa"]
  FB --> LG["Log JSONL"]
  LG --> DR["doctor: false positive thật,<br/>calibration"]
  LG --> RC["Lỗi cũ quay lại"]
  DR --> RP["Patch sửa AGENTS.md<br/>steward rules, rules mine"]
  RP --> PV["Preview luật:<br/>replay MR cũ"]
  PV --> HM{"Người merge, hoặc<br/>cổng autonomy.rules: gated?"}
  HM -->|có| DB["Default branch"]
  HM -->|không| X["Luật không đổi"]
  DB --> RL2["Rule loader"] --> MR
  RC --> FD
```

## 7. Gom nhóm 58 tính năng

58 tính năng đã chọn gom thành 11 nhóm. Mỗi tính năng nằm trong đúng một nhóm. Số ở cột "Tính năng" là số trong bảng của [macro.md](https://github.com/hanh9898/pikawatch/blob/main/docs/strategy/macro.md). "Riêng" là tính năng PR-Agent không có, ghi trong Unique Attributes của macro.

```mermaid
flowchart LR
  subgraph L1["core"]
    G1["G1. Core và invariant"]
  end
  subgraph L2["adapters"]
    G2["G2. Kích hoạt và run mode"]
    G3["G3. Engine và session"]
    G4["G4. Context vào job"]
  end
  subgraph L3["resource"]
    G5["G5. Luật và hướng dẫn"]
  end
  subgraph L4["ext"]
    G6["G6. Review và đầu ra trên MR"]
    G8["G8. Steward"]
    G10["G10. Ngoài vòng đời MR"]
  end
  subgraph L5["box và shell"]
    G7["G7. Bằng chứng bằng chạy code"]
    G11["G11. Vận hành và chuỗi cung ứng"]
  end
  subgraph L6["log và doctor"]
    G9["G9. Học và đo"]
  end

  G2 --> G1
  G4 --> G1
  G5 --> G1
  G1 --> G3
  G3 --> G7
  G1 --> G6
  G1 --> G8
  G6 --> G9
  G9 --> G5
  G10 --> G1
  G11 --> G3
```

| Nhóm | Lớp | Tính năng | Tương ứng trong Pi | Tinh thần Pi được giữ thế nào |
|---|---|---|---|---|
| **G1. Core và invariant** | `core` | 6 không spam qua các lần push; 7 luật và context từ default branch. Không đánh số: evidence rule, Finding contract, closed verb list | `pi-agent-core` | Core chỉ có 5 phần, mỗi phần qua deletion test. Mọi tính năng khác nằm ngoài core |
| **G2. Kích hoạt và run mode** | `adapters/trigger`, `app` | 5 lệnh qua comment; 24 review trước khi push; 25 chọn sự kiện kích hoạt; 26 báo tiến độ và lỗi; 29 lệnh `config`, `help`; 36 bảo vệ webhook; 44 xuất kết quả máy đọc | Năm giao diện của Pi; lệnh `/name` của extension | Nhiều cách chạy trên cùng core. Thêm cách chạy là thêm adapter, không sửa core |
| **G3. Engine và session** | `adapters/engine` | 8 MR lớn; 32 ask nhớ hội thoại; 38 chỉnh engine; 53 phản biện trước khi đăng; 59 transcript HTML. Riêng: mọi coding agent làm engine; mở lại session | `pi-ai`; RPC, print; session fork và export | Engine là commodity. Phản biện là adapter bọc engine, không phải framework multi-agent |
| **G4. Context vào job** | `adapters/forge`, nguồn ticket | 9 ticket context; 11 bộ lọc bỏ qua; 12 incremental review; 23 log và artifact CI; 30 submodule và repo anh em; 34 review từng commit; 35 commit message; 50 ticket từ Backlog.com. Riêng: agent đọc ngoài diff | File, output shell và ảnh đưa vào message | Mọi đầu vào là dữ liệu không được tin. Engine không có mạng tới nguồn nào |
| **G5. Luật và hướng dẫn** | resource, rule loader | 14 ngôn ngữ; 15 mục review tùy chọn; 27 repo settings tổ chức; 28 config theo thư mục; 40 hướng dẫn từng lệnh; 41 hướng dẫn theo glob. Riêng: skill đầy đủ của đội | `AGENTS.md`, skill, prompt template, settings hai cấp | Hành vi nằm trong file. Lệch: chỉ đọc từ default branch |
| **G6. Review và đầu ra trên MR** | `ext` | 1 review có Finding inline; 3 describe; 4 ask; 10 gate; 16 risk check; 17 labels; 21 tóm tắt từ lần trước; 22 kiểm theo issue; 31 describe có sơ đồ; 33 resolve khi dòng bị sửa; 47 summary dạng thread; 48 score và verdict | Extension móc vào event | Mỗi tính năng là một extension. Xóa đi chỉ mất đúng tính năng đó. Đầu ra trang trí mặc định tắt |
| **G7. Bằng chứng bằng chạy code** | `box`, shell | 51 tái hiện lỗi bằng test; 52 mutation trên dòng đổi; 58 xung đột ngữ nghĩa giữa MR. Riêng: lệnh verify ([ADR-29](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0029-verify-by-running-commands.md)) | Tool `bash`; containerization (Gondolin, Docker, OpenShell) | Dùng lại test của đội, không tự viết công cụ kiểm. Chạy trong sandbox, chỉ khi tác giả có quyền push |
| **G8. Steward** | `ext` (`steward`) | 2 suggestion bấm apply; 18 changelog và docs; 49 đồng bộ docs khi API đổi. Không đánh số: autonomy [ADR-43](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0043-autonomy-mode.md) | Tool `edit`, `write` | Mặc định core không push; Patch thành suggestion hoặc nhánh trong worktree, người bấm apply là người duyệt cuối. Khi bật autonomy, verb `push`, `approve`, `merge` chạy sau các cổng máy và fail closed |
| **G9. Học và đo** | log, `doctor`, `ext` | 20 observability và thông báo; 42 học từ phản hồi; 43 đo phản hồi thật; 54 calibration; 55 preview luật; 56 rút luật từ review cũ; 57 lỗi cũ quay lại. Riêng: replay trên đúng core | Session JSONL; `pi-telemetry`; "nhờ Pi tự sửa mình" | Không memory ẩn, không DB. Luật đổi qua Patch mà người merge |
| **G10. Ngoài vòng đời MR** | `ext`, `adapters/trigger` | 45 job theo lịch; 46 issue triage | Tích hợp như `pi-chat` | Mặc định tắt. Ghi lên issue chỉ cho extension `triage` ([ADR-40](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0040-issue-target-for-comment-and-label.md)) |
| **G11. Vận hành và chuỗi cung ứng** | `app`, `box`, `dist` | 19 custom CA; 37 secret provider; 60 review attestation in-toto. Riêng: engine trong sandbox, không giữ token forge | `auth.json`; cài đặt pin dependency; containerization | Credential của người dùng, ở máy của người dùng. Attestation chỉ nói head đã được review, không nói head không có lỗi |

Không làm: 13 routing model và model dự phòng; 39 thêm forge (Azure DevOps, Gerrit, CodeCommit).

## 8. Phép thử tinh thần Pi cho tính năng mới

Trước khi thêm tính năng thứ 59 trở đi, trả lời theo thứ tự. Thứ tự này đi theo T3, và mỗi bước dẫn bất biến nó bảo vệ ([macro.md](https://github.com/hanh9898/pikawatch/blob/main/docs/strategy/macro.md#bất-biến-kiểm-được)).

1. Engine có sẵn làm được không? Có thì dùng engine, không tự viết (P1, N1).
2. Resource dạng file làm được không (luật, prompt file, hướng dẫn)? Có thì dừng ở đó (D7).
3. Extension hay adapter làm được không? Có thì làm extension, mặc định tắt nếu nó đăng thêm gì lên MR (I1, N9).
4. Phải sửa core, thêm verb hay thêm đích ghi? Cần ADR mới kèm số đo, như [ADR-33](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0033-description-verb.md), [ADR-36](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0036-label-verb.md), [ADR-40](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0040-issue-target-for-comment-and-label.md) (I2, I7).
5. Tính năng có chạy code của MR không? Có thì chạy trong sandbox, cần `authorCanPush`, output do shell ghi (I11, I5).
6. Tính năng có giữ trạng thái không? Trạng thái phải nằm trong file đọc được (log, `AGENTS.md`, marker trên forge), không trong memory ẩn hay DB (I12, N6).
7. Tính năng vào ở stage `experimental`, sau `features.<tên>`. Nó tắt thế nào, và quay lui những gì đã ghi lên forge thế nào? Lên `stable` cần stabilization report (I13, [ADR-42](https://github.com/hanh9898/pikawatch/blob/main/docs/adr/0042-feature-stages-and-rollback.md)).
