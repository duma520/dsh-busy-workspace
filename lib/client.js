/**
 * Client half of dsh-plugin-busy-workspace.
 *
 * Why this is a DOM observer rather than a React component: the sidebar
 * session list already derives every fact this plugin needs. The official
 * workspace browser renders one `StateDot` per session row, and that primitive
 * carries its state as a `data-state` attribute. Reading it means this plugin
 * never re-derives activity from the transport, never races the official
 * projection, and cannot disagree with the dot the user already sees.
 *
 * ## The design problem
 *
 * A sidebar row has two jobs, and conflating them is what produced the bug this
 * version fixes:
 *
 * 1. **Status** — what is this session doing right now?
 * 2. **A way back** — I started something, walked away, and now I want to see
 *    what it produced.
 *
 * The official states describe (1) only. `done` is not "just finished" but
 * `completionUnread`, and that flag clears **the moment the session is opened**.
 * So a naive reading promotes a workspace while a run is going, drops it the
 * instant the run ends, and — if it does notice the completion — drops it again
 * the moment the user clicks the row to read the result. The row the user is
 * reading jumps out of the promoted band. That is the defect.
 *
 * ## The model: attention decays, it does not snap
 *
 * The plugin therefore keeps its own **attention phase** per row, derived from
 * the official state plus two things the official state cannot express: whether
 * the user has acknowledged the row, and whether the user is sitting on it.
 *
 * | Phase | Entered when | Colour | Promoted |
 * | --- | --- | --- | --- |
 * | `pending` | `warning` — approval / plan review / question | amber | yes, first |
 * | `running` | `ongoing` and recently active | blue | yes |
 * | `unread` | `done` — finished, never opened | green | yes, for `unreadHoldMinutes` |
 * | `seen` | was `unread`, then opened (`done` → `idle`) | green, muted | yes, while selected, then `seenHoldMinutes` |
 * | `interrupted` | `ongoing` but silent for `staleRunMinutes` | red | no |
 * | `idle` | anything else | — | no |
 *
 * Two properties make this behave the way the user expects:
 *
 * - **Reading the result never un-promotes the row.** Opening a completion moves
 *   it from `unread` to `seen`, which is still promoted. Its dwell clock only
 *   starts running once the user moves the selection elsewhere, because a row
 *   that is still selected keeps restarting that clock.
 * - **Nothing has to be persisted.** After a reload the official state is read
 *   again: a still-unopened completion is still `done` and is promoted by age,
 *   and an opened one is `idle` and stays quiet. The Harness already stores the
 *   acknowledgement, so the plugin does not have to.
 *
 * Promotion order is the urgency order above, so with several workspaces in the
 * band the one that is blocked on the user is always first.
 *
 * ## What is deliberately not a separate colour
 *
 * The three `warning` kinds (`approval`, `plan-review`, `question`) share one
 * amber family: they are all "blocked on you", and splitting them into three
 * hues would cost learnability for no gain. They are told apart by **word** —
 * the row's trailing label already says 待审批 / 计划待审 / 待回答, and the
 * plugin reuses that exact text in the workspace badge. Running subagents are
 * likewise not a colour but a count: the official row renders them as a hidden
 * label, which the plugin turns into a small chip on the running row.
 *
 * Every colour is read from the active theme's own tokens, and each one is the
 * token the matching status dot paints itself with, so a row and its dot can
 * never disagree.
 *
 * @module dsh-plugin-busy-workspace/client
 */
window.__ModuleLoader__.load({
  id: "@duma520/dsh-busy-workspace",
  factory: (require) => {
    const exports = {};
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    /** React is supplied by the Harness client runtime; slots receive plain components. */
    const React = require("react");
    const h = React.createElement;

    /** Stable Cordis plugin name; matches the Host half's `name` (the package name). */
    const name = "@duma520/dsh-busy-workspace";

    /**
     * Service names this plugin reads. `slots` contributes the header entry
     * and the archive dialog; `contextMenus` contributes the workspace-header
     * menu item. Both are already injected by the official workspace UI, so a
     * composition without a sidebar simply never renders the elements the
     * observer watches.
     */
    const inject = ["slots", "contextMenus"];

    /** Route the Host half serves; absent Host means the defaults below apply. */
    const SETTINGS_PATH = "/busy-workspace/api/settings";
    const ARCHIVE_PATH = "/busy-workspace/api/archive";

    /** 排队叫号插件（@duma520/dsh-queue）的只读状态与取消入口。 */
    const QUEUE_STATE_PATH = "/@duma520/dsh-queue/api/state";
    const QUEUE_CANCEL_PATH = "/@duma520/dsh-queue/api/cancel";
    const QUEUE_CONFIG_PATH = "/@duma520/dsh-queue/api/config";

    /**
     * 最近一次拉到的队列快照。只做展示用：busy-workspace 永远不改调度，
     * 队列由 dsh-queue 插件负责；接口不可达时 reachable=false，所有排队
     * 标记与分组自动隐藏，原功能不受影响。
     */
    const queueState = {
      rows: [],
      totals: { active: 0, paused: 0, waiting: 0, green: 0, reserved: 0, suspended: 0, total: 0 },
      clinicClosed: false,
      avgSeconds: 0,
      doctors: { limit: 1, running: 0 },
      inpatientDoctors: { limit: 1, running: 0 },
      updatedAt: 0,
      reachable: false,
      loaded: false,
    };
    const queueListeners = new Set();
    function emitQueue() {
      for (const listener of queueListeners) listener();
    }

    /** 排号叫号设置弹层的开关与一次性的操作错误。 */
    const queueUiState = { open: false, error: "" };
    const queueUiListeners = new Set();
    function emitQueueUi() {
      for (const listener of queueUiListeners) listener();
    }
    function openQueueDialog() {
      queueUiState.open = true;
      queueUiState.error = "";
      emitQueueUi();
      void loadQueue();
    }
    function closeQueueDialog() {
      queueUiState.open = false;
      queueUiState.error = "";
      emitQueueUi();
    }

    /**
     * 当前生效的设置。Host 读到的设置与弹层里的修改都写到这里；register()
     * 的绘制循环读它，弹层通过 useSettingsState() 订阅它。
     */
    const settingsState = { value: null, loaded: false, error: "" };
    const settingsListeners = new Set();
    function emitSettings() {
      for (const listener of settingsListeners) listener();
    }

    /**
     * Local workspace-archive state. The archive is a pure sidebar filter:
     * sessions and files are never deleted, and the list lives in the Host's
     * `archived-workspaces.json` so it survives reloads and restarts.
     */
    const archiveState = {
      entries: [],
      loaded: false,
      error: "",
      open: false,
      busyId: null,
    };
    const archiveListeners = new Set();

    function archiveSnapshot() {
      return {
        entries: archiveState.entries,
        loaded: archiveState.loaded,
        error: archiveState.error,
        open: archiveState.open,
        busyId: archiveState.busyId,
      };
    }

    function emitArchive() {
      for (const listener of archiveListeners) listener();
    }

    /** Mirrors `lib/index.js` DEFAULT_SETTINGS. */
    const DEFAULT_SETTINGS = {
      pinBusyWorkspaces: true,
      highlightRunningSessions: true,
      highlightBusyWorkspaceHeaders: true,
      notifyOnCompletion: true,
      intensity: 0.6,
      unreadHoldMinutes: 480,
      seenHoldMinutes: 15,
      staleRunMinutes: 360,
      queueIntegration: true,
      queueGroupEnabled: true,
      queueGroupTitle: "排号叫号中",
      queueLabelStyle: "full",
      queueShowTicket: true,
      queueShowWaitTime: true,
      queueNearPulse: true,
      queuePollMs: 2000,
      queueColors: {
        running: "",
        waiting: "",
        near: "",
        green: "",
        priority: "",
        paused: "",
        suspended: "",
        greenSpecial: "",
        greenHigh: "",
        greenOrdinary: "",
        prioritySpecial: "",
        priorityHigh: "",
        priorityOrdinary: "",
        normalSpecial: "",
        normalHigh: "",
        normalOrdinary: "",
      },
    };

    /** Mirrors `lib/index.js` NUMERIC_LIMITS. */
    const NUMERIC_LIMITS = {
      intensity: { min: 0, max: 1 },
      unreadHoldMinutes: { min: 0, max: 10080 },
      seenHoldMinutes: { min: 0, max: 1440 },
      staleRunMinutes: { min: 30, max: 10080 },
      queuePollMs: { min: 500, max: 10000 },
    };

    /** Mirrors `lib/index.js` STRING_LIMITS. */
    const STRING_LIMITS = {
      queueGroupTitle: { maxLength: 40 },
    };

    /**
     * 队列颜色键：前 6 个是状态色，后 9 个是「类别 × 等级」的等级色。
     * 状态色保留给 running/waiting/near 等行状态；等级色只用于等级徽章
     * 与设置预览，不替代状态色。
     */
    const QUEUE_COLOR_KEYS = [
      "running",
      "waiting",
      "near",
      "green",
      "priority",
      "paused",
      "suspended",
      "greenSpecial",
      "greenHigh",
      "greenOrdinary",
      "prioritySpecial",
      "priorityHigh",
      "priorityOrdinary",
      "normalSpecial",
      "normalHigh",
      "normalOrdinary",
    ];
    const QUEUE_STATE_COLOR_KEYS = QUEUE_COLOR_KEYS.slice(0, 7);
    const QUEUE_GRADE_COLOR_KEYS = QUEUE_COLOR_KEYS.slice(7);
    const QUEUE_COLOR_FALLBACK = {
      running: "#5686fe",
      waiting: "#7c5cff",
      near: "#e08a1e",
      green: "#d93f3f",
      priority: "#d946ef",
      paused: "#8a8f98",
      suspended: "#7089a3",
      greenSpecial: "#7F1D1D",
      greenHigh: "#DC2626",
      greenOrdinary: "#F97316",
      prioritySpecial: "#6B21A8",
      priorityHigh: "#C026D3",
      priorityOrdinary: "#F472B6",
      normalSpecial: "#1E3A8A",
      normalHigh: "#2563EB",
      normalOrdinary: "#64748B",
    };
    const QUEUE_COLOR_LABELS = {
      running: "叫号运行中",
      waiting: "排队等待",
      near: "即将到号",
      green: "急诊绿通",
      priority: "优先插队",
      paused: "被暂挂",
      suspended: "停诊号（灰蓝）",
      greenSpecial: "急诊·特级",
      greenHigh: "急诊·高级",
      greenOrdinary: "急诊·普通",
      prioritySpecial: "插队·特级",
      priorityHigh: "插队·高级",
      priorityOrdinary: "插队·普通",
      normalSpecial: "挂号·特级",
      normalHigh: "挂号·高级",
      normalOrdinary: "挂号·普通",
    };
    const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

    /** 队列展示用的状态标签与排序权重。 */
    const QUEUE_STATE_LABELS = {
      running: "运行中",
      waiting: "排队中",
      near: "即将到号",
      green: "急诊绿通",
      priority: "优先插队",
      paused: "暂挂",
      suspended: "已停诊",
    };
    const QUEUE_STATE_ORDER = { green: 0, priority: 1, running: 2, paused: 3, near: 4, waiting: 5, suspended: 6 };

    /** 类别归一：旧兼容值 green/priority/normal；缺省按 normal。 */
    function queueCategory(row) {
      if (row === null || typeof row !== "object") return "normal";
      if (row.priority === "priority") return "priority";
      // priority 字段为准；兼容只有旧 state:"green"、没有 priority 的快照。
      if (row.priority === "green" || row.state === "green") return "green";
      return "normal";
    }

    /** 等级归一：special/high/ordinary；旧票没有 grade 时按 ordinary 兜底。 */
    function queueGrade(row) {
      if (row === null || typeof row !== "object") return "ordinary";
      if (row.grade === "special") return "special";
      if (row.grade === "high") return "high";
      return "ordinary";
    }

    /** 是否住院 B 号（B 线）：以 line 字段为准，旧/缺省数据按门诊处理。 */
    function queueIsInpatient(row) {
      if (row === null || typeof row !== "object") return false;
      if (row.line === "inpatient") return true;
      if (row.line === "outpatient") return false;
      return /^B\d+$/.test(String(row.ticket ?? ""));
    }

    /**
     * 显示名：full 为「类别·等级」（如 急诊·特级、插队·普通、挂号·高级）；
     * short 为两字简称，第 1 字是类别首字（急/插/挂），第 2 字是等级首字（特/高/普），
     * 例如 急特、插普、挂高 —— 用于叫号显示时占位更少。
     */
    function queueGradeLabel(row, labelStyle = "full") {
      const category = queueCategory(row);
      const grade = queueGrade(row);
      const gradeLabel = grade === "special" ? "特级" : grade === "high" ? "高级" : "普通";
      if (queueIsInpatient(row)) return labelStyle === "short" ? `住${gradeLabel[0]}` : `住院·${gradeLabel}`;
      const categoryLabel = category === "green" ? "急诊" : category === "priority" ? "插队" : "挂号";
      if (labelStyle === "short") return `${categoryLabel[0]}${gradeLabel[0]}`;
      return `${categoryLabel}·${gradeLabel}`;
    }

    /** 等级色的设置键 / data-grade 属性值，如 greenSpecial。 */
    function queueGradeKey(row) {
      const category = queueCategory(row);
      const grade = queueGrade(row);
      const gradePart = grade === "special" ? "Special" : grade === "high" ? "High" : "Ordinary";
      // 住院 B 线只有三档、无类别区分：复用「挂号」三档色板，避免新增未配置的 CSS 变量。
      const palette = queueIsInpatient(row) ? "normal" : category;
      return `${palette}${gradePart}`;
    }

    /**
     * 给等待中的票标注是否「即将到号」。
     * 队列空闲（没有 running）时 ahead=0 和 ahead=1 会同时出现：前者是真正的下一号，
     * 后者只是排在它后面的第二号；只有前者显示「即将到号」，避免同时出现两个。
     * 有 running 时 ahead=1 才是紧挨着运行号的下一号。
     */
    function markQueueNear(rows, doctors) {
      const list = Array.isArray(rows) ? rows : [];
      const limit = Number.isInteger(doctors?.limit) && doctors.limit >= 1 ? doctors.limit : 1;
      const running = list.filter((r) => r !== null && typeof r === "object" && r.state === "running").length;
      let nearLeft = Math.max(1, limit - running);
      return list.map((row) => {
        if (row === null || typeof row !== "object" || row.state !== "waiting") return row;
        const near = nearLeft > 0;
        if (near) nearLeft -= 1;
        return { ...row, near };
      });
    }

    /** 归一快照里的坐诊位信息；旧版插件没有 doctors 时回退到 config 或 1。 */
    function normalizeQueueDoctors(payload) {
      const rows = Array.isArray(payload?.rows) ? payload.rows : [];
      const limit = [payload?.doctors?.limit, payload?.config?.doctorCount]
        .find((n) => Number.isInteger(n) && n >= 1) ?? 1;
      const running = Number.isInteger(payload?.doctors?.running) && payload.doctors.running >= 0
        ? payload.doctors.running
        : rows.filter((r) => r !== null && typeof r === "object" && r.state === "running").length;
      return { limit, running };
    }

    /** 住院 B 线的坐诊位信息；旧版队列插件没有 inpatient 字段时回退到 1。 */
    function normalizeInpatientDoctors(payload) {
      const rows = Array.isArray(payload?.rows) ? payload.rows : [];
      const inpatient = payload?.inpatient && typeof payload.inpatient === "object" ? payload.inpatient : null;
      const limit = [inpatient?.doctors?.limit, payload?.config?.inpatientDoctorCount]
        .find((n) => Number.isInteger(n) && n >= 1) ?? 1;
      const running = Number.isInteger(inpatient?.doctors?.running) && inpatient.doctors.running >= 0
        ? inpatient.doctors.running
        : rows.filter((r) => r !== null && typeof r === "object" && r.state === "running" && queueIsInpatient(r)).length;
      return { limit, running };
    }

    /** 队列展示状态：把 raw row 归一成 running / waiting / near / green / priority / paused。 */
    function queueDisplayState(row) {
      if (row === null || typeof row !== "object") return "waiting";
      if (row.state === "suspended") return "suspended";
      if (row.state === "running") {
        if (row.priority === "green") return "green";
        if (row.priority === "priority") return "priority";
        return "running";
      }
      if (row.state === "paused") return "paused";
      if (row.state === "green" || row.priority === "green") return "green";
      if (row.priority === "priority") return "priority";
      if (row.state === "waiting") {
        if (typeof row.near === "boolean") return row.near ? "near" : "waiting";
        // 兼容旧快照（没有 near 字段）：ahead=0 队首、ahead=1 前面只剩运行号。
        return typeof row.ahead === "number" && row.ahead <= 1 ? "near" : "waiting";
      }
      return "waiting";
    }

    function queueLongLabel(row) {
      const state = queueDisplayState(row);
      if (state === "green") return row?.state === "running" ? "绿通运行中" : "急诊绿通";
      if (state === "priority") return row?.state === "running" ? "优先运行中" : "优先插队";
      return QUEUE_STATE_LABELS[state] ?? "排队中";
    }

    function queueShortLabel(row) {
      const state = queueDisplayState(row);
      if (state === "suspended") return "已停诊";
      if (state === "waiting" && typeof row.position === "number") return `第${row.position}位`;
      if (state === "green" && row?.state === "running") return "绿通运行中";
      if (state === "priority") return row?.state === "running" ? "优先运行中" : "优先";
      return QUEUE_STATE_LABELS[state] ?? "排队中";
    }

    /**
     * 分组面板里「号 + 等级 + 状态」合并前缀所用的状态文字：
     * - short（简称 / 短条）沿用 queueShortLabel：「运行中」「即将到号」「第3位」「挂普」；
     * - full（全称 / 长条）用完整称呼：等级「挂号·普通」、状态「排队等待」；
     *   等待中的号仍把「第N位」带出来，因为排队位置对用户最关键。
     */
    function queuePanelStateLabel(row, labelStyle = "full") {
      if (labelStyle === "short") return queueShortLabel(row);
      const state = queueDisplayState(row);
      if (state === "waiting" && typeof row.position === "number") return `排队中·第${row.position}位`;
      return queueLongLabel(row);
    }

    /** 把毫秒格式化成紧凑的等待时长：45秒 / 3分 / 1小时5分。 */
    function formatQueueDuration(ms) {
      if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "";
      const seconds = Math.floor(ms / 1000);
      if (seconds < 60) return `${seconds}秒`;
      const minutes = Math.floor(seconds / 60);
      if (minutes < 60) return `${minutes}分`;
      const hours = Math.floor(minutes / 60);
      const rest = minutes % 60;
      return rest === 0 ? `${hours}小时` : `${hours}小时${rest}分`;
    }

    function queueTimeMs(row) {
      if (row.state === "running") return typeof row.elapsedMs === "number" ? row.elapsedMs : null;
      if (row.state === "suspended") return typeof row.suspendedMs === "number" ? row.suspendedMs : null;
      if (typeof row.waitedMs === "number") return row.waitedMs;
      if (typeof row.elapsedMs === "number") return row.elapsedMs;
      return null;
    }

    function queueSortCompare(a, b) {
      const saState = queueDisplayState(a);
      const sbState = queueDisplayState(b);
      // 停诊名单永远排在整个面板最后，不与在队号抢位置。
      if ((saState === "suspended") !== (sbState === "suspended")) return saState === "suspended" ? 1 : -1;
      // 先按类别（green > priority > normal），同类别按等级（special > high > ordinary）。
      const categoryOrder = { green: 0, priority: 1, normal: 2 };
      const gradeOrder = { special: 0, high: 1, ordinary: 2 };
      const ca = categoryOrder[queueCategory(a)] ?? 9;
      const cb = categoryOrder[queueCategory(b)] ?? 9;
      if (ca !== cb) return ca - cb;
      const ga = gradeOrder[queueGrade(a)] ?? 9;
      const gb = gradeOrder[queueGrade(b)] ?? 9;
      if (ga !== gb) return ga - gb;
      // 等待行沿用原状态权重：paused(3) 置于 near(4)/waiting(5) 之前。
      const ra = QUEUE_STATE_ORDER[queueDisplayState(a)] ?? 9;
      const rb = QUEUE_STATE_ORDER[queueDisplayState(b)] ?? 9;
      if (ra !== rb) return ra - rb;
      // 同级同状态保留服务端 /state 的既有顺序（Array#sort 稳定）。
      return 0;
    }

    /**
     * The states a session row's dot can carry in DSH 0.4.0, plus `idle` (no
     * mark). `error` is a failed run: `Rows.tsx` renders a red dot for it.
     */
    const KNOWN_STATES = new Set(["ongoing", "warning", "done", "error", "idle"]);

    /**
     * The attention phases, each with the attribute value it writes, the
     * promotion rank it earns, and the badge word it contributes.
     *
     * A higher rank is more urgent and sorts first. Rank 0 means the row is
     * marked but does not promote its workspace — which is how a stale run gets
     * reported without dragging a days-old workspace back to the top.
     */
    const PHASE = {
      pending: { mark: "pending", rank: 4, label: "待处理" },
      running: { mark: "running", rank: 3, label: "运行中" },
      unread: { mark: "unread", rank: 2, label: "已完成" },
      seen: { mark: "seen", rank: 1, label: "已查看" },
      interrupted: { mark: "interrupted", rank: 0, label: "已中断" },
      idle: { mark: null, rank: 0, label: "" },
    };

    /**
     * The official session row, workspace group, and status-dot selectors.
     *
     * The class names carry a build-time hash prefix produced by the CSS-module
     * loader, so they are matched by their stable suffix rather than in full.
     * The primitive's own attributes are the real contract.
     *
     * Four details are load-bearing:
     *
     * - `statusDot` requires `aria-hidden="true"` and is filtered against
     *   {@link KNOWN_STATES}. A row's leading 16px cell renders *either* the
     *   status dot *or* a `sidebar.session.row.leading` seat contributed by
     *   another plugin, so a bare `[data-state]` lookup can read a foreign
     *   decoration — including an `error` value, which no session row carries.
     * - `leading` scopes the hidden status labels. The official row renders its
     *   status words into `visuallyHidden` spans *inside* the leading cell, and
     *   the class suffix alone is used by other CSS modules elsewhere in the
     *   app, so the lookup is scoped to the row's own cell.
     * - `time` is the row's relative-time label (or, for a row waiting on the
     *   user, the pending kind). It is a direct child, hence the `:scope >`.
     * - `selected` reads the official selection from `aria-selected`, which is
     *   the accessibility contract rather than a hashed class.
     *
     * There is deliberately no selector for the *list container*. An earlier
     * version scoped every group query to `[class*="_list"][role="tree"]`, but
     * the official session list renders no `role="tree"` — that role belongs to
     * an unrelated JSON viewer — so the selector matched nothing and both the
     * promotion and the workspace-header treatment silently never ran. The list
     * is now reached as the group's own parent element.
     */
    const SELECTOR = {
      group: '[class*="_groupSection"]',
      projectRow: '[class*="_projectRow"]',
      sessionRow: '[class*="_sessionRow"]',
      title: '[class*="_title"]',
      leading: ':scope > [class*="_slot"]',
      hidden: '[class*="_visuallyHidden"]',
      /*
       * DSH 0.4.0 wraps the time label in a `rowResting` cell, so it is no
       * longer a direct child of the row. Both lookups stay scoped to the
       * row's own leading cell: `error` is now a legitimate session state, so
       * a bare `[data-state]` lookup could pick up another plugin's seat.
       */
      time: ':scope > [class*="_rowResting"] > [class*="_time"]',
      statusDot: ':scope > [class*="_slot"] > [data-state][aria-hidden="true"]',
      /*
       * The official overflow control, present only while the workspace is
       * holding session rows back. It carries its own stable row key, so the
       * lookup survives the hashed class rename this selector would otherwise
       * depend on.
       */
      overflow: '[data-row-key^="overflow:"]',
      header: '[data-row-key^="workspace:"]',
    };

    /** Marks a workspace group that holds a session worth showing. */
    const BUSY_ATTR = "data-busy-workspace";
    /** Marks the list container that must become a flex column for `order` to bite. */
    const LIST_ATTR = "data-busy-list";
    /** The promotion rank of a group; `0` means it does not promote. */
    const RANK_ATTR = "data-busy-rank";
    /** Carries the number of rows the header badge is speaking for. */
    const COUNT_ATTR = "data-busy-count";
    /** Set when more than one row is behind the badge, so it can name the count. */
    const MULTI_ATTR = "data-busy-multi";
    /** The badge word: the official pending kind when there is one, else the phase label. */
    const LABEL_ATTR = "data-busy-label";
    /** The dominant phase of a header, which selects its colour family. */
    const STATE_ATTR = "data-busy-state";
    /** The attention phase of a session row. */
    const MARK_ATTR = "data-busy-session";
    /** The running-subagent chip text, present only while subagents run. */
    const SUBAGENT_ATTR = "data-busy-subagents";
    /** Attribute carrying the settle animation state (`true` while playing). */
    const SETTLED_ATTR = "data-busy-settled";
    /** Root attribute exposing the resolved intensity for CSS to scale against. */
    const INTENSITY_ATTR = "data-busy-intensity";
    /**
     * Set on a workspace whose session list is currently holding rows back, so
     * CSS can raise the header to the weight of the rows it stands in for.
     */
    const HELD_ATTR = "data-busy-held";
    /** Set on a workspace group the user archived locally, so CSS hides it. */
    const ARCHIVED_ATTR = "data-busy-archived";

    /** Style element identity, so a reload replaces rather than duplicates it. */
    const STYLE_ID = "dsh-plugin-busy-workspace/css";

    /**
     * The plugin's stylesheet.
     *
     * Colour roles — every one is the token the matching status dot paints
     * itself with, which is what keeps a row and its dot reading as one signal
     * instead of two colours that almost match:
     *
     * - `--bw-running`     `--dsw-static-deepseek-450`          the `ongoing` spinner
     * - `--bw-waiting`     `--dsw-alias-state-warn-primary`     the `warning` dot
     * - `--bw-done`        `--dsw-alias-state-success-primary`  the `done` dot
     * - `--bw-interrupted` `--dsw-alias-state-error-primary`    the failure colour
     *
     * One grammar serves every phase: a phase declares `--bw-tone` (plus, for
     * the acknowledged completion, a `--bw-fade` that cools it down), and the
     * shared rules below are written once against those variables. A phase
     * therefore cannot drift out of the grammar by being styled somewhere else.
     *
     * The fallback chain deliberately stops at a literal rather than falling
     * through to `--dsw-alias-brand-primary`: in the default theme that token
     * resolves to near-black, so a missing running token would paint the
     * highlight as a black block.
     *
     * Hierarchy: the signal is carried by things that have a shape — a solid 3px
     * bar on the leading edge, and the header badge that names the state — with
     * the surface tint backing them up. An earlier version expressed "running"
     * mostly as a blue title, but the official row title is *already* blue, so
     * that signal did not exist.
     *
     * **Selection is a fifth, independent hue.** It is a violet composed from
     * the theme's own bright tokens, because the palette ships no fifth hue and
     * a selected row that borrows a status colour is indistinguishable from a
     * plain running one. See the selection rules in section 2.
     */
    const CSS = `
:root {
  --bw-intensity: 0.6;
  --bw-running: var(--dsw-static-deepseek-450, #5686fe);
  --bw-waiting: var(--dsw-alias-state-warn-primary, #e08a1e);
  --bw-done: var(--dsw-alias-state-success-primary, #12b76a);
  --bw-interrupted: var(--dsw-alias-state-error-primary, #d93f3f);
  --bw-settle: var(--dsw-alias-state-success-primary, #12b76a);

  --bw-bar-width: 3px;
  /*
   * The bar and the badge carry the signal; the fill only backs them up, and
   * is scaled by intensity so the settings slider still means something.
   */
  --bw-fill-alpha: calc(var(--bw-intensity) * 0.16);
  --bw-ring-alpha: calc(0.30 + var(--bw-intensity) * 0.28);
  --bw-fade: 1;
  --bw-title-mix: 82%;

  /*
   * Selection is a bright hue, in the same family of treatments as the four
   * statuses: a saturated colour laid down as a pale tint, not a neutral wash.
   * The first attempt used the Harness's own selection neutral
   * (--dsw-alias-interactive-bg-hover-accent), which is a dark navy at 14% and
   * therefore reads as a grey block next to the status rows — the opposite of
   * what a selected row should look like.
   *
   * The palette ships no fifth hue (amber, blue, deepseek, green, neutral and
   * red are all of them), so selection is composed from two of the theme's own
   * bright tokens: the running blue and the failure red. Mixed at roughly two
   * to one that lands on a violet — by construction none of the four status
   * hues, and still derived from the theme rather than pinned to a literal.
   *
   * Override --bw-selection (and --bw-selection-ring) to retune it, or set both
   * to a literal if you want a fixed accent.
   */
  --bw-selection: color-mix(in srgb, var(--bw-running) 65%, var(--bw-interrupted));
  --bw-selection-ring: color-mix(in srgb, var(--bw-selection) 52%, transparent);
}

/* ---------------------------------------------------------------- *
 * 0. Colour families, one per attention phase
 * ---------------------------------------------------------------- */

/*
 * Declaring the tone once per phase and styling everything against it is what
 * keeps the families from drifting apart. The seen phase is the same green as an
 * unread completion with the volume turned down: the user has already read that
 * result, so the row is still present but visibly on its way out.
 */
[data-busy-session="running"]     { --bw-tone: var(--bw-running); --bw-title-mix: 82%; }
[data-busy-session="pending"]     { --bw-tone: var(--bw-waiting); --bw-title-mix: 86%; }
[data-busy-session="unread"]      { --bw-tone: var(--bw-done);    --bw-title-mix: 82%; }
[data-busy-session="seen"]        { --bw-tone: var(--bw-done);    --bw-title-mix: 46%; --bw-fade: 0.42; }
[data-busy-session="interrupted"] { --bw-tone: var(--bw-interrupted); --bw-title-mix: 86%; }

[data-busy-state="running"] { --bw-tone: var(--bw-running); }
[data-busy-state="pending"] { --bw-tone: var(--bw-waiting); }
[data-busy-state="unread"]  { --bw-tone: var(--bw-done); }
[data-busy-state="seen"]    { --bw-tone: var(--bw-done); --bw-fade: 0.6; }

/*
 * The fifth family: selection. It is declared here beside the others so the
 * whole colour system is readable in one place, but it is deliberately *not*
 * routed through --bw-tone — selection is not a status and must never inherit
 * one. --bw-selection and --bw-selection-ring are defined in :root above.
 */
/* ---------------------------------------------------------------- *
 * 1. Promotion, ordered by urgency
 * ---------------------------------------------------------------- */

/*
 * The official list is a plain block scroller, so data-busy-list is what turns
 * it into a flex column; until that attribute is present the rules below are
 * inert. The plugin sets it from JavaScript on the group's own parent element,
 * so nothing here depends on a hashed class name or on the list carrying an
 * ARIA role it does not have.
 *
 * Visual order is then expressed as order without touching the DOM: reordering
 * nodes directly would fight React's reconciliation, while an order value is a
 * purely presentational hint the renderer never reads back.
 */
[data-busy-list="true"] {
  display: flex;
  flex-direction: column;
}

/* Keep every row at its natural height; only the order may change. */
[data-busy-list="true"] > * {
  flex: 0 0 auto;
}

/* Rank 4 is the most urgent, so it sorts first; rank 0 is not promoted at all. */
[data-busy-list="true"] > [data-busy-rank="4"] { order: -4; }
[data-busy-list="true"] > [data-busy-rank="3"] { order: -3; }
[data-busy-list="true"] > [data-busy-rank="2"] { order: -2; }
[data-busy-list="true"] > [data-busy-rank="1"] { order: -1; }

/*
 * The header states the situation instead of hinting at it: a solid bar on the
 * leading edge plus a badge naming the state, both in the dominant phase's
 * colour family.
 *
 * While the rows it speaks for are on screen the header deliberately stays a
 * step below them — it is a summary, and two equally loud signals for one fact
 * read as clutter. But a workspace can be collapsed, and then the header is
 * *all* that is left: it is no longer summarising a visible row, it is the only
 * place the state can appear at all. So the tint is not fixed; the rule below
 * brings a collapsed header up to the weight a marked session row uses.
 */
[class*="_groupSection"][data-busy-workspace="true"] > [class*="_projectRow"] {
  position: relative;
  border-radius: 8px;
  background: color-mix(
    in srgb,
    var(--bw-tone) calc(var(--bw-fill-alpha) * 68% * var(--bw-fade)),
    transparent
  );
  box-shadow: inset 0 0 0 1px
    color-mix(in srgb, var(--bw-tone) calc(var(--bw-ring-alpha) * 70%), transparent);
  transition: background 160ms var(--ds-ease-in-out, ease),
              box-shadow 160ms var(--ds-ease-in-out, ease);
}

/* The bar sits inside the header's own leading padding, so no text moves. */
[class*="_groupSection"][data-busy-workspace="true"] > [class*="_projectRow"]::before {
  content: "";
  position: absolute;
  inset-inline-start: 0;
  top: 50%;
  translate: 0 -50%;
  width: var(--bw-bar-width);
  height: 20px;
  border-radius: 0 2px 2px 0;
  background: var(--bw-tone);
  opacity: var(--bw-fade);
}

/*
 * The badge. It is a flex item rather than an absolute overlay, so it can never
 * cover the folder icon, the title, or the hover actions; the title simply
 * truncates when the sidebar is narrow. The word comes from the phase the
 * workspace is speaking for — and for a workspace waiting on the user it is the
 * official pending kind, so the badge says 待审批 or 待回答 rather than a vague
 * "needs you".
 */
[class*="_groupSection"][data-busy-workspace="true"] > [class*="_projectRow"]::after {
  content: attr(data-busy-label);
  flex: none;
  display: inline-flex;
  align-items: center;
  height: 17px;
  padding: 0 7px;
  margin-inline-start: 2px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 650;
  letter-spacing: 0.2px;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  color: color-mix(in srgb, var(--bw-tone) 86%, var(--dsw-alias-label-primary, currentColor));
  background: color-mix(
    in srgb,
    var(--bw-tone) calc((13% + var(--bw-intensity) * 5%) * var(--bw-fade)),
    transparent
  );
}

[class*="_groupSection"][data-busy-workspace="true"]
  > [class*="_projectRow"][data-busy-multi="true"]::after {
  content: attr(data-busy-count) " 个" attr(data-busy-label);
}

/* The workspace label picks up the tone so the header reads as active. */
[class*="_groupSection"][data-busy-workspace="true"]
  > [class*="_projectRow"] [class*="_projectText"] {
  color: color-mix(in srgb, var(--bw-tone) 78%, var(--dsw-alias-label-primary, currentColor));
  font-weight: 600;
}

/*
 * The folder glyph is the one shape on a header that is not text, and the first
 * thing the eye lands on when scanning a collapsed list. It carries the family
 * colour too, so a workspace is identifiable from its icon alone.
 *
 * It is tinted whatever the collapsed state is: a coloured folder is a state
 * mark on the row itself, not a second summary competing with the rows below.
 */
[class*="_groupSection"][data-busy-workspace="true"]
  > [class*="_projectRow"] [class*="_folder"] {
  color: var(--bw-tone);
}

/*
 * When the rows go away, the header stops being a summary and becomes the row:
 * its fill, its ring and its bar all come up to the weights a marked session row
 * uses — same grammar, same voice, no new colour.
 *
 * Two different collapses can take the rows off screen, and both are read from
 * the official DOM rather than guessed:
 *
 * - the plugin's own data-busy-held mark, set on a workspace whose session
 *   list is holding rows back (read each pass from the official overflow
 *   control). This is the common case: the list keeps five idle sessions on
 *   screen and holds the rest behind "展开其余 N 个会话", so the visible rows no
 *   longer describe the workspace on their own.
 * - aria-expanded="false" on the header itself — a collapsed sub-workspace
 *   tree. The official control owns that attribute, so reading it needs no
 *   plugin state and cannot disagree with the arrow the user just clicked.
 *
 * (Backticks are avoided in this block on purpose: the sheet is a template
 * literal, so one would close it.)
 */
[class*="_groupSection"][data-busy-workspace="true"][data-busy-held="true"]
  > [class*="_projectRow"],
[class*="_groupSection"][data-busy-workspace="true"]:has(> [class*="_projectRow"][aria-expanded="false"])
  > [class*="_projectRow"] {
  background: color-mix(
    in srgb,
    var(--bw-tone) calc(var(--bw-fill-alpha) * 100% * var(--bw-fade)),
    transparent
  );
  box-shadow: inset 0 0 0 1px
    color-mix(in srgb, var(--bw-tone) calc(var(--bw-ring-alpha) * 100% * var(--bw-fade)), transparent);
}

/* The bar grows with the row so a collapsed header reads as one solid mark. */
[class*="_groupSection"][data-busy-workspace="true"][data-busy-held="true"]
  > [class*="_projectRow"]::before,
[class*="_groupSection"][data-busy-workspace="true"]:has(> [class*="_projectRow"][aria-expanded="false"])
  > [class*="_projectRow"]::before {
  height: 26px;
}

/* ---------------------------------------------------------------- *
 * 2. Session rows, one grammar for every phase
 * ---------------------------------------------------------------- */

/**
 * The surface is drawn with a box-shadow ring rather than a border. A border
 * would change the row's box size and shift every row below it by two pixels
 * the moment a session starts; a ring is painted outside the box model, so the
 * list never moves.
 */
[class*="_sessionRow"][data-busy-session] {
  position: relative;
  background: color-mix(
    in srgb,
    var(--bw-tone) calc(var(--bw-fill-alpha) * 100% * var(--bw-fade)),
    transparent
  );
  box-shadow: inset 0 0 0 1px
    color-mix(in srgb, var(--bw-tone) calc(var(--bw-ring-alpha) * 100% * var(--bw-fade)), transparent);
  transition: background 180ms var(--ds-ease-in-out, ease),
              box-shadow 180ms var(--ds-ease-in-out, ease);
}

/* Hovering a marked row deepens the tint instead of replacing it. */
[class*="_sessionRow"][data-busy-session]:hover {
  background: color-mix(
    in srgb,
    var(--bw-tone) calc(var(--bw-fill-alpha) * 145% * var(--bw-fade)),
    transparent
  );
}

/*
 * The bar is the load-bearing part of the signal: a solid 3px mark on the
 * leading edge, inside the row's own padding so it never overlaps the dot. It
 * is absolutely positioned because the row is a flex container — as a flow item
 * it would take width and shove the title sideways.
 */
[class*="_sessionRow"][data-busy-session]::before {
  content: "";
  position: absolute;
  inset-block: 5px;
  inset-inline-start: 0;
  width: var(--bw-bar-width);
  border-radius: 0 2px 2px 0;
  background: var(--bw-tone);
  opacity: var(--bw-fade);
  pointer-events: none;
}

/*
 * Only a live run moves. A pulse on the running bar is the plugin's one piece of
 * motion; waiting, finished and interrupted rows stay still, because they are
 * states rather than activity — and a red row that throbbed would read as an
 * alarm rather than a report.
 */
[class*="_sessionRow"][data-busy-session="running"]::before {
  animation: bw-breathe 2.4s var(--ds-ease-in-out, ease-in-out) infinite;
}

@keyframes bw-breathe {
  0%, 100% { opacity: calc(var(--bw-fade) * 0.6); }
  50%      { opacity: var(--bw-fade); }
}

/*
 * The title carries the phase colour. Weight is raised as well as colour, so
 * the mark survives a theme whose label colour is already close to the tone.
 */
[class*="_sessionRow"][data-busy-session] [class*="_title"] {
  color: color-mix(
    in srgb,
    var(--bw-tone) var(--bw-title-mix),
    var(--dsw-alias-label-primary, currentColor)
  );
  font-weight: 600;
}

/*
 * A running row also reports how many subagents it has in flight. The count
 * comes from the official hidden status label, and the chip is only rendered
 * while that label exists, so it can never show a stale number.
 */
[class*="_sessionRow"][data-busy-subagents]::after {
  content: attr(data-busy-subagents);
  flex: none;
  display: inline-flex;
  align-items: center;
  height: 15px;
  padding: 0 6px;
  margin-inline-start: 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  color: color-mix(in srgb, var(--bw-running) 78%, var(--dsw-alias-label-primary, currentColor));
  background: color-mix(in srgb, var(--bw-running) 11%, transparent);
}

/*
 * Selection is a separate channel from status, and it has its own hue instead
 * of borrowing one.
 *
 * This is the fix for "the selected row looks like a running row": a selected
 * row used to keep the official 6% neutral surface but draw its ring in the
 * status tone, while the status tone also coloured the bar and the title — so a
 * row that was both selected and running was blue in every channel and read as
 * just another running row.
 *
 * The surface and the ring are now drawn from --bw-selection at exactly the
 * same weights a status row uses for its own tone, so selection belongs to the
 * same family of treatments — a saturated hue laid down as a pale tint — while
 * being unmistakably not one of the four status hues. The status keeps the bar
 * and the title, which is what those two were always for. Selection therefore
 * looks the same whatever the row underneath is doing, and can never be
 * mistaken for a status.
 */
[class*="_sessionRow"][class*="_selected"] {
  background: color-mix(
    in srgb,
    var(--bw-selection) calc(var(--bw-fill-alpha) * 100%),
    transparent
  );
  box-shadow: inset 0 0 0 1px var(--bw-selection-ring);
}

/* Selection feedback deepens its own tint rather than swapping in a status hue. */
[class*="_sessionRow"][class*="_selected"]:hover {
  background: color-mix(
    in srgb,
    var(--bw-selection) calc(var(--bw-fill-alpha) * 150%),
    transparent
  );
}

/* ---------------------------------------------------------------- *
 * 3. The settle moment
 * ---------------------------------------------------------------- */

/*
 * One short pulse when a session leaves the running phase. The animation is
 * attached only while the attribute is present, and the attribute is removed on
 * animationend, so a re-render mid-animation cannot restart it.
 */
[class*="_sessionRow"][data-busy-settled="true"] {
  animation: bw-settle 1.1s var(--ds-ease-in-out, ease-out) 1;
}

@keyframes bw-settle {
  0% {
    background: color-mix(
      in srgb,
      var(--bw-settle) calc(var(--bw-intensity) * 42%),
      transparent
    );
    box-shadow: inset 0 0 0 1px
      color-mix(in srgb, var(--bw-settle) 62%, transparent);
  }
  100% {
    background: transparent;
    box-shadow: inset 0 0 0 1px transparent;
  }
}

/* A finished row flashes its title toward the settle colour, then returns. */
[class*="_sessionRow"][data-busy-settled="true"] [class*="_title"] {
  animation: bw-settle-title 1.1s var(--ds-ease-in-out, ease-out) 1;
}

@keyframes bw-settle-title {
  0%   { color: var(--bw-settle); }
  100% { color: inherit; }
}

/* ---------------------------------------------------------------- *
 * 4. Workspace archive (local compatibility extension)
 * ---------------------------------------------------------------- */

.bw-archive-trigger,
.bw-archive-backdrop {
  --bw-archive-text: var(--dsw-alias-label-secondary, #8a8f98);
  --bw-archive-accent: var(--dsw-alias-state-business-primary, #4d6bfe);
  --bw-archive-on-accent: #ffffff;
  --bw-archive-surface: var(--dsw-alias-bg-elevated, var(--dsw-alias-bg-base, light-dark(#ffffff, #202124)));
  --bw-archive-text-primary: var(--dsw-alias-label-primary, light-dark(#17181a, #f1f3f5));
  --bw-archive-text-secondary: var(--dsw-alias-label-secondary, light-dark(#6b7280, #a1a7b3));
  --bw-archive-text-tertiary: var(--dsw-alias-label-tertiary, light-dark(#6b7280, #a1a7b3));
  --bw-archive-caption: var(--dsw-alias-label-caption, light-dark(#8a909c, #7c8494));
  --bw-archive-danger: var(--dsw-alias-state-error-primary, #d93f3f);
}

/* A locally archived workspace group is hidden, never unmounted. */
[data-busy-archived="true"] {
  display: none !important;
}

.bw-archive-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  box-sizing: border-box;
  height: 24px;
  min-width: 24px;
  padding: 0 6px;
  border: 0;
  border-radius: var(--dsw-radius-sm, 6px);
  background: transparent;
  color: var(--bw-archive-text);
  font: inherit;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  appearance: none;
}

.bw-archive-trigger:hover,
.bw-archive-trigger[aria-expanded="true"] {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.18));
  color: var(--dsw-alias-label-primary, inherit);
}

.bw-archive-trigger:focus-visible,
.bw-archive-close:focus-visible,
.bw-archive-restore:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--bw-archive-accent));
  outline-offset: 1px;
}

.bw-archive-trigger-icon {
  flex: none;
  display: block;
}

.bw-archive-trigger-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--bw-archive-accent);
  color: var(--bw-archive-on-accent);
  font-size: 10px;
  font-weight: 600;
  line-height: 1;
}

/*
 * DSH 0.4.0 sizes every entry in the sidebar workspaces header action slot
 * as a single 28px icon button: .headerActionList button forces width and
 * padding, and the list's max-width is count * 32px - 4px with overflow
 * hidden.
 * Our trigger is wider (14px glyph + 16px+ count pill), so without these
 * two overrides the left of the glyph and the right of the pill are clipped.
 * Keep the official 28px reserved slice for every other entry and add 36px
 * of room for ours (up to a 64px trigger, enough for a 4-digit count pill) so
 * the whole cluster stays visible. The :not() guard leaves the
 * official search-expanded hiding rule (headerActionsHidden, max-width 0)
 * untouched.
 */
[class*="_headerActionList"] button.bw-archive-trigger {
  flex: none;
  width: auto;
  min-width: 28px;
  height: 28px;
  padding: 0 6px;
  gap: 4px;
}

[class*="_headerActionList"]:has(.bw-archive-trigger):not([class*="headerActionsHidden"]) {
  max-width: calc(var(--workspace-header-action-count, 1) * 32px + 32px);
}

.bw-archive-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2147483000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  box-sizing: border-box;
  background: rgba(0, 0, 0, 0.45);
}

.bw-archive-dialog {
  color-scheme: light dark;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: min(560px, 100%);
  max-height: min(70vh, 640px);
  overflow: hidden;
  border-radius: 12px;
  border: 1px solid var(--dsw-alias-border-l2, light-dark(rgba(0, 0, 0, 0.12), rgba(255, 255, 255, 0.16)));
  background: var(--bw-archive-surface);
  color: var(--bw-archive-text-primary);
  box-shadow: 0 18px 60px rgba(0, 0, 0, 0.35);
}

.bw-archive-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 18px 20px 12px;
}

.bw-archive-head-text {
  min-width: 0;
}

.bw-archive-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  line-height: 1.4;
}

.bw-archive-subtitle {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--bw-archive-text-tertiary);
}

.bw-archive-close {
  flex: none;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: var(--dsw-radius-sm, 6px);
  background: transparent;
  color: var(--bw-archive-text-secondary);
  font: inherit;
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
}

.bw-archive-close:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.18));
  color: var(--dsw-alias-label-primary, inherit);
}

.bw-archive-error {
  margin: 0 20px 10px;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm, 6px);
  background: color-mix(in srgb, var(--bw-archive-danger) 14%, transparent);
  color: var(--bw-archive-danger);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.bw-archive-body {
  flex: 1 1 auto;
  min-height: 60px;
  overflow-y: auto;
  padding: 0 12px 8px;
}

.bw-archive-empty {
  padding: 28px 16px;
  text-align: center;
  font-size: 13px;
  line-height: 1.8;
  color: var(--bw-archive-text-tertiary);
}

.bw-archive-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.bw-archive-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 10px 8px;
  border-radius: var(--dsw-radius-md, 8px);
}

.bw-archive-item + .bw-archive-item {
  border-top: 1px solid var(--dsw-alias-border-l4, light-dark(rgba(0, 0, 0, 0.08), rgba(255, 255, 255, 0.1)));
}

.bw-archive-item:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.14));
}

.bw-archive-item-text {
  min-width: 0;
  flex: 1 1 auto;
}

.bw-archive-item-title {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bw-archive-item-path {
  margin-top: 2px;
  font-size: 11px;
  line-height: 1.4;
  color: var(--bw-archive-text-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bw-archive-item-time {
  margin-top: 3px;
  font-size: 11px;
  line-height: 1.4;
  color: var(--bw-archive-caption);
}

.bw-archive-restore {
  flex: none;
  min-width: 64px;
  height: 28px;
  padding: 0 12px;
  border: 0;
  border-radius: var(--dsw-radius-sm, 6px);
  background: var(--bw-archive-accent);
  color: var(--bw-archive-on-accent);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.bw-archive-restore:hover:not(:disabled) {
  filter: brightness(1.08);
}

.bw-archive-restore:disabled {
  opacity: 0.55;
  cursor: default;
}

.bw-archive-foot {
  margin: 0;
  padding: 10px 20px 14px;
  border-top: 1px solid var(--dsw-alias-border-l4, light-dark(rgba(0, 0, 0, 0.08), rgba(255, 255, 255, 0.1)));
  font-size: 11px;
  line-height: 1.6;
  color: var(--bw-archive-text-tertiary);
}

@media (max-width: 520px) {
  .bw-archive-backdrop {
    padding: 12px;
  }
  .bw-archive-head {
    padding: 14px 14px 10px;
  }
  .bw-archive-foot {
    padding: 8px 14px 12px;
  }
}

/* Respect a user who asked the system for less motion: keep the states, drop the movement. */
@media (prefers-reduced-motion: reduce) {
  [class*="_sessionRow"][data-busy-session="running"]::before {
    animation: none;
    opacity: var(--bw-fade);
  }
  [class*="_sessionRow"][data-busy-settled="true"],
  [class*="_sessionRow"][data-busy-settled="true"] [class*="_title"] {
    animation: none;
  }
  html[data-bw-queue-near-pulse="true"] [class*="_sessionRow"][data-queue-state="near"] .bw-queue-badge {
    animation: none;
  }
}

/* ── 排队叫号（@duma520/dsh-queue）联动展示 ─────────────────────────
 * 六个状态色 + 九个「类别 × 等级」色各有一个颜色变量（可由用户在
 * 「排队叫号设置」里改，applyQueueMarks 把它们写到 :root 的内联样式上）。
 * 状态元素用 --bw-qtone 取状态色；等级徽章用 --bw-qgrade 取等级色，
 * 两者互不替代。号牌同时带文字与颜色，不靠颜色单独表达状态（色盲友好）。
 */
:root {
  --bw-q-running: #5686fe;
  --bw-q-waiting: #7c5cff;
  --bw-q-near: #e08a1e;
  --bw-q-green: #d93f3f;
  --bw-q-priority: #d946ef;
  --bw-q-paused: #8a8f98;
  --bw-q-suspended: #7089a3;
  --bw-q-clinic-amber: #f59e0b;
  --bw-q-clinic-fg: light-dark(#7c3d06, #ffcf8a);
  --bw-q-clinic-tag-fg: light-dark(#8a4b08, #f6c177);
  --bw-q-green-special: #7F1D1D;
  --bw-q-green-high: #DC2626;
  --bw-q-green-ordinary: #F97316;
  --bw-q-priority-special: #6B21A8;
  --bw-q-priority-high: #C026D3;
  --bw-q-priority-ordinary: #F472B6;
  --bw-q-normal-special: #1E3A8A;
  --bw-q-normal-high: #2563EB;
  --bw-q-normal-ordinary: #64748B;
}

[class*="_sessionRow"][data-queue-state],
.bw-queue-item[data-state],
.bw-queue-preview-chip[data-state] {
  --bw-qtone: var(--bw-q-waiting);
}
[class*="_sessionRow"][data-queue-state="waiting"],
.bw-queue-item[data-state="waiting"],
.bw-queue-preview-chip[data-state="waiting"] {
  --bw-qtone: var(--bw-q-waiting);
}
[class*="_sessionRow"][data-queue-state="running"],
.bw-queue-item[data-state="running"],
.bw-queue-preview-chip[data-state="running"] {
  --bw-qtone: var(--bw-q-running);
}
[class*="_sessionRow"][data-queue-state="near"],
.bw-queue-item[data-state="near"],
.bw-queue-preview-chip[data-state="near"] {
  --bw-qtone: var(--bw-q-near);
}
[class*="_sessionRow"][data-queue-state="green"],
.bw-queue-item[data-state="green"],
.bw-queue-preview-chip[data-state="green"] {
  --bw-qtone: var(--bw-q-green);
}
[class*="_sessionRow"][data-queue-state="priority"],
.bw-queue-item[data-state="priority"],
.bw-queue-preview-chip[data-state="priority"] {
  --bw-qtone: var(--bw-q-priority);
}
[class*="_sessionRow"][data-queue-state="paused"],
.bw-queue-item[data-state="paused"],
.bw-queue-preview-chip[data-state="paused"] {
  --bw-qtone: var(--bw-q-paused);
}
[class*="_sessionRow"][data-queue-state="suspended"],
.bw-queue-item[data-state="suspended"],
.bw-queue-preview-chip[data-state="suspended"] {
  --bw-qtone: var(--bw-q-suspended);
}

/* 等级色只落在等级徽章 / 等级预览上；先给 --bw-qgrade 一个默认值。 */
[class*="_sessionRow"][data-queue-grade],
.bw-queue-item[data-grade],
.bw-queue-preview-chip[data-grade] {
  --bw-qgrade: var(--bw-q-normal-ordinary);
}
.bw-queue-item[data-grade="greenSpecial"],
.bw-queue-preview-chip[data-grade="greenSpecial"] { --bw-qgrade: var(--bw-q-green-special); }
.bw-queue-item[data-grade="greenHigh"],
.bw-queue-preview-chip[data-grade="greenHigh"] { --bw-qgrade: var(--bw-q-green-high); }
.bw-queue-item[data-grade="greenOrdinary"],
.bw-queue-preview-chip[data-grade="greenOrdinary"] { --bw-qgrade: var(--bw-q-green-ordinary); }
.bw-queue-item[data-grade="prioritySpecial"],
.bw-queue-preview-chip[data-grade="prioritySpecial"] { --bw-qgrade: var(--bw-q-priority-special); }
.bw-queue-item[data-grade="priorityHigh"],
.bw-queue-preview-chip[data-grade="priorityHigh"] { --bw-qgrade: var(--bw-q-priority-high); }
.bw-queue-item[data-grade="priorityOrdinary"],
.bw-queue-preview-chip[data-grade="priorityOrdinary"] { --bw-qgrade: var(--bw-q-priority-ordinary); }
.bw-queue-item[data-grade="normalSpecial"],
.bw-queue-preview-chip[data-grade="normalSpecial"] { --bw-qgrade: var(--bw-q-normal-special); }
.bw-queue-item[data-grade="normalHigh"],
.bw-queue-preview-chip[data-grade="normalHigh"] { --bw-qgrade: var(--bw-q-normal-high); }
.bw-queue-item[data-grade="normalOrdinary"],
.bw-queue-preview-chip[data-grade="normalOrdinary"] { --bw-qgrade: var(--bw-q-normal-ordinary); }

/* 行内号牌：紧跟会话标题的小胶囊，如「A003 · 第2位」「绿通」。 */
.bw-queue-badge {
  flex: none;
  display: inline-flex;
  align-items: center;
  box-sizing: border-box;
  height: 16px;
  max-width: 120px;
  margin-left: 4px;
  padding: 0 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: color-mix(in srgb, var(--bw-qtone) 82%, var(--dsw-alias-label-primary, currentColor));
  background: color-mix(in srgb, var(--bw-qtone) 15%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--bw-qtone) 46%, transparent);
  pointer-events: none;
}
[class*="_sessionRow"][data-queue-state="green"] .bw-queue-badge {
  color: #ffffff;
  background: var(--bw-q-green);
  box-shadow: inset 0 0 0 1px var(--bw-q-green);
}
html[data-bw-queue-near-pulse="true"] [class*="_sessionRow"][data-queue-state="near"] .bw-queue-badge {
  animation: bw-queue-pulse 1.5s ease-in-out infinite;
}
/* 简称（短条）与停诊号的等级文字跟随本条色条（--bw-qtone），不再单独用九档等级色；全称（长条）保留九档等级色作区分。 */
.bw-queue-item[data-label-style="short"] .bw-queue-item-grade {
  color: color-mix(in srgb, var(--bw-qtone) 82%, var(--dsw-alias-label-primary, currentColor));
}
.bw-queue-item[data-state="suspended"] .bw-queue-item-grade {
  color: color-mix(in srgb, var(--bw-qtone) 82%, var(--dsw-alias-label-primary, currentColor));
}
@keyframes bw-queue-pulse {
  0%,
  100% {
    box-shadow:
      inset 0 0 0 1px color-mix(in srgb, var(--bw-qtone) 46%, transparent),
      0 0 0 0 color-mix(in srgb, var(--bw-qtone) 55%, transparent);
  }
  50% {
    box-shadow:
      inset 0 0 0 1px color-mix(in srgb, var(--bw-qtone) 72%, transparent),
      0 0 0 3px color-mix(in srgb, var(--bw-qtone) 0%, transparent);
  }
}

/* 侧边栏顶部的「排号叫号中」分组：独立的小面板，不搬动原生会话行。 */
.bw-queue-panel {
  order: -5;
  flex: none;
  box-sizing: border-box;
  margin: 4px 8px 8px;
  padding: 6px 6px 5px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2, light-dark(rgba(0, 0, 0, 0.1), rgba(255, 255, 255, 0.14)));
  background: var(--dsw-alias-bg-elevated, var(--dsw-alias-bg-base, Canvas));
  color: var(--dsw-alias-label-primary, CanvasText);
}
.bw-queue-panel-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 4px 4px;
}
.bw-queue-panel-title {
  min-width: 0;
  font-size: 12px;
  font-weight: 700;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bw-queue-panel-count {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 5px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--bw-q-waiting) 16%, transparent);
  color: color-mix(in srgb, var(--bw-q-waiting) 82%, currentColor);
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
}
.bw-queue-panel-gear {
  flex: none;
  margin-left: auto;
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-tertiary, rgba(128, 128, 128, 0.9));
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
}
.bw-queue-panel-gear:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.18));
  color: var(--dsw-alias-label-primary, inherit);
}
.bw-queue-panel[data-clinic-closed="true"] {
  border-color: color-mix(in srgb, var(--bw-q-clinic-amber) 48%, transparent);
}
.bw-queue-clinic-banner {
  margin: 0 2px 5px;
  padding: 4px 6px;
  border-radius: 6px;
  font-size: 10px;
  line-height: 1.45;
  color: var(--bw-q-clinic-fg);
  background: color-mix(in srgb, var(--bw-q-clinic-amber) 16%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--bw-q-clinic-amber) 48%, transparent);
}
.bw-queue-panel-board {
  padding: 0 4px 5px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--dsw-alias-label-tertiary, color-mix(in srgb, currentColor 60%, transparent));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bw-queue-panel-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.bw-queue-empty {
  padding: 2px 4px 4px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--dsw-alias-label-tertiary, color-mix(in srgb, currentColor 60%, transparent));
}
/* 每个号占一整条彩色横条（胶囊形）：整条底色跟状态（--bw-qtone）走，
   里面依次是「号 + 等级 + 状态」合并前缀、标题、时长，不再拆成一串独立小胶囊。 */
.bw-queue-item {
  display: flex;
  align-items: center;
  gap: 0;
  min-height: 22px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--bw-qtone) 15%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--bw-qtone) 42%, transparent);
  transition: background-color 0.12s ease;
}
.bw-queue-item:hover {
  background: color-mix(in srgb, var(--bw-qtone) 23%, transparent);
}
.bw-queue-item[data-state="green"] {
  background: var(--bw-q-green);
  box-shadow: inset 0 0 0 1px var(--bw-q-green);
  color: #ffffff;
}
.bw-queue-item[data-state="green"]:hover {
  background: color-mix(in srgb, var(--bw-q-green) 86%, rgba(0, 0, 0, 0.35));
}
.bw-queue-item-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 2px 2px 2px 8px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.bw-queue-item-prefix {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  font-weight: 700;
  line-height: 1.4;
  white-space: nowrap;
  color: color-mix(in srgb, var(--bw-qtone) 80%, var(--dsw-alias-label-primary, currentColor));
}
.bw-queue-item[data-state="green"] .bw-queue-item-prefix {
  color: #ffffff;
}
.bw-queue-item-ticket,
.bw-queue-item-grade,
.bw-queue-item-state {
  flex: none;
  display: inline;
  padding: 0;
  border: 0;
  background: transparent;
  box-shadow: none;
  font-size: 10px;
  font-weight: 700;
  line-height: 1.4;
  white-space: nowrap;
}
.bw-queue-item-ticket {
  font-variant-numeric: tabular-nums;
}
.bw-queue-item-grade {
  color: color-mix(in srgb, var(--bw-qgrade) 82%, var(--dsw-alias-label-primary, currentColor));
}
.bw-queue-item[data-state="green"] .bw-queue-item-grade {
  color: inherit;
}
.bw-queue-item-title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12px;
  line-height: 1.5;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-primary, currentColor);
}
.bw-queue-item[data-state="green"] .bw-queue-item-title {
  color: #ffffff;
}
.bw-queue-item-tag {
  flex: none;
  display: inline-flex;
  align-items: center;
  box-sizing: border-box;
  height: 16px;
  padding: 0 5px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  color: var(--bw-q-clinic-tag-fg);
  background: color-mix(in srgb, var(--bw-q-clinic-amber) 14%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--bw-q-clinic-amber) 42%, transparent);
}
.bw-queue-item-time {
  flex: none;
  font-size: 10px;
  line-height: 1.4;
  white-space: nowrap;
  color: var(--dsw-alias-label-tertiary, color-mix(in srgb, currentColor 55%, transparent));
}
.bw-queue-item[data-state="green"] .bw-queue-item-time {
  color: rgba(255, 255, 255, 0.86);
}
.bw-queue-item-cancel {
  flex: none;
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-right: 1px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: color-mix(in srgb, var(--bw-qtone) 55%, var(--dsw-alias-label-tertiary, currentColor));
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  opacity: 0;
}
.bw-queue-item:hover .bw-queue-item-cancel,
.bw-queue-item:focus-within .bw-queue-item-cancel {
  opacity: 1;
}
.bw-queue-item-cancel:hover {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #d93f3f) 16%, transparent);
  color: var(--dsw-alias-state-error-primary, #d93f3f);
}
.bw-queue-item[data-state="green"] .bw-queue-item-cancel {
  color: rgba(255, 255, 255, 0.9);
}
.bw-queue-item[data-state="green"] .bw-queue-item-cancel:hover {
  background: rgba(0, 0, 0, 0.22);
  color: #ffffff;
}
@media (hover: none) {
  .bw-queue-item-cancel {
    opacity: 0.7;
  }
}

/* 「排队叫号设置」对话框：复用归档对话框的外壳，只加设置控件样式。 */
.bw-queue-dialog {
  width: min(640px, 100%);
  max-height: min(80vh, 720px);
}
.bw-queue-section-title {
  margin: 10px 8px 2px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.02em;
  color: var(--bw-archive-text-tertiary);
}
.bw-queue-field {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px;
  border-radius: 8px;
}
.bw-queue-field + .bw-queue-field {
  border-top: 1px solid var(--dsw-alias-border-l4, light-dark(rgba(0, 0, 0, 0.08), rgba(255, 255, 255, 0.1)));
}
.bw-queue-field-text {
  flex: 1 1 auto;
  min-width: 0;
}
.bw-queue-field-label {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
}
.bw-queue-field-hint {
  margin-top: 2px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--bw-archive-text-tertiary);
}
.bw-queue-field-control {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
}
.bw-queue-segmented {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border-radius: 7px;
  background: color-mix(in srgb, currentColor 10%, transparent);
}
.bw-queue-segmented button {
  height: 24px;
  padding: 0 10px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--bw-archive-text-secondary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}
.bw-queue-segmented button[aria-pressed="true"] {
  background: var(--bw-archive-accent);
  color: var(--bw-archive-on-accent);
}
.bw-queue-segmented button:hover:not([aria-pressed="true"]) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.18));
}
.bw-queue-segmented button:focus-visible {
  outline: 2px solid var(--bw-archive-accent);
  outline-offset: 1px;
}
.bw-queue-toggle {
  position: relative;
  flex: none;
  box-sizing: border-box;
  width: 34px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: color-mix(in srgb, currentColor 24%, transparent);
  cursor: pointer;
  transition: background 0.15s;
}
.bw-queue-toggle[aria-checked="true"] {
  background: var(--bw-archive-accent);
}
.bw-queue-toggle::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3);
  transition: transform 0.15s;
}
.bw-queue-toggle[aria-checked="true"]::after {
  transform: translateX(14px);
}
.bw-queue-toggle:focus-visible,
.bw-queue-input:focus-visible,
.bw-queue-btn:focus-visible,
.bw-queue-panel-gear:focus-visible,
.bw-queue-item-main:focus-visible,
.bw-queue-item-cancel:focus-visible,
.bw-queue-color-reset:focus-visible {
  outline: 2px solid var(--bw-archive-accent);
  outline-offset: 1px;
}
.bw-queue-input {
  box-sizing: border-box;
  width: 96px;
  height: 28px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2, light-dark(rgba(0, 0, 0, 0.12), rgba(255, 255, 255, 0.16)));
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 12px;
}
.bw-queue-input-wide {
  width: 100%;
}
.bw-queue-color {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.bw-queue-color input[type="color"] {
  box-sizing: border-box;
  width: 30px;
  height: 24px;
  padding: 0;
  border: 1px solid var(--dsw-alias-border-l2, light-dark(rgba(0, 0, 0, 0.12), rgba(255, 255, 255, 0.16)));
  border-radius: 6px;
  background: transparent;
  cursor: pointer;
}
.bw-queue-color-hex {
  width: 76px;
  height: 24px;
  font-size: 11px;
}
.bw-queue-color-reset {
  height: 24px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--bw-archive-text-secondary);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.bw-queue-color-reset:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.18));
  color: var(--bw-archive-text-primary);
}
.bw-queue-preview {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 2px 8px 8px;
}
.bw-queue-preview-chip {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  color: color-mix(in srgb, var(--bw-qtone) 82%, var(--dsw-alias-label-primary, currentColor));
  background: color-mix(in srgb, var(--bw-qtone) 15%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--bw-qtone) 46%, transparent);
}
.bw-queue-preview-chip[data-state="green"] {
  color: #ffffff;
  background: var(--bw-q-green);
}
.bw-queue-preview-chip[data-grade] {
  --bw-qtone: var(--bw-qgrade);
}
.bw-queue-btn {
  height: 28px;
  padding: 0 12px;
  border: 1px solid var(--dsw-alias-border-l2, light-dark(rgba(0, 0, 0, 0.12), rgba(255, 255, 255, 0.16)));
  border-radius: 6px;
  background: transparent;
  color: var(--bw-archive-text-primary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.bw-queue-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.18));
}
.bw-queue-btn-primary {
  border-color: transparent;
  background: var(--bw-archive-accent);
  color: var(--bw-archive-on-accent);
}
.bw-queue-btn-primary:hover:not(:disabled) {
  filter: brightness(1.08);
  background: var(--bw-archive-accent);
}
.bw-queue-btn:disabled {
  opacity: 0.55;
  cursor: default;
}
.bw-queue-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 20px 14px;
  border-top: 1px solid var(--dsw-alias-border-l4, light-dark(rgba(0, 0, 0, 0.08), rgba(255, 255, 255, 0.1)));
  font-size: 11px;
  line-height: 1.6;
  color: var(--bw-archive-text-tertiary);
}
.bw-queue-foot-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}
.bw-queue-foot > span {
  flex: 1 1 auto;
  min-width: 0;
}
@media (max-width: 520px) {
  .bw-queue-field {
    flex-wrap: wrap;
  }
  .bw-queue-field-control {
    flex-wrap: wrap;
  }
  .bw-queue-color-hex {
    width: 68px;
  }
  .bw-queue-foot {
    flex-wrap: wrap;
    padding: 8px 14px 12px;
  }
}
`;

    /**
     * Relative-age units, in both locales the Harness ships.
     *
     * The label comes from the official `relativeTime` bucketing, so it is
     * always a bare number plus one of these units — `刚刚` / `9分钟` / `2小时`
     * / `11天` / `3个月` / `1年`, or `now` / `9min` / `2h` / `11d` / `3mo` / `1y`.
     * Longer-unit spellings are listed before shorter ones so `mo` is never read
     * as `m`, and `个月` never as `天`.
     */
    const AGE_UNITS = [
      [/^(?:刚刚|now)$/i, 0],
      [/^(\d+)\s*(?:分钟|min|m)$/i, 60 * 1000],
      [/^(\d+)\s*(?:小时|hr|h)$/i, 60 * 60 * 1000],
      [/^(\d+)\s*(?:个月|mo)$/i, 30 * 24 * 60 * 60 * 1000],
      [/^(\d+)\s*(?:天|d)$/i, 24 * 60 * 60 * 1000],
      [/^(\d+)\s*(?:年|y)$/i, 365 * 24 * 60 * 60 * 1000],
    ];

    /** Insert the stylesheet once; returns a disposer. */
    function insertStyle() {
      const existing = document.getElementById(STYLE_ID);
      if (existing !== null) existing.remove();
      const tag = document.createElement("style");
      tag.id = STYLE_ID;
      tag.dataset.plugin = "dsh-plugin-busy-workspace";
      tag.textContent = CSS;
      document.head.appendChild(tag);
      return () => {
        tag.remove();
      };
    }

    /**
     * The state of the row's own status dot, or null when the row carries none.
     *
     * The value is filtered against {@link KNOWN_STATES} on purpose: a row's
     * leading cell holds either the status dot or another plugin's seat, and a
     * foreign element carrying a `data-state` (an installer mark, say, with the
     * value `error`) must never be mistaken for the session's own status.
     */
    function statusStateOf(row) {
      const dot = row.querySelector(SELECTOR.statusDot);
      if (dot === null) return null;
      const state = dot.getAttribute("data-state");
      return state !== null && KNOWN_STATES.has(state) ? state : null;
    }

    /**
     * The row's own relative age in milliseconds, or null when it cannot be read.
     *
     * A row in a pending-interaction state shows the pending kind in this slot
     * ("待审批") rather than an age, and parses to null — which is correct, since
     * a row waiting on the user is never judged by age.
     */
    function ageOf(row) {
      const element = row.querySelector(SELECTOR.time);
      if (element === null) return null;
      const text = (element.textContent ?? "").trim();
      if (text === "") return null;
      for (const [pattern, unit] of AGE_UNITS) {
        const match = pattern.exec(text);
        if (match === null) continue;
        return match[1] === undefined ? unit : Number(match[1]) * unit;
      }
      return null;
    }

    /**
     * The official pending kind for a row, or null.
     *
     * The Harness writes the kind into the row's own time slot — 待审批 /
     * 计划待审 / 待回答, or Approval / Plan review / Answer — so the plugin can
     * name the exact thing the user has to do instead of inventing a word for
     * it. The length guard rejects anything that is plainly not a label.
     */
    function pendingWordOf(row) {
      const element = row.querySelector(SELECTOR.time);
      if (element === null) return null;
      const text = (element.textContent ?? "").trim();
      if (text === "" || text.length > 12) return null;
      return text;
    }

    /**
     * Whether the official row is the selected session.
     *
     * `aria-selected` is the accessibility contract and the one worth trusting;
     * the class is kept as a fallback for a composition that renders the row
     * without the attribute.
     */
    function isSelected(row) {
      if (row.getAttribute("aria-selected") === "true") return true;
      const className = row.className;
      return typeof className === "string" && className.includes("_selected");
    }

    /**
     * The running-subagent chip text, or null when no subagent is running.
     *
     * The official row renders its status words into hidden spans inside the
     * leading cell; a running subagent adds one reading "3 个子智能体运行中" or
     * "3 subagents running". The unit is taken from that same label, so the chip
     * is localized by construction rather than by the plugin carrying its own
     * translations. Anything that does not match simply yields no chip.
     */
    function subagentsOf(row) {
      const cell = row.querySelector(SELECTOR.leading);
      if (cell === null) return null;
      for (const label of cell.querySelectorAll(SELECTOR.hidden)) {
        const text = (label.textContent ?? "").trim();
        const match = /^(\d+)\s*(?:个\s*)?(子智能体|subagents?)/i.exec(text);
        if (match !== null) return `${match[1]} ${match[2]}`;
      }
      return null;
    }

    /**
     * Decide a row's attention phase and whether it promotes its workspace.
     *
     * This is the whole behavioural core, kept as one pure-ish function of
     * (row, now, memory, settings) so the retention rules can be exercised
     * directly rather than inferred from the DOM afterwards.
     *
     * @param row - one official session row.
     * @param now - epoch ms for this pass.
     * @param memory - per-row `{ phase, seenAt }` carried across passes.
     * @param settings - resolved settings record.
     * @returns `{ phase, mark, rank, active, label, subagents }`.
     */
    function assess(row, now, memory, settings) {
      const key = rowKey(row);
      const previous = memory.get(key);
      const state = statusStateOf(row);
      const age = ageOf(row);
      const selected = isSelected(row);
      const staleMs = settings.staleRunMinutes * 60 * 1000;
      const unreadMs = settings.unreadHoldMinutes * 60 * 1000;
      const seenMs = settings.seenHoldMinutes * 60 * 1000;

      let phase;
      if (state === "warning") {
        phase = "pending";
      } else if (state === "ongoing") {
        phase = age !== null && age >= staleMs ? "interrupted" : "running";
      } else if (state === "done") {
        phase = "unread";
      } else if (state === "error") {
        // A failed run is reported in the error colour but, like an interrupted
        // one, never drags its workspace into the promoted band.
        phase = "interrupted";
      } else if (previous?.phase === "unread" || previous?.phase === "seen") {
        // The Harness cleared `completionUnread`, which is exactly what opening
        // the session does. The completion is acknowledged, not gone.
        phase = "seen";
      } else {
        phase = "idle";
      }

      // A `seen` row's dwell clock starts when the acknowledgement is observed
      // — not at some earlier moment — and is restarted for as long as the user
      // is still sitting on the row, so reading a result never loses its place.
      let seenAt = previous?.seenAt ?? 0;
      if (phase === "seen" && (previous?.phase !== "seen" || selected)) seenAt = now;

      const active =
        phase === "pending" ||
        phase === "running" ||
        (phase === "unread" && (age === null || age <= unreadMs)) ||
        (phase === "seen" && (selected || now - seenAt <= seenMs));

      memory.set(key, { phase, seenAt });

      // A run that has gone quiet is reported, but never promoted: surfacing it
      // would drag a days-old workspace back to the top, which is the noise this
      // plugin is supposed to remove.
      if (phase === "interrupted") {
        return {
          phase,
          mark: PHASE.interrupted.mark,
          rank: 0,
          active: false,
          label: PHASE.interrupted.label,
          word: null,
          subagents: null,
        };
      }
      if (!active) {
        return { phase, mark: null, rank: 0, active: false, label: "", word: null, subagents: null };
      }

      const meta = PHASE[phase];
      return {
        phase,
        mark: meta.mark,
        rank: meta.rank,
        active: true,
        label: meta.label,
        word: phase === "pending" ? pendingWordOf(row) : null,
        subagents: phase === "running" ? subagentsOf(row) : null,
      };
    }

    /** Resolve the closest ancestor group section for one row. */
    function groupOf(row) {
      return row.closest(SELECTOR.group);
    }

    /**
     * A stable identity for one workspace group across renders.
     *
     * The official header carries `data-row-key="workspace:<id>"`, which holds
     * across a rename, a reorder and a collapse. A composition that renders
     * groups without it gets `null` and keeps no group memory at all — better
     * than keying that memory on a label the user can edit, which would hand
     * one workspace another's remembered phase.
     */
    function groupIdentity(group) {
      const header = group.querySelector(SELECTOR.header);
      if (header === null) return null;
      const key = header.getAttribute("data-row-key");
      return key === null || key === "" ? null : key;
    }

    /** Write an attribute only when it would actually change. */
    function setAttr(element, attribute, value) {
      if (element.getAttribute(attribute) !== value) element.setAttribute(attribute, value);
    }

    /** Remove an attribute only when it is actually present. */
    function dropAttr(element, attribute) {
      if (element.hasAttribute(attribute)) element.removeAttribute(attribute);
    }

    /* ------------------------------------------------------------------ *
     * Workspace archive (local compatibility extension)
     *
     * Archiving a workspace is a sidebar filter only: the Host keeps a small
     * list of hidden workspace ids, the DOM observer sets
     * `data-busy-archived="true"` on matching groups, and the dialog restores
     * them. No session, file or official workspace record is touched.
     * ------------------------------------------------------------------ */

    /** Called by register() whenever archive visibility changes. */
    let requestArchiveRepaint = () => {};

    /** Coerce the Host's list into a bounded, de-duplicated shape. */
    function normalizeArchiveItems(raw) {
      const list = Array.isArray(raw) ? raw : [];
      const seen = new Set();
      const out = [];
      for (const item of list) {
        if (item === null || typeof item !== "object") continue;
        const workspaceId = typeof item.workspaceId === "string" ? item.workspaceId.trim() : "";
        if (workspaceId === "" || workspaceId.length > 512 || seen.has(workspaceId)) continue;
        seen.add(workspaceId);
        out.push({
          workspaceId,
          title: typeof item.title === "string" ? item.title.slice(0, 256) : "",
          path: typeof item.path === "string" ? item.path.slice(0, 2048) : "",
          archivedAt: typeof item.archivedAt === "number" && Number.isFinite(item.archivedAt) ? item.archivedAt : 0,
        });
        if (out.length >= 2000) break;
      }
      return out;
    }

    function isArchived(workspaceId) {
      return archiveState.entries.some((entry) => entry.workspaceId === workspaceId);
    }

    /** Pure mapping from a group's `workspace:<id>` key to the hidden flag. */
    function isGroupArchived(identity, archivedIds) {
      return (
        identity !== null &&
        identity.startsWith("workspace:") &&
        archivedIds.has(identity.slice("workspace:".length))
      );
    }

    function archiveErrorText(error) {
      const text = String(error?.message ?? error ?? "");
      if (text === "not-found") return "服务端没有归档接口（not-found），请确认插件已更新并重启 DSH。";
      if (text === "archive-write-failed") return "服务端写入归档记录失败（archive-write-failed）。";
      if (text === "invalid-workspace-id") return "工作区标识无效（invalid-workspace-id）。";
      return text === "" ? "未知错误" : text;
    }

    function formatArchiveTime(ms) {
      try {
        return new Date(ms).toLocaleString("zh-CN", {
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        });
      } catch {
        return String(ms);
      }
    }

    /** One JSON round-trip to the Host's archive route; rejects with its code. */
    async function archiveRequest(method, suffix, body) {
      const headers = { accept: "application/json" };
      if (body !== undefined) headers["content-type"] = "application/json";
      const response = await fetch(`${ARCHIVE_PATH}${suffix}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        /* a non-JSON error page is reported by status below */
      }
      if (!response.ok || payload === null || payload?.ok !== true) {
        throw new Error(payload?.code ?? `http-${response.status}`);
      }
      return payload;
    }

    async function loadArchive() {
      try {
        const payload = await archiveRequest("GET", "");
        archiveState.entries = normalizeArchiveItems(payload.items);
        archiveState.loaded = true;
        archiveState.error = "";
        emitArchive();
        requestArchiveRepaint();
      } catch (error) {
        archiveState.loaded = true;
        archiveState.error = `无法读取归档列表：${archiveErrorText(error)}`;
        emitArchive();
      }
    }

    async function archiveWorkspace(workspaceId, title, path) {
      if (typeof workspaceId !== "string" || workspaceId === "") return;
      try {
        const payload = await archiveRequest("POST", "/archive", {
          workspaceId,
          title: typeof title === "string" ? title : "",
          path: typeof path === "string" ? path : "",
        });
        archiveState.entries = normalizeArchiveItems(payload.items);
        archiveState.loaded = true;
        archiveState.error = "";
        emitArchive();
        requestArchiveRepaint();
      } catch (error) {
        archiveState.error = `归档失败：${archiveErrorText(error)}`;
        archiveState.open = true;
        emitArchive();
      }
    }

    async function restoreWorkspace(workspaceId) {
      if (typeof workspaceId !== "string" || workspaceId === "" || archiveState.busyId !== null) return;
      archiveState.busyId = workspaceId;
      archiveState.error = "";
      emitArchive();
      try {
        const payload = await archiveRequest("POST", "/restore", { workspaceId });
        archiveState.entries = normalizeArchiveItems(payload.items);
        archiveState.loaded = true;
        archiveState.error = "";
        archiveState.busyId = null;
        emitArchive();
        requestArchiveRepaint();
      } catch (error) {
        archiveState.busyId = null;
        archiveState.error = `恢复失败：${archiveErrorText(error)}`;
        emitArchive();
      }
    }

    function openArchiveDialog() {
      archiveState.open = true;
      archiveState.error = "";
      emitArchive();
      void loadArchive();
    }

    function closeArchiveDialog() {
      if (!archiveState.open) return;
      archiveState.open = false;
      emitArchive();
    }

    /** Re-render a slot component whenever the small archive store changes. */
    function useArchiveState() {
      const [snapshot, setSnapshot] = React.useState(archiveSnapshot);
      React.useEffect(() => {
        const update = () => setSnapshot(archiveSnapshot());
        archiveListeners.add(update);
        update();
        return () => archiveListeners.delete(update);
      }, []);
      return snapshot;
    }

    /** Archive glyph in the sidebar workspace header; restores nothing itself. */
    function ArchiveHeaderAction() {
      const state = useArchiveState();
      const count = state.entries.length;
      const label = count > 0 ? `已归档工作区（${count}）` : "已归档工作区";
      return h(
        "button",
        {
          type: "button",
          className: "bw-archive-trigger",
          "aria-label": label,
          "aria-haspopup": "dialog",
          "aria-expanded": state.open ? "true" : "false",
          title: `${label} — 点击查看或恢复`,
          onClick: openArchiveDialog,
        },
        h(
          "svg",
          {
            className: "bw-archive-trigger-icon",
            viewBox: "0 0 16 16",
            width: 14,
            height: 14,
            fill: "none",
            stroke: "currentColor",
            strokeWidth: 1.4,
            "aria-hidden": "true",
          },
          h("path", {
            d: "M2 4.5h12v2H2zM3.2 6.5v5.2c0 .7.6 1.3 1.3 1.3h7c.7 0 1.3-.6 1.3-1.3V6.5M6.3 9h3.4",
            strokeLinecap: "round",
            strokeLinejoin: "round",
          }),
        ),
        count > 0 ? h("span", { className: "bw-archive-trigger-count" }, String(count)) : null,
      );
    }

    /** Modal listing locally archived workspaces; each row can be restored. */
    function ArchiveOverlay() {
      const state = useArchiveState();
      React.useEffect(() => {
        if (!state.open) return undefined;
        const onKey = (event) => {
          if (event.key === "Escape") closeArchiveDialog();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
      }, [state.open]);
      if (!state.open) return null;

      const entries = [...state.entries].sort((a, b) => (b.archivedAt || 0) - (a.archivedAt || 0));
      let body;
      if (state.error !== "" && entries.length === 0) {
        body = h("div", { className: "bw-archive-empty" }, "归档列表暂不可用。");
      } else if (state.loaded !== true && entries.length === 0) {
        body = h("div", { className: "bw-archive-empty" }, "正在读取归档列表…");
      } else if (entries.length === 0) {
        body = h(
          "div",
          { className: "bw-archive-empty" },
          "暂无已归档的工作区。",
          h("br"),
          "在侧栏的工作区标题上点右键，选择「归档工作区（仅隐藏）」即可。",
        );
      } else {
        body = h(
          "ul",
          { className: "bw-archive-list" },
          entries.map((entry) =>
            h(
              "li",
              { key: entry.workspaceId, className: "bw-archive-item" },
              h(
                "div",
                { className: "bw-archive-item-text" },
                h("div", { className: "bw-archive-item-title", title: entry.workspaceId }, entry.title || entry.workspaceId),
                entry.path !== ""
                  ? h("div", { className: "bw-archive-item-path", title: entry.path }, entry.path)
                  : null,
                entry.archivedAt > 0
                  ? h("div", { className: "bw-archive-item-time" }, `归档于 ${formatArchiveTime(entry.archivedAt)}`)
                  : null,
              ),
              h(
                "button",
                {
                  type: "button",
                  className: "bw-archive-restore",
                  disabled: state.busyId !== null,
                  onClick: () => {
                    void restoreWorkspace(entry.workspaceId);
                  },
                },
                state.busyId === entry.workspaceId ? "恢复中…" : "恢复",
              ),
            ),
          ),
        );
      }

      return h(
        "div",
        {
          className: "bw-archive-backdrop",
          role: "presentation",
          onMouseDown: (event) => {
            if (event.target === event.currentTarget) closeArchiveDialog();
          },
        },
        h(
          "div",
          {
            className: "bw-archive-dialog",
            role: "dialog",
            "aria-modal": "true",
            "aria-labelledby": "bw-archive-title",
          },
          h(
            "div",
            { className: "bw-archive-head" },
            h(
              "div",
              { className: "bw-archive-head-text" },
              h("h2", { id: "bw-archive-title", className: "bw-archive-title" }, "已归档的工作区"),
              h(
                "p",
                { className: "bw-archive-subtitle" },
                "这里只是把工作区从侧栏隐藏，不会删除任何会话或文件。",
              ),
            ),
            h(
              "button",
              {
                type: "button",
                className: "bw-archive-close",
                "aria-label": "关闭",
                title: "关闭",
                onClick: closeArchiveDialog,
              },
              "×",
            ),
          ),
          state.error !== "" && entries.length > 0
            ? h("div", { className: "bw-archive-error", role: "alert" }, state.error)
            : null,
          h("div", { className: "bw-archive-body" }, body),
          h(
            "div",
            { className: "bw-queue-foot" },
            h(
              "span",
              null,
              "隐藏只作用于「按工作区分组」的侧栏视图；平铺或搜索结果仍会显示会话。",
            ),
            h(
              "div",
              { className: "bw-queue-foot-actions" },
              h(
                "button",
                {
                  type: "button",
                  className: "bw-queue-btn",
                  onClick: openQueueDialog,
                },
                "排队叫号设置…",
              ),
            ),
          ),
        ),
      );
    }

    /**
     * Register the archive header entry, its dialog and the workspace menu.
     * Each registration is declared literally so the client skeleton check
     * can recognise the slot names without executing the bundle.
     */
    function registerArchiveUi(ctx) {
      ctx.effect(
        () =>
          ctx.slots.inject("sidebar.workspaces.header.action", () =>
            ctx.slots.register(
              {
                name: "sidebar.workspaces.header.action",
                id: "busy-workspace-archive",
                order: 900,
                label: () => "已归档工作区",
              },
              ArchiveHeaderAction,
            ),
          ),
        "busy-workspace: archive header action",
      );
      ctx.effect(
        () =>
          ctx.slots.inject("shell.overlay", () =>
            ctx.slots.register(
              {
                name: "shell.overlay",
                id: "busy-workspace-archive",
                order: 900,
                label: () => "已归档工作区",
              },
              ArchiveOverlay,
            ),
          ),
        "busy-workspace: archive overlay",
      );
      ctx.effect(
        () =>
          ctx.contextMenus.register({
            id: "busy-workspace.archive",
            target: "workspace",
            order: 260,
            resolve: (target) => {
              const workspaceId = target?.workspaceId;
              if (typeof workspaceId !== "string" || workspaceId === "") return [];
              const archived = isArchived(workspaceId);
              return [
                {
                  id: archived ? "unarchive" : "archive",
                  label: archived ? "取消归档工作区" : "归档工作区（仅隐藏）",
                  icon: { key: "workspace.archive" },
                  run: () => {
                    if (archived) void restoreWorkspace(workspaceId);
                    else void archiveWorkspace(workspaceId, target.displayTitle, target.path);
                  },
                },
              ];
            },
          }),
        "busy-workspace: archive workspace menu",
      );
    }

    /**
     * A stable identity for one row across renders.
     *
     * The official row carries `data-row-key="session:<id>"`, which is the only
     * identity that survives a rename, a reorder, or a move between groups. The
     * header-plus-title fallback exists only for a composition that renders rows
     * without the attribute, and is deliberately last.
     */
    function rowKey(row) {
      const key = row.getAttribute("data-row-key");
      if (key !== null && key !== "") return key;
      const group = groupOf(row);
      const label = row.querySelector(SELECTOR.title)?.textContent ?? "";
      if (group === null) return `flat:${label}`;
      const header = group.querySelector(SELECTOR.projectRow)?.textContent ?? "";
      return `${header}\u0000${label}`;
    }

    /** Merge Host settings over the defaults, ignoring a malformed payload. */
    function mergeSettings(raw) {
      if (raw === null || typeof raw !== "object") {
        return { ...DEFAULT_SETTINGS, queueColors: { ...DEFAULT_SETTINGS.queueColors } };
      }
      const out = { ...DEFAULT_SETTINGS, queueColors: { ...DEFAULT_SETTINGS.queueColors } };
      for (const [key, fallback] of Object.entries(DEFAULT_SETTINGS)) {
        const value = raw[key];
        const limits = NUMERIC_LIMITS[key];
        if (limits !== undefined) {
          if (typeof value === "number" && Number.isFinite(value)) {
            out[key] = Math.min(limits.max, Math.max(limits.min, value));
          }
        } else if (key === "queueColors") {
          const colors = value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
          for (const colorKey of QUEUE_COLOR_KEYS) {
            const candidate = colors[colorKey];
            if (typeof candidate === "string") {
              const trimmed = candidate.trim();
              if (trimmed === "") out.queueColors[colorKey] = "";
              else if (HEX_COLOR.test(trimmed)) out.queueColors[colorKey] = trimmed.toLowerCase();
            }
          }
        } else if (STRING_LIMITS[key] !== undefined) {
          const text = typeof value === "string" ? value.trim() : "";
          out[key] = text === "" ? fallback : text.slice(0, STRING_LIMITS[key].maxLength);
        } else if (key === "queueLabelStyle") {
          out[key] = value === "short" ? "short" : fallback;
        } else if (typeof value === "boolean") {
          out[key] = value;
        }
      }
      return out;
    }

    // 默认值就位后初始化当前设置。
    settingsState.value = mergeSettings(null);

    function useSettingsState() {
      const [, force] = React.useReducer((x) => x + 1, 0);
      React.useEffect(() => {
        settingsListeners.add(force);
        return () => settingsListeners.delete(force);
      }, []);
      return settingsState;
    }

    function useQueueData() {
      const [, force] = React.useReducer((x) => x + 1, 0);
      React.useEffect(() => {
        queueListeners.add(force);
        return () => queueListeners.delete(force);
      }, []);
      return queueState;
    }

    function useQueueUi() {
      const [, force] = React.useReducer((x) => x + 1, 0);
      React.useEffect(() => {
        queueUiListeners.add(force);
        return () => queueUiListeners.delete(force);
      }, []);
      return queueUiState;
    }

    let queuePollTimer = null;
    let queuePollingStarted = false;
    let queuePollSettingsListener = null;

    /** 拉一次队列快照；失败时保留上一份行号，面板由 renderQueuePanel 常驻并显示空态。 */
    async function loadQueue() {
      if (settingsState.value.queueIntegration !== true) {
      const had = queueState.reachable || queueState.rows.length > 0;
        queueState.reachable = false;
        queueState.rows = [];
        queueState.doctors = { limit: 1, running: 0 };
        queueState.inpatientDoctors = { limit: 1, running: 0 };
        queueState.loaded = true;
        if (had) emitQueue();
        return;
      }
      try {
        const response = await fetch(QUEUE_STATE_PATH, { headers: { accept: "application/json" }, cache: "no-store" });
        if (!response.ok) throw new Error(`http ${response.status}`);
        const payload = await response.json();
        if (payload?.ok === true && Array.isArray(payload.rows)) {
          queueState.doctors = normalizeQueueDoctors(payload);
          queueState.inpatientDoctors = normalizeInpatientDoctors(payload);
          const outpatientRows = payload.rows.filter((r) => !queueIsInpatient(r));
          const inpatientRows = payload.rows.filter((r) => queueIsInpatient(r));
          queueState.rows = [...markQueueNear(outpatientRows, queueState.doctors), ...markQueueNear(inpatientRows, queueState.inpatientDoctors)];
          if (payload.totals !== null && typeof payload.totals === "object") queueState.totals = payload.totals;
          queueState.clinicClosed = payload.clinicClosed === true;
          queueState.avgSeconds = typeof payload.avgSeconds === "number" ? payload.avgSeconds : 0;
          queueState.updatedAt = typeof payload.updatedAt === "number" ? payload.updatedAt : Date.now();
          queueState.reachable = true;
        } else {
          queueState.reachable = false;
          queueState.clinicClosed = false;
        }
      } catch {
        queueState.reachable = false;
        queueState.clinicClosed = false;
      }
      queueState.loaded = true;
      emitQueue();
    }

    /** 按设置里的轮询间隔续订下一次拉取（单定时器，不叠加）。 */
    function scheduleQueuePoll() {
      if (queuePollTimer !== null) {
        clearTimeout(queuePollTimer);
        queuePollTimer = null;
      }
      if (!queuePollingStarted) return;
      const ms = Math.min(10000, Math.max(500, Number(settingsState.value.queuePollMs) || 2000));
      queuePollTimer = setTimeout(async () => {
        queuePollTimer = null;
        if (!queuePollingStarted) return;
        await loadQueue();
        scheduleQueuePoll();
      }, ms);
    }

    function startQueuePolling() {
      if (queuePollingStarted) return;
      queuePollingStarted = true;
      if (queuePollSettingsListener === null) {
        queuePollSettingsListener = () => scheduleQueuePoll();
        settingsListeners.add(queuePollSettingsListener);
      }
      void loadQueue().then(() => scheduleQueuePoll());
      scheduleQueuePoll();
    }

    function stopQueuePolling() {
      queuePollingStarted = false;
      if (queuePollTimer !== null) {
        clearTimeout(queuePollTimer);
        queuePollTimer = null;
      }
      if (queuePollSettingsListener !== null) {
        settingsListeners.delete(queuePollSettingsListener);
        queuePollSettingsListener = null;
      }
    }

    /**
     * 把一处设置改动写回 Host 并实时生效：先乐观更新界面，再 POST
     * /busy-workspace/api/settings，失败时把错误显示出来（不静默丢弃）。
     */
    async function patchSettings(patch) {
      settingsState.value = mergeSettings({ ...settingsState.value, ...patch });
      settingsState.error = "";
      emitSettings();
      try {
        const response = await fetch(SETTINGS_PATH, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ settings: patch }),
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok || payload?.ok !== true) throw new Error("保存失败");
        settingsState.value = mergeSettings(payload.settings);
        settingsState.loaded = true;
        settingsState.error = "";
      } catch (error) {
        settingsState.error = `设置保存失败：${String(error?.message ?? error)}`;
      }
      emitSettings();
    }

    /** 恢复全部「排队叫号展示」字段为默认值（不动原有 busy 设置）。 */
    function resetQueueSettings() {
      return patchSettings({
        queueIntegration: DEFAULT_SETTINGS.queueIntegration,
        queueGroupEnabled: DEFAULT_SETTINGS.queueGroupEnabled,
        queueGroupTitle: DEFAULT_SETTINGS.queueGroupTitle,
        queueLabelStyle: DEFAULT_SETTINGS.queueLabelStyle,
        queueShowTicket: DEFAULT_SETTINGS.queueShowTicket,
        queueShowWaitTime: DEFAULT_SETTINGS.queueShowWaitTime,
        queueNearPulse: DEFAULT_SETTINGS.queueNearPulse,
        queuePollMs: DEFAULT_SETTINGS.queuePollMs,
        queueColors: { ...DEFAULT_SETTINGS.queueColors },
      });
    }

    /** 取消一个排队号（只发取消请求，然后刷新队列）。 */
    async function cancelQueueTicket(ticket) {
      try {
        const response = await fetch(QUEUE_CANCEL_PATH, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ ticket }),
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok || payload?.ok !== true) throw new Error(payload?.error || "取消失败");
        queueUiState.error = "";
      } catch (error) {
        queueUiState.error = `取消失败：${String(error?.message ?? error)}`;
      }
      emitQueueUi();
      await loadQueue();
    }

    /** 保存排号插件的「坐诊位」数量；属于 dsh-queue 配置，不写入 busy-workspace 自己的设置。 */
    async function patchQueueDoctorCount(next, line = "outpatient") {
      const inpatient = line === "inpatient";
      const field = inpatient ? "inpatientDoctorCount" : "doctorCount";
      try {
        const response = await fetch(QUEUE_CONFIG_PATH, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ [field]: next }),
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok || payload?.ok !== true) throw new Error(payload?.error || "保存失败");
        const saved = Number(payload?.config?.[field]);
        if (Number.isInteger(saved) && saved >= 1) {
          if (inpatient) queueState.inpatientDoctors = { ...queueState.inpatientDoctors, limit: saved };
          else queueState.doctors = { ...queueState.doctors, limit: saved };
        }
        queueUiState.error = "";
      } catch (error) {
        queueUiState.error = `${inpatient ? "住院" : "门诊"}坐诊位保存失败：${String(error?.message ?? error)}`;
      }
      emitQueueUi();
      emitQueue();
      await loadQueue();
    }

    /** 在侧边栏里找到某个会话的行并点击跳转；被折叠时先展开所在工作区再试。 */
    function jumpToQueueSession(sessionId) {
      const sid = String(sessionId ?? "");
      if (sid === "") return;
      const targetKey = `session:${sid}`;
      const findRow = () => {
        for (const row of document.querySelectorAll(SELECTOR.sessionRow)) {
          if (row.getAttribute("data-row-key") === targetKey) return row;
        }
        return null;
      };
      const row = findRow();
      if (row !== null) {
        row.click();
        return;
      }
      // 折叠的工作区不会渲染会话行：展开它们后再找一次。
      for (const header of document.querySelectorAll(`${SELECTOR.group} ${SELECTOR.projectRow}[aria-expanded="false"]`)) {
        try {
          header.click();
        } catch {
          /* ignore */
        }
      }
      setTimeout(() => {
        const later = findRow();
        if (later !== null) later.click();
      }, 80);
    }

    /**
     * Apply the plugin's marks to the current DOM.
     *
     * Called on every mutation batch and on a slow timer. It only writes when a
     * value actually changes, so the observer cannot drive itself in a loop
     * through its own attribute writes.
     *
     * @param settings - resolved settings record.
     * @param memory - per-row attention memory, carried across passes.
     */
    /* ── 排队叫号联动：行内号牌 + 侧栏分组 + 设置对话框 ─────────────── */

    const QUEUE_TONE_VARS = {
      running: "--bw-q-running",
      waiting: "--bw-q-waiting",
      near: "--bw-q-near",
      green: "--bw-q-green",
      priority: "--bw-q-priority",
      paused: "--bw-q-paused",
      suspended: "--bw-q-suspended",
      greenSpecial: "--bw-q-green-special",
      greenHigh: "--bw-q-green-high",
      greenOrdinary: "--bw-q-green-ordinary",
      prioritySpecial: "--bw-q-priority-special",
      priorityHigh: "--bw-q-priority-high",
      priorityOrdinary: "--bw-q-priority-ordinary",
      normalSpecial: "--bw-q-normal-special",
      normalHigh: "--bw-q-normal-high",
      normalOrdinary: "--bw-q-normal-ordinary",
    };

    /** 当前生效的状态色：用户自定义优先，否则回退内置默认。 */
    function resolveQueueColor(settings, state) {
      const override = settings?.queueColors?.[state];
      if (typeof override === "string" && HEX_COLOR.test(override)) return override;
      return QUEUE_COLOR_FALLBACK[state] ?? QUEUE_COLOR_FALLBACK.waiting;
    }

    /** 队列行的摘要文字；summary 为空时退回短 session id。 */
    function queueSummaryText(row) {
      const text = typeof row?.summary === "string" ? row.summary.trim() : "";
      if (text !== "") return text;
      const sid = String(row?.sessionId ?? "");
      return sid === "" ? "（未命名会话）" : `会话 ${sid.slice(0, 8)}`;
    }

    /** 行内号牌文字：一律「号 + 类别·等级（或两字简称）」，不只靠颜色。 */
    function queueBadgeText(row, labelStyle = "full") {
      const ticket = String(row?.ticket ?? "");
      const label = queueGradeLabel(row, labelStyle);
      return ticket === "" ? label : `${ticket} ${label}`;
    }

    function clearQueueRowMarks(row) {
      if (row.hasAttribute("data-queue-state")) row.removeAttribute("data-queue-state");
      if (row.hasAttribute("data-queue-grade")) row.removeAttribute("data-queue-grade");
      if (row.hasAttribute("data-queue-ticket")) row.removeAttribute("data-queue-ticket");
      for (const badge of [...row.querySelectorAll(".bw-queue-badge")]) {
        if (badge.parentElement === row) badge.remove();
      }
    }

    /** 给会话行打上排号状态与号牌（不动行本身，只加属性和一个小胶囊）。 */
    function applyQueueRowMarks(settings) {
      const enabled = settings.queueIntegration === true && queueState.reachable === true;
      const labelStyle = settings.queueLabelStyle === "short" ? "short" : "full";
      const bySession = new Map();
      if (enabled) {
        for (const entry of queueState.rows) {
          if (entry !== null && typeof entry === "object" && typeof entry.sessionId === "string") {
            bySession.set(entry.sessionId, entry);
          }
        }
      }
      for (const row of document.querySelectorAll(SELECTOR.sessionRow)) {
        const key = row.getAttribute("data-row-key");
        const sid = key !== null && key.startsWith("session:") ? key.slice(8) : null;
        const entry = sid !== null ? bySession.get(sid) : undefined;
        if (entry === undefined) {
          clearQueueRowMarks(row);
          continue;
        }
        const state = queueDisplayState(entry);
        const gradeKey = queueGradeKey(entry);
        if (row.getAttribute("data-queue-state") !== state) row.setAttribute("data-queue-state", state);
        if (row.getAttribute("data-queue-grade") !== gradeKey) row.setAttribute("data-queue-grade", gradeKey);
        const ticket = String(entry.ticket ?? "");
        if (row.getAttribute("data-queue-ticket") !== ticket) row.setAttribute("data-queue-ticket", ticket);
        const text = settings.queueShowTicket === true ? queueBadgeText(entry, labelStyle) : "";
        let badge = null;
        for (const candidate of row.querySelectorAll(".bw-queue-badge")) {
          if (candidate.parentElement === row) {
            badge = candidate;
            break;
          }
        }
        if (text === "") {
          if (badge !== null) badge.remove();
          continue;
        }
        if (badge === null) {
          badge = document.createElement("span");
          badge.className = "bw-queue-badge";
          const titleEl = row.querySelector(SELECTOR.title);
          if (titleEl !== null && titleEl.parentElement === row) titleEl.insertAdjacentElement("afterend", badge);
          else row.appendChild(badge);
        }
        if (badge.textContent !== text) badge.textContent = text;
        const tip = `${queueGradeLabel(entry, labelStyle)} · ${queueLongLabel(entry)} · ${queueSummaryText(entry)}`;
        if (badge.title !== tip) badge.title = tip;
      }
    }

    /** 面板内容签名：只有真正变化才重建 DOM，避免观察器自激。 */
    let queuePanelSig = "";

    function queuePanelSignature(rows, settings) {
      return JSON.stringify({
        title: settings.queueGroupTitle,
        labelStyle: settings.queueLabelStyle === "short" ? "short" : "full",
        clinicClosed: queueState.clinicClosed === true,
        doctors: [queueState.doctors?.limit ?? 1, queueState.doctors?.running ?? 0],
        inpatientDoctors: [queueState.inpatientDoctors?.limit ?? 1, queueState.inpatientDoctors?.running ?? 0],
        showTime: settings.queueShowWaitTime,
        colors: QUEUE_COLOR_KEYS.map((k) => resolveQueueColor(settings, k)),
        rows: rows.map((r) => [
          r.ticket,
          r.line ?? (queueIsInpatient(r) ? "inpatient" : "outpatient"),
          r.sessionId,
          r.summary,
          r.priority,
          r.grade,
          queueGradeKey(r),
          r.state,
          r.position,
          r.ahead,
          r.near,
          r.suspendedAt ?? null,
          r.rescheduledFrom ?? null,
          r.reopenedFrom ?? null,
          r.transferredFrom ?? null,
          Math.floor((queueTimeMs(r) ?? 0) / 10000),
        ]),
      });
    }

    function queueMake(tag, className, text) {
      const node = document.createElement(tag);
      if (className !== undefined && className !== "") node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    }

    /**
     * 侧边栏顶部的「排号叫号中」分组。它是插在原生分组列表最前面的一个独立
     * 小面板——不搬动官方会话行（官方由 React 自己渲染与排序，搬动会在下一次
     * 重绘时错位），只读取队列快照、点击可跳到对应会话。
     */
    function renderQueuePanel(settings) {
      const allRows = [...queueState.rows].sort(queueSortCompare);
      const rows = allRows.filter((r) => !queueIsInpatient(r));
      const inpatientRows = allRows.filter((r) => queueIsInpatient(r));
      const labelStyle = settings.queueLabelStyle === "short" ? "short" : "full";
      const clinicClosed = queueState.clinicClosed === true;
      const suspendedCount = allRows.filter((row) => row.state === "suspended").length;
      // 只要联动与分组开启，面板就常驻：队列为空、状态刷新、短暂请求失败
      // 都不卸载，避免面板周期性闪烁；队列不可用时由空态文案说明。
      const shouldShow = settings.queueIntegration === true && settings.queueGroupEnabled === true;
      let panel = document.querySelector(".bw-queue-panel");
      if (!shouldShow) {
        if (panel !== null) panel.remove();
        queuePanelSig = "";
        return;
      }
      const firstGroup = document.querySelector(SELECTOR.group);
      const parent = firstGroup !== null ? firstGroup.parentElement : null;
      if (parent === null) {
        // 侧栏重建/切换的瞬间可能暂时没有工作区分组：保留已挂载的面板，
        // 不要拆掉再重挂；下一帧 paint 再按需更新内容。
        if (panel !== null) return;
        queuePanelSig = "";
        return;
      }
      if (panel === null || panel.parentElement !== parent) {
        if (panel !== null) panel.remove();
        panel = document.createElement("div");
        panel.className = "bw-queue-panel";
        panel.setAttribute("role", "group");
        panel.setAttribute("aria-label", settings.queueGroupTitle);
        parent.insertBefore(panel, parent.firstChild);
        queuePanelSig = "";
      }
      const sig = queuePanelSignature(allRows, settings);
      if (sig === queuePanelSig) return;
      queuePanelSig = sig;
      panel.setAttribute("aria-label", settings.queueGroupTitle);
      panel.setAttribute("data-clinic-closed", clinicClosed ? "true" : "false");
      panel.textContent = "";

      const head = queueMake("div", "bw-queue-panel-head");
      head.appendChild(queueMake("span", "bw-queue-panel-title", settings.queueGroupTitle));
      head.appendChild(queueMake("span", "bw-queue-panel-count", String(allRows.length)));
      const gear = queueMake("button", "bw-queue-panel-gear", "⚙");
      gear.type = "button";
      gear.title = "排队叫号设置";
      gear.setAttribute("aria-label", "排队叫号设置");
      gear.addEventListener("click", (event) => {
        event.stopPropagation();
        openQueueDialog();
      });
      head.appendChild(gear);
      panel.appendChild(head);

      const runningRows = rows.filter((r) => r.state === "running");
      const limit = Number.isInteger(queueState.doctors?.limit) && queueState.doctors.limit >= 1 ? queueState.doctors.limit : 1;
      const runningText = runningRows.map((r) => `${r.ticket} ${queueSummaryText(r)}`).join("、");
      const doctorSuffix = limit > 1 ? ` · 坐诊位 ${runningRows.length}/${limit}` : "";
      const boardText = clinicClosed
        ? `停诊中 · 已停诊 ${suspendedCount} 个号${doctorSuffix}`
        : runningRows.length > 0
          ? `正在叫号：${runningText}${doctorSuffix} · 共 ${rows.length} 号`
          : rows.length === 0
            ? `暂无排队号 · 等待新任务${doctorSuffix}`
            : `暂无运行中的号${doctorSuffix} · 共 ${rows.length} 号`;
      const board = queueMake("div", "bw-queue-panel-board", boardText);
      board.title = boardText;
      panel.appendChild(board);
      if (clinicClosed) {
        const allRunning = allRows.filter((r) => r.state === "running");
        const bannerText = allRunning.length > 0
          ? `正在运行的 ${allRunning.map((r) => r.ticket).join("、")} 会跑完本轮后停止；恢复出诊后停诊号按原档位重新发号`
          : "不叫新号、暂不受理挂号；恢复出诊后停诊号按原档位重新发号";
        const banner = queueMake("div", "bw-queue-clinic-banner", bannerText);
        banner.title = bannerText;
        panel.appendChild(banner);
      }

      const list = queueMake("div", "bw-queue-panel-list");
      if (rows.length === 0) {
        if (inpatientRows.length > 0) list.appendChild(queueMake("div", "bw-queue-empty", "门诊线暂无正在运行或等待的号"));
        else list.appendChild(queueMake("div", "bw-queue-empty", "队列暂无正在运行或等待的号"));
      }
      const appendRowItems = (targetList, rowList) => {
      for (const row of rowList) {
        const state = queueDisplayState(row);
        const gradeKey = queueGradeKey(row);
        const item = queueMake("div", "bw-queue-item");
        item.setAttribute("data-state", state);
        item.setAttribute("data-grade", gradeKey);
        item.setAttribute("data-label-style", labelStyle);
        const main = queueMake("button", "bw-queue-item-main");
        main.type = "button";
        const movedFrom = row.state === "waiting" && typeof row.rescheduledFrom === "string" ? row.rescheduledFrom : "";
        const transferredFrom = typeof row.transferredFrom === "string" && row.transferredFrom !== "" ? row.transferredFrom : "";
        const tip = `${movedFrom !== "" ? `改诊自 ${movedFrom} · ` : ""}${transferredFrom !== "" ? `转线自 ${transferredFrom} · ` : ""}${queueGradeLabel(row, labelStyle)} · ${queueLongLabel(row)} · ${queueSummaryText(row)} · ${row.ticket}`;
        main.title = `${tip}（点击跳到会话）`;
        main.setAttribute("aria-label", `${tip}，点击跳到会话`);
        main.addEventListener("click", () => jumpToQueueSession(row.sessionId));
        // 一条彩色横条容纳全部信息：前面是「号 + 等级 + 状态」合成的连续前缀
        // （如「A020 挂普 运行中」），接着是标题，末尾是已等待 / 已运行时长。
        const prefix = queueMake("span", "bw-queue-item-prefix");
        prefix.appendChild(queueMake("span", "bw-queue-item-ticket", String(row.ticket ?? "")));
        prefix.appendChild(queueMake("span", "bw-queue-item-grade", queueGradeLabel(row, labelStyle)));
        prefix.appendChild(queueMake("span", "bw-queue-item-state", queuePanelStateLabel(row, labelStyle)));
        if (movedFrom !== "") {
          const movedTag = queueMake("span", "bw-queue-item-tag", "改诊");
          movedTag.title = `改诊自 ${movedFrom}（旧号已作废）`;
          prefix.appendChild(movedTag);
        }
        if (transferredFrom !== "") {
          const transferTag = queueMake("span", "bw-queue-item-tag", "转线");
          transferTag.title = `转线自 ${transferredFrom}（旧号已作废）`;
          prefix.appendChild(transferTag);
        }
        main.appendChild(prefix);
        const title = queueMake("span", "bw-queue-item-title", queueSummaryText(row));
        title.title = queueSummaryText(row);
        main.appendChild(title);
        const timeMs = queueTimeMs(row);
        if (settings.queueShowWaitTime === true && typeof timeMs === "number" && timeMs > 0) {
          main.appendChild(queueMake("span", "bw-queue-item-time", formatQueueDuration(timeMs)));
        }
        item.appendChild(main);
        const cancel = queueMake("button", "bw-queue-item-cancel", "×");
        cancel.type = "button";
        cancel.title = `取消 ${row.ticket} 排队`;
        cancel.setAttribute("aria-label", `取消 ${row.ticket} 排队`);
        cancel.addEventListener("click", (event) => {
          event.stopPropagation();
          const question = `取消 ${row.ticket} 号（${queueSummaryText(row)}）的排队？`;
          const agreed = typeof window.confirm === "function" ? window.confirm(question) : true;
          if (agreed) void cancelQueueTicket(row.ticket);
        });
        item.appendChild(cancel);
        targetList.appendChild(item);
      }
      };
      appendRowItems(list, rows);
      panel.appendChild(list);
      if (inpatientRows.length > 0) {
        const group = queueMake("div", "bw-queue-group-inpatient");
        group.setAttribute("data-line", "inpatient");
        const iRunning = inpatientRows.filter((r) => r.state === "running");
        const iLimit = Number.isInteger(queueState.inpatientDoctors?.limit) && queueState.inpatientDoctors.limit >= 1 ? queueState.inpatientDoctors.limit : 1;
        const iText = iRunning.map((r) => `${r.ticket} ${queueSummaryText(r)}`).join("、");
        const iSuffix = ` · 坐诊位 ${iRunning.length}/${iLimit}`;
        const iSuspended = inpatientRows.filter((r) => r.state === "suspended").length;
        const iBoardText = clinicClosed
          ? `住院：停诊中 · 已停诊 ${iSuspended} 个号${iSuffix}`
          : iRunning.length > 0
            ? `住院：正在叫号：${iText}${iSuffix} · 共 ${inpatientRows.length} 号`
            : `住院：暂无运行中的号${iSuffix} · 共 ${inpatientRows.length} 号`;
        const iBoard = queueMake("div", "bw-queue-panel-board bw-queue-panel-board-inpatient", iBoardText);
        iBoard.title = iBoardText;
        group.appendChild(iBoard);
        const iList = queueMake("div", "bw-queue-panel-list bw-queue-panel-list-inpatient");
        appendRowItems(iList, inpatientRows);
        group.appendChild(iList);
        panel.appendChild(group);
      }
    }

    /** 颜色变量与脉冲开关写到 :root；随后刷新行与面板。 */
    function applyQueueMarks(settings) {
      const root = document.documentElement;
      const enabled = settings.queueIntegration === true;
      for (const state of QUEUE_COLOR_KEYS) {
        root.style.setProperty(QUEUE_TONE_VARS[state], resolveQueueColor(settings, state));
      }
      const pulse = enabled && settings.queueNearPulse === true ? "true" : "false";
      if (root.getAttribute("data-bw-queue-near-pulse") !== pulse) root.setAttribute("data-bw-queue-near-pulse", pulse);
      applyQueueRowMarks(settings);
      renderQueuePanel(settings);
    }

    /* ── 排队叫号设置对话框（React 组件） ─────────────────────────── */

    function QueueToggleRow({ label, hint, checked, onToggle }) {
      return h(
        "div",
        { className: "bw-queue-field" },
        h(
          "div",
          { className: "bw-queue-field-text" },
          h("div", { className: "bw-queue-field-label" }, label),
          hint ? h("div", { className: "bw-queue-field-hint" }, hint) : null,
        ),
        h(
          "div",
          { className: "bw-queue-field-control" },
          h("button", {
            type: "button",
            className: "bw-queue-toggle",
            role: "switch",
            "aria-checked": checked === true ? "true" : "false",
            "aria-label": label,
            title: label,
            onClick: onToggle,
          }),
        ),
      );
    }

    function QueueTextField({ value, maxLength, onCommit }) {
      const [draft, setDraft] = React.useState(value);
      React.useEffect(() => {
        setDraft(value);
      }, [value]);
      const commit = () => {
        const trimmed = draft.trim();
        const next = trimmed === "" ? value : trimmed.slice(0, maxLength);
        setDraft(next);
        if (next !== value) onCommit(next);
      };
      return h("input", {
        type: "text",
        className: "bw-queue-input bw-queue-input-wide",
        value: draft,
        maxLength,
        spellCheck: false,
        onChange: (event) => setDraft(event.target.value),
        onBlur: commit,
        onKeyDown: (event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          }
        },
      });
    }

    function QueueNumberField({ value, min, max, step, onCommit, disabled = false }) {
      const [draft, setDraft] = React.useState(String(value));
      React.useEffect(() => {
        setDraft(String(value));
      }, [value]);
      const commit = () => {
        const parsed = Number(draft);
        if (!Number.isFinite(parsed)) {
          setDraft(String(value));
          return;
        }
        const upper = Number.isFinite(max) ? max : Infinity;
        const clamped = Math.min(upper, Math.max(min, Math.round(parsed / step) * step));
        setDraft(String(clamped));
        if (clamped !== value) onCommit(clamped);
      };
      return h("input", {
        type: "number",
        className: "bw-queue-input",
        value: draft,
        min,
        step,
        ...(Number.isFinite(max) ? { max } : {}),
        disabled: disabled === true,
        onChange: (event) => setDraft(event.target.value),
        onBlur: commit,
        onKeyDown: (event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          }
        },
      });
    }

    function QueueColorRow({ state, settings }) {
      const resolved = resolveQueueColor(settings, state);
      const override = typeof settings.queueColors?.[state] === "string" ? settings.queueColors[state] : "";
      const custom = override !== "";
      const [draft, setDraft] = React.useState(custom ? override : resolved);
      React.useEffect(() => {
        setDraft(custom ? override : resolved);
      }, [custom, override, resolved]);
      const patch = (value) => {
        void patchSettings({ queueColors: { ...(settings.queueColors ?? {}), [state]: value } });
      };
      const commitHex = () => {
        const next = draft.trim().toLowerCase();
        if (next === "") {
          patch("");
          return;
        }
        if (HEX_COLOR.test(next)) {
          setDraft(next);
          if (next !== override) patch(next);
          return;
        }
        setDraft(resolved);
      };
      const label = QUEUE_COLOR_LABELS[state] ?? state;
      return h(
        "div",
        { className: "bw-queue-field" },
        h(
          "div",
          { className: "bw-queue-field-text" },
          h("div", { className: "bw-queue-field-label" }, label),
          h("div", { className: "bw-queue-field-hint" }, custom ? "已自定义（点「默认」恢复）" : `默认 ${QUEUE_COLOR_FALLBACK[state]}`),
        ),
        h(
          "div",
          { className: "bw-queue-field-control" },
          h(
            "div",
            { className: "bw-queue-color" },
            h("input", {
              type: "color",
              value: resolved,
              "aria-label": `${label}颜色`,
              title: `${label}颜色`,
              onChange: (event) => {
                const next = String(event.target.value).toLowerCase();
                setDraft(next);
                if (HEX_COLOR.test(next)) patch(next);
              },
            }),
            h("input", {
              type: "text",
              className: "bw-queue-input bw-queue-color-hex",
              value: draft,
              spellCheck: false,
              "aria-label": `${label}色值（#RRGGBB）`,
              onChange: (event) => setDraft(event.target.value),
              onBlur: commitHex,
              onKeyDown: (event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitHex();
                }
              },
            }),
            h(
              "button",
              {
                type: "button",
                className: "bw-queue-color-reset",
                disabled: !custom,
                title: "恢复默认颜色",
                onClick: () => patch(""),
              },
              "默认",
            ),
          ),
        ),
      );
    }

    /** 「排队叫号设置」对话框：挂在 shell.overlay 上，实时保存。 */
    function QueueOverlay() {
      const ui = useQueueUi();
      const settings = useSettingsState();
      const queue = useQueueData();
      React.useEffect(() => {
        if (!ui.open) return undefined;
        const onKey = (event) => {
          if (event.key === "Escape") closeQueueDialog();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
      }, [ui.open]);
      if (!ui.open) return null;

      const current = settings.value ?? DEFAULT_SETTINGS;
      const labelStyle = current.queueLabelStyle === "short" ? "short" : "full";
      const errorText = settings.error !== "" ? settings.error : ui.error;
      const patch = (value) => {
        void patchSettings(value);
      };
      const body = h(
        "div",
        { className: "bw-archive-body" },
        errorText !== "" ? h("div", { className: "bw-archive-error", role: "alert" }, errorText) : null,
        h("div", { className: "bw-queue-section-title" }, "联动与分组"),
        h(
          "div",
          { className: "bw-queue-field" },
          h(
            "div",
            { className: "bw-queue-field-text" },
            h("div", { className: "bw-queue-field-label" }, "门诊坐诊位（同时运行的 A 号数）"),
            h(
              "div",
              { className: "bw-queue-field-hint" },
              queue.reachable
                ? `当前 ${queue.doctors.running}/${queue.doctors.limit} 个门诊号在运行。正整数，默认 1；由排号叫号插件实时保存，对所有会话立即生效，改小不会打断已在运行的门诊号。`
                : "需要先连通排号叫号插件才能修改；正整数，默认 1。",
            ),
          ),
          h(
            "div",
            { className: "bw-queue-field-control" },
            h(QueueNumberField, {
              value: queue.doctors?.limit ?? 1,
              min: 1,
              step: 1,
              disabled: !queue.reachable,
              onCommit: (next) => {
                void patchQueueDoctorCount(next, "outpatient");
              },
            }),
          ),
        ),
        h(
          "div",
          { className: "bw-queue-field" },
          h(
            "div",
            { className: "bw-queue-field-text" },
            h("div", { className: "bw-queue-field-label" }, "住院坐诊位（同时运行的 B 号数）"),
            h(
              "div",
              { className: "bw-queue-field-hint" },
              queue.reachable
                ? `当前 ${queue.inpatientDoctors.running}/${queue.inpatientDoctors.limit} 个住院号在运行。与门诊坐诊位相互独立；正整数，默认 1；改小不会打断已在运行的住院号。`
                : "需要先连通排号叫号插件才能修改；正整数，默认 1。",
            ),
          ),
          h(
            "div",
            { className: "bw-queue-field-control" },
            h(QueueNumberField, {
              value: queue.inpatientDoctors?.limit ?? 1,
              min: 1,
              step: 1,
              disabled: !queue.reachable,
              onCommit: (next) => {
                void patchQueueDoctorCount(next, "inpatient");
              },
            }),
          ),
        ),
        h(QueueToggleRow, {
          label: "排队叫号联动",
          hint: "读取 @duma520/dsh-queue 的队列状态；该插件未安装或关闭时面板显示空态，不影响原有的忙碌高亮。",
          checked: current.queueIntegration === true,
          onToggle: () => patch({ queueIntegration: !(current.queueIntegration === true) }),
        }),
        h(QueueToggleRow, {
          label: "显示「排号叫号中」分组",
          hint: "在侧边栏顶部用一个独立小面板列出所有已挂号会话；不搬动原生会话行。",
          checked: current.queueGroupEnabled === true,
          onToggle: () => patch({ queueGroupEnabled: !(current.queueGroupEnabled === true) }),
        }),
        h(
          "div",
          { className: "bw-queue-field" },
          h(
            "div",
            { className: "bw-queue-field-text" },
            h("div", { className: "bw-queue-field-label" }, "分组标题"),
            h("div", { className: "bw-queue-field-hint" }, "最多 40 个字符；清空后回退默认。"),
          ),
          h(
            "div",
            { className: "bw-queue-field-control", style: { width: 160 } },
            h(QueueTextField, {
              value: current.queueGroupTitle,
              maxLength: 40,
              onCommit: (next) => patch({ queueGroupTitle: next }),
            }),
          ),
        ),
        h(QueueToggleRow, {
          label: "在会话行里显示号牌",
          hint: "在会话标题后显示「A005 插队·普通」「A007 急诊·特级」等号牌，并给整行打上对应状态色。",
          checked: current.queueShowTicket === true,
          onToggle: () => patch({ queueShowTicket: !(current.queueShowTicket === true) }),
        }),
        h(
          "div",
          { className: "bw-queue-field" },
          h(
            "div",
            { className: "bw-queue-field-text" },
            h("div", { className: "bw-queue-field-label" }, "号牌文字"),
            h(
              "div",
              { className: "bw-queue-field-hint" },
              "同时决定会话行号牌和侧栏分组面板的长短：全称（长条）如「A020 挂号·普通 运行中」；简称（短条）取类别首字 + 等级首字，如「A020 挂普 运行中」，占位更少。",
            ),
          ),
          h(
            "div",
            { className: "bw-queue-field-control" },
            h(
              "div",
              { className: "bw-queue-segmented", role: "group", "aria-label": "号牌文字" },
              h(
                "button",
                {
                  type: "button",
                  "aria-pressed": labelStyle === "full" ? "true" : "false",
                  title: "全称：急诊·特级 / 插队·高级 / 挂号·普通",
                  onClick: () => patch({ queueLabelStyle: "full" }),
                },
                "全称",
              ),
              h(
                "button",
                {
                  type: "button",
                  "aria-pressed": labelStyle === "short" ? "true" : "false",
                  title: "简称：急特 / 插高 / 挂普",
                  onClick: () => patch({ queueLabelStyle: "short" }),
                },
                "简称",
              ),
            ),
          ),
        ),
        h(QueueToggleRow, {
          label: "显示已等待 / 已运行时长",
          hint: "在分组面板里显示每个号的等待或运行时长（运行中）。",
          checked: current.queueShowWaitTime === true,
          onToggle: () => patch({ queueShowWaitTime: !(current.queueShowWaitTime === true) }),
        }),
        h(QueueToggleRow, {
          label: "即将到号时脉冲提醒",
          hint: "空闲时的队首或紧挨运行号的下一号做轻微呼吸动效；系统开启「减少动态效果」时自动关闭。",
          checked: current.queueNearPulse === true,
          onToggle: () => patch({ queueNearPulse: !(current.queueNearPulse === true) }),
        }),
        h(
          "div",
          { className: "bw-queue-field" },
          h(
            "div",
            { className: "bw-queue-field-text" },
            h("div", { className: "bw-queue-field-label" }, "队列刷新间隔（毫秒）"),
            h("div", { className: "bw-queue-field-hint" }, "允许 500–10000；越小越及时，轮询越频繁。"),
          ),
          h(
            "div",
            { className: "bw-queue-field-control" },
            h(QueueNumberField, {
              value: current.queuePollMs,
              min: 500,
              max: 10000,
              step: 500,
              onCommit: (next) => patch({ queuePollMs: next }),
            }),
          ),
        ),
        h("div", { className: "bw-queue-section-title" }, "状态颜色"),
        ...QUEUE_STATE_COLOR_KEYS.map((state) =>
          h(QueueColorRow, { key: state, state, settings: current }),
        ),
        h(
          "div",
          { className: "bw-queue-preview" },
          ...QUEUE_STATE_COLOR_KEYS.map((state) =>
            h(
              "span",
              { key: state, className: "bw-queue-preview-chip", "data-state": state },
              `${queueTicketPreview(state)} ${QUEUE_COLOR_LABELS[state]}`,
            ),
          ),
        ),
        h("div", { className: "bw-queue-section-title" }, "等级颜色（类别 × 等级）"),
        ...QUEUE_GRADE_COLOR_KEYS.map((gradeKey) =>
          h(QueueColorRow, { key: gradeKey, state: gradeKey, settings: current }),
        ),
        h(
          "div",
          { className: "bw-queue-preview bw-queue-grade-preview" },
          ...QUEUE_GRADE_COLOR_KEYS.map((gradeKey) =>
            h(
              "span",
              { key: gradeKey, className: "bw-queue-preview-chip", "data-grade": gradeKey },
              queueGradePreview(gradeKey, labelStyle),
            ),
          ),
        ),
      );

      return h(
        "div",
        {
          className: "bw-archive-backdrop",
          role: "presentation",
          onMouseDown: (event) => {
            if (event.target === event.currentTarget) closeQueueDialog();
          },
        },
        h(
          "div",
          {
            className: "bw-archive-dialog bw-queue-dialog",
            role: "dialog",
            "aria-modal": "true",
            "aria-labelledby": "bw-queue-settings-title",
          },
          h(
            "div",
            { className: "bw-archive-head" },
            h(
              "div",
              { className: "bw-archive-head-text" },
              h("h2", { id: "bw-queue-settings-title", className: "bw-archive-title" }, "排队叫号设置"),
              h(
                "p",
                { className: "bw-archive-subtitle" },
                "给排号、绿通、暂挂等状态上色并把它们收进侧栏分组；所有改动实时保存，立即生效。",
              ),
            ),
            h(
              "button",
              {
                type: "button",
                className: "bw-archive-close",
                "aria-label": "关闭",
                title: "关闭",
                onClick: closeQueueDialog,
              },
              "×",
            ),
          ),
          body,
          h(
            "div",
            { className: "bw-queue-foot" },
            h("span", null, "队列数据来自 @duma520/dsh-queue；这些设置保存在 busy-workspace 的自身配置里。"),
            h(
              "div",
              { className: "bw-queue-foot-actions" },
              h(
                "button",
                {
                  type: "button",
                  className: "bw-queue-btn",
                  onClick: () => {
                    void resetQueueSettings();
                  },
                },
                "恢复排队默认值",
              ),
              h(
                "button",
                {
                  type: "button",
                  className: "bw-queue-btn bw-queue-btn-primary",
                  onClick: closeQueueDialog,
                },
                "完成",
              ),
            ),
          ),
        ),
      );
    }

    /** 预览用示例号：每个状态给一个典型号牌。 */
    function queueTicketPreview(state) {
      switch (state) {
        case "running":
          return "A003";
        case "near":
          return "A005";
        case "green":
          return "A007 绿通";
        case "priority":
          return "A005 优先";
        case "paused":
          return "A001";
        case "suspended":
          return "A018";
        default:
          return "A006";
      }
    }

    /** 等级颜色预览的示例票号 / 类别 / 等级；文字随 queueLabelStyle 切换。 */
    const QUEUE_GRADE_PREVIEWS = {
      greenSpecial: ["A007", "green", "special"],
      greenHigh: ["A008", "green", "high"],
      greenOrdinary: ["A009", "green", "ordinary"],
      prioritySpecial: ["A010", "priority", "special"],
      priorityHigh: ["A011", "priority", "high"],
      priorityOrdinary: ["A012", "priority", "ordinary"],
      normalSpecial: ["A013", "normal", "special"],
      normalHigh: ["A014", "normal", "high"],
      normalOrdinary: ["A015", "normal", "ordinary"],
    };

    /** 等级颜色预览：把 9 档「类别·等级」（或两字简称）直接显示在色块里。 */
    function queueGradePreview(gradeKey, labelStyle = "full") {
      const [ticket, priority, grade] = QUEUE_GRADE_PREVIEWS[gradeKey] ?? QUEUE_GRADE_PREVIEWS.normalOrdinary;
      return `${ticket} ${queueGradeLabel({ priority, grade }, labelStyle)}`;
    }

    /** 注册「排队叫号设置」对话框到 shell.overlay。 */
    function registerQueueUi(ctx) {
      ctx.effect(
        () =>
          ctx.slots.inject("shell.overlay", () =>
            ctx.slots.register(
              {
                name: "shell.overlay",
                id: "busy-workspace-queue-settings",
                order: 901,
                label: () => "排队叫号设置",
              },
              QueueOverlay,
            ),
          ),
        "busy-workspace: queue settings overlay",
      );
    }

    function paint(settings, memory) {
      const now = Date.now();
      const unreadMs = settings.unreadHoldMinutes * 60 * 1000;
      const root = document.documentElement;
      root.setAttribute(INTENSITY_ATTR, String(settings.intensity));

      // --- session rows ---
      // Assessed first, because the workspace marks are a summary of them.
      const rows = [...document.querySelectorAll(SELECTOR.sessionRow)];
      const seen = new Set();
      const perGroup = new Map();

      for (const row of rows) {
        const verdict = assess(row, now, memory, settings);
        seen.add(rowKey(row));

        const mark = settings.highlightRunningSessions ? verdict.mark : null;
        if (mark !== null) setAttr(row, MARK_ATTR, mark);
        else dropAttr(row, MARK_ATTR);

        if (verdict.subagents !== null && settings.highlightRunningSessions) {
          setAttr(row, SUBAGENT_ATTR, verdict.subagents);
        } else {
          dropAttr(row, SUBAGENT_ATTR);
        }

        const group = groupOf(row);
        if (group !== null && verdict.active) {
          let entry = perGroup.get(group);
          if (entry === undefined) {
            entry = { tally: new Map(), words: new Set() };
            perGroup.set(group, entry);
          }
          entry.tally.set(verdict.phase, (entry.tally.get(verdict.phase) ?? 0) + 1);
          if (verdict.word !== null) entry.words.add(verdict.word);
        }
      }

      // Forget rows that are gone, so a long-lived tab cannot accumulate state.
      for (const key of [...memory.keys()]) {
        if (!seen.has(key)) memory.delete(key);
      }

      // --- workspace groups ---
      // Collected globally, not through the list container: the container is
      // reached as each group's parent, the only handle that survives a hashed
      // class rename or a role change.
      const groups = [...document.querySelectorAll(SELECTOR.group)];
      const listParents = new Set();
      const promotedParents = new Set();
      const archivedIds = new Set(archiveState.entries.map((entry) => entry.workspaceId));

      /*
       * The workspaces whose session list is holding rows back. The official
       * control renders only while there is something behind it, and its own
       * `aria-expanded` says whether those rows are still out of sight — so
       * this reads a contract the list already maintains rather than inferring
       * a count from what happens to be visible.
       */
      const held = new Set();
      for (const control of document.querySelectorAll(SELECTOR.overflow)) {
        if (control.getAttribute("aria-expanded") !== "false") continue;
        const holder = control.closest(SELECTOR.group);
        if (holder !== null) held.add(holder);
      }

      const liveGroups = new Set();

      for (const group of groups) {
        const parent = group.parentElement;
        if (parent !== null) listParents.add(parent);

        const identity = groupIdentity(group);
        if (identity !== null) liveGroups.add(identity);
        setAttr(group, ARCHIVED_ATTR, isGroupArchived(identity, archivedIds) ? "true" : "false");
        const isHeld = held.has(group);
        setAttr(group, HELD_ATTR, isHeld ? "true" : "false");

        let summary = summarise(perGroup.get(group));
        if (summary !== null) {
          if (identity !== null) groupMemory.set(identity, { summary, at: now });
        } else if (isHeld && identity !== null) {
          /*
           * Rows are being held back and none of the visible ones is active.
           * The workspace may still be holding the one row the user needed to
           * see; the last phase it reported is reused until it ages out, on the
           * same clock an unread completion is held for.
           */
          const remembered = groupMemory.get(identity);
          if (remembered !== undefined && now - remembered.at <= unreadMs) summary = remembered.summary;
        }

        const promoted =
          summary !== null && (settings.pinBusyWorkspaces || settings.highlightBusyWorkspaceHeaders);
        setAttr(group, BUSY_ATTR, promoted ? "true" : "false");

        const rank = summary !== null && settings.pinBusyWorkspaces ? summary.rank : 0;
        setAttr(group, RANK_ATTR, String(rank));
        if (rank > 0 && parent !== null) promotedParents.add(parent);

        const header = group.querySelector(SELECTOR.projectRow);
        if (header !== null) {
          setAttr(header, COUNT_ATTR, String(summary?.count ?? 0));
          setAttr(header, MULTI_ATTR, (summary?.count ?? 0) > 1 ? "true" : "false");
          setAttr(header, STATE_ATTR, summary?.mark ?? "none");
          setAttr(header, LABEL_ATTR, summary?.label ?? "");
        }
      }

      // Forget workspaces that are gone, on the same principle as the row map.
      for (const key of [...groupMemory.keys()]) {
        if (!liveGroups.has(key)) groupMemory.delete(key);
      }

      // Only a container that actually holds a promoted group becomes a flex
      // column, so an unmodified list keeps its official layout exactly.
      for (const parent of listParents) {
        if (promotedParents.has(parent)) setAttr(parent, LIST_ATTR, "true");
        else dropAttr(parent, LIST_ATTR);
      }

      // --- the settle moment ---
      for (const row of rows) {
        const mark = row.getAttribute(MARK_ATTR);
        const key = rowKey(row);
        const wasRunning = settleWatch.get(key) === true;
        const running = mark === "running";

        // A run that ended normally gets one pulse. An interrupted or promoted
        // row is skipped: a green flash there would misreport what happened.
        if (settings.notifyOnCompletion && wasRunning && !running && mark !== "interrupted") {
          if (row.getAttribute(SETTLED_ATTR) !== "true") {
            row.setAttribute(SETTLED_ATTR, "true");
            const clear = () => {
              row.removeAttribute(SETTLED_ATTR);
              row.removeEventListener("animationend", clear);
            };
            row.addEventListener("animationend", clear, { once: true });
            // A reduced-motion user gets no animationend, so the attribute is
            // cleared on a timer as well; the flag is idempotent either way.
            setTimeout(clear, 1400);
          }
        }
        settleWatch.set(key, running);
      }
      for (const key of [...settleWatch.keys()]) {
        if (!seen.has(key)) settleWatch.delete(key);
      }

      // 排队叫号联动（@duma520/dsh-queue）：行内号牌、状态色与侧栏分组面板。
      // 放在最后，不改动上面任何 busy 判定。
      try {
        applyQueueMarks(settings);
      } catch {
        // 队列联动失败不能影响主功能；下一次重绘会重试。
      }
    }

    /** The attribute value for a phase, used when summarising a workspace. */
    function markOf(phase) {
      return PHASE[phase]?.mark ?? null;
    }

    /**
     * Reduce one workspace's promoted rows to the single line its header states.
     *
     * The header speaks for its most urgent phase — so a workspace with one
     * waiting and one running session says it is waiting, because that is the
     * one that needs the user — and the count belongs to that phase alone.
     * Summing across phases would let a workspace with one running and one
     * finishing row claim "2 个运行中", which neither row says.
     *
     * @param entry - the tally collected for this group, or undefined.
     * @returns the summary, or null when nothing promotes.
     */
    function summarise(entry) {
      if (entry === undefined || entry.tally.size === 0) return null;
      let dominant = null;
      for (const phase of entry.tally.keys()) {
        if (dominant === null || PHASE[phase].rank > PHASE[dominant].rank) dominant = phase;
      }
      // A workspace whose waiting rows all want the same thing says that thing;
      // a mixed bag falls back to the phase's own word.
      const word = dominant === "pending" && entry.words.size === 1 ? [...entry.words][0] : null;
      return {
        phase: dominant,
        mark: markOf(dominant),
        rank: PHASE[dominant].rank,
        count: entry.tally.get(dominant),
        label: word ?? PHASE[dominant].label,
      };
    }

    /**
     * Rows that were running on the previous pass, for the settle animation.
     *
     * Kept separate from the attention memory because it answers a different
     * question: the memory asks "what is this row now", this asks "was it live a
     * moment ago".
     */
    const settleWatch = new Map();

    /**
     * The last attention phase each workspace reported, keyed by its own
     * `data-row-key`.
     *
     * This exists for one situation the row memory cannot cover: the official
     * list keeps five idle sessions on screen and holds the rest behind its
     * overflow control. A session that finished while the user was away can be
     * one of the held rows, and then nothing in the DOM says the workspace is
     * worth looking at — the row that would have said it is simply not
     * rendered. Remembering the phase the group reached while that row was
     * still visible is what keeps a completion findable through a collapse.
     *
     * It is deliberately bounded by the same clock as an unread completion, so
     * a remembered phase cannot outlive the thing it reports.
     */
    const groupMemory = new Map();

    /**
     * Mount the observer.
     *
     * The observer is attached to `document.body` with `subtree` so it also
     * survives the sidebar being unmounted and remounted (a collapsed rail, a
     * narrow viewport, a plugin slot re-registering). The paint pass is
     * coalesced into one animation frame because a single React commit mutates
     * many nodes and repainting per record would be wasted work.
     *
     * A slow timer drives the same pass as well, because a row crosses the
     * retention windows by the passage of time rather than by a DOM change:
     * without it, a promoted completion could never go quiet on its own, and a
     * `seen` row could never finish its dwell.
     *
     * @param ctx - plugin context.
     */
    function register(ctx) {
      const disposeStyle = insertStyle();
      registerArchiveUi(ctx);
      registerQueueUi(ctx);
      const memory = new Map();
      let scheduled = false;
      const currentSettings = () => settingsState.value ?? DEFAULT_SETTINGS;

      const run = () => {
        scheduled = false;
        try {
          paint(currentSettings(), memory);
        } catch {
          // A paint failure must never break the host UI; the next mutation retries.
        }
      };

      const schedule = () => {
        if (scheduled) return;
        scheduled = true;
        requestAnimationFrame(run);
      };
      requestArchiveRepaint = schedule;

      // 队列轮询只在「联动开启」时运行；设置一变就跟着起停。
      const syncQueuePolling = () => {
        if (currentSettings().queueIntegration === true) startQueuePolling();
        else stopQueuePolling();
      };
      const onSettingsChange = () => {
        syncQueuePolling();
        schedule();
      };
      const onQueueChange = () => schedule();
      settingsListeners.add(onSettingsChange);
      queueListeners.add(onQueueChange);

      const observer = new MutationObserver(schedule);
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["data-state", "class", "aria-selected"],
      });

      // One minute is far finer than any window it guards, so the cost is a
      // rounding error next to their resolution.
      const tick = setInterval(schedule, 60 * 1000);

      // The Host half is optional: a composition carrying only the client
      // bundle keeps the defaults, which is a working configuration.
      const load = async () => {
        try {
          const response = await fetch(SETTINGS_PATH, { headers: { accept: "application/json" } });
          if (!response.ok) return;
          const payload = await response.json();
          settingsState.value = mergeSettings(payload?.settings);
          settingsState.loaded = true;
          settingsState.error = "";
          emitSettings();
          schedule();
        } catch {
          /* defaults already applied */
        }
      };
      void load();
      void loadArchive();
      syncQueuePolling();

      // Re-read settings when the tab regains focus, so a settings change made
      // in another window lands without a reload.
      const onFocus = () => {
        void load();
        void loadArchive();
        if (currentSettings().queueIntegration === true) void loadQueue();
      };
      window.addEventListener("focus", onFocus);

      schedule();

      ctx.effect(
        () => () => {
          observer.disconnect();
          clearInterval(tick);
          window.removeEventListener("focus", onFocus);
          settingsListeners.delete(onSettingsChange);
          queueListeners.delete(onQueueChange);
          stopQueuePolling();
          disposeStyle();
          memory.clear();
          settleWatch.clear();
          requestArchiveRepaint = () => {};
          archiveState.open = false;
          archiveState.busyId = null;
          queueUiState.open = false;
          queueUiState.error = "";
          queueState.rows = [];
          queueState.reachable = false;
          queueState.loaded = false;
        },
        "busy-workspace: sidebar observer",
      );

      // Named so the Host-side plugin inventory can see what mounted.
      ctx.logger?.info?.("busy-workspace: sidebar indicator active");
    }

    /** Client entry point. */
    function apply(ctx) {
      register(ctx);
    }

    exports.apply = apply;
    exports.inject = inject;
    exports.name = name;
    return exports;
  },
});
