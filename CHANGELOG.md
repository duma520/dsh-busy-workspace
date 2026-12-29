# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Compatibility with individual DeepSeek Harness releases is tracked separately in
[`docs/COMPATIBILITY.md`](docs/COMPATIBILITY.md) ([中文](docs/COMPATIBILITY.zh.md)).

**Release checklist.** Every release must carry a tarball asset named
`dsh-plugin-busy-workspace.tgz` — version-free on purpose, because the README,
the marketplace entry and the storefronts point at
`releases/latest/download/dsh-plugin-busy-workspace.tgz`, which resolves `latest`
at request time but takes the filename literally. Forgetting the asset on one
release 404s that link until the next one. The same artifact is published to npm
from the same tagged tree, so all three channels ship identical bytes.

## [1.8.0-compat.2] - 2026-12-29

### Changed

- **One merged colour bar per panel ticket.** Every non-empty row in the 「排号叫号中」 sidebar panel is now a single rounded bar (`.bw-queue-item`, `border-radius: 999px`) tinted with the row's state colour `--bw-qtone`; emergency-green rows are a solid `--bw-q-green` bar with white text. Inside the bar the ticket, grade and state share one inline prefix (`.bw-queue-item-prefix` → `.bw-queue-item-ticket` + `.bw-queue-item-grade` + `.bw-queue-item-state`), followed by the title and elapsed time; the `改诊` / `转线` tags sit in the same prefix. The separate pill borders/backgrounds of the ticket, grade and state items are removed.
- **Long / short wording follows the existing `queueLabelStyle` setting.** `queuePanelStateLabel(row, labelStyle)` reuses `queueShortLabel` in short mode (`A020 挂普 运行中`, `A022 挂普 第3位`) and full wording in full mode (`A020 挂号·普通 运行中`); a waiting ticket with a numeric position always shows it (`A022 挂号·普通 排队中·第3位`). The settings hint for 「号牌文字」 now says it also controls the panel prefix length; no new setting was added.

### Tests

- New contract check `each panel ticket is one merged colour bar whose long/short wording follows the label setting` (99 checks total).

## [1.8.0-compat.1] - 2026-12-29

### Added

- **Outpatient A / inpatient B split display.** Inpatient rows (`line: "inpatient"` or `B###`) are rendered in their own `bw-queue-group-inpatient` group below the outpatient list. The inpatient board starts with `住院：`, lists every running B ticket, shows `坐诊位 R/L`, and is hidden when there are no inpatient tickets.
- **Inpatient badges.** Short style uses `住特 / 住高 / 住普`, full style uses `住院·特级 / 住院·高级 / 住院·普通`; inpatient grades reuse the normal row colour palette.
- **Transfer marker.** Rows with `transferredFrom` show a `转线` tag whose tooltip names the old ticket (`转线自 A012（旧号已作废）`).
- **Independent inpatient seats setting.** The queue dialog now has two live number fields: `门诊坐诊位（同时运行的 A 号数）` posts `{ doctorCount }`, and `住院坐诊位（同时运行的 B 号数）` posts `{ inpatientDoctorCount }` to `/@duma520/dsh-queue/api/config`. Failure messages are prefixed with `门诊` / `住院`.

### Changed

- `queueState.inpatientDoctors` is normalised from `inpatient.doctors` (falling back to `config.inpatientDoctorCount` or 1); `queueState.doctors` keeps counting only the outpatient line. `queueState.near` marks waiting tickets separately per line using each line's `L - R` seats.
- `queueIsInpatient(row)` honours an explicit `line` first (`outpatient` wins) and only falls back to the `B###` ticket pattern when `line` is missing.

### Tests

- `node test/run.mjs`: 98 passed, 0 failed.

## [1.7.0-compat.1] - 2026-12-29

### Added

- **Multi-doctor queue display (reads queue `doctors` and `actives[]`).**
  The panel now shows every running ticket from the queue's new `actives[]`
  snapshot instead of only the first one. With more than one doctor seat, the
  board line appends ` · 坐诊位 R/L` (for example
  `正在叫号：A018 接续 · A019 修复 · 共 20 号 · 坐诊位 2/3`), and the
  stopped-clinic banner lists every running ticket. When no active seats are
  left, only the next `L - R` waiting tickets get the `即将到号` mark and
  orange gradient; tickets before them stay `运行中`.
- **「同时运行的任务数（坐诊位）」 in the queue settings dialog.** A live
  number field (any positive integer, no fixed upper limit) posts `{ doctorCount }` to
  `/@duma520/dsh-queue/api/config`, then reloads queue state. Raising it
  starts more waiting tickets immediately; lowering it never interrupts
  running tickets, and further dispatch waits until running drops below the
  new limit. Invalid values are rejected host-side with 400; the dialog shows
  「坐诊位保存失败：…」 and keeps the old value. This control is not stored in
  busy-workspace `settings.json`; the queue plugin owns it. If the queue
  plugin is unreachable or the control is disabled, the field is disabled.

### Tests

- `node test/run.mjs`: **97 passed, 0 failed** (adds `normalizeQueueDoctors`
  fallbacks for old snapshots, near-marking for the next available seats,
  source-level UI contract for the new field, multi-running board and banner
  rendering).

## [1.6.0-compat.1] - 2026-12-29

### Added

- **Stopped-clinic state and banner.** The queue panel reads
  `clinicClosed` from `/@duma520/dsh-queue/api/state`: when the clinic is
  stopped the board line reads `停诊中 · 已停诊 N 个号` and a
  `.bw-queue-clinic-banner` above the list explains that the currently running
  ticket finishes its turn and stopped tickets are reissued in their original
  grade after `queue_resume`.
- **Reschedule tag.** In-queue entries carrying `rescheduledFrom` get a
  `.bw-queue-item-tag` reading `改诊` (tooltip `改诊自 Axxx（旧号已作废）`),
  and the row tooltip is prefixed with `改诊自 Axxx · `.
- **Seventh display state `suspended`** (`已停诊`, default slate blue
  `#7089a3`). Stopped-clinic rows are pinned to the bottom of the panel and
  never compete with in-queue rows; the new `queueColors.suspended` override is
  normalised on the host and accepted as `#RRGGBB` or empty, live-saved through
  the existing settings dialog, with a 「停诊号（灰蓝）」 colour row. In short
  mode a stopped-clinic grade badge always takes the slate-blue state colour.

### Tests

- `node test/run.mjs`: **95 passed, 0 failed** (queue defaults include
  `queueColors.suspended`, short-badge CSS split into state-specific rules).

## [1.5.1-compat.1] - 2026-12-29

### Fixed

- **Short queue grade badges now take the row's state colour.** In the
  sidebar calling panel, a short badge such as 「挂普」 previously always used
  the grey-blue `normalOrdinary` grade colour, so it clashed with the ticket
  pill and state word in the same row (blue when running, orange when called
  next, purple while waiting, red for an emergency). In short mode the badge
  now uses the same `--bw-qtone` colour as the row's ticket and state; full
  mode keeps the nine category × grade colours. No scheduling, ticket, state
  or label-text behaviour changed.

### Tests

- `node test/run.mjs`: **95 passed, 0 failed** (adds the short-badge colour
  contract: `data-label-style="short"` on panel rows and the CSS rule using
  `--bw-qtone`).

## [1.5.0-compat.1] - 2026-12-29

### Added

- **Selectable queue label wording (`queueLabelStyle`: `"full"` / `"short"`).**
  Default `"full"` keeps `急诊·特级`-style wording; `"short"` renders the
  two-character form `急特` (category initial `急/插/挂` + grade initial
  `特/高/普`: `急特/急高/急普`, `插特/插高/插普`, `挂特/挂高/挂普`), saving
  space in the calling display. It applies to session-row pills, pill tooltips,
  the sidebar panel's grade badge (and its tooltip), and the nine grade-colour
  preview chips; live state words, the calling summary and state colours are
  unchanged, and queue scheduling is not touched.
- **Settings dialog row 「号牌文字」** with 全称 / 简称 segmented buttons
  (`aria-pressed`, live save). Changes persist through the existing settings
  API; old settings files without the key normalise to `"full"`, and unknown
  values (host or client side) fall back to `"full"`. 「恢复排队默认值」 resets
  it to `"full"`.

### Tests

- `node test/run.mjs`: **94 passed, 0 failed** (host normalisation of the new
  enum, client `mergeSettings` round-trip, all nine short labels, badge text
  and preview chips in both styles, and UI/contract checks).

## [1.4.0-compat.1] - 2026-12-28

### Added

- **Nine queue grades = category × grade.** Reads `grade` (`special` / `high` /
  `ordinary`, missing → `ordinary`) alongside the legacy `priority` field
  (`green` / `priority` / `normal`). Display names are `急诊·特级` through
  `挂号·普通`; ticket pills and panel grade badges show the `category·grade`
  text while live state words and state colours stay intact. Panel rows carry
  `data-grade`, native rows carry `data-queue-grade`.
- **9 configurable grade colours with defaults:** `greenSpecial` `#7F1D1D`,
  `greenHigh` `#DC2626`, `greenOrdinary` `#F97316`, `prioritySpecial`
  `#6B21A8`, `priorityHigh` `#C026D3`, `priorityOrdinary` `#F472B6`,
  `normalSpecial` `#1E3A8A`, `normalHigh` `#2563EB`, `normalOrdinary`
  `#64748B`. New `queueColors.*` keys default to `""` (follow the default
  palette); old settings missing the keys are filled by Host normalisation.
  The settings dialog now shows two live-preview groups: state colours and
  grade colours.
- **Stable category→grade→state ordering:** category `green > priority > normal`,
  then grade `special > high > ordinary`, then existing state weight (`paused`
  before `near`/`waiting`); ties keep the `/state` order instead of re-sorting
  by ticket number.

### Fixed

- **Sidebar queue panel no longer vanishes periodically.** `renderQueuePanel()`
  is now shown whenever queue integration and the group toggle are on, no
  longer gated on `reachable`/`rows.length > 0`; an empty queue shows
  `队列暂无正在运行或等待的号` (`.bw-queue-empty`) with a stable signature. An
  already-mounted panel survives a temporarily absent group-list parent and is
  not repeatedly unmounted/remounted by polling.

### Tests

- `node test/run.mjs`: **89 passed, 0 failed** (new grade palette/fallback,
  9-grade ordering/stable ties, badge text, CSS/data-grade contracts, live
  settings dialog and panel-persistence checks).

## [1.3.3-compat.1] - 2026-12-28

### Fixed

- **Only one `near` ("即将到号") ticket at a time.** When no ticket is
  running, the queue head has `ahead=0` and the second ticket has `ahead=1`;
  the old `ahead <= 1` rule marked both as `near`. `markQueueNear()` now
  annotates the snapshot rows: `ahead=0` is near only at the idle head and
  `ahead=1` is near only when a running row exists, so the second ticket shows
  its position (`第2位`) instead. Older snapshots without the `near` field keep
  the previous fallback in `queueDisplayState()`.

### Tests

- `node test/run.mjs`: **87 passed, 0 failed** (one new regression for idle and
  running queues).

## [1.3.2-compat.1] - 2026-12-28

Local `@duma520/dsh-busy-workspace` compatibility fork, continued from
`1.3.1-compat.1`. Adds the six-state display for the new priority cut-in tier
of `@duma520/dsh-queue` 0.4.0.

### Added

- **Priority cut-in `priority` display state (优先插队).** Below emergency green
  and above normal: default magenta `#d946ef`, pill words `A006 优先插队` while
  waiting and `A006 优先运行中` while running. The `queueColors.priority`
  setting joins the per-state colour pickers (empty means default,
  `#RRGGBB` only), with `--bw-q-priority` as its CSS variable. Panel ordering is
  now green → priority → running → parked → near → waiting; the running
  activity previously mapped to `running` for green tickets is still green,
  while priority tickets running map to `priority`.

### Tests

- `node test/run.mjs`: **86 passed, 0 failed**. The existing five-state checks
  were extended to six states (display mapping, labels, badges, default
  colours, settings normalisation, CSS tone variables and panel ordering).

## [1.3.1-compat.1] - 2026-12-28

Local `@duma520/dsh-busy-workspace` compatibility fork, continued from
`1.3.0-compat.1`.

### Fixed

- **Queue group panel no longer disappears when the queue is empty.**
  `renderQueuePanel()` used to require `rows.length > 0`, so as soon as every
  ticket finished, errored out, or was being recovered, the whole 「排号叫号中」
  group and its settings gear vanished from the sidebar. The panel now stays
  mounted whenever queue integration is on, the queue state is reachable and
  the user has not turned the group off. With zero tickets it shows count `0`,
  the board line `暂无排队号 · 等待新任务`, and the empty-state row
  `当前没有排队或叫号中的任务` (`.bw-queue-empty`). Scheduling remains owned
  entirely by `@duma520/dsh-queue`; this is a display-only change.

### Tests

- `test/run.mjs`: added a contract check that an empty queue keeps the panel
  visible (86 checks pass, up from 85).

## [1.3.0-compat.1] - 2026-12-28

Local `@duma520/dsh-busy-workspace` compatibility fork, continued from
`1.2.1-compat.1`. Adds queue integration with `@duma520/dsh-queue`.

### Added

- **Queue integration (排队叫号联动).** The client polls
  `GET /@duma520/dsh-queue/api/state` and shows five display states with
  ticket text on both session rows and a sidebar panel: running (blue,
  `#5686fe`), waiting (violet, `#7c5cff`), almost-called/near (amber,
  `#e08a1e`), emergency green (red, `#d93f3f`) and parked (grey, `#8a8f98`).
  Colour is never the only signal: pills carry `A005 第3位`, `A007 急诊绿通`,
  `A003 运行中`, etc.
- **Sidebar group panel 「排号叫号中」.** Inserted as the first child of the
  workspace group list (`order: -5`), without moving official session rows.
  Shows the current called ticket, ticket count, sorted entries (green →
  running → parked → near → waiting, ticket ascending), waited/elapsed time,
  click-to-jump and a confirm-guarded `×` cancel that calls
  `POST /@duma520/dsh-queue/api/cancel`.
- **Ticket pills** appended after the session title on queued rows, with a
  breathing pulse on near tickets (disabled under `prefers-reduced-motion`).
- **Settings dialog** (`shell.overlay` id `busy-workspace-queue-settings`),
  opened from the queue panel gear or the `排队叫号设置…` button at the bottom
  of the archive dialog. Per-state colour pickers with default reset, title
  and poll-interval inputs, switches for integration / group / pill / wait
  time / pulse, and 「恢复排队默认值」. Every change posts to
  `/busy-workspace/api/settings` immediately.
- **Host settings**: `queueIntegration`, `queueGroupEnabled`,
  `queueGroupTitle`, `queueShowTicket`, `queueShowWaitTime`,
  `queueNearPulse`, `queuePollMs` (500–10000) and
  `queueColors.{running,waiting,near,green,paused}` (`#RRGGBB` or empty).

### Tests

- `node test/run.mjs`: **85 passed, 0 failed** (10 new checks: host settings
  normalisation, queue display-state mapping, labels, badge text, duration
  formatting, ordering, API/CSS/polling contracts, panel insertion and
  settings dialog contract).

## [1.2.1-compat.1] - 2026-12-26

Local `@duma520/dsh-busy-workspace` compatibility fork, continued from
`1.2.0-compat.1`.

### Fixed

- **Archive button and count badge are no longer clipped in the workspace
  header.** DSH 0.4.0 reserves 28px per entry of the
  `sidebar.workspaces.header.action` slot (`count * 32px - 4px`, overflow
  hidden) and forces every button in `.headerActionList` to `width: 28px;
  padding: 0`. Our wider trigger (14px glyph + 16px+ count pill) now outranks
  that rule with a content-sized 28px-tall button, and the action list gains
  36px of room only while it contains `.bw-archive-trigger` and is not in the
  search-expanded `headerActionsHidden` state. The official 28px slice for
  every other registered action is unchanged.

### Tests

- `node test/run.mjs`: **75 passed, 0 failed** (new regression assertions for
  the specificity and max-width overrides).

## [1.2.0-compat.1] - 2026-12-26

Local `@duma520/dsh-busy-workspace` compatibility fork, continued from
`1.1.1-compat.1`.

### Added

- **Local workspace archive (hide / restore).** A workspace's context menu now
  offers `归档工作区（仅隐藏）` (hide workspace, local only). Hidden workspaces
  are kept in `$DSH_HOME/busy-workspace/archived-workspaces.json` and can be
  restored from the `已归档的工作区` dialog opened by the archive button in the
  workspace header. The feature only hides matching workspace groups with
  `data-busy-archived="true"` in the grouped sidebar; it never deletes,
  archives, or pauses sessions and does not touch official workspace records.
- Host prefix route `/busy-workspace/api/archive` with `GET` list and `POST
  /archive` + `POST /restore` mutations (validated, bounded, serialized,
  atomic temp-file writes; separate from `settings.json`).
- Client UI registers through the official `sidebar.workspaces.header.action`,
  `shell.overlay`, and `contextMenus` seats; archive colours are custom
  properties with theme token fallbacks.

### Changed

- Client `inject` now declares `["slots", "contextMenus"]` alongside the DSH
  0.4.0 compatibility fixes.
- Regression suite extended to 74 checks covering the archive UI contract,
  pure helpers, Host API round-trips, validation, and persistence under an
  isolated temporary `DSH_HOME`.

## [Unreleased]

### Added

- **A workspace header now stands in for rows the list is holding back.** The
  official session list keeps five idle sessions per workspace on screen and
  holds the rest behind its overflow row, so a session that finished while the
  user was away could be exactly the one taken off screen — and then nothing
  visible said the workspace was worth opening. A workspace whose list is
  holding rows back is marked `data-busy-held` and its header is raised from a
  summary to the weight a marked session row uses; the phase each workspace last
  reported is remembered under its official `workspace:<id>` row key, on the
  `unreadHoldMinutes` clock, so the completion is still announced after its own
  row is gone. A collapsed sub-workspace tree is treated the same way, because
  there too the header is the only thing left on screen.
- The folder glyph on a marked header now carries the phase colour, so the
  state survives a truncated or blurred name.

### Changed

- **The screenshots are now generated from the code they document.**
  `assets/screenshot-1.png` and `assets/screenshot-2.png` had not been re-taken
  since before the five attention phases shipped, so the project page was still
  showing the single-state version: no urgency ranking, no workspace badges, no
  subagent chip, no selection hue. Both images are re-captured from the current
  stylesheet and the current `paint()`, and the light one now also shows a
  workspace whose rows are held back.
- `scripts/capture-screenshots.mjs` now produces them by reading the CSS and the
  functions out of `lib/client.js` itself and driving a fixture sidebar with the
  real `paint()`. Re-running it after an edit is the whole update procedure, so
  the pictures can no longer silently fall behind the code. The second image is
  the default dark theme; workspace names in the published images are blurred,
  and the Chinese README now carries both.

## [1.1.1] — 2026-10-11

### Changed

- Documentation only; no behaviour change. The install section now leads with
  the npm command (`dsh plugin --profile web add dsh-plugin-busy-workspace`),
  which is what the plugin directories and storefronts tell users to run, and
  keeps the git and release-tarball forms underneath it. Published so the README
  inside the npm package matches the README in the repository.

## [1.1.0] — 2026-10-11

The revision that stops treating "running" as the only state worth showing, and
stops dropping a completion the moment you go to read it.

### Added

- **Five attention phases** behind the official four states: `pending`
  (`warning`), `running` (`ongoing`), `unread` (`done`, never opened), `seen`
  (opened, still worth finding), and `interrupted` (claims to run, silent for
  `staleRunMinutes`). Every phase paints from the token its own status dot uses.
- **Urgency-ranked promotion.** Workspaces in the promoted band now sort
  waiting → running → unread → seen instead of sharing one band, so the
  workspace blocked on you is always first (`data-busy-rank`, CSS `order`
  `-4` / `-3` / `-2` / `-1`).
- **A retention policy, as settings**: `unreadHoldMinutes` (default `480`),
  `seenHoldMinutes` (default `15`), `staleRunMinutes` (default `360`), each
  clamped to a documented range.
- **A `seen` phase** that keeps an opened completion promoted — for as long as
  you stay on the row, then for `seenHoldMinutes` after you move on.
- **A workspace state badge** that names the state in the harness's own words
  (待审批 / 计划待审 / 待回答, Approval / Plan review / Answer) rather than a
  generic "needs you".
- **A subagent chip** on the running row, counted from the row's hidden
  official status label, so it is localized by construction (`3 子智能体` /
  `2 subagents`) instead of by shipping translations.
- **An `interrupted` phase**: a session whose dot still says `ongoing` but
  whose last activity is older than `staleRunMinutes` is drawn red and is
  deliberately **not** promoted.
- **`npm test`** grew from 24 to 59 checks, including a behavioural group that
  lifts `assess` / `ageOf` / `subagentsOf` out of `lib/client.js` and walks a
  synthetic row through its whole lifecycle.

### Fixed

- **Promotion and workspace-header treatment matched nothing.** The list was
  located as `[class*="_list"][role="tree"]`, and the official sidebar session
  list renders no `role="tree"` — that role belongs to an unrelated JSON
  viewer — so the two features never ran; only the session-row highlight did.
  The list container is now reached as the parent element of the workspace
  groups, which depends on no class name, no build hash, and no ARIA contract.
- **A completion vanished exactly when you went to read it.** The previous
  revision dropped the promotion as soon as a run ended and gated it on a hard
  15-minute window, so opening the finished session — which is what clears the
  harness's own `completionUnread` flag — removed the row from the band. The
  retention model replaces the timer with the user's own behaviour, keeping a
  timer only as a backstop.
- **The status lookup could read a foreign element's state.** A bare
  `[data-state]` lookup inside a row could pick up a decoration another plugin
  had placed in the row's leading cell (an installer's `error` mark, say), and
  a red rule for `data-state="error"` treated it as a session state no session
  row can carry. The lookup now requires the primitive's own `aria-hidden`
  marker and restricts the value to the official four.

### Changed

- **`data-busy-session` now carries the phase name** (`pending` / `running` /
  `unread` / `seen` / `interrupted`) instead of the string `"true"`. Anything
  keying off `[data-busy-session="true"]` should read the attribute's presence
  instead. New attributes: `data-busy-list`, `data-busy-rank`,
  `data-busy-state`, `data-busy-label`, `data-busy-count`, `data-busy-multi`,
  `data-busy-subagents`.
- **Selection is drawn from its own hue.** A row that was both selected and
  running used to paint its ring, bar and title in the status colour and read
  as just another running row; selection now mixes its own violet from the
  theme's own tokens and keeps the status on the bar and title.
- Settings normalisation is driven by one defaults table plus a
  numeric-limits table, so a field cannot be added without a range.
- Declared DeepSeek Harness compatibility explicitly (see below) and documented
  it in `docs/COMPATIBILITY.md`.

### Compatibility

- Declares `@deepseek-ai/dsh` as a peer, which is what the harness itself
  evaluates: `>=0.1.5-rc.1 <0.1.6-0 || >=0.1.6-alpha.1 <0.1.7-0 ||
  >=0.1.7-alpha.1 <0.2.0-0 || >=0.2.0-alpha.1 <0.2.1-0 ||
  >=0.2.1-alpha.1 <0.3.0-0` — one branch per released release line, each
  carrying a prerelease tag, so both the harness's own check and a plain
  semver evaluator resolve it the same way.
- No change to the install path: still a Web GUI client bundle plus an optional
  Host half, still no build step and no runtime dependencies.

## [1.0.0] — 2026-09-28

First release.

### Added

- Workspaces holding a running session are promoted to the top of the sidebar
  session list, presentational only (CSS `order`; your dragged order is never
  rewritten).
- Running session rows get an accent frame, a tinted surface and a coloured
  title, all read from the active theme's own `--dsw-*` tokens.
- A short settle pulse when a session stops running.
- Settings at `$DSH_HOME/busy-workspace/settings.json`, served over
  `GET /busy-workspace/api/settings`: `pinBusyWorkspaces`,
  `highlightRunningSessions`, `highlightBusyWorkspaceHeaders`,
  `notifyOnCompletion`, `intensity`.
- `npm test` with 24 checks over the Host and client contracts.
