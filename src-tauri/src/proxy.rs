//! The proxy set by hand in Windows settings, read as Windows writes it. reqwest would take a proxy set per protocol for
//! the address of one proxy, and would send a server on this computer through the proxy.

use std::collections::BTreeSet;
use std::sync::Mutex;

use hyper_util::client::proxy::matcher::Matcher;
use reqwest::{ClientBuilder, Proxy, Url};

/// A server on this computer is reached direct: the names WinINet skips the proxy for by default, unless the list has
/// `<-loopback>`
const LOCAL: &str = "localhost,loopback,127.0.0.1,::1";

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

fn listed(url: &Url, direct: &str) -> bool {
    direct.split(',').map(str::trim).filter(|entry| !entry.is_empty()).any(|entry| skips(url, entry))
}

/// An entry as Windows writes it: `http://` and `:8080` narrow it to the requests of that protocol and port, and `*`
/// stands for any characters. A host without `*` is read by reqwest's own rules: a domain with its subdomains, an
/// address or a range
fn skips(url: &Url, entry: &str) -> bool {
    let (scheme, rest) = entry.split_once("://").map_or((None, entry), |(scheme, rest)| (Some(scheme), rest));
    let (host, port) = host_and_port(rest);
    let other_scheme = scheme.is_some_and(|scheme| !scheme.eq_ignore_ascii_case(url.scheme()));
    if other_scheme || port.is_some_and(|port| Some(port) != url.port_or_known_default()) {
        return false;
    }
    if host.contains('*') {
        return fits(host, url.host_str().unwrap_or_default());
    }
    let Ok(uri) = url.as_str().parse::<http::Uri>() else { return false };
    Matcher::builder().all("http://proxy.invalid").no(host).build().intercept(&uri).is_none()
}

/// `intra.corp:8080` and `[fd00::1]:8080`; `::1` and `fd00::/8` have no port
fn host_and_port(entry: &str) -> (&str, Option<u16>) {
    let split = match entry.strip_prefix('[') {
        Some(ipv6) => Some(ipv6.split_once("]:").unwrap_or((ipv6.trim_end_matches(']'), ""))),
        None => entry.split_once(':').filter(|(_, port)| !port.contains(':')),
    };
    match split {
        Some((host, "")) => (host, None),
        Some((host, port)) => port.parse().map_or((entry, None), |port| (host, Some(port))),
        None => (entry, None),
    }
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
    let local = !bypass.as_deref().is_some_and(|list| list.split(',').any(|entry| entry.eq_ignore_ascii_case("<-loopback>")));
    Chosen {
        http: variable("HTTP_PROXY").or(from_windows(http)).or_else(|| variable("ALL_PROXY")).and_then(understood),
        https: variable("HTTPS_PROXY").or(from_windows(https)).or_else(|| variable("ALL_PROXY")).and_then(understood),
        direct: bypass.into_iter().chain(local.then(|| LOCAL.to_owned())).filter(|list| !list.is_empty()).collect::<Vec<_>>().join(","),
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

/// One proxy for every protocol, `host:port`, or one for each, `http=host:port;https=host:port;socks=host:port`, the
/// entries apart by `;` or spaces. An entry without a protocol serves the protocols without one of their own; with none,
/// such a protocol goes direct, SOCKS too: reqwest is built without it. Microsoft's documentation does not say in which
/// case the names are written, so any case is read
fn per_protocol(server: &str) -> (Option<String>, Option<String>) {
    let entries: Vec<&str> =
        server.split(|separator: char| separator == ';' || separator.is_whitespace()).filter(|entry| !entry.is_empty()).collect();
    let rest = entries.iter().find(|entry| !entry.contains('=')).copied();
    let of = |protocol: &str| {
        entries
            .iter()
            .filter_map(|entry| entry.split_once('='))
            .find_map(|(name, proxy)| name.eq_ignore_ascii_case(protocol).then_some(proxy))
            .or(rest)
            .filter(|proxy| !proxy.is_empty())
            .map(str::to_owned)
    };
    (of("http"), of("https"))
}

/// Windows separates the entries by `;` or spaces; `<local>` is not understood
fn bypass_list(windows: &str) -> String {
    windows
        .split(|separator: char| separator == ';' || separator.is_whitespace())
        .filter(|entry| !entry.is_empty())
        .collect::<Vec<_>>()
        .join(",")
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
        assert_eq!(proxies("ftp=files.corp:21; https=secure.corp:443 "), (None, Some("secure.corp:443".into())));
        assert_eq!(proxies("HTTP=web.corp:80;Https=secure.corp:443"), (Some("web.corp:80".into()), Some("secure.corp:443".into())));
    }

    #[test]
    fn entries_apart_by_spaces_and_one_without_a_protocol_for_the_rest() {
        assert_eq!(proxies("ftp=ftp://ftp-gw HTTP=web.corp:99 proxy.corp:8080"), (Some("web.corp:99".into()), Some("proxy.corp:8080".into())));
        assert_eq!(proxies("https=secure.corp:443;proxy.corp:8080"), (Some("proxy.corp:8080".into()), Some("secure.corp:443".into())));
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
    fn a_server_on_this_computer_goes_direct_unless_windows_lists_minus_loopback() {
        let local = ["http://loopback:5000/", "https://loopback/", "http://localhost/", "http://127.0.0.1/", "http://[::1]/"];
        assert_ways("", &local, &["https://example.com/", "http://127.0.0.2/"]);
        assert_ways("<-Loopback>;files.corp", &["https://files.corp/"], &local);
        assert_eq!(from_windows("proxy.corp:8080", "").direct, LOCAL);
        let only_local = chosen(|name| (name == "NO_PROXY").then(String::new), None);
        assert_eq!(only_local.direct, LOCAL);
    }

    /// With `bypass` as the Windows list, the requests of `direct` skip the proxy and those of `proxied` take it
    fn assert_ways(bypass: &str, direct: &[&str], proxied: &[&str]) {
        let chosen = from_windows("proxy.corp:8080", bypass);
        let through = |url: &str| through(&url.parse().unwrap(), &chosen);
        for url in direct {
            assert_eq!(through(url), None, "{bypass}: {url}");
        }
        for url in proxied {
            assert_eq!(through(url), Some("proxy.corp:8080".into()), "{bypass}: {url}");
        }
    }

    #[test]
    fn the_windows_list_is_read_as_windows_writes_it() {
        assert_ways(
            "*.intra.corp; 10.*;192.168.*.*;172.16.5.*;files.corp",
            &["https://a.intra.corp/", "http://10.1.2.3/", "https://192.168.4.5/", "http://172.16.5.9/", "https://files.corp/"],
            &["https://intra.corp/", "https://intra.corp.example/", "http://172.16.6.1/", "http://11.0.0.1/"],
        );
        assert_ways("a.corp b.corp\t*int*", &["https://a.corp/", "https://b.corp/", "https://x-int-y.org/"], &["https://c.corp/"]);
    }

    #[test]
    fn a_wildcard_anywhere_in_the_windows_list_stands_for_any_characters() {
        assert_ways(
            "*intranet*;MS*;www.*.com;10.1*.5.*",
            &["https://my-intranet.corp/", "http://intranet/", "https://msn.org/", "https://www.example.com/", "http://10.12.5.7/", "http://10.1.5.7/"],
            &["https://example.com/", "https://www.example.org/", "https://amsn.org/", "http://10.2.5.7/", "http://10.12.6.7/"],
        );
        assert_ways("*.intra.*", &["https://a.intra.com/", "https://cal.intra.example/"], &["https://intra.com/"]);
        assert_ways("*.*.corp", &["https://a.b.corp/"], &["https://x.corp/"]);
    }

    #[test]
    fn a_protocol_or_a_port_in_the_windows_list_narrows_the_entry_to_its_requests() {
        assert_ways(
            "http://plain.corp;HTTPS://secure.corp;ports.corp:8080;10.0.0.5:8443;[fd00::1]:8080;http://*.web.corp:8080",
            &[
                "http://plain.corp/",
                "https://secure.corp/",
                "http://ports.corp:8080/",
                "https://ports.corp:8080/",
                "https://10.0.0.5:8443/",
                "http://[fd00::1]:8080/",
                "http://a.web.corp:8080/",
            ],
            &[
                "https://plain.corp/",
                "http://secure.corp/",
                "http://ports.corp/",
                "https://ports.corp:8443/",
                "https://10.0.0.5/",
                "http://[fd00::1]/",
                "http://a.web.corp/",
                "https://a.web.corp:8080/",
            ],
        );
        assert_ways("http://*", &["http://any.corp/"], &["https://any.corp/"]);
        assert_ways("[fd00::2];odd.corp:x", &["http://[fd00::2]/", "http://[::1]:5000/"], &["https://odd.corp/", "http://[fd00::3]/"]);
    }

    #[test]
    fn each_part_of_a_pattern_takes_characters_of_its_own() {
        assert!(fits("*in*in", "xinyin"));
        assert!(!fits("*in*in", "xin"));
        assert!(!fits("in*in", "in"));
        assert!(fits("*", "any.host"));
    }
}
