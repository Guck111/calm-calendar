const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_AGE_MS = 30 * DAY_MS;
const MAX_AHEAD_MS = DAY_MS;

const MAX_BATCH = 50;

/** A prop takes a value from its list, or a whole value that matches its pattern */
type Allowed = readonly string[] | RegExp;

/** A free-form prop: digits and names of our own files only, never free text. The app checks its values against the
 *  same pattern (src-tauri/src/telemetry/catalog.rs) */
const matching = (pattern: string): RegExp => new RegExp(`^(?:${pattern})$`);

/** Every event the app may send, with the props it may carry and their allowed values */
export const EVENTS: Record<string, Record<string, Allowed>> = {
  app_started: { autostart: ["on", "off"], launch: ["startup", "manual"] },
  first_launch: {},
  window_opened: {},
  calendar_loaded: {},
  demo_closed: {},
  demo_used: {},
  sign_in_started: {},
  sign_in_step: { step: ["browser_opened", "page_reopened", "code_received"] },
  sign_in_ok: {},
  sign_in_failed: { kind: ["cancelled", "timeout", "denied", "missing_scope", "google_error", "network", "other"] },
  event_created: { via: ["form", "quick_add"] },
  event_changed: {},
  event_deleted: {},
  notification_clicked: { action: ["open", "join"] },
  widget_on: {},
  alert_shown: {},
  settings_changed: {
    key: ["style", "language", "widget"],
    from: ["calm", "classic", "paper", "obsidian", "showcase", "mono"],
    to: ["calm", "classic", "paper", "obsidian", "showcase", "mono"],
  },
  look: {
    style: ["calm", "classic", "paper", "obsidian", "showcase", "mono"],
    palette: ["yellow", "scarlet", "violet"],
    theme: ["system", "light", "dark"],
    sounds: ["on", "off"],
    widget: ["full", "compact"],
  },
  calm_hint: { action: ["shown", "open", "close"] },
  task_created: { kind: ["task", "subtask"] },
  task_completed: {},
  task_changed: {},
  tasks_panel_opened: {},
  tasks_state: { open: ["none", "1-9", "10+"], panel: ["tasks", "calendars"] },
  pending_delete: { outcome: ["dropped_after_split", "dropped_series_cut", "sent_to_changed_series"] },
  error: {
    op: [
      "calendar_list", "events_list", "event_get", "event_create", "event_update", "event_delete", "event_instances",
      "event_move", "free_busy", "task_lists", "tasks_list", "task_create", "task_update", "task_delete", "task_move", "file_share",
      "file_update", "google_other", "drive_upload", "reminder_sound", "sound_choose", "settings_save", "credential_store",
      "browser_open", "logs_open", "feed_fetch", "hotkey_register", "autostart", "notification_show",
      "update_install",
    ],
    kind: [
      "not_configured", "denied", "timeout", "missing_scope", "no_access", "file_too_large", "unsupported_file", "google",
      "network", "other",
    ],
    status: ["none", "400", "401", "403", "404", "409", "410", "411", "412", "413", "429", "500", "502", "503", "other"],
    reason: [
      "badRequest", "invalid", "required", "invalidParameter", "timeRangeEmpty", "authError", "forbidden",
      "forbiddenForNonOrganizer", "requiredAccessLevel", "dailyLimitExceeded",
      "userRateLimitExceeded", "rateLimitExceeded", "quotaExceeded", "storageQuotaExceeded", "notFound", "deleted",
      "duplicate", "conflict", "conditionNotMet", "backendError", "internalError", "RATE_LIMIT_EXCEEDED", "invalid_client",
      "unauthorized_client", "invalid_request", "server_error", "temporarily_unavailable", "none", "other",
    ],
    count: matching(String.raw`[1-9][0-9]{0,5}`),
    cause: [
      "dns", "connect_refused", "connect_timeout", "unreachable", "reset", "tls_cert", "tls", "proxy", "timeout", "body", "bad_response", "os_2", "os_3",
      "os_5", "os_17", "os_32", "os_33", "os_112", "os_183", "os_1224", "os_1450", "os_1603", "os_1618", "os_1619", "os_1625", "os_other", "no_entry", "no_storage_access",
      "platform", "bad_encoding", "other", "none",
    ],
    place: matching(String.raw`none|other|(?:src|[a-z0-9_-]{1,64}-[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}/src|library/[a-z_]{1,16}/src)(?:/[A-Za-z0-9_]{1,64}){1,8}\.rs:[1-9][0-9]{0,5}`),
  },
  panic: {
    place: matching(String.raw`other|(?:src|[a-z0-9_-]{1,64}-[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}/src|library/[a-z_]{1,16}/src)(?:/[A-Za-z0-9_]{1,64}){1,8}\.rs:[1-9][0-9]{0,5}`),
    count: matching(String.raw`[1-9][0-9]{0,5}`),
  },
  window_error: {
    type: [
      "Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "URIError", "EvalError", "AggregateError",
      "CommandError", "other",
    ],
    window: ["main", "widget", "alert", "agenda", "quick", "settings", "other"],
    frames: matching(String.raw`none|[A-Za-z0-9_-]{1,64}\.js:[0-9]{1,7}:[0-9]{1,7}(?:,[A-Za-z0-9_-]{1,64}\.js:[0-9]{1,7}:[0-9]{1,7}){0,2}`),
    count: matching(String.raw`[1-9][0-9]{0,5}`),
  },
  stats_off: { where: ["settings", "notice", "sign_in"] },
};

/** Props an event may go without: older versions of the app send the event without them */
export const OPTIONAL: Record<string, readonly string[]> = {
  app_started: ["autostart", "launch"],
  error: ["count", "cause", "place"],
  settings_changed: ["from", "to"],
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const LANG = /^[a-z]{2}$/;
const OS = /^\d{1,2}\.\d{1,2}\.\d{1,6}$/;
const PACKAGES = ["store", "installer"];

interface EventRow {
  name: string;
  day: string;
  at: number;
  version: string;
  lang: string;
  os: string;
  pkg: string;
  propsJson: string;
}

/** Why an event was left out: the first check it failed. An item of the list that is not an object counts as name */
export type Rejection = "name" | "at" | "at_old" | "at_ahead" | "version" | "lang" | "os" | "pkg" | "props";

export interface Batch {
  installId: string;
  events: EventRow[];
  rejected: Partial<Record<Rejection, number>>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

function allowedProps(name: string, props: unknown): Record<string, string> | null {
  const kept: Record<string, string> = {};
  for (const [key, values] of Object.entries(EVENTS[name])) {
    const value = isObject(props) ? props[key] : undefined;
    if (value === undefined && OPTIONAL[name]?.includes(key)) continue;
    if (typeof value !== "string" || !(values instanceof RegExp ? values.test(value) : values.includes(value))) return null;
    kept[key] = value;
  }
  return kept;
}

function parseEvent(raw: unknown, now: number): EventRow | Rejection {
  if (!isObject(raw)) return "name";
  const { name, at, version, lang, os, pkg } = raw;
  if (typeof name !== "string" || !Object.hasOwn(EVENTS, name)) return "name";
  if (typeof at !== "number" || !Number.isInteger(at)) return "at";
  if (at < now - MAX_AGE_MS) return "at_old";
  if (at > now + MAX_AHEAD_MS) return "at_ahead";
  if (!matches(version, VERSION)) return "version";
  if (!matches(lang, LANG)) return "lang";
  if (!matches(os, OS)) return "os";
  if (typeof pkg !== "string" || !PACKAGES.includes(pkg)) return "pkg";
  const props = allowedProps(name, raw.props);
  if (!props) return "props";
  return { name, day: new Date(at).toISOString().slice(0, 10), at, version, lang, os, pkg, propsJson: JSON.stringify(props) };
}

/** null: the batch as a whole is malformed. Events that fail the checks are left out and counted, the rest are kept */
export function parseBatch(body: unknown, now: number): Batch | null {
  if (!isObject(body) || !matches(body.installId, UUID)) return null;
  const { events } = body;
  if (!Array.isArray(events) || events.length === 0 || events.length > MAX_BATCH) return null;
  const parsed = events.map((e) => parseEvent(e, now));
  const rejected: Batch["rejected"] = {};
  for (const reason of parsed) if (typeof reason === "string") rejected[reason] = (rejected[reason] ?? 0) + 1;
  return { installId: body.installId, events: parsed.filter((e) => typeof e !== "string"), rejected };
}

/** The first day that is kept: events from before it are older than 13 months */
export function retentionCutoff(now: number): string {
  const today = new Date(now);
  const cutoff = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 13, 1));
  // the 31st has no namesake in a shorter month: its last day is taken, not a day of the month after
  const lastDay = new Date(Date.UTC(cutoff.getUTCFullYear(), cutoff.getUTCMonth() + 1, 0)).getUTCDate();
  cutoff.setUTCDate(Math.min(today.getUTCDate(), lastDay));
  return cutoff.toISOString().slice(0, 10);
}
