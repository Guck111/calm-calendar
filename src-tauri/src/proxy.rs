//! The proxy set by hand in Windows settings, read as Windows writes it. reqwest would take a proxy set per protocol for
//! the address of one proxy, and would send a server on this computer through the proxy.

use std::collections::BTreeSet;
use std::sync::Mutex;

use hyper_util::client::proxy::matcher::Matcher;
use reqwest::{ClientBuilder, Proxy, Url};

/// A server on this computer is reached direct
const LOCAL: &str = "localhost,127.0.0.1,::1";

const WINDOWS: &str = "Windows settings";

/// Windows' setting while its proxy is on
struct Windows {
    server: String,
    bypass: String,
}

#[derive(Debug, PartialEq)]
struct Chosen {
    http: Option<String>,
    https: Option<String>,
    direct: String,
}

/// Every client of the app is built through here. The setting is read again for each new connection: the app runs for days,
/// and the person turns the proxy on at the office and off at home
pub(crate) fn system(client: ClientBuilder) -> ClientBuilder {
    client.no_proxy().proxy(Proxy::custom(|url| through(url, &current())))
}

fn current() -> Chosen {
    #[cfg(windows)]
    let windows = windows();
    #[cfg(not(windows))]
    let windows = None;
    chosen(|name| std::env::var(name).ok(), windows)
}

/// The proxy of the request, `None` to go direct
fn through(url: &Url, chosen: &Chosen) -> Option<String> {
    let proxy = match url.scheme() {
        "http" => chosen.http.as_ref(),
        "https" => chosen.https.as_ref(),
        _ => None,
    };
    proxy.filter(|_| !listed(url, &chosen.direct)).cloned()
}

/// An entry with `*` is read as Windows reads it, the rest by reqwest's own rules: domains with their subdomains,
/// addresses and ranges
fn listed(url: &Url, direct: &str) -> bool {
    let (patterns, rest): (Vec<&str>, Vec<&str>) = direct.split(',').map(str::trim).partition(|entry| entry.contains('*'));
    let host = url.host_str().unwrap_or_default();
    if patterns.iter().any(|pattern| fits(pattern, host)) {
        return true;
    }
    let Ok(uri) = url.as_str().parse::<http::Uri>() else { return false };
    Matcher::builder().all("http://proxy.invalid").no(rest.join(",")).build().intercept(&uri).is_none()
}

/// `*` stands for any characters, none too, the case aside: the host of a URL is in lower case
fn fits(pattern: &str, host: &str) -> bool {
    let pattern = pattern.to_ascii_lowercase();
    let mut parts: Vec<&str> = pattern.split('*').collect();
    let last = parts.pop().unwrap_or_default();
    let Some(mut rest) = host.strip_prefix(parts.remove(0)) else { return false };
    for part in parts {
        let Some(at) = rest.find(part) else { return false };
        rest = &rest[at + part.len()..];
    }
    rest.ends_with(last)
}

#[cfg(windows)]
fn windows() -> Option<Windows> {
    let settings =
        windows_registry::CURRENT_USER.open(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings").ok()?;
    (settings.get_u32("ProxyEnable").ok()? != 0).then(|| Windows {
        server: settings.get_string("ProxyServer").unwrap_or_default(),
        bypass: settings.get_string("ProxyOverride").unwrap_or_default(),
    })
}

/// The variable of a protocol comes first, then Windows, then `ALL_PROXY`, as reqwest read them
fn chosen(variable: impl Fn(&str) -> Option<String>, windows: Option<Windows>) -> Chosen {
    let variable = |name| variable(name).filter(|value| !value.is_empty()).map(|value| (name, value));
    let (http, https) = windows.as_ref().map_or((None, None), |windows| per_protocol(&windows.server));
    let from_windows = |proxy: Option<String>| proxy.map(|proxy| (WINDOWS, proxy));
    let bypass = variable("NO_PROXY").map(|(_, list)| list).or_else(|| windows.map(|windows| bypass_list(&windows.bypass)));
    Chosen {
        http: variable("HTTP_PROXY").or(from_windows(http)).or_else(|| variable("ALL_PROXY")).and_then(understood),
        https: variable("HTTPS_PROXY").or(from_windows(https)).or_else(|| variable("ALL_PROXY")).and_then(understood),
        direct: bypass.into_iter().chain([LOCAL.to_owned()]).filter(|list| !list.is_empty()).collect::<Vec<_>>().join(","),
    }
}

/// An address reqwest cannot read goes direct, as before: the log tells where it was set, once, without the address
fn understood((from, proxy): (&'static str, String)) -> Option<String> {
    static TOLD: Mutex<BTreeSet<(&str, String)>> = Mutex::new(BTreeSet::new());
    if Proxy::all(proxy.as_str()).is_ok() {
        return Some(proxy);
    }
    if TOLD.lock().is_ok_and(|mut told| told.insert((from, proxy))) {
        log::warn!("The proxy address in {from} is not understood: requests go direct");
    }
    None
}

/// One proxy for every protocol, `host:port`, or one for each, `http=host:port;https=host:port;socks=host:port`. A
/// protocol without one of its own goes direct, SOCKS too: reqwest is built without it. The name of a protocol is read in
/// any case, as Microsoft's own example writes `HTTP=`
fn per_protocol(server: &str) -> (Option<String>, Option<String>) {
    let server = server.trim();
    if !server.contains('=') {
        let all = Some(server.to_owned()).filter(|all| !all.is_empty());
        return (all.clone(), all);
    }
    let of = |protocol: &str| {
        server
            .split(';')
            .filter_map(|entry| entry.split_once('='))
            .find_map(|(name, proxy)| name.trim().eq_ignore_ascii_case(protocol).then_some(proxy))
            .map(str::trim)
            .filter(|proxy| !proxy.is_empty())
            .map(str::to_owned)
    };
    (of("http"), of("https"))
}

/// Windows separates the addresses by `;` or spaces and writes `*.example.com`, `192.168.*` and `*intranet*`; `<local>`
/// is not understood
fn bypass_list(windows: &str) -> String {
    windows
        .split(|separator: char| separator == ';' || separator.is_whitespace())
        .filter(|entry| !entry.is_empty())
        .map(|entry| ipv4_wildcard(entry).unwrap_or_else(|| entry.trim_start_matches("*.").to_owned()))
        .collect::<Vec<_>>()
        .join(",")
}

/// `192.168.*` as `192.168.0.0/16`
fn ipv4_wildcard(entry: &str) -> Option<String> {
    let parts: Vec<&str> = entry.split('.').collect();
    let known = parts.iter().position(|part| *part == "*")?;
    let octets = parts[..known].iter().map(|part| part.parse::<u8>()).collect::<Result<Vec<_>, _>>().ok()?;
    if !(1..=3).contains(&known) || parts[known..].iter().any(|part| *part != "*") {
        return None;
    }
    let address: Vec<String> = (0..4).map(|at| octets.get(at).copied().unwrap_or(0).to_string()).collect();
    Some(format!("{}/{}", address.join("."), known * 8))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn from_windows(server: &str, bypass: &str) -> Chosen {
        chosen(|_| None, Some(Windows { server: server.into(), bypass: bypass.into() }))
    }

    fn proxies(server: &str) -> (Option<String>, Option<String>) {
        let chosen = from_windows(server, "");
        (chosen.http, chosen.https)
    }

    fn both(proxy: &str) -> (Option<String>, Option<String>) {
        (Some(proxy.into()), Some(proxy.into()))
    }

    #[test]
    fn one_proxy_for_every_protocol_takes_both() {
        assert_eq!(proxies("proxy.corp:8080"), both("proxy.corp:8080"));
        assert_eq!(proxies(" http://proxy.corp:8080 "), both("http://proxy.corp:8080"));
    }

    #[test]
    fn a_proxy_set_for_each_protocol_takes_only_its_own() {
        assert_eq!(proxies("http=web.corp:80;https=secure.corp:443"), (Some("web.corp:80".into()), Some("secure.corp:443".into())));
        assert_eq!(proxies("https=secure.corp:443"), (None, Some("secure.corp:443".into())));
        assert_eq!(proxies("http=web.corp:80"), (Some("web.corp:80".into()), None));
        assert_eq!(proxies("ftp=files.corp:21;https= secure.corp:443"), (None, Some("secure.corp:443".into())));
        assert_eq!(proxies("HTTP=web.corp:80;Https=secure.corp:443"), (Some("web.corp:80".into()), Some("secure.corp:443".into())));
    }

    #[test]
    fn socks_and_an_empty_setting_go_direct() {
        assert_eq!(proxies("socks=127.0.0.1:1080"), (None, None));
        assert_eq!(proxies("https=;socks=127.0.0.1:1080"), (None, None));
        assert_eq!(proxies(""), (None, None));
        assert_eq!(proxies("  "), (None, None));
    }

    #[test]
    fn an_address_not_understood_is_no_proxy() {
        assert_eq!(proxies("proxy.corp:808O"), (None, None));
        assert_eq!(proxies("http=web.corp:8O;https=secure.corp:443"), (None, Some("secure.corp:443".into())));
    }

    #[test]
    fn without_the_proxy_on_in_windows_nothing_is_proxied() {
        assert_eq!(chosen(|_| None, None), Chosen { http: None, https: None, direct: LOCAL.into() });
    }

    #[test]
    fn the_variables_come_first_each_on_its_own() {
        let variables = |name: &str| (name == "HTTPS_PROXY").then(|| "env.corp:3128".to_owned());
        let chosen = chosen(variables, Some(Windows { server: "proxy.corp:8080".into(), bypass: "intra.corp".into() }));
        assert_eq!(chosen, Chosen { http: Some("proxy.corp:8080".into()), https: Some("env.corp:3128".into()), direct: format!("intra.corp,{LOCAL}") });
    }

    #[test]
    fn the_list_of_the_variable_comes_first_and_an_empty_variable_is_unset() {
        let variables = |name: &str| match name {
            "NO_PROXY" => Some("env.corp".to_owned()),
            _ => Some(String::new()),
        };
        let chosen = chosen(variables, Some(Windows { server: "proxy.corp:8080".into(), bypass: "intra.corp".into() }));
        assert_eq!(chosen, Chosen { http: Some("proxy.corp:8080".into()), https: Some("proxy.corp:8080".into()), direct: format!("env.corp,{LOCAL}") });
    }

    #[test]
    fn all_proxy_takes_what_neither_its_variable_nor_windows_set() {
        let variables = |name: &str| match name {
            "ALL_PROXY" => Some("all.corp:3128".to_owned()),
            "HTTP_PROXY" => Some("web.corp:80".to_owned()),
            _ => None,
        };
        let alone = chosen(|name| (name == "ALL_PROXY").then(|| "all.corp:3128".to_owned()), None);
        assert_eq!((alone.http, alone.https), both("all.corp:3128"));
        let with_http = chosen(variables, None);
        assert_eq!((with_http.http, with_http.https), (Some("web.corp:80".into()), Some("all.corp:3128".into())));
        let with_windows = chosen(variables, Some(Windows { server: "https=secure.corp:443".into(), bypass: String::new() }));
        assert_eq!((with_windows.http, with_windows.https), (Some("web.corp:80".into()), Some("secure.corp:443".into())));
    }

    #[test]
    fn a_server_on_this_computer_always_goes_direct() {
        assert_eq!(LOCAL, "localhost,127.0.0.1,::1");
        assert_eq!(from_windows("proxy.corp:8080", "").direct, LOCAL);
        let only_local = chosen(|name| (name == "NO_PROXY").then(String::new), None);
        assert_eq!(only_local.direct, LOCAL);
    }

    #[test]
    fn the_windows_list_is_read_as_windows_writes_it() {
        let read = from_windows("proxy.corp:8080", "*.intra.corp; 10.*;192.168.*.*;172.16.5.*;files.corp;<local>").direct;
        assert_eq!(read, format!("intra.corp,10.0.0.0/8,192.168.0.0/16,172.16.5.0/24,files.corp,<local>,{LOCAL}"));
        assert_eq!(from_windows("proxy.corp:8080", "a.corp b.corp\t*int*").direct, format!("a.corp,b.corp,*int*,{LOCAL}"));
    }

    #[test]
    fn a_wildcard_anywhere_in_the_windows_list_stands_for_any_characters() {
        let chosen = from_windows("proxy.corp:8080", "*intranet*;MS*;www.*.com;10.1*.5.*");
        let through = |url: &str| through(&url.parse().unwrap(), &chosen);
        for direct in ["https://my-intranet.corp/", "http://intranet/", "https://msn.org/", "https://www.example.com/", "http://10.12.5.7/", "http://10.1.5.7/"] {
            assert_eq!(through(direct), None, "{direct}");
        }
        for proxied in ["https://example.com/", "https://www.example.org/", "https://amsn.org/", "http://10.2.5.7/", "http://10.12.6.7/"] {
            assert_eq!(through(proxied), Some("proxy.corp:8080".into()), "{proxied}");
        }
    }

    #[test]
    fn each_part_of_a_pattern_takes_characters_of_its_own() {
        assert!(fits("*in*in", "xinyin"));
        assert!(!fits("*in*in", "xin"));
        assert!(!fits("in*in", "in"));
        assert!(fits("*", "any.host"));
    }

    #[test]
    fn only_a_wildcard_at_the_end_of_an_ipv4_address_is_a_range() {
        assert_eq!(ipv4_wildcard("10.1.2.3"), None);
        assert_eq!(ipv4_wildcard("*"), None);
        assert_eq!(ipv4_wildcard("10.*.3.*"), None);
        assert_eq!(ipv4_wildcard("10.1.2.3.*"), None);
        assert_eq!(ipv4_wildcard("intra.*"), None);
        assert_eq!(ipv4_wildcard("300.*"), None);
        assert_eq!(ipv4_wildcard("10.1.2.*"), Some("10.1.2.0/24".into()));
    }
}
