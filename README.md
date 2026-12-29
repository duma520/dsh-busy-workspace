# dsh-plugin-busy-workspace

**Shows which workspace is working, in the sidebar.**

A DeepSeek Harness (`dsh`) Web GUI plugin that highlights running sessions and pins busy workspaces to the top of the sidebar.

> **Local fork note.** This working copy is `@duma520/dsh-busy-workspace` (`1.8.0-compat.2`), a local fork of upstream `dsh-plugin-busy-workspace` that runs on DSH `0.4.0-alpha.1` and adds the local-only workspace archive and queue integration below. The original upstream package is not required in the profile.
>
> **Upstream:** <https://github.com/baifagg/dsh-plugin-busy-workspace> — this repository (<https://github.com/duma520/dsh-busy-workspace>) is the compatibility branch maintained by duma520, based on upstream `1.1.1`. Upstream attribution and the MIT license (`Copyright (c) 2026 baifagg`) are retained; local fork changes are listed in the changelog.
>
> **New in 1.8.0-compat.1 (queue integration):** adapts to `@duma520/dsh-queue` 0.8.0's outpatient A / inpatient B split — inpatient tickets are grouped under a `住院：` board (with inpatient seat counter and ticket count), use short badges `住特 / 住高 / 住普` or full `住院·特级 / 高级 / 普通`, and transferred tickets carry a `转线` tag. The settings dialog now has two independent seat fields: `门诊坐诊位（A 号数）` and `住院坐诊位（B 号数）`.
>
> **New in 1.8.0-compat.2 (panel visuals):** each ticket in the 「排号叫号中」 sidebar panel is now **one rounded colour bar** tinted with the row's state colour (emergency-green rows are a solid red bar with white text). Inside the bar: a merged prefix (ticket + grade + state, e.g. `A020 挂普 运行中` or `A020 挂号·普通 运行中`), then the task title, then the elapsed time; the `改诊` / `转线` tags also sit in the prefix. The prefix length follows the existing 「号牌文字」 setting (full / short); no new setting was added.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![dsh plugin](https://img.shields.io/badge/dsh-plugin-4d6bfe.svg)](https://github.com/topics/dsh-plugin)
[![theme aware](https://img.shields.io/badge/theme-adaptive-16a34a.svg)](#theme-adaptive-by-design)

---

![Five attention phases in one list, ranked: waiting, running, a workspace holding rows back, seen, and a quiet run marked but not promoted](assets/screenshot-1.png)

*One list, five phases, ranked by urgency: waiting (amber) first, then running (blue, carrying its subagent chip), then finished-unread (green), then seen — the selected row, in the plugin's own violet — and last a run that went quiet (red), marked but deliberately not promoted. The green workspace is holding four sessions behind the official overflow row: the row that reported the completion is no longer on screen, and the header still names the state and still holds its place. Every bar, tint, ring, badge and chip here is the plugin's own CSS, driven by its own `paint()` over real `data-state` values. The list contents are a fixture and the workspace names are blurred, because a sidebar's real contents are per-installation; regenerate with `node scripts/capture-screenshots.mjs`.*

---

## The problem

If you run more than one agent at a time, the `dsh` sidebar becomes a wall of look-alike rows. Every workspace header renders identically, every session row renders identically, and the only signal that something is running is a ten-pixel dot you have to hunt for.

The result is a set of real, recurring failures:

| What happens | What it costs you |
| --- | --- |
| You cannot tell which workspace has an agent mid-task | You open workspaces one by one to check, or you interrupt a session that was already working |
| Busy workspaces drift down the list as you touch others | The thing you actually care about is the thing you have to scroll to find |
| A session finishes and nothing tells you | You wait on a task that already ended, or you miss the moment to review its output |
| The status dot is the only cue, and it is tiny, grey, and low-contrast | You cannot read the sidebar from a step back or on a small display |

Existing themes and skins restyle the whole interface but none of them answer the one question that matters during parallel work: **which one is running right now?**

## What this plugin does

It answers two different questions: **what is moving right now**, and **where did the thing I started go**. Conflating them is what produced the worst defect in its earlier versions — see "a completion stays findable" below.

### 1. Promoted to the top, in order of urgency

Workspaces holding an active session rise to the top of the list, **sorted by urgency**: waiting on you first, then running, then unopened completions, then ones you have already read. With three workspaces in flight, the first one is always the one blocked on you.

The move is presentational only — your manually dragged workspace order is never rewritten, so when the work stops the list quietly returns to the order you set.

### 2. Five attention phases, five visual weights

Each session row is coloured by its **attention phase**, and every colour is the exact token that row's own status dot paints itself with, so a row and its dot can never disagree:

| Phase | Entered when | Colour | Promoted |
| --- | --- | --- | --- |
| Waiting | `warning`: your approval, plan review, or answer | amber | yes, **first** |
| Running | `ongoing`, recently active | blue | yes |
| Finished (unread) | `done`: it finished and you have not opened it | green | yes, held 8 hours |
| Seen | you opened it and read the result | green, **faded** | yes, while selected, then 15 minutes |
| Interrupted | claims running, silent for over 6 hours | red | **no**, marked only |

Each marked row gets a solid 3px bar on its leading edge, a tinted surface and ring in the same family, and a weighted, coloured title. Only a live run moves; every other phase is still, because a throbbing red row reads as an alarm rather than a report.

**The three "waiting on you" kinds share one amber.** They are all the same situation — blocked on the user — and splitting them into three hues would only make the palette something to re-learn. They are told apart by **word**: the badge shows the official 待审批 / 计划待审 / 待回答 (or Approval / Plan review / Answer) rather than a vague "needs you". Likewise, **subagents are not a colour but a count**: the Harness renders "3 subagents running" as a hidden label, and the plugin turns it into a small chip on the running row.

### 3. A completion stays findable (the worst earlier defect)

The official `done` means `completionUnread` — **finished, and you have not opened it** — and that flag clears the instant you open the session. Read naively, that produces an absurd result: **the moment you click the row to read the result, it disappears from the promoted band. The row you are reading jumps away.**

So the plugin's rule is: **promotion decays, it does not snap.**

- Opening a finished session only turns "unread" into "seen" — **it stays promoted**;
- for as long as you are **still sitting on that row** it stays, however long you read;
- the 15-minute dwell only starts once you move the selection elsewhere.
- An unopened completion is held for 8 hours — long enough to leave for lunch and come back, short enough that yesterday's work stops nagging.

**A reload does not lose it.** None of this needs persisting: the Harness already stores whether you looked. After a reload a still-unopened completion is still `done` and is held by age, and one you opened is `idle` and stays quiet.

### 4. You see the moment a session finishes

When a session stops running, its row plays one short green settle pulse and then returns to normal. You learn that a task completed without watching it.

## Theme-adaptive by design

![The same five phases under the default dark theme](assets/screenshot-2.png)

*The same stylesheet on the default dark theme. Nothing is restated for it and nothing has to be kept in sync, because the plugin defines no colours of its own.*

Every colour is read from the active theme's own `--dsw-alias-*` / `--dsw-static-*` tokens. Nothing is hardcoded, which means one stylesheet works across the built-in light and dark themes and across community theme packs (Catppuccin, Nord, Dracula, Tokyo Night, Gruvbox, and any other theme that defines the standard token set).

| Role | Token |
| --- | --- |
| Running (the `ongoing` dot's colour) | `--dsw-static-deepseek-450` |
| Waiting (the `warning` dot's colour) | `--dsw-alias-state-warn-primary` |
| Finished / seen (the `done` dot's colour) | `--dsw-alias-state-success-primary` |
| Interrupted | `--dsw-alias-state-error-primary` |
| **Selected** (its own fifth hue, a violet) | mixed from `--bw-running` and `--bw-interrupted` |
| Row title | `--dsw-alias-label-primary` |

Each phase declares `--bw-tone` once and every other rule is written against that variable, so the five status weights cannot drift apart. Sharing the dot's tokens is also what keeps the plugin inside the theme's own vocabulary: a theme that retunes a dot retunes the matching highlight with it.

The seen phase is **the same green**, with `--bw-fade` set to 0.42 — it is not another state, it is the same completion on its way out.

Transparency is composed with `color-mix()` against the theme's own surface, so the tint sits correctly on light and dark backgrounds alike. In the default themes the running token resolves to `#5686fe` on light and a lighter blue on dark, without the plugin knowing either value.

### Selection is its own hue, and borrows no status colour

**This is what fixed "the selected row looks like a running row".** The selected row used to keep the official 6% neutral surface but still draw its **ring in the status colour**, while that same status colour also tinted the bar and the title — so a row that was both selected and running was blue in all three channels and read as just another running row.

Selection now has its own hue, and it is handled **exactly the way the four statuses are**: a saturated colour laid down as a pale tint at the same weight (`--bw-fill-alpha`), with a ring in the same hue. Only the hue differs. The status keeps the **leading bar** and the **title colour**, which is what those two were always for:

| Row | Surface | Ring | Leading bar |
| --- | --- | --- | --- |
| Running · selected | violet 9.6% | violet | blue |
| Running · not selected | blue 9.6% | blue | blue |
| Idle · selected | violet 9.6% | violet | none |

Selection therefore looks the same whatever the row underneath is doing — running, waiting, finished or plain. Measured: selection resolves to `rgb(126,92,187)` (a violet), at a distance of 84 from running `rgb(77,107,254)`, 191 from waiting, 163 from finished and 157 from interrupted.

**Why a mixed violet?** Because the Harness palette has exactly six hue families (amber, blue, deepseek, green, neutral, red), the four statuses already occupy four, and there is no fifth hue to take; `--dsw-alias-brand-primary` resolves to near-black or near-white, not to a hue. So selection is mixed from two of the theme's own bright tokens (the running blue and the failure red, at roughly 2:1), which lands it on a violet that is **by construction none of the four status hues** while still following the theme instead of pinning a literal.

To use a different hue, override the two variables — no rule needs to change:

```css
--bw-selection: #d946a8;              /* any hue you like */
--bw-selection-ring: color-mix(in srgb, var(--bw-selection) 52%, transparent);
```

If the selected row should be louder, raise the `100%` multiplier on `--bw-fill-alpha` in the selection rules; the default deliberately matches the status weight so it cannot out-shout a status.

The fill is deliberately only a backing: the signal is carried by things that have a shape — the 3px solid bar, and the header badge that names the state in words. An earlier version expressed "running" mostly as a blue title, but the official row title is already blue, so that signal did not exist.

## Install

This fork is distributed from the [duma520/dsh-busy-workspace](https://github.com/duma520/dsh-busy-workspace)
repository (source + GitHub Releases zip). It is **not** the npm package of the
same name from upstream; to install the upstream package instead, follow the
[upstream repository](https://github.com/baifagg/dsh-plugin-busy-workspace).

### Step 1 — pick the profile

Use the profile your DSH is running — for example `web` or `desktop`. In the
commands below `<profile>` is that profile name.

### Step 2 — install the plugin into the profile

**Option A — install from this GitHub repository:**

```sh
dsh plugin --profile <profile> add github:duma520/dsh-busy-workspace
```

**Option B — install from the Release zip (offline / by hand):**

Download the zip from the [Releases page](https://github.com/duma520/dsh-busy-workspace/releases),
extract it to a permanent folder (for example `~/dsh-plugins/dsh-busy-workspace`),
then register that folder in `<DSH_HOME>/profiles/<profile>/package.json`:

```json
{
  "dependencies": {
    "@duma520/dsh-busy-workspace": "link:<absolute-path-to-extracted-folder>"
  },
  "dsh": {
    "profile": {
      "bundles": [
        "...",
        "@duma520/dsh-busy-workspace"
      ]
    }
  }
}
```

Also link the extracted folder to `<DSH_HOME>/profiles/<profile>/node_modules/@duma520/dsh-busy-workspace`
(a directory junction on Windows, a symlink on macOS/Linux), or run your
package manager's install step inside the profile if you use one. The path in
JSON must be an absolute path; on Windows use forward slashes (replace backslashes with `/`) or
escaped backslashes.

`dsh plugin add` adds the `bundles` entry for you. For a manual install, make
sure the bundle name `@duma520/dsh-busy-workspace` is in `dsh.profile.bundles`.

### Step 3 — restart DSH and reload the Web GUI

No build step runs: `lib/` ships built, there are no runtime dependencies, and
the only official packages involved are peers the profile already provides.
After a full restart of DSH and a page reload, the sidebar picks the plugin up
with no further configuration.

Before it imports the plugin, the harness checks the declared harness range
(see [Compatibility](#compatibility)). A version it refuses is skipped and
reported; it is never partially loaded.

## Configuration

Settings persist at `$DSH_HOME/busy-workspace/settings.json` and are served over `GET /busy-workspace/api/settings`.

```json
{
  "pinBusyWorkspaces": true,
  "highlightRunningSessions": true,
  "highlightBusyWorkspaceHeaders": true,
  "notifyOnCompletion": true,
  "intensity": 0.6
}
```

| Field | Default | Effect |
| --- | --- | --- |
| `pinBusyWorkspaces` | `true` | Promote workspaces with an active session, in order of urgency |
| `highlightRunningSessions` | `true` | Draw the matching bar, tint, and coloured title on a row in any phase |
| `highlightBusyWorkspaceHeaders` | `true` | Give the header of an active workspace its family's tint, bar, and state badge |
| `notifyOnCompletion` | `true` | Play the settle pulse when a session stops running |
| `intensity` | `0.6` | Accent strength, `0`–`1`. Scales alpha only; hue always comes from the theme |
| `unreadHoldMinutes` | `480` | How long an unopened completion stays promoted (8 hours). Range `0`–`10080` |
| `seenHoldMinutes` | `15` | How long a completion stays promoted after you open it and move on. Range `0`–`1440` |
| `staleRunMinutes` | `360` | Silence after which a run that claims to be running is read as interrupted. Range `30`–`10080` |

The last three are the **retention policy**, exposed as settings rather than constants because they encode a working rhythm, not a fact. Set them to `0` and completions leave no trace at all; set `unreadHoldMinutes` to `10080` and they stay for a week.

The Host half is optional. A composition carrying only the client bundle keeps these defaults, which is a fully working configuration.

## Local extension: workspace archive (hide / restore)

This fork adds a sidebar filter for workspaces you want out of the way for now. It is deliberately **not** the official "archive sessions" action: it never archives sessions, moves files, or changes the official workspace record.

- **Hide:** right-click a workspace header in the sidebar and choose **「归档工作区（仅隐藏）」**. The whole workspace group disappears from the grouped sidebar immediately; the choice is saved on disk.
- **Open the hidden list:** a small archive-box button appears in the workspace header. Click it (or its count badge) to open **「已归档的工作区」**.
- **Restore:** click **「恢复」** next to an entry; the group reappears in the sidebar. Press `Esc`, click the background, or click `×` to close the dialog.
- **Undo without the dialog:** right-click is unavailable while a group is hidden; use the archive button to restore it.

Persistence is local: `$DSH_HOME/busy-workspace/archived-workspaces.json` (default `~/.dsh/busy-workspace/archived-workspaces.json`), separate from `settings.json`. Each record stores `workspaceId`, `title`, `path`, `archivedAt`. The file is written through a temp file + rename and serialized in-process, so rapid clicks cannot drop an entry. Missing or corrupt files read as an empty list.

HTTP API (same-origin, behind the Web GUI's normal authentication): `GET /busy-workspace/api/archive` → `{ ok: true, items }`; `POST /busy-workspace/api/archive/archive` with `{ workspaceId, title?, path? }` (idempotent; keeps the first `archivedAt`); `POST /busy-workspace/api/archive/restore` with `{ workspaceId }`.

**Limits:** hiding is CSS-only on the workspace group (`data-busy-archived="true"`); it does not reset or pause sessions, and sessions of a hidden workspace can still appear in the flat list or search results. A hidden workspace keeps running in the background. The feature relies on DSH 0.4.0's official `sidebar.workspaces.header.action`, `shell.overlay`, and `contextMenus` seats; a future DSH release that changes those seats may require a selector/API update. Up to 2000 entries, `workspaceId` ≤ 512 chars, `title` ≤ 256, `path` ≤ 2048.

## Local extension: queue integration (queue group · seven states + nine grade colours · live settings)

Works together with the separate `@duma520/dsh-queue` plugin (ticket queue, calling, emergency green channel, priority cut-in, and 9 ticket grades = category × grade): this plugin draws "who is queued, which ticket, who is being called, who is emergency, who is priority, who is parked, and which of the 9 grades each ticket belongs to" straight into the sidebar, so you do not have to switch windows to watch the queue.

**Data source:** read-only polling of the same-origin `GET /@duma520/dsh-queue/api/state` (every 2000 ms by default, a single timer that never stacks; an immediate fetch on window focus). The snapshot carries `actives[]` (all running tickets), `doctors: { limit, running }` (doctor-seat capacity and current running count), and legacy fields. This plugin never drives the queue schedule or writes queue state; only when the user explicitly edits 「同时运行的任务数（坐诊位）」 does it call `POST /@duma520/dsh-queue/api/config { doctorCount }` and live-save that setting. Each row carries the legacy `priority` (`green` / `priority` / `normal`) and the new `grade` (`special` / `high` / `ordinary`; missing on old tickets defaults to `ordinary`). The snapshot also carries `clinicClosed` (clinic-wide stop), `suspended` rows (tickets parked by a clinic stop, shown at the bottom as 「已停诊」), and each ticket's `rescheduledFrom` / `reopenedFrom` origin (a reschedule shows a 「改诊」 tag). When `@duma520/dsh-queue` is absent, its API is not ready, or the master switch is off, row pills and queue marks stay hidden; as long as queue integration and the group toggle remain on, the panel stays visible with an empty state. The existing highlight / promotion / archive behaviour is untouched.

### The nine grades (category × grade) and their default colours

The display name is always `category·grade`: emergency (`green`) × special/high/ordinary, priority (`priority`) × special/high/ordinary, normal (`normal`) × special/high/ordinary. Grade colours are used only on the panel grade badge and in the settings preview; they do **not** replace the state colours below.

| Setting key / `data-grade` | Display name | Default colour |
| --- | --- | --- |
| `greenSpecial` | `急诊·特级` | `#7F1D1D` |
| `greenHigh` | `急诊·高级` | `#DC2626` |
| `greenOrdinary` | `急诊·普通` | `#F97316` |
| `prioritySpecial` | `插队·特级` | `#6B21A8` |
| `priorityHigh` | `插队·高级` | `#C026D3` |
| `priorityOrdinary` | `插队·普通` | `#F472B6` |
| `normalSpecial` | `挂号·特级` | `#1E3A8A` |
| `normalHigh` | `挂号·高级` | `#2563EB` |
| `normalOrdinary` | `挂号·普通` | `#64748B` |

### The seven display states and their default state colours

| State | When it appears | Default state colour | Panel state word (never colour alone) |
| --- | --- | --- | --- |
| called & running `running` | ticket called, executing (normal category) | `#5686fe` blue | `运行中` |
| waiting `waiting` | waiting with ≥2 tickets ahead | `#7c5cff` violet | `第3位` |
| almost called `near` | waiting and among the next `L - R` tickets that can start immediately (`L` = doctor seats, `R` = running tickets; `1` following ticket when idle with `L=1`) | `#e08a1e` amber | `即将到号` (breathing pulse by default) |
| emergency green `green` | an emergency-category ticket waiting or running | `#d93f3f` emergency red | `急诊绿通` / `绿通运行中` |
| priority cut-in `priority` | a priority-category ticket waiting or running (below emergency, above normal) | `#d946ef` magenta | `优先插队` / `优先` / `优先运行中` |
| parked `paused` | displaced by a higher-priority ticket, waiting to resume | `#8a8f98` grey | `暂挂` |
| stopped clinic `suspended` | ticket parked in the clinic's stop list until `queue_resume` reissues it | `#7089a3` slate blue | `已停诊` |

Colour is only a helper: every state also carries ticket text, a panel state word and a distinct shape. State colours and the 9 grade colours are all `--bw-q-*` CSS variables (grade colours such as `--bw-q-green-special`), each can be overridden in settings.

### The sidebar group panel 「排号叫号中」

While queue integration and "show group" are on, an independent panel is inserted at the **very top** of each workspace-group list (no official session row is moved, and no React nodes are fought over). The panel no longer depends on the queue state being reachable or on `rows.length > 0`: an empty queue, a transition from tickets to none, a refresh instant, a brief request failure, or a temporarily absent group-list parent does not unmount an already mounted panel. The group header and gear stay put so the panel never flickers away and back:

- header: group name (default `排号叫号中`, editable, ≤40 chars), total ticket count (possibly `0`), gear button (opens settings);
- board line: `正在叫号：A003 整理发布说明 · 共 5 号`; with multiple running tickets all are listed, joined by `、`, followed by ` · 坐诊位 R/L`, e.g. `正在叫号：A018 接续 · A019 修复 · 共 20 号 · 坐诊位 2/3`. Without a running ticket it reads `暂无运行中的号 · 共 N 号`; with no tickets `暂无排队号 · 等待新任务`; while the clinic is stopped (`clinicClosed`) it reads `停诊中 · 已停诊 N 个号` instead, and a `.bw-queue-clinic-banner` above the list explains: with running tickets, all are listed as `正在运行的 A003、A004 会跑完本轮后停止；恢复出诊后停诊号按原档位重新发号`; otherwise `不叫新号、暂不受理挂号；恢复出诊后停诊号按原档位重新发号`;
- empty state: when no tickets exist, the list area shows `队列暂无正在运行或等待的号` (`.bw-queue-empty`) instead of hiding the panel; the empty signature is stable, so repeated polling does not rebuild the DOM;
- entries: in-queue rows are ordered by category first (`green` emergency > `priority` > `normal`), then by grade (`special` > `high` > `ordinary`), then state weight; stopped-clinic rows (`state: "suspended"`) are always pinned to the very bottom and never compete for position in the active list. Each row is **one rounded colour bar** (`.bw-queue-item`) whose background and outline take the row's state colour `--bw-qtone` (emergency-green `green` rows are a solid `--bw-q-green` bar with white text). Inside the bar: a merged prefix (`.bw-queue-item-prefix`: ticket + grade + state — full `A020 挂号·普通 运行中`, `A022 挂号·普通 排队中·第3位`; short `A020 挂普 运行中`, `A022 挂普 第3位`; the `改诊` / `转线` tags also sit in the prefix with tooltips beginning `改诊自 Axxx · ` / `转线自 Axxx · `), then the summary, then the waited / elapsed time (stopped rows show `已停诊`); clicking an entry jumps to that session; the `×` on the right cancels that ticket (confirm dialog first, then `POST /@duma520/dsh-queue/api/cancel`); the prefix length follows the existing 「号牌文字」 setting (full / short), with no separate switch;
- the native session rows stay where they are; a ticket pill is only appended after the title and the row height does not change; rows carry `data-queue-state` and `data-queue-grade`, panel entries carry `data-state` and `data-grade`.

The existing promotion order of workspace groups is unchanged; the panel itself sits first via `order: -5`.

### Ticket pill

A queued session row gets a small pill after its title reading ticket + `category·grade` in full: `A005 挂号·普通`, `A007 急诊·特级`, `A006 插队·普通`, `A003 挂号·高级`, etc. Switching the **「号牌文字」** setting to **简称** turns the same pills into two characters: `A005 挂普`, `A007 急特`, `A006 插普`, `A003 挂高` (category initial `急/插/挂` + grade initial `特/高/普`; all nine are `急特/急高/急普`, `插特/插高/插普`, `挂特/挂高/挂普`), taking less width in the calling display. The switch applies to the session-row pill, its tooltip, the sidebar panel's grade badge and the nine grade-colour preview chips in settings; the panel's 「正在叫号」 summary, live state words (position / running / parked) and state colours are untouched. **In short mode, the sidebar panel's grade badge (e.g. 「挂普」) takes its background, outline and text colour from the row's own ticket/state colour (blue = running, orange = almost called, purple = waiting, red = emergency, …) instead of always showing the grey-blue ordinary grade colour; full mode still uses the nine-grade palette.** Old tickets without `grade` show 普通 (short 普). The pill is removed when the session leaves the queue or the master switch is off. The pulse applies only to an "almost called" ticket, respects `prefers-reduced-motion`, and can be turned off separately.

### Settings dialog and fields

Two entry points: the **「排队叫号设置…」** button at the bottom of the archive dialog (always available, even with the queue group hidden), and the gear button in the queue panel header. Every change is saved **live** (optimistic update, then `POST /busy-workspace/api/settings`; on failure the dialog shows 「设置保存失败：…」 and re-reads the server value). There is no manual Save button.

```json
{
  "queueIntegration": true,
  "queueGroupEnabled": true,
  "queueGroupTitle": "排号叫号中",
  "queueLabelStyle": "full",
  "queueShowTicket": true,
  "queueShowWaitTime": true,
  "queueNearPulse": true,
  "queuePollMs": 2000,
  "queueColors": {
    "running": "",
    "waiting": "",
    "near": "",
    "green": "",
    "priority": "",
    "paused": "",
    "suspended": "",
    "greenSpecial": "",
    "greenHigh": "",
    "greenOrdinary": "",
    "prioritySpecial": "",
    "priorityHigh": "",
    "priorityOrdinary": "",
    "normalSpecial": "",
    "normalHigh": "",
    "normalOrdinary": ""
  }
}
```

| Field | Default | Meaning |
| --- | --- | --- |
| `queueIntegration` | `true` | master switch; off stops polling and clears every pill and the panel |
| `queueGroupEnabled` | `true` | show the 「排号叫号中」 panel at the top of the sidebar group list |
| `queueGroupTitle` | `"排号叫号中"` | panel title; trimmed, ≤40 chars, empty falls back to the default |
| `queueLabelStyle` | `"full"` | grade wording on pills and the calling panel: `"full"` = `急诊·特级` (4 characters), `"short"` = `急特` (category initial + grade initial); it also sets the panel prefix length (full `A020 挂号·普通 运行中`, short `A020 挂普 运行中`); only those two values are accepted, anything else falls back to `"full"`; an old `settings.json` without the key defaults to `"full"` |
| `queueShowTicket` | `true` | append the ticket pill to queued session rows |
| `queueShowWaitTime` | `true` | show waited / elapsed time in panel entries (`45秒` / `3分` / `1小时5分`) |
| `queueNearPulse` | `true` | breathing pulse on "almost called" pills; reduced-motion always wins |
| `queuePollMs` | `2000` | poll interval in ms, clamped to `500`–`10000`, non-numeric falls back to 2000 |
| `queueColors.running` / `waiting` / `near` / `green` / `priority` / `paused` / `suspended` | `""` | seven state-colour overrides, only `#RRGGBB` (lower-cased), empty means the default state colour (`suspended` defaults to `#7089a3`); invalid values fall back to empty |
| `queueColors.greenSpecial` / `greenHigh` / `greenOrdinary` | `""` | emergency category × special/high/ordinary grade colour; empty means the default `#7F1D1D` / `#DC2626` / `#F97316` above |
| `queueColors.prioritySpecial` / `priorityHigh` / `priorityOrdinary` | `""` | priority category × special/high/ordinary grade colour; empty means the default `#6B21A8` / `#C026D3` / `#F472B6` above |
| `queueColors.normalSpecial` / `normalHigh` / `normalOrdinary` | `""` | normal category × special/high/ordinary grade colour; empty means the default `#1E3A8A` / `#2563EB` / `#64748B` above |

When an old `settings.json` lacks the new queue keys (including `suspended`), Host normalisation fills them with empty strings, which the client resolves to the default palette above; the pre-existing state colours are untouched; a missing `queueLabelStyle` likewise normalises to `"full"`. The dialog has two groups, "状态颜色" (seven state colours, including 「停诊号（灰蓝）」) and "等级颜色（类别 × 等级）" (nine grade colours), each with a live preview (grade previews show all 9 badges such as `A007 急诊·特级`, or `A007 急特` in short mode). The 「号牌文字」 row offers **全称 / 简称** segmented buttons (`aria-pressed` marks the active one, clicking saves immediately). Each toggle is a label row with a button switch (`role="switch"`); the title and poll inputs commit on blur or Enter; each colour row offers a picker, a hex input and "恢复默认". The footer has **「恢复排队默认值」** (resets only the queue fields above, leaving intensity and hold durations alone; `queueLabelStyle` returns to `"full"`) and **「完成」**. `Esc`, backdrop click or `×` closes the dialog.

**Doctor seats (simultaneous tasks):** the same dialog adds a 「同时运行的任务数（坐诊位）」 number field (any positive integer, no fixed upper limit; commits on blur or Enter). It is **not** a `settings.json` field: it calls the queue's `POST /@duma520/dsh-queue/api/config { doctorCount }` and reloads queue state. Raising it starts waiting tickets immediately; lowering it never interrupts running tickets and waits until running drops below the new cap before dispatching more. Save failures show 「坐诊位保存失败：…」 and keep the old value. A hint shows the current running/cap count (e.g. 「当前 2/3 在运行；调小不会打断正在运行的任务」).

**Limits:** panel entries come from polling and lag by at most one `queuePollMs`; a cancellation disappears only after the queue API answers. If the sidebar has no workspace-group node at all on startup, there is no parent to insert the panel into; once a panel is mounted, a temporary loss of that parent does not unmount it. `data-state` is only written on session rows and panel entries, never on the official status dot; grade information uses the separate `data-grade` / `data-queue-grade` attributes. The feature relies on DSH 0.4.0's `sidebar.workspaces` DOM (the group-list parent), the `shell.overlay` seat and `/plugins` client loading; a future DSH change to those contracts may need a follow-up.

## How it works

The plugin reads `data-state` from the status dot the Harness already renders on every session row. That attribute is the official contract and carries exactly four values, straight from the Harness's own `sessionStatuses` / `sessionNode` derivation and in its own priority order: `warning` (waiting on you, outranking everything) → `ongoing` (running) → `done` (completed, unread) → `idle`.

Those four states cannot express **"I came back for the result"**, so the plugin keeps its own **attention phase** on top of them. The only extra information is whether the user has acknowledged the row, and whether the user is currently sitting on it — and neither needs persisting, because the Harness already stores the acknowledgement.

The transitions, which are the whole of `assess()`:

- `warning` → **waiting**; never age-gated, because it is blocking.
- `ongoing` and younger than `staleRunMinutes` → **running**; otherwise **interrupted** (marked red, not promoted).
- `done` and younger than `unreadHoldMinutes` → **finished (unread)**; older, entirely quiet.
- `done → idle` — which is exactly what opening a session does — → **seen**. While that row is also selected, its dwell clock is restarted on every pass, so reading never loses its place; the `seenHoldMinutes` countdown only begins once the user moves on.

Three selector details are load-bearing:

- **The status read is pinned to the dot's own node.** A row's leading 16px cell renders *either* the status dot *or* a `sidebar.session.row.leading` seat contributed by another plugin, so the lookup requires the primitive's `aria-hidden` marker and restricts the value to the four session states. Without that, a foreign element carrying a `data-state` (the installer's `error` mark, say) can be misread as the session's status. A session row itself never carries `error`.
- **The subagent count comes from the row's hidden status label**, and the unit is taken from that same label (`子智能体` / `subagent(s)`), so the chip is localized by construction rather than by the plugin shipping translations.
- **The relative-time label is read back.** It is a direct child of the row, and parsing it is what makes every age decision above decidable. A row waiting on the user shows the pending kind there rather than an age and parses to null — which is correct, since a waiting row is never judged by age; that same word is reused as the workspace badge text.

Promotion uses CSS `order` on a flex list column. The official list is a plain block scroller, so the plugin first marks the **parent element of the workspace groups** and lets CSS turn that into a flex column; reordering nodes directly would fight React, whereas an `order` value is a purely presentational hint the renderer never reads back. **Ranking rides the same mechanism**: groups tagged `data-busy-rank` 4/3/2/1 receive `order: -4/-3/-2/-1`, so the most urgent is always first. A list with nothing promoted is left untouched.

**A header outlives the rows it speaks for.** The official list keeps five idle sessions on screen per workspace and holds the rest behind an overflow row, so a session that finished while you were away can be one of the held ones — and then no visible row can say the workspace is worth opening. Two things cover that:

- **The header is raised to the rows' weight.** A workspace whose list is holding rows back is marked `data-busy-held`, and its header stops being a summary: it takes the same fill, the same ring and the same bar weight a marked session row uses, because it is no longer standing in front of anything the user can see. The colour moves onto the folder glyph too, which is the one shape on the row that is not text. A collapsed sub-workspace tree — the official row is a `treeitem` and sets `aria-expanded` itself — is treated the same way, for the same reason.
- **The last phase is remembered.** Each workspace's most recent phase is kept under its official `workspace:<id>` row key, on the same `unreadHoldMinutes` clock an unread completion is held for, so a completion that arrived while its row was still visible is still announced after the row is taken away. Nothing is invented: a workspace that never reported a phase keeps none, and one that leaves the list takes its memory with it.

**Interrupted (red) is a derived state.** No session-row field reports a failure, so the plugin reads "the dot still says `ongoing` but the last activity is older than `staleRunMinutes`" as a run that died, and draws it red rather than continuing to claim it is live. Such a row does not promote its workspace either, so the list never reorders itself for a stale mark from days ago.

Motion respects `prefers-reduced-motion`: users who ask for less motion keep every state indication and lose only the movement.

## Verification

`npm test` runs 99 checks over both halves with no browser and no Harness: settings normalisation on the Host side (including the ranges of the three new durations, the queue integration settings, the `queueLabelStyle` enum and all 16 colour keys), the module/selector/styling/runtime contracts on the client side, the **attention model's behaviour**, and the queue pure functions (multi-doctor near marking for the next `L - R` tickets with old-snapshot fallback to one seat, seven-state mapping, 9-grade default palette and old-ticket fallback, `category·grade` ticket text, nine short-label mappings and previews, the short-badge-follows-row-state-colour style contract, duration formatting, category→grade→state stable ordering, stopped-clinic rows pinned last, plus the multi-running board/banner and seat-setting UI contracts, and the merged-bar panel contract with long/short prefix wording driven by `queueLabelStyle`).

The strongest group is behavioural: the checks lift the real bodies of `assess` / `ageOf` / `subagentsOf` and friends out of `lib/client.js` by brace matching, evaluate them, and feed them mutable synthetic rows (a status dot, a relative-time label, a selection, a hidden subagent label) — then walk a row through its whole lifecycle the way a user would. Those assert:

- **opening a finished session keeps it promoted** (`done → idle` yields the seen phase rather than disappearing) — the core of this fix;
- **staying on that row for twelve minutes keeps it promoted** (the dwell clock keeps restarting);
- leaving it leaves a 15-minute dwell, after which it releases;
- an unopened completion is held 8 hours, while 9-hour, 11-day and 3-month-old ones are entirely quiet;
- a row claiming to run but silent for 7 hours becomes interrupted with `rank = 0` (not promoted), while 5 hours is still running;
- the age parses in both shipped locales, and `3mo` is never read as minutes;
- waiting is never age-gated, and the official word is surfaced (`待审批` / `Approval`);
- the subagent chip assembles in both locales (`3 子智能体` / `2 subagents`);
- a foreign element carrying `data-state="error"` / `"failed"` is **not** read as a session state.

**The checks are not vacuous**: mutating the fix away (deleting the `done → idle` branch) makes **exactly those 4 retention checks fail while the other 55 still pass** — so they are pinned to the behaviour, not to a restatement of it.

The styling checks assert the invariants stated above — no bare hex outside a token fallback, no `border` on a marked row, selection drawn from its own family and never from a status tone, motion bound to the running phase alone, reduced motion keeping the states, all five status weights taken from the dot's own tokens, the full set of rank `order` rules, the badge counting only the phase it names, and the list container not depending on `role="tree"`.

Finally the **real `paint()` runs against a real DOM**: six workspaces are laid out in the **reverse** of their urgency order, two paint passes run (the second after flipping a row from `done` to `idle` and selecting it, i.e. simulating the user opening the result), and the result is read back — the rendered order is waiting (-4) → running (-3) → unread (-2) → seen (-1) → the two rank-0 groups keeping DOM order; the seen row's bar measures opacity 0.42 at `rgb(18,183,106)`; the "3 子智能体" chip resolves from the official hidden label; a stale completion's bar and surface are fully transparent; and every row is still 32px tall.

The client half is also exercised in a real Web GUI: the module is loaded through the official `__ModuleLoader__` contract, `apply()` runs against a stub context, and the observer is driven with real `data-state="ongoing"` → `"done"` transitions, asserting that the workspace mark, the row mark, and the settle mark are set and cleared in that order. A 200px-wide sidebar is used as a pressure test to confirm the title plus badge do not overflow.

## Compatibility

DeepSeek Harness gates a plugin **itself**, and it does so through
`peerDependencies`, not through `engines.dsh`: before importing a plugin it
compares every `@deepseek-ai/dsh` / `@deepseek-ai/dsh-*` peer against the running
runtime version with `semver.satisfies(range, { includePrerelease: true })`. A
plugin that declares no such peer is not checked at all. This fork declares a
single range that matches the DSH 0.4.0 line it was adapted for (same value in
`dsh.engines.dsh` and `peerDependencies["@deepseek-ai/dsh"]`):

```
>=0.4.0-alpha.1 <0.5.0-0
```

| | |
| --- | --- |
| Harness | **0.4.0-alpha.1 and later, below 0.5.0** — the DSH 0.4.0 line. Older versions (including 0.3.x and the upstream 0.1.x/0.2.x lines) and 0.5.0+ are refused loudly, with the profile's `skippedBundles` entry and the `dsh plugin allow-version …` command to override it deliberately |
| Verified locally | developed and loaded against DSH `0.4.0-alpha.1`; all local-fork features (local-only archive, queue integration, 1.8.0-compat.2 panel) were exercised on that line |
| Verified offline | `npm test` (`node test/run.mjs`) — 99 checks, 0 failed; needs neither Harness nor browser |
| Declared, not yet exercised live | other `0.4.x` builds not explicitly run (for example `0.4.0-rc.*`, later `0.4.x` releases) |
| Surface | Web GUI sidebar (`sidebar.workspaces`) |
| Themes | Any theme defining the standard `--dsw-alias-*` tokens |
| Conflicts | None known. The plugin owns one style element and one settings file; it reads `@duma520/dsh-queue` state only when queue integration is enabled, and registers no official UI seat of its own |

**[docs/COMPATIBILITY.md](docs/COMPATIBILITY.md)** ([中文](docs/COMPATIBILITY.zh.md))
keeps the upstream 1.1.1 compatibility analysis (its version list and range
describe upstream's npm history, not this fork's gate). For this fork, the
declared range above and the behavior described in the local extension sections
are authoritative.

If a harness release changes one of the DOM contracts above, the failure mode is
silence rather than breakage — the sidebar simply looks stock. The plugin writes
only its own `data-busy-*` attributes on existing nodes and never reorders or
removes official rows; the only nodes it adds are its own ticket pill and queue
panel, and a failed paint pass is contained instead of propagating.

## Changelog

See [CHANGELOG.md](CHANGELOG.md). Version 1.1.0 is the revision that replaced
the single "busy" state with the five attention phases and the retention policy;
1.0.0 was the first release.

## FAQ

**Does it change my workspace order permanently?**
No. Promotion is purely visual. Your persisted order is never written, so the list returns to your arrangement as soon as the work stops.

**I clicked a finished session to read the result — does it fall out of the promoted band?**
No, and that is the core defect this revision fixes. Opening it only turns "unread" into "seen", and it stays where it is; for as long as you are sitting on that row it stays, however long you read; the 15-minute dwell begins only once you move away. The Harness clears its own `completionUnread` flag the instant you open a session, so this is something the plugin has to remember for itself.

**Why did the session I finished three days ago stop notifying me?**
Because the official `done` means "completion unread" and never expires on its own, so a three-day-old completion still reads as `done` upstream. The plugin ages it out using the label the row already displays (8 hours by default). Raise `unreadHoldMinutes` to keep completions around longer.

**Why is one row red, and where does that red come from?**
Session rows have no failure field — the Harness gives a row four states and `error` is not one of them. The red is therefore derived: the dot still says `ongoing` while the row's last activity is older than `staleRunMinutes` (6 hours by default), which is a run that died rather than one that is live. Such a row does not promote its workspace either. If you would rather those stale records were entirely silent — no red at all — remove the `interrupted` rules from `lib/client.js`.

**Why do all three "waiting on you" kinds share one amber?**
Because they are one situation: blocked on you. Splitting them into three hues would only make the palette something to re-learn, so the plugin distinguishes them by **word** instead — the badge shows the official 待审批 / 计划待审 / 待回答 (Approval / Plan review / Answer), so you can see what is actually being asked.

**Why do running subagents not get their own colour?**
Because they are not a state, they are a quantity. The Harness renders "N subagents running" as a hidden label, and the plugin turns it into a small chip on the running row; giving a number its own hue would lengthen the palette without adding meaning.

**What have the revisions fixed, in order?**
First: the original scoped both promotion and the workspace-header treatment to `[class*="_list"][role="tree"]`. The official sidebar session list renders no `role="tree"` — that role belongs to an unrelated JSON viewer — so the selector matched nothing and **promotion and header tinting never ran at all**; only the session-row highlight worked. The list container is now reached as the parent element of the workspace groups, which depends on no class name, no hash, and no ARIA contract. Second: a `data-state="error"` red rule was treated as a session state, which no session row can carry, and the status lookup was unscoped enough to read a decoration another plugin had placed in the row's leading cell; values are now restricted to the official four and the primitive's own node is required. Third: the previous revision dropped the promotion as soon as a run ended and gated it on a hard 15-minute window, so **the moment you went to look at a result it vanished** — the retention model replaces the timer with the user's own behaviour, keeping the timer only as a backstop.

**Will it fight my theme?**
No. It defines no palette. It consumes your theme's tokens, so it inherits whatever you installed and stays correct when you switch themes.

**Does it slow the sidebar down?**
Marks are recomputed once per animation frame from a batched mutation observer, and only written when a value actually changes. The observer cannot drive itself, because it writes attributes it does not itself observe into a loop. A one-minute timer re-runs the same pass so that age-derived marks can expire without a DOM change; one minute is far finer than the windows it guards.

## Keywords

DeepSeek Harness · dsh plugin · dsh-plugin · cordis plugin · DeepSeek Web GUI · sidebar · workspace sidebar · session list · running session indicator · busy workspace · agent activity indicator · parallel agent monitoring · session status dot · pin active workspace · workspace sorting · theme adaptive · `--dsw-alias` tokens · Catppuccin · Nord · Dracula · Tokyo Night · Gruvbox · productivity · developer tooling

## License

MIT © 2026 baifagg
