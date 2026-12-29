/**
 * Host half of dsh-plugin-busy-workspace.
 *
 * Owns one small durable settings record so the visual behaviour survives a
 * reload, and exposes it over the plugin's own JSON route. The client half
 * reads that route once at mount and falls back to its defaults when the Host
 * is unreachable, so the indicator still works on a composition that only
 * carries the client bundle.
 *
 * The Host deliberately owns no DOM and no session state: "running" is read
 * from the official workspace-browser projection in the browser, where it is
 * already derived. This file exists for configuration and observability only.
 *
 * @module dsh-plugin-busy-workspace
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * Local DSH 0.4.0 compatibility fork of dsh-plugin-busy-workspace 1.1.1.
 * Stable Cordis plugin name; must equal the package name.
 */
const name = "@duma520/dsh-busy-workspace";

/** DSH 0.4 exposes the HTTP seat as an injected `webServer` service. */
export const inject = ["webServer"];

/** Route prefix owned by this plugin; the client half reads exactly this path. */
const API_PREFIX = "/busy-workspace/api";
const API_PATH_SETTINGS = `${API_PREFIX}/settings`;
const API_PATH_ARCHIVE = `${API_PREFIX}/archive`;

/** Limits guarding the archive record against a malformed or hostile body. */
const MAX_WORKSPACE_ID_LENGTH = 512;
const MAX_ARCHIVE_ENTRIES = 2000;

/**
 * Defaults, mirrored by the client half. Kept in one literal so the two halves
 * cannot drift on a field name.
 *
 * The three durations are the plugin's retention policy, and they are settings
 * rather than constants because they encode a working rhythm, not a fact:
 *
 * - `unreadHoldMinutes` — how long a finished-but-unopened session keeps its
 *   workspace in the promoted band. The default covers leaving the desk for
 *   lunch and coming back, while still going quiet on yesterday's work.
 * - `seenHoldMinutes` — how long a session stays promoted *after* the user has
 *   opened it and moved on. Opening a session is how the Harness clears its
 *   "unread completion" flag, so without this the row would vanish from the
 *   band exactly as the user starts reading the result.
 * - `staleRunMinutes` — how long a session may claim to be running with no
 *   activity before the plugin reads it as an interrupted run.
 */
const DEFAULT_SETTINGS = {
  /** Promote workspaces holding a session that wants attention. */
  pinBusyWorkspaces: true,
  /** Draw the state bar, tint, and coloured title on an active session row. */
  highlightRunningSessions: true,
  /** Give an active workspace header its tint, bar, and state badge. */
  highlightBusyWorkspaceHeaders: true,
  /** Play the settle animation when a session stops running. */
  notifyOnCompletion: true,
  /** Accent strength, 0..1. Scales border/background alpha without changing hue. */
  intensity: 0.6,
  /** Keep an unopened completion promoted for this long. */
  unreadHoldMinutes: 480,
  /** Keep a completion promoted this long after the user opens it and moves on. */
  seenHoldMinutes: 15,
  /** Read a run as interrupted after this much silence while it claims to run. */
  staleRunMinutes: 360,
  /**
   * 排队叫号（@duma520/dsh-queue）联动展示。以下字段只影响「怎么画」，
   * 不改动队列本身的调度——队列归 dsh-queue 插件所有。
   */
  queueIntegration: true,
  /** 在会话列表顶部渲染一个独立的「排号叫号中」分组。 */
  queueGroupEnabled: true,
  /** 该分组的标题。 */
  queueGroupTitle: "排号叫号中",
  /**
   * 号牌与叫号面板的等级文字：full=全称（如 急诊·特级），short=两字简称（如 急特）。
   * 只影响显示，不改排队调度。
   */
  queueLabelStyle: "full",
  /** 在会话行尾部显示队伍号牌（如 A003）。 */
  queueShowTicket: true,
  /** 号牌后附带等待/运行时长。 */
  queueShowWaitTime: true,
  /** 即将到号的行让号牌脉冲提示。 */
  queueNearPulse: true,
  /** 轮询队列状态的间隔（毫秒）。 */
  queuePollMs: 2000,
  /**
   * 队列颜色，空字符串表示跟随内置默认色：
   * 状态色 running=运行中、waiting=排队等待、near=即将到号、
   * green=急诊绿通、priority=优先插队、paused=被暂挂、suspended=已停诊；
   * 等级色 greenSpecial/…/normalOrdinary 对应 3 类别 × 3 等级
   * （急诊/插队/挂号 × 特级/高级/普通）。
   */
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

/**
 * Bounds for every numeric field, in one table so a new field cannot be added
 * to the defaults without also gaining a range.
 */
const NUMERIC_LIMITS = {
  intensity: { min: 0, max: 1 },
  unreadHoldMinutes: { min: 0, max: 10080 },
  seenHoldMinutes: { min: 0, max: 1440 },
  staleRunMinutes: { min: 30, max: 10080 },
  queuePollMs: { min: 500, max: 10000 },
};

/** 字符串字段的长度上限。 */
const STRING_LIMITS = {
  queueGroupTitle: { maxLength: 40 },
};

/** 队列颜色字段：空字符串 = 跟随内置默认，否则必须为 #RRGGBB。 */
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
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

function normalizeColor(value, fallback) {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (trimmed === "") return "";
  return HEX_COLOR.test(trimmed) ? trimmed.toLowerCase() : fallback;
}

function normalizeQueueColors(raw, fallback) {
  const source = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const key of QUEUE_COLOR_KEYS) {
    out[key] = normalizeColor(source[key], fallback?.[key] ?? "");
  }
  return out;
}

/** Settings file lives under the Harness home, beside the other plugin state. */
function settingsPath() {
  const home = process.env.DSH_HOME && process.env.DSH_HOME !== "" ? process.env.DSH_HOME : join(homedir(), ".dsh");
  return join(home, "busy-workspace", "settings.json");
}

/** Clamp one numeric field, falling back to the default on a non-number. */
function clampNumber(value, fallback, min, max) {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/**
 * Coerce an arbitrary parsed document into a complete, in-range settings
 * record. Unknown keys are dropped rather than carried, so a stale file cannot
 * leak fields into the client half.
 * @param raw - parsed JSON, or anything when the file was absent.
 * @returns a complete settings record.
 */
function normalizeSettings(raw) {
  const source = raw !== null && typeof raw === "object" ? raw : {};
  const out = {};
  for (const [key, fallback] of Object.entries(DEFAULT_SETTINGS)) {
    const limits = NUMERIC_LIMITS[key];
    if (limits !== undefined) {
      out[key] = clampNumber(source[key], fallback, limits.min, limits.max);
    } else if (key === "queueColors") {
      out[key] = normalizeQueueColors(source[key], fallback);
    } else if (STRING_LIMITS[key] !== undefined) {
      const rawText = typeof source[key] === "string" ? source[key].trim() : "";
      out[key] = rawText === "" ? fallback : rawText.slice(0, STRING_LIMITS[key].maxLength);
    } else if (key === "queueLabelStyle") {
      out[key] = source[key] === "full" || source[key] === "short" ? source[key] : fallback;
    } else {
      out[key] = typeof source[key] === "boolean" ? source[key] : fallback;
    }
  }
  return out;
}

/** Read the durable settings record; an absent or unreadable file reads as defaults. */
async function readSettings() {
  try {
    const text = await readFile(settingsPath(), "utf8");
    return normalizeSettings(JSON.parse(text));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

/**
 * Write the settings record through a temp file and a rename, so a crash
 * mid-write cannot leave a half-written document behind.
 * @param settings - the complete record to persist.
 */
async function writeSettings(settings) {
  const target = settingsPath();
  await mkdir(dirname(target), { recursive: true });
  const temp = `${target}.tmp`;
  await writeFile(temp, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
  await rename(temp, target);
}

/**
 * The archive record is a list of workspace ids the user has hidden from the
 * sidebar. It is deliberately separate from DSH's own state: archiving here
 * never touches sessions, files or the official workspace list, so restoring
 * is always a local undo and other views keep working.
 */
function archivePath() {
  const home = process.env.DSH_HOME && process.env.DSH_HOME !== "" ? process.env.DSH_HOME : join(homedir(), ".dsh");
  return join(home, "busy-workspace", "archived-workspaces.json");
}

/** Coerce an arbitrary parsed document into a bounded, de-duplicated list. */
function normalizeArchive(raw) {
  const list = Array.isArray(raw) ? raw : raw !== null && typeof raw === "object" && Array.isArray(raw.archived) ? raw.archived : [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (item === null || typeof item !== "object") continue;
    const workspaceId = typeof item.workspaceId === "string" ? item.workspaceId.trim() : "";
    if (workspaceId === "" || workspaceId.length > MAX_WORKSPACE_ID_LENGTH || seen.has(workspaceId)) continue;
    seen.add(workspaceId);
    out.push({
      workspaceId,
      title: typeof item.title === "string" ? item.title.slice(0, 256) : "",
      path: typeof item.path === "string" ? item.path.slice(0, 2048) : "",
      archivedAt: typeof item.archivedAt === "number" && Number.isFinite(item.archivedAt) && item.archivedAt > 0 ? item.archivedAt : 0,
    });
    if (out.length >= MAX_ARCHIVE_ENTRIES) break;
  }
  return out;
}

async function readArchive() {
  try {
    return normalizeArchive(JSON.parse(await readFile(archivePath(), "utf8")));
  } catch {
    return [];
  }
}

async function writeArchive(items) {
  const target = archivePath();
  await mkdir(dirname(target), { recursive: true });
  const temp = `${target}.tmp`;
  await writeFile(temp, `${JSON.stringify(normalizeArchive(items), null, 2)}\n`, "utf8");
  await rename(temp, target);
}

/** Serialize read-modify-write cycles so two quick clicks cannot drop one. */
let archiveWriteQueue = Promise.resolve();
function withArchiveLock(task) {
  const next = archiveWriteQueue.then(task, task);
  archiveWriteQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

/** JSON response helper. */
function writeJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": String(Buffer.byteLength(body)),
  });
  res.end(body);
}

/** Read a bounded JSON body; an absent or malformed body reads as an empty object. */
async function readJsonBody(req, limit = 65536) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) return {};
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return parsed !== null && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Mount the settings route.
 *
 * DSH 0.4 removed the named-route seat (`ctx.get("webServer").route`); routes
 * are now registered on the injected `webServer` service with a prefix kind.
 * The client still falls back to its defaults if the Host is unreachable.
 *
 * @param ctx - plugin context.
 */
function apply(ctx) {
  const logger = ctx.logger ?? console;

  const handleSettings = async (req, res) => {
    const method = req.method ?? "GET";
    if (method === "GET") {
      writeJson(res, 200, { ok: true, settings: await readSettings(), defaults: DEFAULT_SETTINGS });
      return;
    }
    if (method === "POST" || method === "PUT" || method === "PATCH") {
      const body = await readJsonBody(req);
      const current = await readSettings();
      const merged = normalizeSettings({ ...current, ...(body.settings ?? body) });
      try {
        await writeSettings(merged);
      } catch (error) {
        logger.warn?.("busy-workspace: settings write failed");
        logger.warn?.(error);
        writeJson(res, 500, { ok: false, code: "write-failed" });
        return;
      }
      writeJson(res, 200, { ok: true, settings: merged, defaults: DEFAULT_SETTINGS });
      return;
    }
    writeJson(res, 405, { ok: false, code: "method-not-allowed" });
  };

  /** Dispatch `/archive`, `/archive/archive` and `/archive/restore`. */
  const handleArchive = async (req, res, route) => {
    const method = req.method ?? "GET";
    if (route === "/archive") {
      if (method !== "GET") {
        writeJson(res, 405, { ok: false, code: "method-not-allowed" });
        return;
      }
      writeJson(res, 200, { ok: true, items: await readArchive() });
      return;
    }
    if (route !== "/archive/archive" && route !== "/archive/restore") {
      writeJson(res, 404, { ok: false, code: "not-found" });
      return;
    }
    if (method !== "POST") {
      writeJson(res, 405, { ok: false, code: "method-not-allowed" });
      return;
    }
    const body = await readJsonBody(req);
    const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
    if (workspaceId === "" || workspaceId.length > MAX_WORKSPACE_ID_LENGTH) {
      writeJson(res, 400, { ok: false, code: "invalid-workspace-id" });
      return;
    }
    try {
      const items = await withArchiveLock(async () => {
        const current = await readArchive();
        let next;
        if (route === "/archive/archive") {
          const existing = current.find((item) => item.workspaceId === workspaceId);
          const title = typeof body.title === "string" ? body.title.slice(0, 256) : existing?.title ?? "";
          const path = typeof body.path === "string" ? body.path.slice(0, 2048) : existing?.path ?? "";
          const entry = {
            workspaceId,
            title,
            path,
            archivedAt: existing !== undefined && existing.archivedAt > 0 ? existing.archivedAt : Date.now(),
          };
          next = normalizeArchive([entry, ...current.filter((item) => item.workspaceId !== workspaceId)]);
        } else {
          next = current.filter((item) => item.workspaceId !== workspaceId);
        }
        await writeArchive(next);
        return next;
      });
      writeJson(res, 200, { ok: true, items });
    } catch (error) {
      logger.warn?.("busy-workspace: archive write failed");
      logger.warn?.(error);
      writeJson(res, 500, { ok: false, code: "archive-write-failed" });
    }
  };

  /** Dispatch plugin sub-routes under the prefix; everything else is a 404. */
  const handleRoute = async (req, res) => {
    const url = String(req.url ?? "");
    const sub = url.startsWith(API_PREFIX) ? url.slice(API_PREFIX.length) : url;
    const route = sub.split("?")[0].replace(/\/+$/, "") || "/";
    if (route === "/settings") {
      await handleSettings(req, res);
      return;
    }
    if (route === "/archive" || route.startsWith("/archive/")) {
      await handleArchive(req, res, route);
      return;
    }
    writeJson(res, 404, { ok: false, code: "not-found" });
  };

  ctx.effect(
    () => ctx.webServer.register({ kind: "prefix", path: API_PREFIX, handler: handleRoute }),
    "busy-workspace: settings route",
  );
  logger.info?.(
    "busy-workspace: settings and archive routes mounted at %s and %s",
    API_PATH_SETTINGS,
    API_PATH_ARCHIVE,
  );
}

export {
  apply,
  name,
  DEFAULT_SETTINGS,
  API_PATH_SETTINGS,
  API_PATH_ARCHIVE,
  QUEUE_COLOR_KEYS,
  normalizeSettings,
  normalizeArchive,
};
