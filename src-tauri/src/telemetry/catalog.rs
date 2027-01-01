//! Every event the app sends and the values its props may have: whatever is not on these lists never leaves

use crate::{desktop, quick, settings};
use std::collections::BTreeMap;
use std::sync::OnceLock;

/// A whole value that matches the pattern: digits and names of our own files, never free text.
/// Compiled once, on its first use
#[derive(Debug)]
pub(super) struct Pattern {
    text: &'static str,
    compiled: OnceLock<Option<regex::Regex>>,
}

impl Pattern {
    const fn new(text: &'static str) -> Self {
        Self { text, compiled: OnceLock::new() }
    }

    pub(super) fn is_match(&self, value: &str) -> bool {
        self.compiled
            .get_or_init(|| regex::Regex::new(&format!("^(?:{})$", self.text)).ok())
            .as_ref()
            .is_some_and(|pattern| pattern.is_match(value))
    }
}

/// The values a prop may have
#[derive(Clone, Copy, Debug)]
enum Allowed {
    Listed(&'static [&'static str]),
    Matching(&'static Pattern),
}
use Allowed::{Listed, Matching};

impl Allowed {
    fn allows(self, value: &str) -> bool {
        match self {
            Listed(values) => values.contains(&value),
            Matching(pattern) => pattern.is_match(value),
        }
    }
}

/// A prop of an event and the values it may have
type Prop = (&'static str, Allowed);

/// What failed: a Google request by what it did (google_op), or an operation of the app itself
pub(super) const ERROR_OPS: &[&str] = &[
    "calendar_list", "events_list", "event_get", "event_create", "event_update", "event_delete", "event_instances",
    "event_move", "free_busy", "task_lists", "tasks_list", "task_create", "task_update", "task_delete", "task_move", "file_share",
    "file_update", "google_other", "drive_upload", "reminder_sound", "sound_choose", "settings_save", "credential_store", "browser_open",
    "logs_open", "feed_fetch", "hotkey_register", "autostart", "notification_show",
    "update_install",
];
/// Error::kind without not_signed_in and cancelled: those are part of normal use and are not sent. "unavailable" and
/// "not_saved" go as "other", their operation and cause tell the rest
pub(super) const ERROR_KINDS: &[&str] = &[
    "not_configured", "denied", "timeout", "missing_scope", "no_access", "file_too_large", "unsupported_file", "google",
    "network", "other",
];
pub(super) const ERROR_STATUSES: &[&str] = &["none", "400", "401", "403", "404", "409", "410", "411", "412", "413", "429", "500", "502", "503", "other"];
/// Google's codes for a refusal: of its APIs, then of its sign-in server. Another code goes as "other"
pub(super) const ERROR_REASONS: &[&str] = &[
    "badRequest", "invalid", "required", "invalidParameter", "timeRangeEmpty", "authError", "forbidden",
    "forbiddenForNonOrganizer", "requiredAccessLevel", "dailyLimitExceeded",
    "userRateLimitExceeded", "rateLimitExceeded", "quotaExceeded", "storageQuotaExceeded", "notFound", "deleted",
    "duplicate", "conflict", "conditionNotMet", "backendError", "internalError", "RATE_LIMIT_EXCEEDED", "invalid_client",
    "unauthorized_client", "invalid_request", "server_error", "temporarily_unavailable", "none", "other",
];
/// Why an operation failed, read on the computer from the error and never sent as text: the network, a Windows error
/// code, the Windows credential store, or none
pub(super) const ERROR_CAUSES: &[&str] = &[
    "dns", "connect_refused", "connect_timeout", "unreachable", "reset", "tls_cert", "tls", "proxy", "timeout", "body", "bad_response", "os_2", "os_3", "os_5", "os_17",
    "os_32", "os_33", "os_112", "os_183", "os_1224", "os_1450", "os_1603", "os_1618", "os_1619", "os_1625", "os_other", "no_entry", "no_storage_access", "platform",
    "bad_encoding", "other", "none",
];

/// Where a panic happened: a file of this crate, of a crate from crates.io or of the standard library, and its line
pub(super) static PLACE: Pattern = Pattern::new(r"other|(?:src|[a-z0-9_-]{1,64}-[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}/src|library/[a-z_]{1,16}/src)(?:/[A-Za-z0-9_]{1,64}){1,8}\.rs:[1-9][0-9]{0,5}");
/// Where in our code an error came from: a place like a panic's, or none when the error does not know it
static ERROR_PLACE: Pattern = Pattern::new(r"none|other|(?:src|[a-z0-9_-]{1,64}-[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}/src|library/[a-z_]{1,16}/src)(?:/[A-Za-z0-9_]{1,64}){1,8}\.rs:[1-9][0-9]{0,5}");
/// Up to three frames of a window error's stack: a script file of the app and the line and column in it
pub(super) static FRAMES: Pattern = Pattern::new(r"none|[A-Za-z0-9_-]{1,64}\.js:[0-9]{1,7}:[0-9]{1,7}(?:,[A-Za-z0-9_-]{1,64}\.js:[0-9]{1,7}:[0-9]{1,7}){0,2}");
/// How many times a crash happened that day
static COUNT: Pattern = Pattern::new(r"[1-9][0-9]{0,5}");
pub(super) const MAX_COUNT: u32 = 999_999;
/// The built-in error types of JavaScript and CommandError, a command that failed in Rust and was not handled;
/// any other goes as "other"
pub(super) const WINDOW_ERROR_TYPES: &[&str] =
    &["Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "URIError", "EvalError", "AggregateError", "CommandError", "other"];
pub(super) const WINDOWS: &[&str] = &[desktop::MAIN, desktop::WIDGET, desktop::ALERT, desktop::AGENDA, quick::QUICK, settings::SETTINGS, "other"];

const STYLES: &[&str] = &["calm", "classic", "paper", "obsidian", "showcase", "mono"];
const PALETTES: &[&str] = &["yellow", "scarlet", "violet"];
const THEMES: &[&str] = &["system", "light", "dark"];
pub(super) const LOOK: &str = "look";
pub(super) const TASKS_STATE: &str = "tasks_state";
/// Events that tell how things stand: the first of a UTC day goes, and a later one replaces it while it waits
pub(super) const DAILY: [&str; 2] = [LOOK, TASKS_STATE];

/// Every event the app sends, with the props it must carry and their values.
/// The same list is in analytics/src/events.ts: the server drops whatever is not on it
static EVENTS: [(&str, &[Prop]); 29] = [
    ("app_started", &[("autostart", Listed(&["on", "off"])), ("launch", Listed(&["startup", "manual"]))]),
    ("first_launch", &[]),
    ("window_opened", &[]),
    ("calendar_loaded", &[]),
    ("demo_closed", &[]),
    ("demo_used", &[]),
    ("sign_in_started", &[]),
    ("sign_in_step", &[("step", Listed(&["browser_opened", "page_reopened", "code_received"]))]),
    ("sign_in_ok", &[]),
    ("sign_in_failed", &[("kind", Listed(&["cancelled", "timeout", "denied", "missing_scope", "google_error", "network", "other"]))]),
    ("event_created", &[("via", Listed(&["form", "quick_add"]))]),
    ("event_changed", &[]),
    ("event_deleted", &[]),
    ("notification_clicked", &[("action", Listed(&["open", "join"]))]),
    ("widget_on", &[]),
    ("alert_shown", &[]),
    ("settings_changed", &[("key", Listed(&["style", "language", "widget"])), ("from", Listed(STYLES)), ("to", Listed(STYLES))]),
    (
        LOOK,
        &[("style", Listed(STYLES)), ("palette", Listed(PALETTES)), ("theme", Listed(THEMES)), ("sounds", Listed(&["on", "off"])), ("widget", Listed(&["full", "compact"]))],
    ),
    ("calm_hint", &[("action", Listed(&["shown", "open", "close"]))]),
    ("task_created", &[("kind", Listed(&["task", "subtask"]))]),
    ("task_completed", &[]),
    ("task_changed", &[]),
    ("tasks_panel_opened", &[]),
    (TASKS_STATE, &[("open", Listed(&["none", "1-9", "10+"])), ("panel", Listed(&["tasks", "calendars"]))]),
    ("pending_delete", &[("outcome", Listed(&["dropped_after_split", "dropped_series_cut", "sent_to_changed_series"]))]),
    (
        "error",
        &[
            ("op", Listed(ERROR_OPS)),
            ("kind", Listed(ERROR_KINDS)),
            ("status", Listed(ERROR_STATUSES)),
            ("reason", Listed(ERROR_REASONS)),
            ("count", Matching(&COUNT)),
            ("cause", Listed(ERROR_CAUSES)),
            ("place", Matching(&ERROR_PLACE)),
        ],
    ),
    ("panic", &[("place", Matching(&PLACE)), ("count", Matching(&COUNT))]),
    (
        "window_error",
        &[("type", Listed(WINDOW_ERROR_TYPES)), ("window", Listed(WINDOWS)), ("frames", Matching(&FRAMES)), ("count", Matching(&COUNT))],
    ),
    ("stats_off", &[("where", Listed(&["settings", "notice", "sign_in"]))]),
];
/// Props an event may go without: older versions of the app sent the event without them.
/// The same list is in analytics/src/events.ts
static OPTIONAL: [(&str, &[&str]); 3] =
    [("app_started", &["autostart", "launch"]), ("error", &["count", "cause", "place"]), ("settings_changed", &["from", "to"])];
/// Events that go once a UTC day with the number of times they happened
pub(super) const CRASHES: [&str; 2] = ["panic", "window_error"];

pub(super) type Props = BTreeMap<String, String>;

/// The props an event carries. None — the event is not on the list, or one of its props has a value that is not on
/// the list, or is missing and not optional
pub(super) fn clean(name: &str, props: &[(&str, &str)]) -> Option<Props> {
    let (_, allowed) = EVENTS.iter().find(|(known, _)| *known == name)?;
    let optional = OPTIONAL.iter().find(|(event, _)| *event == name).map_or(&[][..], |(_, keys)| *keys);
    let mut kept = Props::new();
    for (key, values) in allowed.iter() {
        match props.iter().find(|(k, _)| k == key) {
            Some((_, value)) if values.allows(value) => {
                kept.insert((*key).to_owned(), (*value).to_owned());
            }
            None if optional.contains(key) => {}
            _ => return None,
        }
    }
    Some(kept)
}

/// The value as it is on the list, or "other"
pub(super) fn listed(values: &[&'static str], value: &str) -> &'static str {
    values.iter().find(|listed| **listed == value).copied().unwrap_or("other")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::oauth::SignInStep;

    #[test]
    fn a_pattern_that_does_not_compile_rejects_every_value() {
        let broken = Pattern::new("(");
        assert!(!broken.is_match("("));
        assert!(!broken.is_match(""));
    }

    #[test]
    fn only_listed_events_and_prop_values_pass() {
        assert_eq!(clean("app_started", &[]), Some(Props::new()));
        assert_eq!(clean("calendar_opened", &[]), None);
        assert_eq!(clean("", &[]), None);
        assert_eq!(clean("event_created", &[("via", "quick_add")]), Some(Props::from([("via".into(), "quick_add".into())])));
        assert_eq!(clean("event_created", &[("via", "Dentist at 5")]), None);
        assert_eq!(clean("event_created", &[]), None);
        assert_eq!(clean("event_created", &[("kind", "form")]), None);
        assert_eq!(clean("settings_changed", &[("key", "style")]).unwrap().len(), 1);
    }

    #[test]
    fn props_that_are_not_on_the_list_are_dropped() {
        assert_eq!(clean("app_started", &[("email", "me@gmail.com")]), Some(Props::new()));
        assert_eq!(
            clean("sign_in_failed", &[("email", "me@gmail.com"), ("kind", "network")]),
            Some(Props::from([("kind".into(), "network".into())]))
        );
    }

    #[test]
    fn the_server_knows_every_event_and_value_the_app_sends() {
        let server = include_str!("../../../analytics/src/events.ts");
        let list = server.split("export const EVENTS").nth(1).unwrap().split("\n};").next().unwrap();
        let compact: String = list.chars().filter(|c| !c.is_whitespace()).collect::<String>().replace(",]", "]").replace(",}", "}");
        for (name, props) in EVENTS {
            let listed = props
                .iter()
                .map(|(key, allowed)| match allowed {
                    Listed(values) => format!("{key}:[{}]", values.iter().map(|v| format!("\"{v}\"")).collect::<Vec<_>>().join(",")),
                    Matching(pattern) => format!("{key}:matching(String.raw`{}`)", pattern.text),
                })
                .collect::<Vec<_>>()
                .join(",");
            let entry = format!("{name}:{{{listed}}}");
            assert!(compact.contains(&format!("{{{entry}")) || compact.contains(&format!(",{entry}")), "{name}");
        }
        let names = list.lines().filter(|line| line.starts_with("  ") && !line.starts_with("   ") && line.contains(": {")).count();
        assert_eq!(names, EVENTS.len(), "the server lists other events");

        let optional = server.split("export const OPTIONAL").nth(1).unwrap().split("\n};").next().unwrap();
        let entries: Vec<String> = optional
            .lines()
            .filter(|line| line.starts_with("  "))
            .map(|line| line.chars().filter(|c| !c.is_whitespace()).collect())
            .collect();
        for (name, keys) in OPTIONAL {
            let listed = keys.iter().map(|key| format!("\"{key}\"")).collect::<Vec<_>>().join(",");
            assert!(entries.contains(&format!("{name}:[{listed}],")), "optional props of {name}");
        }
        assert_eq!(entries.len(), OPTIONAL.len(), "the server has other optional props");
    }

    fn values_of(union: &str) -> Vec<&str> {
        match union {
            "StyleId" => STYLES.to_vec(),
            "AccentId" => PALETTES.to_vec(),
            "Theme" => THEMES.to_vec(),
            _ => union.split(" | ").map(|value| value.trim_matches('"')).collect(),
        }
    }

    #[test]
    fn every_event_the_window_tracks_is_on_the_list_with_every_value_of_its_props() {
        let window = include_str!("../../../src/shared/telemetry/track.ts");
        let tracked = window.split("type Tracked = {").nth(1).unwrap().split("\n};").next().unwrap();
        let entries: Vec<&str> = tracked.lines().map(str::trim).filter(|line| !line.is_empty()).collect();
        assert!(entries.len() >= 7, "{entries:?}");
        for entry in entries {
            let (name, shapes) = entry.trim_end_matches(';').split_once(": ").unwrap();
            if shapes == "NoProps" {
                assert_eq!(clean(name, &[]), Some(Props::new()), "{name}");
                continue;
            }
            for shape in shapes.split("} | {") {
                let props: Vec<(&str, Vec<&str>)> = shape
                    .trim_matches(['{', '}', ' '])
                    .split("; ")
                    .map(|prop| prop.split_once(": ").unwrap())
                    .map(|(key, union)| (key, values_of(union)))
                    .collect();
                let first: Vec<(&str, &str)> = props.iter().map(|(key, values)| (*key, values[0])).collect();
                for (at, (key, values)) in props.iter().enumerate() {
                    for value in values {
                        let mut sent = first.clone();
                        sent[at].1 = value;
                        assert_eq!(clean(name, &sent).map(|kept| kept.len()), Some(props.len()), "{name}.{key} = {value}");
                    }
                }
            }
        }
    }

    #[test]
    fn an_optional_prop_is_a_prop_of_its_event() {
        for (name, keys) in OPTIONAL {
            let (_, props) = EVENTS.iter().find(|(event, _)| *event == name).unwrap();
            for key in keys {
                assert!(props.iter().any(|(prop, _)| prop == key), "{name}.{key}");
            }
        }
    }

    #[test]
    fn app_started_goes_with_or_without_autostart_and_launch_each_checked_when_it_is_there() {
        let full = [("autostart", "on"), ("launch", "startup")];
        assert_eq!(clean("app_started", &[]).map(|props| props.len()), Some(0));
        assert_eq!(clean("app_started", &full).map(|props| props.len()), Some(2));
        assert_eq!(clean("app_started", &[("autostart", "off")]).map(|props| props.len()), Some(1));
        assert_eq!(clean("app_started", &[("launch", "manual")]).map(|props| props.len()), Some(1));
        assert_eq!(clean("app_started", &[("autostart", "yes"), ("launch", "startup")]), None);
        assert_eq!(clean("app_started", &[("autostart", "on"), ("launch", "tray")]), None);
    }

    #[test]
    fn an_error_goes_with_or_without_its_count_cause_and_place_each_checked_when_it_is_there() {
        let codes = [("op", "settings_save"), ("kind", "other"), ("status", "none"), ("reason", "none")];
        assert_eq!(clean("error", &codes).map(|props| props.len()), Some(4));
        let full = [codes.as_slice(), &[("count", "12"), ("cause", "os_5"), ("place", "src/config.rs:88")]].concat();
        assert_eq!(clean("error", &full).map(|props| props.len()), Some(7));
        for (key, bad) in [("count", "0"), ("cause", "Access is denied. (os error 5)"), ("place", "C:/Users/me/src/config.rs:88")] {
            let mut broken = full.clone();
            broken.iter_mut().find(|(k, _)| *k == key).unwrap().1 = bad;
            assert_eq!(clean("error", &broken), None, "{key}");
        }
        assert_eq!(clean("panic", &[("place", "src/sync.rs:214")]), None);
    }

    /// The quoted words on the line of an interface file that starts with `start`
    fn quoted_on(source: &str, start: &str) -> Vec<String> {
        let line = source.lines().find(|line| line.starts_with(start)).unwrap();
        line.split('"').skip(1).step_by(2).map(str::to_owned).collect()
    }

    #[test]
    fn a_window_error_takes_every_type_the_interface_tells() {
        let mut types = quoted_on(include_str!("../../../src/shared/telemetry/crash.ts"), "const TYPES = ");
        types.extend(["CommandError".to_owned(), "other".to_owned()]);
        assert_eq!(types, WINDOW_ERROR_TYPES);
    }

    #[test]
    fn stats_off_takes_every_switch_of_the_interface() {
        let switches = quoted_on(include_str!("../../../src/shared/telemetry/track.ts"), "export type StatsSwitch = ");
        let places = EVENTS.iter().find(|(name, _)| *name == "stats_off").and_then(|(_, props)| match props {
            [("where", Listed(places))] => Some(*places),
            _ => None,
        });
        assert_eq!(Some(switches.iter().map(String::as_str).collect::<Vec<_>>().as_slice()), places);
    }

    #[test]
    fn stats_off_says_where_it_was_turned_off() {
        for place in ["settings", "notice", "sign_in"] {
            assert_eq!(clean("stats_off", &[("where", place)]).map(|props| props.len()), Some(1), "{place}");
        }
        assert_eq!(clean("stats_off", &[("where", "tray")]), None);
        assert_eq!(clean("stats_off", &[]), None);
    }

    #[test]
    fn telemetry_discards_extra_fields_before_queueing() {
        let props = [("op", "events_list"), ("kind", "google"), ("status", "403"), ("reason", "rateLimitExceeded"),
            ("title", "Private appointment"), ("account", "work@example.com"), ("message", "private text")];
        let allowed = clean("error", &props[..4]).unwrap();
        assert_eq!(clean("error", &props).unwrap(), allowed);
    }

    #[test]
    fn an_error_event_with_a_free_text_value_is_not_sent() {
        let props = [("op", "events_list"), ("kind", "google"), ("status", "403"), ("reason", "rateLimitExceeded")];
        assert!(clean("error", &props).is_some());
        for at in 0..4 {
            let mut broken = props;
            broken[at].1 = "me@gmail.com";
            assert_eq!(clean("error", &broken), None, "{}", broken[at].0);
        }
        assert_eq!(clean("error", &props[..3]), None);
    }

    #[test]
    fn free_form_values_pass_only_when_they_match_the_same_patterns_as_on_the_server() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!("../../../analytics/test/crash-values.json")).unwrap();
        for (prop, allowed) in [("place", &PLACE), ("frames", &FRAMES), ("count", &COUNT), ("place", &ERROR_PLACE)] {
            for value in fixture[prop]["valid"].as_array().unwrap() {
                assert!(allowed.is_match(value.as_str().unwrap()), "{prop}: {value}");
            }
            for value in fixture[prop]["invalid"].as_array().unwrap() {
                assert!(!allowed.is_match(value.as_str().unwrap()), "{prop}: {value}");
            }
        }
    }

    #[test]
    fn an_error_takes_the_places_of_a_panic_and_none() {
        assert_eq!(ERROR_PLACE.text, format!("none|{}", PLACE.text));
        assert!(ERROR_PLACE.is_match("none"));
        assert!(!PLACE.is_match("none"));
    }

    #[test]
    fn the_look_goes_only_whole_with_every_part_from_its_list() {
        let look = [("style", "calm"), ("palette", "violet"), ("theme", "dark"), ("sounds", "on"), ("widget", "compact")];
        assert_eq!(clean("look", &look).map(|props| props.len()), Some(5));
        assert!(clean("look", &[("style", "calm"), ("palette", "violet"), ("theme", "dark"), ("sounds", "on"), ("widget", "full")]).is_some());
        for (key, bad) in [("style", "neon"), ("palette", "green"), ("theme", "auto"), ("sounds", "loud"), ("widget", "tiny")] {
            let mut broken = look;
            broken.iter_mut().find(|(k, _)| *k == key).unwrap().1 = bad;
            assert_eq!(clean("look", &broken), None, "{key}");
            let missing: Vec<_> = look.into_iter().filter(|(k, _)| *k != key).collect();
            assert_eq!(clean("look", &missing), None, "without {key}");
        }
    }

    #[test]
    fn a_style_change_goes_with_or_without_where_it_went_from_and_to() {
        assert_eq!(clean("settings_changed", &[("key", "style"), ("from", "classic"), ("to", "calm")]).map(|props| props.len()), Some(3));
        assert_eq!(clean("settings_changed", &[("key", "style")]).map(|props| props.len()), Some(1));
        assert_eq!(clean("settings_changed", &[("key", "style"), ("from", "neon"), ("to", "calm")]), None);
        assert_eq!(clean("settings_changed", &[("key", "style"), ("from", "calm"), ("to", "neon")]), None);
    }

    #[test]
    fn the_card_about_calm_says_only_that_it_was_shown_and_how_it_was_answered() {
        for action in ["shown", "open", "close"] {
            assert_eq!(clean("calm_hint", &[("action", action)]).map(|props| props.len()), Some(1), "{action}");
        }
        assert_eq!(clean("calm_hint", &[("action", "later")]), None);
    }

    #[test]
    fn the_look_takes_the_styles_palettes_and_themes_of_the_interface() {
        let appearance = include_str!("../../../src/shared/lib/appearance.ts");
        let theme = include_str!("../../../src/shared/lib/theme.ts");
        assert_eq!(quoted_on(appearance, "export const STYLES = "), STYLES);
        assert_eq!(quoted_on(appearance, "export const ACCENTS = "), PALETTES);
        assert_eq!(quoted_on(theme, "export type Theme = "), THEMES);
    }

    #[test]
    fn a_pending_deletion_tells_only_how_a_changed_series_met_it() {
        for outcome in ["dropped_after_split", "dropped_series_cut", "sent_to_changed_series"] {
            assert_eq!(clean("pending_delete", &[("outcome", outcome), ("title", "Yoga")]).map(|props| props.len()), Some(1), "{outcome}");
        }
        assert_eq!(clean("pending_delete", &[("outcome", "Yoga")]), None);
        assert_eq!(clean("pending_delete", &[]), None);
    }

    #[test]
    fn task_actions_name_only_what_was_done_and_a_new_task_says_only_whether_it_is_a_subtask() {
        for kind in ["task", "subtask"] {
            assert_eq!(clean("task_created", &[("kind", kind)]).map(|props| props.len()), Some(1), "{kind}");
        }
        assert_eq!(clean("task_created", &[("kind", "Buy milk")]), None);
        assert_eq!(clean("task_created", &[]), None);
        for name in ["task_completed", "task_changed", "tasks_panel_opened"] {
            assert_eq!(clean(name, &[("title", "Buy milk")]), Some(Props::new()), "{name}");
        }
    }

    #[test]
    fn the_tasks_of_the_day_go_only_as_a_rough_number_of_open_ones_and_the_mode_of_the_panel() {
        for open in ["none", "1-9", "10+"] {
            for panel in ["tasks", "calendars"] {
                assert_eq!(clean(TASKS_STATE, &[("open", open), ("panel", panel)]).map(|props| props.len()), Some(2), "{open} {panel}");
            }
        }
        for (key, bad) in [("open", "3"), ("panel", "hidden")] {
            let mut broken = [("open", "1-9"), ("panel", "tasks")];
            broken.iter_mut().find(|(k, _)| *k == key).unwrap().1 = bad;
            assert_eq!(clean(TASKS_STATE, &broken), None, "{key}");
        }
        assert_eq!(clean(TASKS_STATE, &[("open", "none")]), None);
    }

    #[test]
    fn every_sign_in_step_is_recorded_by_its_name() {
        let steps = [
            (SignInStep::BrowserOpened, "browser_opened"),
            (SignInStep::PageReopened, "page_reopened"),
            (SignInStep::CodeReceived, "code_received"),
        ];
        for (step, name) in steps {
            assert_eq!(clean("sign_in_step", &[("step", step.code())]), Some(Props::from([("step".into(), name.into())])));
        }
        assert_eq!(clean("sign_in_step", &[("step", "me@gmail.com")]), None);
    }
}
