/**
 * Self-contained checks for the pure parts of both halves.
 *
 * These run without a browser and without a Harness. They cover the settings
 * normalisation on the Host side, the selector contracts on the client side,
 * and — most importantly — the **attention model**, which is exercised by
 * lifting the real `assess()` / `ageOf()` bodies out of the bundle and running
 * them against synthetic official rows. The retention rules are the part a
 * silent regression would break without changing any DOM shape.
 *
 * Run with `node test/run.mjs`.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

// Keep the Host-side archive/settings checks away from the real ~/.dsh state.
const testHome = mkdtempSync(join(tmpdir(), "dsh-busy-workspace-test-"));
const originalDshHome = process.env.DSH_HOME;
process.env.DSH_HOME = testHome;

const host = await import(`file://${join(root, "lib", "index.js").replace(/\\/g, "/")}`);
const clientSource = readFileSync(join(root, "lib", "client.js"), "utf8");

let passed = 0;
let failed = 0;

/** Run one named check, reporting rather than throwing. */
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok   ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`  FAIL ${name}`);
    console.log(`       ${error.message}`);
  }
}

console.log("host: settings normalisation");

check("defaults are returned for a non-object", () => {
  const s = host.normalizeSettings(null);
  assert.equal(s.pinBusyWorkspaces, true);
  assert.equal(s.intensity, 0.6);
  assert.equal(s.unreadHoldMinutes, 480);
  assert.equal(s.seenHoldMinutes, 15);
  assert.equal(s.staleRunMinutes, 360);
});

check("booleans are taken from the document", () => {
  const s = host.normalizeSettings({ pinBusyWorkspaces: false, notifyOnCompletion: false });
  assert.equal(s.pinBusyWorkspaces, false);
  assert.equal(s.notifyOnCompletion, false);
});

check("a non-boolean falls back to the default", () => {
  assert.equal(host.normalizeSettings({ pinBusyWorkspaces: "yes" }).pinBusyWorkspaces, true);
});

check("intensity is clamped into range", () => {
  assert.equal(host.normalizeSettings({ intensity: 5 }).intensity, 1);
  assert.equal(host.normalizeSettings({ intensity: -3 }).intensity, 0);
});

check("the retention windows are clamped into range", () => {
  assert.equal(host.normalizeSettings({ unreadHoldMinutes: 99999 }).unreadHoldMinutes, 10080);
  assert.equal(host.normalizeSettings({ unreadHoldMinutes: -1 }).unreadHoldMinutes, 0);
  assert.equal(host.normalizeSettings({ seenHoldMinutes: 99999 }).seenHoldMinutes, 1440);
  assert.equal(host.normalizeSettings({ seenHoldMinutes: -5 }).seenHoldMinutes, 0);
  // A zero stale window would mark every running session as interrupted.
  assert.equal(host.normalizeSettings({ staleRunMinutes: 0 }).staleRunMinutes, 30);
  assert.equal(host.normalizeSettings({ staleRunMinutes: 1e9 }).staleRunMinutes, 10080);
});

check("non-numeric durations fall back to the defaults", () => {
  const s = host.normalizeSettings({ unreadHoldMinutes: "8h", seenHoldMinutes: Number.NaN, staleRunMinutes: null });
  assert.equal(s.unreadHoldMinutes, 480);
  assert.equal(s.seenHoldMinutes, 15);
  assert.equal(s.staleRunMinutes, 360);
});

check("a non-finite intensity falls back to the default", () => {
  assert.equal(host.normalizeSettings({ intensity: Number.NaN }).intensity, 0.6);
  assert.equal(host.normalizeSettings({ intensity: "0.9" }).intensity, 0.6);
});

check("unknown keys are dropped", () => {
  const s = host.normalizeSettings({ pinned: true, __proto__: { polluted: true } });
  assert.equal(Object.hasOwn(s, "pinned"), false);
  assert.equal(Object.hasOwn(s, "polluted"), false);
});

check("every default field survives normalisation", () => {
  const s = host.normalizeSettings({});
  assert.deepEqual(Object.keys(s).sort(), Object.keys(host.DEFAULT_SETTINGS).sort());
});

check("every numeric default has a declared range", () => {
  // Adding a field to the defaults without a range would silently skip clamping.
  const clientLimits = clientSource.match(/const NUMERIC_LIMITS = (\{[\s\S]*?\n    \});/)[1];
  const declared = Object.keys(eval(`(${clientLimits})`));
  for (const field of ["intensity", "unreadHoldMinutes", "seenHoldMinutes", "staleRunMinutes"]) {
    assert.ok(declared.includes(field), `expected a client range for ${field}`);
    assert.equal(typeof host.normalizeSettings({})[field], "number");
  }
});

console.log("client: module contract");

check("declares the official loader entry", () => {
  assert.match(clientSource, /window\.__ModuleLoader__\.load\(\{/);
  assert.match(clientSource, /id: "@duma520\/dsh-busy-workspace"/);
  assert.match(clientSource, /factory: \(require\)/);
});

check("exports apply and inject", () => {
  assert.match(clientSource, /exports\.apply = apply/);
  assert.match(clientSource, /exports\.inject = inject/);
  assert.match(clientSource, /const inject = \["slots", "contextMenus"\]/);
});

console.log("client: local workspace archive");

check("the archive UI uses the official slot and context-menu seats", () => {
  assert.match(clientSource, /const ARCHIVE_PATH = "\/busy-workspace\/api\/archive"/);
  assert.match(clientSource, /ctx\.slots\.inject\("sidebar\.workspaces\.header\.action"/);
  assert.match(clientSource, /ctx\.slots\.register\(\s*\{\s*name: "sidebar\.workspaces\.header\.action"/);
  assert.match(clientSource, /ctx\.slots\.register\(\s*\{\s*name: "shell\.overlay"/);
  assert.match(clientSource, /ctx\.contextMenus\.register\(\{\s*id: "busy-workspace\.archive",\s*target: "workspace"/);
  assert.match(clientSource, /label: archived \? "取消归档工作区" : "归档工作区（仅隐藏）"/);
  assert.match(clientSource, /archiveWorkspace\(workspaceId, target\.displayTitle, target\.path\)/);
});

check("archiving hides a workspace group without unmounting or deleting it", () => {
  assert.match(clientSource, /const ARCHIVED_ATTR = "data-busy-archived"/);
  assert.match(clientSource, /\[data-busy-archived="true"\] \{\s*display: none !important;\s*\}/);
  assert.match(clientSource, /setAttr\(group, ARCHIVED_ATTR, isGroupArchived\(identity, archivedIds\) \? "true" : "false"\)/);
  assert.match(clientSource, /requestArchiveRepaint\(\)/);
  assert.match(clientSource, /void loadArchive\(\)/);
  assert.ok(!/archiveRequest\("DELETE"/.test(clientSource), "archive must never call a delete API");
});

check("the archive trigger keeps its full glyph and count pill inside DSH's header slot", () => {
  // DSH 0.4.0's `.headerActionList button` forces width:28px/padding:0 and the
  // list clips at count*32-4. Our rule must outrank that specificity.
  const css = clientSource.match(/const CSS = `([\s\S]*?)`;/)[1];
  assert.match(
    css,
    /\[class\*="_headerActionList"\] button\.bw-archive-trigger \{[^}]*width: auto;[^}]*padding: 0 6px;[^}]*\}/,
  );
  assert.match(
    css,
    /\[class\*="_headerActionList"\]:has\(\.bw-archive-trigger\):not\(\[class\*="headerActionsHidden"\]\) \{\s*max-width: calc\(var\(--workspace-header-action-count, 1\) \* 32px \+ 32px\);\s*\}/,
  );
});

check("the archive group mapping only hides exact workspace keys", () => {
  const isGroupArchived = new Function(
    `${extractFunction(clientSource, "isGroupArchived")}
     return isGroupArchived;`,
  )();
  const ids = new Set(["ws-1"]);
  assert.equal(isGroupArchived("workspace:ws-1", ids), true);
  assert.equal(isGroupArchived("workspace:ws-2", ids), false);
  assert.equal(isGroupArchived("session:ws-1", ids), false);
  assert.equal(isGroupArchived(null, ids), false);
});

check("archive entries are bounded, trimmed and de-duplicated", () => {
  const normalize = new Function(
    `${extractFunction(clientSource, "normalizeArchiveItems")}
     return normalizeArchiveItems;`,
  )();
  const items = normalize([
    { workspaceId: "  ws-1  ", title: " 我的工作区 ", path: "/fixture/work", archivedAt: 100 },
    { workspaceId: "ws-1", title: "重复", archivedAt: 200 },
    { workspaceId: "" },
    { workspaceId: 42 },
    null,
  ]);
  assert.deepEqual(items, [{ workspaceId: "ws-1", title: " 我的工作区 ", path: "/fixture/work", archivedAt: 100 }]);
  assert.deepEqual(normalize("not-an-array"), []);
});

check("the archive dialog is a modal with restore controls and Esc handling", () => {
  assert.match(clientSource, /role: "dialog",\s*"aria-modal": "true"/);
  assert.match(clientSource, /event\.key === "Escape"/);
  assert.match(clientSource, /void restoreWorkspace\(entry\.workspaceId\)/);
  assert.match(clientSource, /不会删除任何会话或文件/);
  assert.match(clientSource, /bw-archive-backdrop/);
  assert.match(clientSource, /@media \(max-width: 520px\)/);
});

check("the served module id matches the bundle name", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.equal(pkg.name, "@duma520/dsh-busy-workspace");
  assert.ok(clientSource.includes(`id: "${pkg.name}"`));
});

check("the client defaults mirror the Host defaults", () => {
  const literal = clientSource.match(/const DEFAULT_SETTINGS = (\{[\s\S]*?\n    \});/)[1];
  const clientDefaults = eval(`(${literal})`);
  assert.deepEqual(clientDefaults, host.DEFAULT_SETTINGS);
});

console.log("client: selector contract");

check("the status attribute is matched, not the hashed class", () => {
  // data-state is the primitive's own contract. It is additionally required to
  // be the primitive's own node (aria-hidden) and to carry a known session
  // value, because a row's leading cell can also hold another plugin's seat.
  assert.match(clientSource, /statusDot: ':scope > \[class\*="_slot"\] > \[data-state\]\[aria-hidden="true"\]'/);
  assert.match(clientSource, /KNOWN_STATES\.has\(state\)/);
});

check("hashed CSS-module classes are matched by suffix", () => {
  for (const suffix of ["_groupSection", "_projectRow", "_sessionRow", "_title", "_rowResting", "_time", "_slot", "_visuallyHidden"]) {
    assert.ok(
      clientSource.includes(`[class*="${suffix}"]`),
      `expected a suffix selector for ${suffix}`,
    );
  }
});

check("the list container is reached as the group's parent, not by role", () => {
  // The official session list renders no role="tree", so an earlier version's
  // `[class*="_list"][role="tree"]` matched nothing and promotion never ran.
  // Comments are stripped first: the source explains the old selector in prose.
  const code = clientSource.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  assert.ok(
    !/\[[^\]]*role="tree"/.test(code),
    'a role="tree" selector would silently match nothing in the official sidebar',
  );
  assert.match(clientSource, /group\.parentElement/);
  assert.match(clientSource, /LIST_ATTR/);
  assert.match(clientSource, /\[data-busy-list="true"\] > \[data-busy-rank="4"\]/);
});

check("the session state set is the official DSH 0.4 ongoing/warning/done/error/idle", () => {
  // Read from Rows.tsx in DSH 0.4.0: `failed` completions render a red `error`
  // dot, so error must be recognised as a session state rather than filtered
  // out as a foreign decoration.
  assert.match(clientSource, /KNOWN_STATES = new Set\(\["ongoing", "warning", "done", "error", "idle"\]\)/);
  for (const state of ['"warning"', '"ongoing"', '"done"', '"error"']) {
    assert.ok(clientSource.includes(`=== ${state}`), `expected a branch for ${state}`);
  }
});

check("selection is read from the accessibility contract", () => {
  assert.match(clientSource, /row\.getAttribute\("aria-selected"\) === "true"/);
  assert.ok(
    clientSource.includes('attributeFilter: ["data-state", "class", "aria-selected"]'),
    "a selection change must trigger a repaint",
  );
});

console.log("client: attention model (the behaviour this plugin exists for)");

/**
 * Pull one function's exact source out of the client bundle by brace matching,
 * so the checks below run the shipped logic rather than a restatement of it.
 */
function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `expected ${name} in the client source`);
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced braces in ${name}`);
}

/** Pull out a literal assigned with a known opener, tolerating nested braces. */
function extractLiteral(source, name, open, close) {
  const prefix = `const ${name} = ${open}`;
  const start = source.indexOf(prefix);
  assert.ok(start >= 0, `expected ${name} in the client source`);
  let depth = 0;
  for (let i = start + prefix.length - 1; i < source.length; i += 1) {
    if (source[i] === open) depth += 1;
    else if (source[i] === close) {
      depth -= 1;
      if (depth === 0) return source.slice(start + prefix.length - 1, i + 1);
    }
  }
  throw new Error(`unbalanced ${name}`);
}

const literal = (name, open, close) => eval(`(${extractLiteral(clientSource, name, open, close)})`);

const SELECTOR = literal("SELECTOR", "{", "}");
const PHASE = literal("PHASE", "{", "}");
const AGE_UNITS = literal("AGE_UNITS", "[", "]");
const KNOWN_STATES = new Set(eval(clientSource.match(/const KNOWN_STATES = new Set\((\[[^\]]*\])\)/)[1]));

const sandbox = new Function(
  "SELECTOR",
  "KNOWN_STATES",
  "AGE_UNITS",
  "PHASE",
  `${extractFunction(clientSource, "statusStateOf")}
   ${extractFunction(clientSource, "ageOf")}
   ${extractFunction(clientSource, "pendingWordOf")}
   ${extractFunction(clientSource, "isSelected")}
   ${extractFunction(clientSource, "subagentsOf")}
   ${extractFunction(clientSource, "groupOf")}
   ${extractFunction(clientSource, "rowKey")}
   ${extractFunction(clientSource, "assess")}
   return { statusStateOf, ageOf, pendingWordOf, isSelected, subagentsOf, rowKey, assess };`,
)(SELECTOR, KNOWN_STATES, AGE_UNITS, PHASE);

const SETTINGS = {
  pinBusyWorkspaces: true,
  highlightRunningSessions: true,
  highlightBusyWorkspaceHeaders: true,
  notifyOnCompletion: true,
  intensity: 0.6,
  unreadHoldMinutes: 480,
  seenHoldMinutes: 15,
  staleRunMinutes: 360,
};

const MINUTE = 60 * 1000;

/**
 * A stand-in for one official session row: a status dot, a relative-time (or
 * pending) label, an optional selection, and an optional hidden subagent label.
 * Every field is mutable so a test can drive a row through a lifecycle.
 */
function makeRow(initial = {}) {
  const row = {
    dot: initial.dot ?? null,
    time: initial.time ?? null,
    selected: initial.selected ?? false,
    subagents: initial.subagents ?? null,
    key: initial.key ?? "session:1",
    className: "",
    getAttribute(name) {
      if (name === "data-row-key") return row.key;
      if (name === "aria-selected") return row.selected ? "true" : "false";
      return null;
    },
    querySelector(selector) {
      if (selector === SELECTOR.statusDot) {
        return row.dot === null ? null : { getAttribute: () => row.dot };
      }
      if (selector === SELECTOR.time) {
        return row.time === null ? null : { textContent: row.time };
      }
      if (selector === SELECTOR.leading) {
        return row.subagents === null
          ? null
          : { querySelectorAll: () => [{ textContent: row.subagents }] };
      }
      if (selector === SELECTOR.title) return { textContent: "" };
      return null;
    },
    closest() {
      return null;
    },
  };
  return row;
}

const assess = (row, now, memory = new Map(), settings = SETTINGS) =>
  sandbox.assess(row, now, memory, settings);

check("the displayed age is parsed in both shipped locales", () => {
  const cases = [
    ["刚刚", 0],
    ["9分钟", 9 * MINUTE],
    ["2小时", 2 * 60 * MINUTE],
    ["11天", 11 * 24 * 60 * MINUTE],
    ["3个月", 3 * 30 * 24 * 60 * MINUTE],
    ["1年", 365 * 24 * 60 * MINUTE],
    ["now", 0],
    ["9min", 9 * MINUTE],
    ["2h", 2 * 60 * MINUTE],
    ["11d", 11 * 24 * 60 * MINUTE],
    ["3mo", 3 * 30 * 24 * 60 * MINUTE],
    ["2y", 2 * 365 * 24 * 60 * MINUTE],
  ];
  for (const [label, expected] of cases) {
    assert.equal(sandbox.ageOf(makeRow({ dot: "done", time: label })), expected, `age of "${label}"`);
  }
});

check("a pending-interaction label is not mistaken for an age", () => {
  for (const label of ["待审批", "计划待审", "待回答", "Approval", ""]) {
    assert.equal(sandbox.ageOf(makeRow({ dot: "warning", time: label })), null, `age of "${label}"`);
  }
});

check("a foreign element carrying data-state is not read as the session status", () => {
  for (const foreign of ["failed", "preparing", ""]) {
    assert.equal(sandbox.statusStateOf(makeRow({ dot: foreign, time: "1分钟" })), null, `state "${foreign}"`);
  }
  for (const known of ["ongoing", "warning", "done", "error", "idle"]) {
    assert.equal(sandbox.statusStateOf(makeRow({ dot: known, time: "1分钟" })), known);
  }
});

check("a failed run (error dot) is marked in the error colour but never promoted", () => {
  const verdict = assess(makeRow({ dot: "error", time: "1分钟" }));
  assert.equal(verdict.mark, "interrupted");
  assert.equal(verdict.rank, 0);
  assert.equal(verdict.active, false);
});

check("DSH 0.4.0 nests the time label inside rowResting", () => {
  assert.ok(clientSource.includes('time: \':scope > [class*="_rowResting"] > [class*="_time"]\''));
});

check("waiting on the user outranks everything and is never age-gated", () => {
  const verdict = assess(makeRow({ dot: "warning", time: "待审批" }));
  assert.equal(verdict.phase, "pending");
  assert.equal(verdict.rank, 4, "waiting must sort above running");
  assert.equal(verdict.active, true);
  // The exact official kind is surfaced, so the badge can name the action.
  assert.equal(verdict.word, "待审批");
  assert.equal(assess(makeRow({ dot: "warning", time: "Approval" })).word, "Approval");
});

check("a genuinely running session is blue and promoted", () => {
  for (const label of ["刚刚", "1分钟", "10分钟", "5小时"]) {
    const verdict = assess(makeRow({ dot: "ongoing", time: label }));
    assert.equal(verdict.phase, "running", `running "${label}"`);
    assert.equal(verdict.rank, 3);
    assert.equal(verdict.active, true);
  }
});

check("a stale 'running' row is reported as interrupted but never promoted", () => {
  // Promoting it is what dragged days-old workspaces back to the top.
  for (const label of ["7小时", "2天", "11天"]) {
    const verdict = assess(makeRow({ dot: "ongoing", time: label }));
    assert.equal(verdict.mark, "interrupted", `stale "${label}"`);
    assert.equal(verdict.rank, 0, `stale "${label}" must not promote`);
    assert.equal(verdict.active, false);
  }
});

check("an unopened completion is promoted for the unread window", () => {
  for (const label of ["刚刚", "9分钟", "2小时", "7小时"]) {
    const verdict = assess(makeRow({ dot: "done", time: label }));
    assert.equal(verdict.phase, "unread", `completion "${label}"`);
    assert.equal(verdict.rank, 2);
    assert.equal(verdict.active, true, `completion "${label}" should still be promoted`);
  }
});

check("a completion from days ago is quiet again", () => {
  // `done` means "unread completion" and never expires on its own, so without
  // the window a week-old completion kept coming back as a notification.
  for (const label of ["9小时", "11天", "3个月"]) {
    const verdict = assess(makeRow({ dot: "done", time: label }));
    assert.equal(verdict.active, false, `completion "${label}" should not be promoted`);
    assert.equal(verdict.mark, null);
  }
});

check("THE FIX: opening a finished session does not drop it out of the band", () => {
  // Opening a session is what clears the Harness's `completionUnread` flag, so a
  // naive reading drops the row exactly as the user starts reading the result.
  const row = makeRow({ dot: "done", time: "刚刚", key: "session:fix" });
  const memory = new Map();
  let now = 1_000_000;

  const before = assess(row, now, memory);
  assert.equal(before.phase, "unread");
  assert.equal(before.active, true);

  // The user clicks it, and the flag clears.
  row.dot = "idle";
  row.selected = true;
  now += MINUTE;
  const opened = assess(row, now, memory);
  assert.equal(opened.phase, "seen");
  assert.equal(opened.active, true, "reading a result must not lose its place in the list");
  assert.equal(opened.mark, "seen");
  assert.equal(opened.rank, 1);
});

check("a row being read stays promoted however long the user reads", () => {
  const row = makeRow({ dot: "done", time: "刚刚", key: "session:read", selected: true });
  const memory = new Map();
  let now = 2_000_000;
  assess(row, now, memory); // unread, then the user opens it
  row.dot = "idle";

  for (const elapsed of [MINUTE, 30 * MINUTE, 3 * 60 * MINUTE, 12 * 60 * MINUTE]) {
    now += elapsed;
    const verdict = assess(row, now, memory);
    assert.equal(verdict.active, true, `still promoted after ${elapsed / MINUTE} minutes of reading`);
  }
});

check("the dwell only starts once the user moves on, then releases", () => {
  const row = makeRow({ dot: "done", time: "刚刚", key: "session:dwell", selected: true });
  const memory = new Map();
  let now = 3_000_000;
  assess(row, now, memory);
  row.dot = "idle";

  now += 4 * MINUTE;
  assess(row, now, memory); // still selected: the clock keeps restarting

  // The user clicks another session.
  row.selected = false;
  now += MINUTE;
  assert.equal(assess(row, now, memory).active, true, "a short dwell remains after leaving");

  now += 16 * MINUTE;
  const released = assess(row, now, memory);
  assert.equal(released.active, false, "and then the row releases");
  assert.equal(released.mark, null);
});

check("a completion opened elsewhere still gets its dwell", () => {
  // The user may acknowledge a completion without selecting it here; the dwell
  // must start at the acknowledgement, not at process start.
  const row = makeRow({ dot: "done", time: "刚刚", key: "session:elsewhere" });
  const memory = new Map();
  let now = 4_000_000;
  assess(row, now, memory);

  row.dot = "idle"; // cleared in another window, never selected here
  now += MINUTE;
  assert.equal(assess(row, now, memory).active, true, "the dwell starts when seen");

  now += 16 * MINUTE;
  assert.equal(assess(row, now, memory).active, false);
});

check("after a reload an already-opened completion stays quiet", () => {
  // Nothing is persisted, and nothing needs to be: the Harness already stores
  // the acknowledgement, so a page load sees a plain idle row.
  const reopened = assess(makeRow({ dot: "idle", time: "5分钟" }), 5_000_000, new Map());
  assert.equal(reopened.phase, "idle");
  assert.equal(reopened.active, false);
});

check("idle rows and rows without a dot are left alone", () => {
  assert.equal(assess(makeRow({ dot: "idle", time: "5天" })).active, false);
  assert.equal(assess(makeRow({ dot: null, time: "5天" })).active, false);
});

check("the running-subagent count is read from the official label", () => {
  const zh = assess(makeRow({ dot: "ongoing", time: "1分钟", subagents: "3 个子智能体运行中" }));
  assert.equal(zh.subagents, "3 子智能体");
  const en = assess(makeRow({ dot: "ongoing", time: "1m", subagents: "2 subagents running" }));
  assert.equal(en.subagents, "2 subagents");
  const one = assess(makeRow({ dot: "ongoing", time: "1m", subagents: "1 subagent running" }));
  assert.equal(one.subagents, "1 subagent");
  // No subagent label means no chip, and a non-running row never gets one.
  assert.equal(assess(makeRow({ dot: "ongoing", time: "1分钟" })).subagents, null);
  assert.equal(assess(makeRow({ dot: "done", time: "1分钟", subagents: "3 个子智能体运行中" })).subagents, null);
});

check("row identity prefers the official data-row-key", () => {
  assert.equal(sandbox.rowKey(makeRow({ key: "session:abc" })), "session:abc");
  assert.match(clientSource, /row\.getAttribute\("data-row-key"\)/);
});

check("the memory records a phase and a dwell clock per row", () => {
  const memory = new Map();
  const row = makeRow({ dot: "done", time: "刚刚", key: "session:mem" });
  assess(row, 6_000_000, memory);
  assert.deepEqual(memory.get("session:mem"), { phase: "unread", seenAt: 0 });
  // A long-lived tab must not accumulate state for rows that are gone.
  assert.match(clientSource, /if \(!seen\.has\(key\)\) memory\.delete\(key\)/);
  assert.match(clientSource, /if \(!seen\.has\(key\)\) settleWatch\.delete\(key\)/);
});

check("a workspace identity comes from the official row key, never from its label", () => {
  const identity = new Function(
    "SELECTOR",
    `${extractFunction(clientSource, "groupIdentity")}
     return groupIdentity;`,
  )(SELECTOR);
  const groupWith = (key) => ({ querySelector: () => ({ getAttribute: () => key }) });
  assert.equal(identity(groupWith("workspace:42")), "workspace:42");
  // No header, or a header without the key: no memory rather than a guess that
  // could hand one workspace another one's remembered phase.
  assert.equal(identity(groupWith("")), null);
  assert.equal(identity({ querySelector: () => null }), null);
});

check("a workspace holding rows back keeps the phase it reported", () => {
  // The official overflow control is the only signal that rows are out of
  // sight, and its own aria-expanded says they still are.
  assert.ok(
    clientSource.includes('overflow: \'[data-row-key^="overflow:"]\''),
    "the overflow control must be matched by its own stable row key",
  );
  assert.match(clientSource, /control\.getAttribute\("aria-expanded"\) !== "false"/);
  assert.match(clientSource, /const holder = control\.closest\(SELECTOR\.group\)/);

  // The remembered phase is written whenever a group does report one...
  assert.match(clientSource, /if \(identity !== null\) groupMemory\.set\(identity, \{ summary, at: now \}\)/);
  // ...reused only while rows are actually held back...
  assert.match(clientSource, /else if \(isHeld && identity !== null\)/);
  // ...and bounded by the same clock an unread completion is held for, so a
  // remembered phase can never outlive the thing it reports.
  assert.match(clientSource, /now - remembered\.at <= unreadMs/);
  assert.match(clientSource, /const unreadMs = settings\.unreadHoldMinutes \* 60 \* 1000;/);
  // A workspace that is gone takes its memory with it.
  assert.match(clientSource, /if \(!liveGroups\.has\(key\)\) groupMemory\.delete\(key\)/);

  // The held fact itself has to reach the DOM, or CSS cannot react to it.
  assert.match(clientSource, /const HELD_ATTR = "data-busy-held"/);
  assert.match(clientSource, /setAttr\(group, HELD_ATTR, isHeld \? "true" : "false"\)/);
});

console.log("client: styling contract");

check("no hardcoded palette outside the documented fallbacks", () => {
  const css = clientSource.match(/const CSS = `([\s\S]*?)`;/);
  assert.ok(css !== null, "stylesheet literal missing");
  const body = css[1];
  // Every colour literal must be the fallback of a custom-property definition.
  const definitions = [...body.matchAll(/^\s*(--[a-z-]+):\s*([^;]+);/gm)];
  const allowed = new Set();
  for (const [, , value] of definitions) {
    for (const hex of value.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []) allowed.add(hex);
  }
  for (const keyword of ["transparent", "currentColor", "inherit"]) allowed.add(keyword);

  for (const [hex] of body.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
    assert.ok(allowed.has(hex), `${hex} is not a custom-property fallback`);
  }
  assert.match(body, /--bw-running:\s*var\(--dsw-static-deepseek-450,\s*#[0-9a-fA-F]{6}\)/);
  assert.match(body, /--bw-settle:\s*var\(--dsw-alias-state-success-primary,\s*#[0-9a-fA-F]{6}\)/);
});

check("each phase takes its colour from the dot's own token", () => {
  const css = clientSource.match(/const CSS = `([\s\S]*?)`;/)[1];
  const families = {
    running: "--dsw-static-deepseek-450",
    waiting: "--dsw-alias-state-warn-primary",
    done: "--dsw-alias-state-success-primary",
    interrupted: "--dsw-alias-state-error-primary",
  };
  for (const [name, token] of Object.entries(families)) {
    assert.match(css, new RegExp(`--bw-${name}:\\s*var\\(${token},`), `expected ${name} to use ${token}`);
  }
  // Every phase must route through the shared tone variable, so a phase cannot
  // be styled somewhere the others are not.
  for (const mark of ["running", "pending", "unread", "seen", "interrupted"]) {
    assert.ok(css.includes(`[data-busy-session="${mark}"]`), `expected a rule for the ${mark} phase`);
  }
});

check("the acknowledged completion is the same green, cooled down", () => {
  const css = clientSource.match(/const CSS = `([\s\S]*?)`;/)[1];
  const seen = css.match(/\[data-busy-session="seen"\]\s*\{([^}]*)\}/)[1];
  assert.match(seen, /--bw-tone:\s*var\(--bw-done\)/, "seen must share the completion green");
  assert.match(seen, /--bw-fade:\s*0?\.\d+/, "seen must be visibly on its way out");
  // The fade has to actually reach the drawn marks.
  for (const mark of ["background", "box-shadow"]) {
    assert.ok(
      new RegExp(`var\\(--bw-fade\\)`).test(css.split(`[class*="_sessionRow"][data-busy-session] {`)[1].split("}")[0]),
      `the row ${mark} must be scaled by the fade`,
    );
  }
});

check("a header badge names the state in words", () => {
  const css = clientSource.match(/const CSS = `([\s\S]*?)`;/)[1];
  assert.match(css, /content: attr\(data-busy-label\)/);
  assert.match(css, /content: attr\(data-busy-count\)/);
  assert.match(clientSource, /pending: \{ mark: "pending", rank: 4, label: "待处理" \}/);
  assert.match(clientSource, /running: \{ mark: "running", rank: 3, label: "运行中" \}/);
  assert.match(clientSource, /unread: \{ mark: "unread", rank: 2, label: "已完成" \}/);
});

check("a header raises itself to the rows' weight when those rows are held back", () => {
  const css = clientSource.match(/const CSS = `([\s\S]*?)`;/)[1];
  // Only a workspace that is both marked and holding rows back is raised: the
  // header is a summary everywhere else, and two equally loud signals for one
  // fact read as clutter.
  assert.match(css, /\[class\*="_groupSection"\]\[data-busy-workspace="true"\]\[data-busy-held="true"\]/);
  const held = [...css.matchAll(/\[data-busy-held="true"\][^{]*\{([^}]*)\}/g)];
  assert.ok(held.length >= 2, `expected both a fill and a bar rule, found ${held.length}`);
  const fill = held[0][1];
  // ...at exactly the weights a marked session row uses.
  assert.match(fill, /var\(--bw-fill-alpha\) \* 100%/);
  assert.match(fill, /var\(--bw-ring-alpha\) \* 100%/);
  assert.match(held[1][1], /height: 26px/);
  // A collapsed sub-workspace is the other way the rows leave the screen, and
  // the official treeitem already says so.
  assert.match(css, /:has\(> \[class\*="_projectRow"\]\[aria-expanded="false"\]\)/);

  // The folder glyph is the one non-text shape on the header, so it carries the
  // family colour whether or not anything is collapsed.
  assert.match(css, /\[data-busy-workspace="true"\]\s*\n?\s*> \[class\*="_projectRow"\] \[class\*="_folder"\]/);
});

check("the badge counts the phase it names, not every phase combined", () => {
  // Summing across phases let a workspace with one running and one finishing
  // row claim "2 个运行中", which neither row says.
  assert.match(clientSource, /const word = dominant === "pending" && entry\.words\.size === 1/);
  assert.match(clientSource, /count: entry\.tally\.get\(dominant\)/);
  assert.match(clientSource, /PHASE\[phase\]\.rank > PHASE\[dominant\]\.rank/);
});

check("the promotion order follows the urgency order", () => {
  const ranks = { pending: PHASE.pending.rank, running: PHASE.running.rank, unread: PHASE.unread.rank, seen: PHASE.seen.rank };
  assert.ok(ranks.pending > ranks.running, "waiting must sort above running");
  assert.ok(ranks.running > ranks.unread, "running must sort above a completion");
  assert.ok(ranks.unread > ranks.seen, "an unread completion must sort above a seen one");
  assert.equal(PHASE.interrupted.rank, 0, "an interrupted run must not promote");
  const css = clientSource.match(/const CSS = `([\s\S]*?)`;/)[1];
  for (const rank of [1, 2, 3, 4]) {
    assert.ok(css.includes(`> [data-busy-rank="${rank}"] { order: -${rank}; }`), `expected an order rule for rank ${rank}`);
  }
});

check("selection is its own hue, and never inherits the status tone", () => {
  const css = clientSource.match(/const CSS = `([\s\S]*?)`;/)[1];

  // A selected row must not be painted from --bw-tone: that is exactly what made
  // a selected-and-running row indistinguishable from a plain running one.
  const selectedRules = [...css.matchAll(/\[class\*="_sessionRow"\]\[class\*="_selected"\][^{]*\{([^}]*)\}/g)];
  assert.ok(selectedRules.length >= 2, "expected a selected surface and a selected hover rule");
  for (const [, body] of selectedRules) {
    assert.ok(!/--bw-tone/.test(body), "a selected row must not be drawn from the status tone");
  }

  // Both the surface and the ring come from the selection family, at the same
  // weights a status row uses for its own tone — a saturated hue as a pale tint,
  // not a neutral wash.
  assert.match(selectedRules[0][1], /background:\s*color-mix\(\s*in srgb,\s*var\(--bw-selection\) calc\(var\(--bw-fill-alpha\) \* 100%\)/);
  assert.match(selectedRules[0][1], /box-shadow:\s*inset 0 0 0 1px var\(--bw-selection-ring\)/);

  // The family must be a chromatic hue composed from the theme, not the dark
  // selection neutral the first attempt used (which read as a grey block).
  const selection = css.match(/--bw-selection:\s*([^;]+);/)[1];
  assert.match(selection, /color-mix\(in srgb, var\(--bw-running\)/, "selection must be composed from a theme hue");
  assert.ok(
    !/interactive-bg-hover-accent/.test(selection),
    "the neutral selection wash is what made the row look grey",
  );
  assert.match(css, /--bw-selection-ring:\s*color-mix\(in srgb, var\(--bw-selection\)/);
});

check("selection outranks every status treatment, including on hover", () => {
  const css = clientSource.match(/const CSS = `([\s\S]*?)`;/)[1];
  const indexOf = (needle) => css.indexOf(needle);
  // Equal specificity everywhere (2 attribute selectors, 3 with :hover), so
  // source order is what decides: selection must come last to win.
  const marked = indexOf('[class*="_sessionRow"][data-busy-session] {');
  const markedHover = indexOf('[class*="_sessionRow"][data-busy-session]:hover');
  const selected = indexOf('[class*="_sessionRow"][class*="_selected"] {');
  const selectedHover = indexOf('[class*="_sessionRow"][class*="_selected"]:hover');
  assert.ok(marked >= 0 && selected >= 0, "expected both families to be declared");
  assert.ok(selected > marked, "the selection surface must come after the status surface");
  assert.ok(selectedHover > markedHover, "the selection hover must come after the status hover");
});

check("a selected row is still identifiable as running", () => {
  const css = clientSource.match(/const CSS = `([\s\S]*?)`;/)[1];
  // Selection owns the surface, so the status has to survive on the bar and the
  // title — those rules are not scoped away by the selection rules.
  assert.match(css, /\[class\*="_sessionRow"\]\[data-busy-session\]::before\s*\{[\s\S]*?background:\s*var\(--bw-tone\)/);
  assert.match(css, /\[class\*="_sessionRow"\]\[data-busy-session\] \[class\*="_title"\]\s*\{[\s\S]*?var\(--bw-tone\) var\(--bw-title-mix\)/);
});

check("the marked row is drawn by a solid bar, not only a tint", () => {
  const css = clientSource.match(/const CSS = `([\s\S]*?)`;/)[1];
  const bar = css.match(/\[class\*="_sessionRow"\]\[data-busy-session\]::before\s*\{([^}]*)\}/);
  assert.ok(bar !== null, "expected a leading bar shared by every phase");
  assert.match(bar[1], /background:\s*var\(--bw-tone\)/);
  assert.match(bar[1], /position:\s*absolute/);
  assert.match(bar[1], /width:\s*var\(--bw-bar-width\)/);
});

check("only a live run animates", () => {
  const css = clientSource.match(/const CSS = `([\s\S]*?)`;/)[1];
  const animated = ["running", "pending", "unread", "seen", "interrupted"].filter((mark) => {
    const marker = `[data-busy-session="${mark}"]::before`;
    const block = css.split(marker)[1];
    return block !== undefined && block.slice(0, block.indexOf("}")).includes("animation:");
  });
  assert.deepEqual(animated, ["running"], `animated phases: ${animated.join(",")}`);
});

check("the running frame is drawn without changing the box model", () => {
  const css = clientSource.match(/const CSS = `([\s\S]*?)`;/)[1];
  const runningBlock = css.split('data-busy-session="running"]')[1] ?? "";
  assert.ok(runningBlock.includes("box-shadow"), "expected an inset ring");
  assert.ok(!/border:\s*1px/.test(runningBlock), "a border would shift layout");
});

check("the running fill stays a tint rather than a block", () => {
  const css = clientSource.match(/const CSS = `([\s\S]*?)`;/)[1];
  const fill = css.match(/--bw-fill-alpha:\s*calc\(var\(--bw-intensity\)\s*\*\s*([\d.]+)(%?)\)/);
  assert.ok(fill !== null, "expected a fill alpha definition");
  const alpha = fill[2] === "%" ? Number(fill[1]) / 100 : Number(fill[1]);
  assert.ok(alpha > 0.08, `fill alpha ${alpha} is too faint to read as a signal`);
  assert.ok(alpha <= 0.2, `fill alpha ${alpha} would read as a saturated block`);
});

check("reduced motion keeps the states and drops the movement", () => {
  const css = clientSource.match(/const CSS = `([\s\S]*?)`;/)[1];
  const reduced = css.split("prefers-reduced-motion: reduce")[1] ?? "";
  assert.ok(reduced.includes("animation: none"), "expected animations to be disabled");
  assert.ok(!/display:\s*none/.test(reduced), "reduced motion must not hide the indicators");
});

check("motion is bounded and low-frequency", () => {
  const css = clientSource.match(/const CSS = `([\s\S]*?)`;/)[1];
  const durations = [...css.matchAll(/([\d.]+)s\s+var\(--ds-ease-in-out/g)].map((m) => Number(m[1]));
  assert.ok(durations.length > 0, "expected keyframed transitions");
  for (const d of durations) {
    assert.ok(d >= 0.1, `${d}s is too fast to read as a deliberate state`);
  }
});

console.log("client: runtime discipline");

check("the observer cannot drive itself", () => {
  const filter = clientSource.match(/attributeFilter: \[([^\]]+)\]/);
  assert.ok(filter !== null, "expected an attributeFilter");
  assert.ok(!filter[1].includes("data-busy"), "the observer must not watch its own writes");
});

check("paint work is coalesced per frame", () => {
  assert.match(clientSource, /requestAnimationFrame\(run\)/);
  assert.match(clientSource, /if \(scheduled\) return/);
});

check("attribute writes are guarded by a change check", () => {
  assert.match(clientSource, /function setAttr\(element, attribute, value\) \{\s*if \(element\.getAttribute\(attribute\) !== value\)/);
  assert.match(clientSource, /function dropAttr\(element, attribute\) \{\s*if \(element\.hasAttribute\(attribute\)\)/);
  assert.ok(
    !/setAttribute\((?:BUSY_ATTR|RANK_ATTR|MARK_ATTR|LIST_ATTR)/.test(clientSource),
    "a marked attribute is written without a change check",
  );
});

check("time-derived marks can expire without a DOM change", () => {
  // A retained row goes quiet because time passed, not because React rendered.
  assert.match(clientSource, /setInterval\(schedule, 60 \* 1000\)/);
  assert.match(clientSource, /clearInterval\(tick\)/);
});

check("the settle attribute is cleared even without an animationend", () => {
  assert.match(clientSource, /addEventListener\("animationend", clear/);
  assert.match(clientSource, /setTimeout\(clear, 1400\)/);
});

check("a disconnected observer leaves nothing behind", () => {
  assert.match(clientSource, /observer\.disconnect\(\)/);
  assert.match(clientSource, /window\.removeEventListener\("focus", onFocus\)/);
  assert.match(clientSource, /disposeStyle\(\)/);
  assert.match(clientSource, /memory\.clear\(\)/);
  assert.match(clientSource, /settleWatch\.clear\(\)/);
});

check("a settings fetch failure cannot break the host UI", () => {
  assert.match(clientSource, /catch \{\s*\/\* defaults already applied \*\/\s*\}/);
});

check("a paint failure is contained", () => {
  assert.match(clientSource, /catch \{\s*\/\/ A paint failure must never break the host UI/);
});

console.log("host: DSH 0.4.0 route registration");

let registered;
let effects = [];
try {
  assert.deepEqual(host.inject, ["webServer"]);
  assert.equal(host.name, "@duma520/dsh-busy-workspace");
  const ctx = {
    webServer: {
      register(options) {
        registered = options;
        return () => {};
      },
    },
    effect(setup) {
      effects.push(setup());
    },
    logger: { info() {} },
  };
  host.apply(ctx);
  assert.equal(effects.length, 1);
  assert.equal(registered.kind, "prefix");
  assert.equal(registered.path, "/busy-workspace/api");
  assert.equal(typeof registered.handler, "function");
  passed += 1;
  console.log("  ok   the Host injects webServer and registers one prefix route");
} catch (error) {
  failed += 1;
  console.log(`  FAIL the Host injects webServer and registers one prefix route\n       ${error.message}`);
}

const callHost = async (url, method, body) => {
  const res = {
    status: null,
    body: "",
    writeHead(status) {
      res.status = status;
    },
    end(body) {
      res.body = body;
    },
  };
  const req = { url, method };
  if (body !== undefined) {
    const bytes = Buffer.from(JSON.stringify(body), "utf8");
    req[Symbol.asyncIterator] = async function* () {
      yield bytes;
    };
  }
  await registered.handler(req, res);
  return res;
};

try {
  const ok = await callHost("/busy-workspace/api/settings", "GET");
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(ok.body).ok, true);
  const missing = await callHost("/busy-workspace/api/unknown", "GET");
  assert.equal(missing.status, 404);
  passed += 1;
  console.log("  ok   the prefix handler serves GET /settings and 404s unknown subpaths");
} catch (error) {
  failed += 1;
console.log(`  FAIL the prefix handler serves GET /settings and 404s unknown subpaths\n       ${error.message}`);
}

console.log("host: local workspace archive");

try {
  const initial = await callHost("/busy-workspace/api/archive", "GET");
  assert.equal(initial.status, 200);
  assert.deepEqual(JSON.parse(initial.body), { ok: true, items: [] });

  const archived = await callHost("/busy-workspace/api/archive/archive", "POST", {
    workspaceId: "ws-1",
    title: "工作区一",
    path: "/fixture/work/one",
  });
  assert.equal(archived.status, 200);
  const first = JSON.parse(archived.body);
  assert.equal(first.ok, true);
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].workspaceId, "ws-1");
  assert.equal(first.items[0].title, "工作区一");
  assert.equal(first.items[0].path, "/fixture/work/one");
  assert.equal(typeof first.items[0].archivedAt, "number");
  assert.ok(first.items[0].archivedAt > 0);

  const again = await callHost("/busy-workspace/api/archive/archive", "POST", {
    workspaceId: "ws-1",
    title: "改名后",
  });
  const second = JSON.parse(again.body);
  assert.equal(second.items.length, 1);
  assert.equal(second.items[0].title, "改名后");
  assert.equal(second.items[0].archivedAt, first.items[0].archivedAt, "re-archiving must keep the original time");
  assert.equal(second.items[0].path, "/fixture/work/one", "a partial update must keep the stored path");

  // The record is on disk under the test DSH_HOME and survives a fresh read.
  const onDisk = JSON.parse(readFileSync(join(testHome, "busy-workspace", "archived-workspaces.json"), "utf8"));
  assert.equal(onDisk.length, 1);
  assert.equal(onDisk[0].workspaceId, "ws-1");
  const reread = await callHost("/busy-workspace/api/archive", "GET");
  assert.deepEqual(JSON.parse(reread.body).items, second.items);

  const other = await callHost("/busy-workspace/api/archive/archive", "POST", { workspaceId: "ws-2", title: "工作区二" });
  assert.equal(JSON.parse(other.body).items.length, 2);
  const restored = await callHost("/busy-workspace/api/archive/restore", "POST", { workspaceId: "ws-1" });
  const afterRestore = JSON.parse(restored.body);
  assert.equal(restored.status, 200);
  assert.deepEqual(afterRestore.items.map((item) => item.workspaceId), ["ws-2"]);

  // Settings and archive are separate stores.
  const settings = await callHost("/busy-workspace/api/settings", "GET");
  assert.equal(JSON.parse(settings.body).ok, true);
  passed += 1;
  console.log("  ok   archive lists, archives idempotently, persists to disk and restores");
} catch (error) {
  failed += 1;
  console.log("  FAIL archive lists, archives idempotently, persists to disk and restores\n       " + error.message);
}

try {
  const invalid = await callHost("/busy-workspace/api/archive/archive", "POST", { workspaceId: "  " });
  assert.equal(invalid.status, 400);
  assert.equal(JSON.parse(invalid.body).code, "invalid-workspace-id");
  const badMethod = await callHost("/busy-workspace/api/archive", "POST", { workspaceId: "ws-1" });
  assert.equal(badMethod.status, 405);
  const badRestoreMethod = await callHost("/busy-workspace/api/archive/restore", "GET");
  assert.equal(badRestoreMethod.status, 405);
  const unknown = await callHost("/busy-workspace/api/archive/unknown", "GET");
  assert.equal(unknown.status, 404);
  assert.equal(JSON.parse(unknown.body).code, "not-found");
  passed += 1;
  console.log("  ok   archive rejects invalid ids with 400, wrong methods with 405, unknown subpaths with 404");
} catch (error) {
  failed += 1;
  console.log("  FAIL archive rejects invalid ids with 400, wrong methods with 405, unknown subpaths with 404\n       " + error.message);
}

check("host normalizeArchive coerces hostile records into a bounded list", () => {
  const items = host.normalizeArchive({
    archived: [
      { workspaceId: " a ", title: 7, path: null, archivedAt: -1 },
      { workspaceId: "a", title: "dup" },
      { workspaceId: "" },
      null,
    ],
  });
  assert.deepEqual(items, [{ workspaceId: "a", title: "", path: "", archivedAt: 0 }]);
  assert.deepEqual(host.normalizeArchive(null), []);
});

console.log("host: queue integration settings");

check("queue defaults are complete and every queue toggle survives normalisation", () => {
  const defaults = host.normalizeSettings(null);
  assert.equal(defaults.queueIntegration, true);
  assert.equal(defaults.queueGroupEnabled, true);
  assert.equal(defaults.queueGroupTitle, "排号叫号中");
  assert.equal(defaults.queueLabelStyle, "full");
  assert.equal(defaults.queueShowTicket, true);
  assert.equal(defaults.queueShowWaitTime, true);
  assert.equal(defaults.queueNearPulse, true);
  assert.equal(defaults.queuePollMs, 2000);
  assert.deepEqual(defaults.queueColors, {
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
  });

  const custom = host.normalizeSettings({
    queueIntegration: false,
    queueGroupEnabled: false,
    queueShowTicket: false,
    queueShowWaitTime: false,
    queueNearPulse: false,
    queueLabelStyle: "short",
  });
  assert.equal(custom.queueIntegration, false);
  assert.equal(custom.queueGroupEnabled, false);
  assert.equal(custom.queueShowTicket, false);
  assert.equal(custom.queueShowWaitTime, false);
  assert.equal(custom.queueNearPulse, false);
  assert.equal(custom.queueLabelStyle, "short");
});

check("queue polling interval is clamped and invalid colours fall back", () => {
  assert.equal(host.normalizeSettings({ queuePollMs: 1 }).queuePollMs, 500);
  assert.equal(host.normalizeSettings({ queuePollMs: 999999 }).queuePollMs, 10000);
  assert.equal(host.normalizeSettings({ queuePollMs: "2000" }).queuePollMs, 2000);
  const colors = host.normalizeSettings({
    queueColors: {
      running: "#ABC123",
      waiting: "red",
      near: " #00ff00 ",
      green: "",
      priority: "#ABCDEF",
      paused: 42,
      greenSpecial: "#7f1d1d",
      greenHigh: "not-a-color",
      priorityOrdinary: "#F472B6",
      normalOrdinary: " #64748B ",
    },
  }).queueColors;
  assert.equal(colors.running, "#abc123");
  assert.equal(colors.waiting, "", "an invalid colour falls back to the empty override");
  assert.equal(colors.near, "#00ff00");
  assert.equal(colors.green, "");
  assert.equal(colors.priority, "#abcdef");
  assert.equal(colors.paused, "");
  assert.equal(colors.greenSpecial, "#7f1d1d");
  assert.equal(colors.greenHigh, "", "invalid grade colour falls back to empty override");
  assert.equal(colors.greenOrdinary, "", "missing grade key normalises to empty override");
  assert.equal(colors.priorityOrdinary, "#f472b6");
  assert.equal(colors.normalOrdinary, "#64748b");
});

check("the queue group title is trimmed, capped at 40 characters, and falls back when empty", () => {
  assert.equal(host.normalizeSettings({ queueGroupTitle: "  叫号中  " }).queueGroupTitle, "叫号中");
  assert.equal(host.normalizeSettings({ queueGroupTitle: "x".repeat(80) }).queueGroupTitle.length, 40);
  assert.equal(host.normalizeSettings({ queueGroupTitle: "   " }).queueGroupTitle, "排号叫号中");
});

check("queue label style accepts only full or short and falls back to full", () => {
  assert.equal(host.normalizeSettings({ queueLabelStyle: "short" }).queueLabelStyle, "short");
  assert.equal(host.normalizeSettings({ queueLabelStyle: "full" }).queueLabelStyle, "full");
  assert.equal(host.normalizeSettings({ queueLabelStyle: " short " }).queueLabelStyle, "full", "no implicit trimming");
  for (const bad of ["SHORT", "2", "", "medium", null, 1, true, {}, []]) {
    assert.equal(host.normalizeSettings({ queueLabelStyle: bad }).queueLabelStyle, "full");
  }
});

console.log("client: queue integration (排号叫号展示)");

const Q_ORDER = literal("QUEUE_STATE_ORDER", "{", "}");
const Q_FALLBACK = literal("QUEUE_COLOR_FALLBACK", "{", "}");
const Q_KEYS = literal("QUEUE_COLOR_KEYS", "[", "]");
const Q_LABELS = literal("QUEUE_STATE_LABELS", "{", "}");
const Q_COLOR_LABELS = literal("QUEUE_COLOR_LABELS", "{", "}");
const Q_PREVIEWS = literal("QUEUE_GRADE_PREVIEWS", "{", "}");

const qSandbox = new Function(
  "QUEUE_STATE_LABELS",
  "QUEUE_STATE_ORDER",
  "QUEUE_COLOR_FALLBACK",
  "QUEUE_COLOR_KEYS",
  "QUEUE_COLOR_LABELS",
  "QUEUE_GRADE_PREVIEWS",
  `const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
   ${extractFunction(clientSource, "markQueueNear")}
   ${extractFunction(clientSource, "normalizeQueueDoctors")}
   ${extractFunction(clientSource, "normalizeInpatientDoctors")}
   ${extractFunction(clientSource, "queueIsInpatient")}
   ${extractFunction(clientSource, "queueDisplayState")}
   ${extractFunction(clientSource, "queueCategory")}
   ${extractFunction(clientSource, "queueGrade")}
   ${extractFunction(clientSource, "queueGradeLabel")}
   ${extractFunction(clientSource, "queueGradeKey")}
   ${extractFunction(clientSource, "queueLongLabel")}
   ${extractFunction(clientSource, "queueShortLabel")}
   ${extractFunction(clientSource, "queuePanelStateLabel")}
   ${extractFunction(clientSource, "formatQueueDuration")}
   ${extractFunction(clientSource, "queueTimeMs")}
   ${extractFunction(clientSource, "queueSortCompare")}
   ${extractFunction(clientSource, "queueSummaryText")}
   ${extractFunction(clientSource, "queueBadgeText")}
   ${extractFunction(clientSource, "resolveQueueColor")}
   ${extractFunction(clientSource, "queueGradePreview")}
   return { markQueueNear, normalizeQueueDoctors, normalizeInpatientDoctors, queueIsInpatient, queueDisplayState, queueCategory, queueGrade, queueGradeLabel, queueGradeKey, queueLongLabel, queueShortLabel, queuePanelStateLabel, formatQueueDuration, queueTimeMs, queueSortCompare, queueSummaryText, queueBadgeText, resolveQueueColor, queueGradePreview };`,
)(Q_LABELS, Q_ORDER, Q_FALLBACK, Q_KEYS, Q_COLOR_LABELS, Q_PREVIEWS);

const clientSettings = new Function(
  `const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
   const DEFAULT_SETTINGS = ${clientSource.match(/const DEFAULT_SETTINGS = (\{[\s\S]*?\n    \});/)[1]};
   const NUMERIC_LIMITS = ${clientSource.match(/const NUMERIC_LIMITS = (\{[\s\S]*?\n    \});/)[1]};
   const STRING_LIMITS = ${clientSource.match(/const STRING_LIMITS = (\{[\s\S]*?\n    \});/)[1]};
   const QUEUE_COLOR_KEYS = ${JSON.stringify(literal("QUEUE_COLOR_KEYS", "[", "]"))};
   ${extractFunction(clientSource, "mergeSettings")}
   return { mergeSettings };`,
)();

check("client settings merge keeps full by default and accepts short from host payloads", () => {
  assert.equal(clientSettings.mergeSettings(null).queueLabelStyle, "full");
  assert.equal(clientSettings.mergeSettings({}).queueLabelStyle, "full");
  assert.equal(clientSettings.mergeSettings({ queueLabelStyle: "full" }).queueLabelStyle, "full");
  assert.equal(clientSettings.mergeSettings({ queueLabelStyle: "short" }).queueLabelStyle, "short");
  for (const bad of ["SHORT", "2", "medium", "", null, 1, true, {}, []]) {
    assert.equal(clientSettings.mergeSettings({ queueLabelStyle: bad }).queueLabelStyle, "full");
  }
  const persisted = host.normalizeSettings({ queueLabelStyle: "short" });
  assert.equal(clientSettings.mergeSettings(persisted).queueLabelStyle, "short", "host payload round-trip");
  // 其它字段仍按原规则合并，不受新枚举影响。
  const merged = clientSettings.mergeSettings({ ...persisted, queueShowTicket: false, queueGroupTitle: " 叫号 " });
  assert.equal(merged.queueShowTicket, false);
  assert.equal(merged.queueGroupTitle, "叫号");
  assert.equal(clientSettings.mergeSettings({ ...persisted, queueShowTicket: "no" }).queueShowTicket, true);
  assert.equal(Object.keys(clientSettings.mergeSettings(null)).sort().join(","), Object.keys(host.DEFAULT_SETTINGS).sort().join(","));
});

check("only the next ticket shows near when queue is idle", () => {
  const idle = qSandbox.markQueueNear([
    { ticket: "A039", state: "waiting", priority: "normal", ahead: 0, position: 1 },
    { ticket: "A042", state: "waiting", priority: "normal", ahead: 1, position: 2 },
    { ticket: "A043", state: "waiting", priority: "normal", ahead: 2, position: 3 },
  ]);
  assert.equal(idle.filter((r) => qSandbox.queueDisplayState(r) === "near").length, 1);
  assert.equal(qSandbox.queueDisplayState(idle[0]), "near");
  assert.equal(qSandbox.queueDisplayState(idle[1]), "waiting");
  assert.equal(qSandbox.queueShortLabel(idle[1]), "第2位");

  const busy = qSandbox.markQueueNear([
    { ticket: "A039", state: "running", priority: "normal", ahead: 0, position: 1 },
    { ticket: "A042", state: "waiting", priority: "normal", ahead: 1, position: 2 },
    { ticket: "A043", state: "waiting", priority: "normal", ahead: 2, position: 3 },
  ]);
  assert.equal(busy.filter((r) => qSandbox.queueDisplayState(r) === "near").length, 1);
  assert.equal(qSandbox.queueDisplayState(busy[1]), "near");
  assert.equal(qSandbox.queueDisplayState(busy[2]), "waiting");
});

check("multi-doctor snapshots show near for the next available seats only", () => {
  const twoRunning = qSandbox.markQueueNear([
    { ticket: "A001", state: "running", priority: "normal", grade: "ordinary" },
    { ticket: "A002", state: "running", priority: "normal", grade: "ordinary" },
    { ticket: "A003", state: "waiting", priority: "normal", grade: "ordinary", ahead: 2 },
    { ticket: "A004", state: "waiting", priority: "normal", grade: "ordinary", ahead: 3 },
  ], { limit: 2, running: 2 });
  assert.deepEqual(
    twoRunning.map((r) => qSandbox.queueDisplayState(r)),
    ["running", "running", "near", "waiting"],
  );
  const oneFree = qSandbox.markQueueNear([
    { ticket: "A001", state: "running", priority: "normal", grade: "ordinary" },
    { ticket: "A002", state: "waiting", priority: "priority", grade: "high", ahead: 1 },
    { ticket: "A003", state: "waiting", priority: "normal", grade: "ordinary", ahead: 2 },
  ], { limit: 3, running: 1 });
  assert.deepEqual(
    oneFree.map((r) => r.near),
    [undefined, true, true],
  );
  assert.equal(qSandbox.queueDisplayState(oneFree[1]), "priority");
  assert.equal(qSandbox.queueDisplayState(oneFree[2]), "near");
  const fallback = qSandbox.markQueueNear([
    { ticket: "A005", state: "waiting", priority: "normal", ahead: 0 },
    { ticket: "A006", state: "waiting", priority: "normal", ahead: 1 },
  ], undefined);
  assert.deepEqual(fallback.map((r) => r.near), [true, false], "old single-window behaviour is kept");

  assert.deepEqual(qSandbox.normalizeQueueDoctors({ doctors: { limit: 3, running: 2 }, rows: [] }), { limit: 3, running: 2 });
  assert.deepEqual(qSandbox.normalizeQueueDoctors({ config: { doctorCount: 4 }, rows: [{ state: "running" }] }), { limit: 4, running: 1 });
  assert.deepEqual(qSandbox.normalizeQueueDoctors({ rows: [] }), { limit: 1, running: 0 });
  assert.deepEqual(qSandbox.normalizeQueueDoctors(null), { limit: 1, running: 0 });
  assert.deepEqual(qSandbox.normalizeQueueDoctors({ doctors: { limit: 0, running: -1 }, rows: [] }), { limit: 1, running: 0 });
});

check("every queue row maps to one of the six display states", () => {
  assert.equal(qSandbox.queueDisplayState({ state: "running", priority: "normal", ahead: 0 }), "running");
  assert.equal(qSandbox.queueDisplayState({ state: "running", priority: "green", ahead: 0 }), "green");
  assert.equal(qSandbox.queueDisplayState({ state: "running", priority: "priority", ahead: 0 }), "priority");
  assert.equal(qSandbox.queueDisplayState({ state: "paused", priority: "normal" }), "paused");
  assert.equal(qSandbox.queueDisplayState({ state: "green", priority: "green", ahead: 3 }), "green");
  assert.equal(qSandbox.queueDisplayState({ state: "waiting", priority: "priority", ahead: 3 }), "priority");
  assert.equal(qSandbox.queueDisplayState({ state: "waiting", priority: "priority", ahead: 1 }), "priority");
  assert.equal(qSandbox.queueDisplayState({ state: "waiting", priority: "normal", ahead: 0 }), "near");
  assert.equal(qSandbox.queueDisplayState({ state: "waiting", priority: "normal", ahead: 1 }), "near");
  assert.equal(qSandbox.queueDisplayState({ state: "waiting", priority: "normal", ahead: 2 }), "waiting");
  assert.equal(qSandbox.queueDisplayState(null), "waiting");
  for (const key of ["running", "waiting", "near", "green", "priority", "paused"]) {
    assert.ok(Q_KEYS.includes(key), `expected a colour key for ${key}`);
    assert.ok(Q_FALLBACK[key] !== undefined, `expected a fallback colour for ${key}`);
    assert.ok(Q_COLOR_LABELS[key] !== undefined, `expected a colour label for ${key}`);
    assert.ok(Q_ORDER[key] !== undefined, `expected a sort weight for ${key}`);
  }
});

check("nine grades default to the category x grade palette and old tickets fall back to ordinary", () => {
  const palette = {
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
  const labels = {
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
  for (const [key, color] of Object.entries(palette)) {
    assert.ok(Q_KEYS.includes(key), `expected a grade colour key for ${key}`);
    assert.equal(Q_FALLBACK[key], color);
    assert.equal(Q_COLOR_LABELS[key], labels[key]);
    assert.equal(qSandbox.resolveQueueColor({ queueColors: {} }, key), color);
    assert.equal(qSandbox.resolveQueueColor(null, key), color);
  }
  assert.equal(qSandbox.queueGrade({ priority: "green" }), "ordinary");
  assert.equal(qSandbox.queueGrade({ priority: "normal", grade: "special" }), "special");
  assert.equal(qSandbox.queueGrade({ priority: "normal", grade: "high" }), "high");
  assert.equal(qSandbox.queueGrade({ priority: "normal", grade: "ordinary" }), "ordinary");
  assert.equal(qSandbox.queueGrade({ priority: "normal", grade: "bogus" }), "ordinary");
  assert.equal(qSandbox.queueGradeLabel({ priority: "green", grade: "special" }), "急诊·特级");
  assert.equal(qSandbox.queueGradeLabel({ priority: "priority", grade: "ordinary" }), "插队·普通");
  assert.equal(qSandbox.queueGradeLabel({ priority: "normal", grade: "high" }), "挂号·高级");
  assert.equal(qSandbox.queueGradeLabel({ ticket: "A001", priority: "normal" }), "挂号·普通");
  assert.equal(qSandbox.queueGradeKey({ priority: "green", grade: "special" }), "greenSpecial");
  assert.equal(qSandbox.queueGradeKey({ priority: "priority" }), "priorityOrdinary");
  assert.equal(qSandbox.queueCategory({ state: "green" }), "green", "legacy green rows without priority still sort as emergency");
});

check("short queue labels use category initial + grade initial for all nine grades", () => {
  const cases = [
    [{ priority: "green", grade: "special" }, "急特"],
    [{ priority: "green", grade: "high" }, "急高"],
    [{ priority: "green", grade: "ordinary" }, "急普"],
    [{ priority: "green" }, "急普"],
    [{ priority: "priority", grade: "special" }, "插特"],
    [{ priority: "priority", grade: "high" }, "插高"],
    [{ priority: "priority", grade: "ordinary" }, "插普"],
    [{ priority: "normal", grade: "special" }, "挂特"],
    [{ priority: "normal", grade: "high" }, "挂高"],
    [{ priority: "normal", grade: "ordinary" }, "挂普"],
  ];
  for (const [row, expected] of cases) {
    assert.equal(qSandbox.queueGradeLabel(row, "short"), expected);
    assert.match(qSandbox.queueGradeLabel(row, "full"), /^[急插挂][诊队号]·[特高普][级通]?$/);
    assert.equal(qSandbox.queueGradeLabel(row).includes("·"), true, "default stays full");
  }
  assert.equal(qSandbox.queueGradeLabel({ priority: "green", grade: "special" }, "bogus"), "急诊·特级");
  assert.equal(qSandbox.queueGradeLabel({ priority: "green", grade: "special" }, undefined), "急诊·特级");
});

check("queue labels always carry a word, and waiting rows carry their position", () => {
  assert.equal(qSandbox.queueShortLabel({ state: "waiting", ahead: 2, position: 3 }), "第3位");
  assert.equal(qSandbox.queueShortLabel({ state: "waiting", ahead: 1, position: 2 }), "即将到号");
  assert.equal(qSandbox.queueShortLabel({ state: "running", priority: "normal" }), "运行中");
  assert.equal(qSandbox.queueShortLabel({ state: "green", priority: "green" }), "急诊绿通");
  assert.equal(qSandbox.queueShortLabel({ state: "waiting", priority: "priority", ahead: 3, position: 4 }), "优先");
  assert.equal(qSandbox.queueShortLabel({ state: "running", priority: "priority" }), "优先运行中");
  assert.equal(qSandbox.queueShortLabel({ state: "paused" }), "暂挂");
  assert.equal(qSandbox.queueLongLabel({ state: "running", priority: "green" }), "绿通运行中");
  assert.equal(qSandbox.queueLongLabel({ state: "green", priority: "green" }), "急诊绿通");
  assert.equal(qSandbox.queueLongLabel({ state: "waiting", priority: "priority", ahead: 3 }), "优先插队");
  assert.equal(qSandbox.queueLongLabel({ state: "running", priority: "priority" }), "优先运行中");
  assert.equal(qSandbox.queueLongLabel({ state: "waiting", priority: "normal", ahead: 3 }), "排队中");
  assert.equal(qSandbox.queueLongLabel({ state: "waiting", priority: "normal", ahead: 1 }), "即将到号");
});

check("queue badge text is ticket + category-grade name, never colour alone", () => {
  assert.equal(qSandbox.queueBadgeText({ ticket: "A005", state: "waiting", ahead: 2, position: 3 }), "A005 挂号·普通");
  assert.equal(qSandbox.queueBadgeText({ ticket: "A007", state: "green", priority: "green", grade: "special", ahead: 4 }), "A007 急诊·特级");
  assert.equal(qSandbox.queueBadgeText({ ticket: "A006", state: "waiting", priority: "priority", grade: "ordinary", ahead: 4 }), "A006 插队·普通");
  assert.equal(qSandbox.queueBadgeText({ ticket: "A003", state: "running", priority: "normal", grade: "high" }), "A003 挂号·高级");
  assert.equal(qSandbox.queueBadgeText({ ticket: "", state: "running", priority: "green", grade: "high" }), "急诊·高级");
  assert.equal(qSandbox.queueBadgeText({ ticket: "A007", priority: "green", grade: "special" }, "short"), "A007 急特");
  assert.equal(qSandbox.queueBadgeText({ ticket: "A006", priority: "priority", grade: "ordinary" }, "short"), "A006 插普");
  assert.equal(qSandbox.queueBadgeText({ ticket: "A003", priority: "normal", grade: "high" }, "short"), "A003 挂高");
  assert.equal(qSandbox.queueBadgeText({ ticket: "", priority: "normal", grade: "ordinary" }, "short"), "挂普");
  assert.equal(qSandbox.queueSummaryText({ ticket: "A001", summary: "  ", sessionId: "abcdef0123456789" }), "会话 abcdef01");
  assert.equal(qSandbox.queueSummaryText({ ticket: "A001", summary: "整理发布说明" }), "整理发布说明");
});

check("grade preview chips honour full and short styles", () => {
  const previews = {
    greenSpecial: ["A007 急诊·特级", "A007 急特"],
    greenHigh: ["A008 急诊·高级", "A008 急高"],
    greenOrdinary: ["A009 急诊·普通", "A009 急普"],
    prioritySpecial: ["A010 插队·特级", "A010 插特"],
    priorityHigh: ["A011 插队·高级", "A011 插高"],
    priorityOrdinary: ["A012 插队·普通", "A012 插普"],
    normalSpecial: ["A013 挂号·特级", "A013 挂特"],
    normalHigh: ["A014 挂号·高级", "A014 挂高"],
    normalOrdinary: ["A015 挂号·普通", "A015 挂普"],
  };
  for (const [gradeKey, [full, short]] of Object.entries(previews)) {
    assert.equal(qSandbox.queueGradePreview(gradeKey), full);
    assert.equal(qSandbox.queueGradePreview(gradeKey, "full"), full);
    assert.equal(qSandbox.queueGradePreview(gradeKey, "short"), short);
  }
  assert.equal(qSandbox.queueGradePreview("unknown", "short"), "A015 挂普");
});

check("queue durations and ordering read naturally", () => {
  assert.equal(qSandbox.formatQueueDuration(42_000), "42秒");
  assert.equal(qSandbox.formatQueueDuration(125_000), "2分");
  assert.equal(qSandbox.formatQueueDuration(3_700_000), "1小时1分");
  assert.equal(qSandbox.formatQueueDuration(-1), "");
  assert.equal(qSandbox.queueTimeMs({ state: "running", elapsedMs: 9, waitedMs: 99 }), 9);
  assert.equal(qSandbox.queueTimeMs({ state: "waiting", waitedMs: 99, elapsedMs: 9 }), 99);
  assert.equal(qSandbox.queueTimeMs({ state: "paused", elapsedMs: 9 }), 9);
  const ordered = [
    { ticket: "A010", state: "waiting", ahead: 4, position: 5 },
    { ticket: "A002", state: "running", priority: "normal" },
    { ticket: "A001", state: "waiting", ahead: 1, position: 2 },
    { ticket: "A004", state: "green", priority: "green", ahead: 4 },
    { ticket: "A005", state: "waiting", priority: "priority", ahead: 4 },
    { ticket: "A003", state: "paused" },
  ].sort(qSandbox.queueSortCompare);
  assert.deepEqual(
    ordered.map((row) => row.ticket),
    ["A004", "A005", "A002", "A003", "A001", "A010"],
  );

  const graded = [
    { ticket: "A100", state: "waiting", priority: "normal", grade: "special", ahead: 4, position: 5 },
    { ticket: "A101", state: "waiting", priority: "priority", grade: "high", ahead: 4 },
    { ticket: "A102", state: "waiting", priority: "priority", grade: "special", ahead: 4 },
    { ticket: "A103", state: "running", priority: "green", grade: "high" },
    { ticket: "A104", state: "running", priority: "green", grade: "special" },
    { ticket: "A105", state: "waiting", priority: "normal", grade: "high", ahead: 4, position: 6 },
    { ticket: "A106", state: "waiting", priority: "normal", ahead: 4, position: 7 },
  ].sort(qSandbox.queueSortCompare);
  assert.deepEqual(
    graded.map((row) => row.ticket),
    ["A104", "A103", "A102", "A101", "A100", "A105", "A106"],
    "category first (green > priority > normal), then grade (special > high > ordinary)",
  );

  const pausedFirst = [
    { ticket: "A001", state: "waiting", priority: "normal", grade: "high", ahead: 4, position: 5 },
    { ticket: "A002", state: "paused", priority: "normal", grade: "high" },
  ].sort(qSandbox.queueSortCompare);
  assert.deepEqual(pausedFirst.map((row) => row.ticket), ["A002", "A001"]);

  const stable = [
    { ticket: "A099", state: "waiting", priority: "normal", grade: "ordinary", ahead: 4, position: 5 },
    { ticket: "A001", state: "waiting", priority: "normal", grade: "ordinary", ahead: 4, position: 6 },
  ].sort(qSandbox.queueSortCompare);
  assert.deepEqual(stable.map((row) => row.ticket), ["A099", "A001"], "same rank keeps the server order");
});

check("queue integration reads the queue API, colours six states, and stops polling on dispose", () => {
  assert.match(clientSource, /const QUEUE_STATE_PATH = "\/@duma520\/dsh-queue\/api\/state"/);
  assert.match(clientSource, /const QUEUE_CANCEL_PATH = "\/@duma520\/dsh-queue\/api\/cancel"/);
  const css = clientSource.match(/const CSS = `([\s\S]*?)`;/)[1];
  for (const state of ["running", "waiting", "near", "green", "priority", "paused"]) {
    assert.ok(css.includes(`--bw-q-${state}:`), `expected a CSS tone variable for ${state}`);
    assert.ok(css.includes(`data-queue-state="${state}"`), `expected a row rule for ${state}`);
    assert.ok(css.includes(`.bw-queue-item[data-state="${state}"]`), `expected a panel rule for ${state}`);
  }
  const gradeVars = {
    greenSpecial: "green-special",
    greenHigh: "green-high",
    greenOrdinary: "green-ordinary",
    prioritySpecial: "priority-special",
    priorityHigh: "priority-high",
    priorityOrdinary: "priority-ordinary",
    normalSpecial: "normal-special",
    normalHigh: "normal-high",
    normalOrdinary: "normal-ordinary",
  };
  for (const [gradeKey, cssName] of Object.entries(gradeVars)) {
    assert.ok(css.includes(`--bw-q-${cssName}:`), `expected a CSS grade variable for ${gradeKey}`);
    assert.ok(css.includes(`data-grade="${gradeKey}"`), `expected a panel grade rule for ${gradeKey}`);
  }
  assert.match(css, /\.bw-queue-item-grade\s*\{/);
  assert.match(css, /\.bw-queue-preview-chip\[data-grade\]/);
  const pulse = css.split("data-bw-queue-near-pulse");
  assert.ok(pulse.length >= 3, "expected both the pulse rule and its reduced-motion opt-out");
  assert.match(clientSource, /Math\.min\(10000, Math\.max\(500, Number\(settingsState\.value\.queuePollMs\) \|\| 2000\)\)/);
  assert.match(clientSource, /queuePollTimer = setTimeout\(/);
  assert.match(clientSource, /stopQueuePolling\(\);/);
  assert.match(clientSource, /applyQueueMarks\(settings\);/);
});

check("the queue group is an independent panel above native groups, not a moved row", () => {
  assert.match(clientSource, /panel\.className = "bw-queue-panel"/);
  assert.match(clientSource, /parent\.insertBefore\(panel, parent\.firstChild\)/);
  assert.match(clientSource, /settings\.queueGroupEnabled === true/);
  assert.match(clientSource, /order: -5;/);
  assert.match(clientSource, /queueBadgeText\(entry, labelStyle\)/);
  assert.match(clientSource, /titleEl\.insertAdjacentElement\("afterend", badge\)/);
  assert.match(clientSource, /if \(sig === queuePanelSig\) return/);
});

check("the queue group stays visible with an empty state when no tickets exist", () => {
  assert.doesNotMatch(clientSource, /settings\.queueGroupEnabled === true &&\s*rows\.length > 0/);
  assert.doesNotMatch(clientSource, /queueState\.reachable === true &&\s*settings\.queueGroupEnabled === true/);
  assert.match(clientSource, /const shouldShow = settings\.queueIntegration === true && settings\.queueGroupEnabled === true;/);
  assert.match(clientSource, /bw-queue-empty/);
  assert.match(clientSource, /暂无排队号 · 等待新任务/);
  assert.match(clientSource, /"bw-queue-empty", "队列暂无正在运行或等待的号"/);
  assert.match(clientSource, /if \(panel !== null\) return;/);
  assert.match(clientSource, /queueGradeKey\(r\)/);
  assert.match(clientSource, /item\.setAttribute\("data-grade", gradeKey\)/);
  assert.match(clientSource, /queueMake\("span", "bw-queue-item-grade", queueGradeLabel\(row, labelStyle\)\)/);
});

check("the settings dialog offers nine grade colours with live category-grade previews", () => {
  assert.match(clientSource, /QUEUE_STATE_COLOR_KEYS\.map/);
  assert.match(clientSource, /QUEUE_GRADE_COLOR_KEYS\.map/);
  assert.match(clientSource, /"等级颜色（类别 × 等级）"/);
  assert.match(clientSource, /"data-grade": gradeKey/);
  assert.match(clientSource, /queueGradePreview\(gradeKey, labelStyle\)/);
  assert.match(clientSource, /function queueGradePreview\(gradeKey, labelStyle = "full"\)/);
  assert.match(clientSource, /greenSpecial: \["A007", "green", "special"\]/);
  assert.match(clientSource, /normalHigh: \["A014", "normal", "high"\]/);
});

check("the settings dialog offers a full/short label switch for queue display", () => {
  assert.match(clientSource, /"号牌文字"/);
  assert.match(clientSource, /\.bw-queue-segmented button\[aria-pressed="true"\]/);
  assert.match(clientSource, /className: "bw-queue-segmented", role: "group", "aria-label": "号牌文字"/);
  assert.match(clientSource, /"aria-pressed": labelStyle === "full" \? "true" : "false"/);
  assert.match(clientSource, /"aria-pressed": labelStyle === "short" \? "true" : "false"/);
  assert.match(clientSource, /onClick: \(\) => patch\(\{ queueLabelStyle: "full" \}\)/);
  assert.match(clientSource, /onClick: \(\) => patch\(\{ queueLabelStyle: "short" \}\)/);
  assert.match(clientSource, /title: "全称：急诊·特级 \/ 插队·高级 \/ 挂号·普通"/);
  assert.match(clientSource, /title: "简称：急特 \/ 插高 \/ 挂普"/);
  assert.match(clientSource, /queueLabelStyle: DEFAULT_SETTINGS\.queueLabelStyle/);
  assert.match(clientSource, /labelStyle: settings\.queueLabelStyle === "short" \? "short" : "full",/);
  assert.match(clientSource, /const labelStyle = settings\.queueLabelStyle === "short" \? "short" : "full";/);
});

check("short queue grade badges follow the row state colour while full badges keep grade colours", () => {
  const css = clientSource.match(/const CSS = `([\s\S]*?)`;/)[1];
  assert.match(css, /\.bw-queue-item\[data-label-style="short"\] \.bw-queue-item-grade\s*\{[^}]*var\(--bw-qtone\)/);
  assert.match(clientSource, /item\.setAttribute\("data-label-style", labelStyle\);/);
});

check("each panel ticket is one merged colour bar whose long/short wording follows the label setting", () => {
  const css = clientSource.match(/const CSS = `([\s\S]*?)`;/)[1];
  // 一条彩色横条：条目本身就是圆角胶囊，整条底色由状态色 --bw-qtone 决定；急诊绿通是实心红底白字。
  assert.match(css, /\.bw-queue-item\s*\{[^}]*border-radius:\s*999px;[^}]*background:\s*color-mix\(in srgb, var\(--bw-qtone\)/);
  assert.match(css, /\.bw-queue-item\[data-state="green"\]\s*\{[^}]*background:\s*var\(--bw-q-green\);[^}]*color:\s*#ffffff;/);
  assert.match(css, /\.bw-queue-item-prefix\s*\{/);
  // 号、等级、状态三个文字都并进前缀里，不再各自带底色 / 描边。
  assert.match(css, /\.bw-queue-item-ticket,\s*\.bw-queue-item-grade,\s*\.bw-queue-item-state\s*\{[^}]*background:\s*transparent;[^}]*box-shadow:\s*none;/);
  assert.doesNotMatch(css, /\.bw-queue-item-ticket\s*\{[^}]*box-shadow:\s*inset/);
  // DOM 顺序：前缀（票号、等级、状态）→ 标题 → 时长，全部在同一条横条里。
  const render = clientSource.slice(clientSource.indexOf("const appendRowItems"));
  const iPrefix = render.indexOf('queueMake("span", "bw-queue-item-prefix")');
  const iTicket = render.indexOf('prefix.appendChild(queueMake("span", "bw-queue-item-ticket"');
  const iGrade = render.indexOf('prefix.appendChild(queueMake("span", "bw-queue-item-grade", queueGradeLabel(row, labelStyle)))');
  const iState = render.indexOf('prefix.appendChild(queueMake("span", "bw-queue-item-state", queuePanelStateLabel(row, labelStyle)))');
  const iMainPrefix = render.indexOf("main.appendChild(prefix)");
  const iTitle = render.indexOf('const title = queueMake("span", "bw-queue-item-title", queueSummaryText(row))');
  const iTime = render.indexOf("formatQueueDuration(timeMs)");
  assert.ok(iPrefix > 0 && iTicket > iPrefix && iGrade > iTicket && iState > iGrade && iMainPrefix > iState && iTitle > iMainPrefix && iTime > iTitle, "expected prefix(ticket, grade, state) → title → time inside the bar");
  assert.doesNotMatch(render.slice(0, render.indexOf("appendRowItems(list, rows)")), /main\.appendChild\(queueMake\("span", "bw-queue-item-state"/);
  assert.match(clientSource, /function queuePanelStateLabel\(row, labelStyle = "full"\)/);
  // 前缀文案：短条「挂普 运行中 / 第3位」，长条「挂号·普通 运行中 / 排队中·第3位」。
  const running = { ticket: "A020", state: "running", priority: "normal", grade: "ordinary" };
  const waiting = { ticket: "A022", state: "waiting", priority: "normal", grade: "ordinary", position: 3 };
  assert.equal(qSandbox.queueGradeLabel(running, "short"), "挂普");
  assert.equal(qSandbox.queuePanelStateLabel(running, "short"), "运行中");
  assert.equal(qSandbox.queueGradeLabel(waiting, "short"), "挂普");
  assert.equal(qSandbox.queuePanelStateLabel(waiting, "short"), "第3位");
  assert.equal(qSandbox.queueGradeLabel(running, "full"), "挂号·普通");
  assert.equal(qSandbox.queuePanelStateLabel(running, "full"), "运行中");
  assert.equal(qSandbox.queueGradeLabel(waiting, "full"), "挂号·普通");
  assert.equal(qSandbox.queuePanelStateLabel(waiting, "full"), "排队中·第3位");
  assert.equal(qSandbox.queuePanelStateLabel({ ticket: "A007", state: "waiting", priority: "green", grade: "special" }, "full"), "急诊绿通");
  assert.equal(qSandbox.queuePanelStateLabel({ ticket: "A007", state: "running", priority: "green", grade: "special" }, "short"), "绿通运行中");
  assert.equal(qSandbox.queuePanelStateLabel({ ticket: "A018", state: "suspended", priority: "normal", grade: "ordinary" }, "short"), "已停诊");
  assert.equal(qSandbox.queuePanelStateLabel({ ticket: "A018", state: "suspended", priority: "normal", grade: "ordinary" }, "full"), "已停诊");
  assert.match(clientSource, /全称（长条）如「A020 挂号·普通 运行中」/);
});

check("the settings dialog is a slot overlay with switches, colours and live saving", () => {
  assert.match(clientSource, /id: "busy-workspace-queue-settings"/);
  assert.match(clientSource, /const overlayEls = null|name: "shell\.overlay",\s*id: "busy-workspace-queue-settings"/);
  assert.match(clientSource, /className: "bw-queue-toggle"/);
  assert.match(clientSource, /type: "color"/);
  assert.match(clientSource, /bw-queue-color-reset/);
  assert.match(clientSource, /onCommit: \(next\) => patch\(\{ queueGroupTitle: next \}\)/);
  assert.match(clientSource, /method: "POST",\s*headers: \{ "content-type": "application\/json", accept: "application\/json" \},\s*body: JSON\.stringify\(\{ settings: patch \}\)/);
  assert.match(clientSource, /"恢复排队默认值"/);
  assert.match(clientSource, /"排队叫号设置…"/);
  assert.match(clientSource, /typeof window\.confirm === "function" \? window\.confirm\(question\) : true/);
});

check("multi-doctor queue UI exposes the seat setting and renders every running ticket", () => {
  assert.match(clientSource, /const QUEUE_CONFIG_PATH = "\/@duma520\/dsh-queue\/api\/config"/);
  assert.match(clientSource, /doctors: \{ limit: 1, running: 0 \}/);
  assert.match(clientSource, /async function patchQueueDoctorCount\(next, line = "outpatient"\)/);
  assert.match(clientSource, /const field = inpatient \? "inpatientDoctorCount" : "doctorCount";/);
  assert.match(clientSource, /method: "POST",\s*headers: \{ "content-type": "application\/json", accept: "application\/json" \},\s*body: JSON\.stringify\(\{ \[field\]: next \}\)/);
  assert.match(clientSource, /坐诊位保存失败：\$\{String\(error\?\.message \?\? error\)\}/);
  assert.match(clientSource, /"门诊坐诊位（同时运行的 A 号数）"/);
  assert.match(clientSource, /"住院坐诊位（同时运行的 B 号数）"/);
  assert.match(clientSource, /onCommit: \(next\) => \{\s*void patchQueueDoctorCount\(next, "outpatient"\);\s*\}/);
  assert.match(clientSource, /onCommit: \(next\) => \{\s*void patchQueueDoctorCount\(next, "inpatient"\);\s*\}/);
  assert.match(clientSource, /disabled: !queue\.reachable/);
  assert.match(clientSource, /const queue = useQueueData\(\);/);
  assert.match(clientSource, /const runningRows = rows\.filter\(\(r\) => r\.state === "running"\);/);
  assert.match(clientSource, /const runningText = runningRows\.map\(\(r\) => `\$\{r\.ticket\} \$\{queueSummaryText\(r\)\}`\)\.join\("、"\);/);
  assert.match(clientSource, /const doctorSuffix = limit > 1 \? ` · 坐诊位 \$\{runningRows\.length\}\/\$\{limit\}` : "";/);
  assert.match(clientSource, /正在叫号：\$\{runningText\}\$\{doctorSuffix\} · 共 \$\{rows\.length\} 号/);
  assert.match(clientSource, /doctors: \[queueState\.doctors\?\.limit \?\? 1, queueState\.doctors\?\.running \?\? 0\],/);
  assert.match(clientSource, /Number\.isFinite\(max\) \? max : Infinity/);
  assert.match(clientSource, /\.\.\.\(Number\.isFinite\(max\) \? \{ max \} : \{\}\),/);
});

check("inpatient line uses 住* labels, independent seats, its own group and transfer markers", () => {
  assert.equal(qSandbox.queueIsInpatient({ ticket: "B001" }), true);
  assert.equal(qSandbox.queueIsInpatient({ ticket: "A001" }), false);
  assert.equal(qSandbox.queueIsInpatient({ line: "inpatient" }), true);
  assert.equal(qSandbox.queueIsInpatient({ line: "outpatient", ticket: "B001" }), false);
  assert.equal(qSandbox.queueGradeLabel({ line: "inpatient", priority: "normal", grade: "special" }), "住院·特级");
  assert.equal(qSandbox.queueGradeLabel({ line: "inpatient", priority: "normal", grade: "high" }, "short"), "住高");
  assert.equal(qSandbox.queueGradeLabel({ line: "inpatient", priority: "normal", grade: "ordinary" }, "short"), "住普");
  assert.equal(qSandbox.queueGradeKey({ line: "inpatient", grade: "high" }), "normalHigh");
  assert.equal(qSandbox.queueBadgeText({ ticket: "B003", line: "inpatient", state: "running", grade: "ordinary" }, "short"), "B003 住普");
  assert.deepEqual(qSandbox.normalizeInpatientDoctors({ inpatient: { doctors: { limit: 3, running: 1 } } }), { limit: 3, running: 1 });
  assert.deepEqual(qSandbox.normalizeInpatientDoctors({ config: { inpatientDoctorCount: 2 }, rows: [] }), { limit: 2, running: 0 });
  assert.deepEqual(qSandbox.normalizeInpatientDoctors(null), { limit: 1, running: 0 });
  assert.match(clientSource, /"bw-queue-group-inpatient"/);
  assert.match(clientSource, /function queueIsInpatient\(row\)/);
  assert.match(clientSource, /const field = inpatient \? "inpatientDoctorCount" : "doctorCount";/);
  assert.match(clientSource, /queueState\.inpatientDoctors = \{ \.\.\.queueState\.inpatientDoctors, limit: saved \}/);
});

try {
  if (originalDshHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = originalDshHome;
  rmSync(testHome, { recursive: true, force: true });
} catch {
  /* best-effort cleanup of the temp test home */
}

console.log("");
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
