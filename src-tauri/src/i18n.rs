//! Strings shown by the Rust side: tray menu and the browser page after sign-in.
//! The UI picks the language (set_language command); before the first choice — the Windows language.
//! New language: a variant in Lang, a line in ALL and its texts in texts().

use crate::config;
use tauri::AppHandle;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Lang {
    En,
    Ru,
    Uk,
    Be,
    Es,
    Fr,
    Pt,
    De,
    Ja,
    Ko,
    Zh,
    Hi,
    Ar,
    Bn,
}

/// Order doesn't matter: it's only used to look up the code and the Windows language
const ALL: &[Lang] = &[Lang::En, Lang::Ru, Lang::Uk, Lang::Be, Lang::Es, Lang::Fr, Lang::Pt, Lang::De, Lang::Ja, Lang::Ko, Lang::Zh, Lang::Hi, Lang::Ar, Lang::Bn];

pub struct TrayText {
    pub open: &'static str,
    pub widget: &'static str,
    pub on_top: &'static str,
    pub autostart: &'static str,
    pub quit: &'static str,
}

pub struct Texts {
    /// code in the UI and in settings
    code: &'static str,
    /// Google consent screen language (hl parameter)
    hl: &'static str,
    /// primary language in the Windows LANGID (low 10 bits)
    langid: u16,
    rtl: bool,
    tray: TrayText,
    signed_in: &'static str,
    sign_in_failed: &'static str,
    webview2_failed: &'static str,
    window_given_up: &'static str,
    calendar_given_up: &'static str,
}

impl Lang {
    fn texts(self) -> Texts {
        match self {
            Lang::En => Texts {
                code: "en",
                hl: "en",
                langid: 0x09,
                rtl: false,
                tray: TrayText {
                    open: "Open calendar",
                    widget: "Desktop widget",
                    on_top: "Widget always on top",
                    autostart: "Launch at Windows sign-in",
                    quit: "Quit",
                },
                signed_in: "Done. You can close this tab and go back to the app.",
                sign_in_failed: "Sign-in failed. Go back to the app and try again.",
                webview2_failed: "Calm Calendar couldn’t install Microsoft Edge WebView2 Runtime. Check your internet connection and try again.",
                window_given_up: "The Calm Calendar window has stopped working several times in a row.",
                calendar_given_up: "The Calm Calendar window has stopped working several times in a row. The calendar is not updated until it opens again.",
            },
            Lang::Ru => Texts {
                code: "ru",
                hl: "ru",
                langid: 0x19,
                rtl: false,
                tray: TrayText {
                    open: "Открыть календарь",
                    widget: "Виджет на рабочем столе",
                    on_top: "Виджет поверх окон",
                    autostart: "Запускать при входе в Windows",
                    quit: "Выход",
                },
                signed_in: "Готово. Эту вкладку можно закрыть и вернуться в приложение.",
                sign_in_failed: "Вход не выполнен. Вернитесь в приложение и попробуйте ещё раз.",
                webview2_failed: "Не удалось установить Microsoft Edge WebView2 Runtime. Проверьте подключение к интернету и попробуйте ещё раз.",
                window_given_up: "Окно Calm Calendar несколько раз подряд перестало работать.",
                calendar_given_up: "Окно Calm Calendar несколько раз подряд перестало работать. Пока оно не откроется снова, календарь не обновляется.",
            },
            Lang::Uk => Texts {
                code: "uk",
                hl: "uk",
                langid: 0x22,
                rtl: false,
                tray: TrayText {
                    open: "Відкрити календар",
                    widget: "Віджет на робочому столі",
                    on_top: "Віджет поверх вікон",
                    autostart: "Запускати під час входу у Windows",
                    quit: "Вихід",
                },
                signed_in: "Готово. Цю вкладку можна закрити й повернутися до застосунку.",
                sign_in_failed: "Не вдалося увійти. Поверніться до застосунку й спробуйте ще раз.",
                webview2_failed: "Не вдалося встановити Microsoft Edge WebView2 Runtime. Перевірте підключення до інтернету й спробуйте ще раз.",
                window_given_up: "Вікно Calm Calendar кілька разів поспіль перестало працювати.",
                calendar_given_up: "Вікно Calm Calendar кілька разів поспіль перестало працювати. Доки воно не відкриється знову, календар не оновлюється.",
            },
            Lang::Be => Texts {
                code: "be",
                hl: "be",
                langid: 0x23,
                rtl: false,
                tray: TrayText {
                    open: "Адкрыць каляндар",
                    widget: "Віджэт на працоўным стале",
                    on_top: "Віджэт паверх вокнаў",
                    autostart: "Запускаць пры ўваходзе ў Windows",
                    quit: "Выхад",
                },
                signed_in: "Гатова. Гэтую ўкладку можна закрыць і вярнуцца ў праграму.",
                sign_in_failed: "Не ўдалося ўвайсці. Вярніцеся ў праграму і паспрабуйце яшчэ раз.",
                webview2_failed: "Не ўдалося ўсталяваць Microsoft Edge WebView2 Runtime. Праверце злучэнне з інтэрнэтам і паспрабуйце яшчэ раз.",
                window_given_up: "Акно Calm Calendar некалькі разоў запар перастала працаваць.",
                calendar_given_up: "Акно Calm Calendar некалькі разоў запар перастала працаваць. Пакуль яно не адкрыецца зноў, каляндар не абнаўляецца.",
            },
            Lang::Es => Texts {
                code: "es",
                hl: "es",
                langid: 0x0a,
                rtl: false,
                tray: TrayText {
                    open: "Abrir calendario",
                    widget: "Widget de escritorio",
                    on_top: "Widget siempre visible",
                    autostart: "Iniciar con Windows",
                    quit: "Salir",
                },
                signed_in: "Listo. Puedes cerrar esta pestaña y volver a la aplicación.",
                sign_in_failed: "No se pudo iniciar sesión. Vuelve a la aplicación e inténtalo de nuevo.",
                webview2_failed: "No se pudo instalar Microsoft Edge WebView2 Runtime. Comprueba tu conexión a Internet e inténtalo de nuevo.",
                window_given_up: "La ventana de Calm Calendar ha dejado de funcionar varias veces seguidas.",
                calendar_given_up: "La ventana de Calm Calendar ha dejado de funcionar varias veces seguidas. El calendario no se actualiza hasta que vuelva a abrirse.",
            },
            Lang::Fr => Texts {
                code: "fr",
                hl: "fr",
                langid: 0x0c,
                rtl: false,
                tray: TrayText {
                    open: "Ouvrir l’agenda",
                    widget: "Widget de bureau",
                    on_top: "Widget toujours au premier plan",
                    autostart: "Lancer au démarrage de Windows",
                    quit: "Quitter",
                },
                signed_in: "C’est fait. Vous pouvez fermer cet onglet et revenir à l’application.",
                sign_in_failed: "La connexion a échoué. Revenez à l’application et réessayez.",
                webview2_failed: "Impossible d’installer Microsoft Edge WebView2 Runtime. Vérifiez votre connexion Internet et réessayez.",
                window_given_up: "La fenêtre de Calm Calendar a cessé de fonctionner plusieurs fois de suite.",
                calendar_given_up: "La fenêtre de Calm Calendar a cessé de fonctionner plusieurs fois de suite. Le calendrier ne se met pas à jour tant qu’elle n’est pas rouverte.",
            },
            Lang::Pt => Texts {
                code: "pt",
                hl: "pt-BR",
                langid: 0x16,
                rtl: false,
                tray: TrayText {
                    open: "Abrir agenda",
                    widget: "Widget na área de trabalho",
                    on_top: "Widget sempre visível",
                    autostart: "Iniciar com o Windows",
                    quit: "Sair",
                },
                signed_in: "Pronto. Você pode fechar esta aba e voltar ao aplicativo.",
                sign_in_failed: "Não foi possível fazer login. Volte ao aplicativo e tente de novo.",
                webview2_failed: "Não foi possível instalar o Microsoft Edge WebView2 Runtime. Verifique sua conexão com a internet e tente novamente.",
                window_given_up: "A janela do Calm Calendar parou de funcionar várias vezes seguidas.",
                calendar_given_up: "A janela do Calm Calendar parou de funcionar várias vezes seguidas. O calendário não é atualizado até que ela abra novamente.",
            },
            Lang::De => Texts {
                code: "de",
                hl: "de",
                langid: 0x07,
                rtl: false,
                tray: TrayText {
                    open: "Kalender öffnen",
                    widget: "Desktop-Widget",
                    on_top: "Widget immer im Vordergrund",
                    autostart: "Mit Windows starten",
                    quit: "Beenden",
                },
                signed_in: "Fertig. Du kannst diesen Tab schließen und zur App zurückkehren.",
                sign_in_failed: "Anmeldung fehlgeschlagen. Kehre zur App zurück und versuche es erneut.",
                webview2_failed: "Microsoft Edge WebView2 Runtime konnte nicht installiert werden. Prüfe deine Internetverbindung und versuche es erneut.",
                window_given_up: "Das Fenster von Calm Calendar hat mehrmals hintereinander nicht mehr funktioniert.",
                calendar_given_up: "Das Fenster von Calm Calendar hat mehrmals hintereinander nicht mehr funktioniert. Der Kalender wird erst wieder aktualisiert, wenn es sich öffnet.",
            },
            Lang::Ja => Texts {
                code: "ja",
                hl: "ja",
                langid: 0x11,
                rtl: false,
                tray: TrayText {
                    open: "カレンダーを開く",
                    widget: "デスクトップ ウィジェット",
                    on_top: "ウィジェットを常に手前に表示",
                    autostart: "Windows のサインイン時に起動",
                    quit: "終了",
                },
                signed_in: "完了しました。このタブを閉じてアプリに戻ってください。",
                sign_in_failed: "ログインできませんでした。アプリに戻ってもう一度お試しください。",
                webview2_failed: "Microsoft Edge WebView2 Runtime をインストールできませんでした。インターネット接続を確認して、もう一度お試しください。",
                window_given_up: "Calm Calendar のウィンドウが続けて何度も停止しました。",
                calendar_given_up: "Calm Calendar のウィンドウが続けて何度も停止しました。もう一度開くまで、カレンダーは更新されません。",
            },
            Lang::Ko => Texts {
                code: "ko",
                hl: "ko",
                langid: 0x12,
                rtl: false,
                tray: TrayText {
                    open: "캘린더 열기",
                    widget: "바탕 화면 위젯",
                    on_top: "위젯을 항상 위에 표시",
                    autostart: "Windows 로그인 시 실행",
                    quit: "종료",
                },
                signed_in: "완료되었습니다. 이 탭을 닫고 앱으로 돌아가세요.",
                sign_in_failed: "로그인하지 못했습니다. 앱으로 돌아가 다시 시도하세요.",
                webview2_failed: "Microsoft Edge WebView2 Runtime을 설치하지 못했습니다. 인터넷 연결을 확인하고 다시 시도하세요.",
                window_given_up: "Calm Calendar 창이 연달아 여러 번 작동을 멈췄습니다.",
                calendar_given_up: "Calm Calendar 창이 연달아 여러 번 작동을 멈췄습니다. 창이 다시 열릴 때까지 캘린더가 업데이트되지 않습니다.",
            },
            Lang::Zh => Texts {
                code: "zh",
                hl: "zh-CN",
                langid: 0x04,
                rtl: false,
                tray: TrayText {
                    open: "打开日历",
                    widget: "桌面小组件",
                    on_top: "小组件始终置顶",
                    autostart: "登录 Windows 时启动",
                    quit: "退出",
                },
                signed_in: "完成。你可以关闭此标签页并返回应用。",
                sign_in_failed: "登录失败。请返回应用后重试。",
                webview2_failed: "无法安装 Microsoft Edge WebView2 Runtime。请检查网络连接，然后重试。",
                window_given_up: "Calm Calendar 窗口已连续多次停止工作。",
                calendar_given_up: "Calm Calendar 窗口已连续多次停止工作。在窗口重新打开之前，日历不会更新。",
            },
            Lang::Hi => Texts {
                code: "hi",
                hl: "hi",
                langid: 0x39,
                rtl: false,
                tray: TrayText {
                    open: "कैलेंडर खोलें",
                    widget: "डेस्कटॉप विजेट",
                    on_top: "विजेट हमेशा ऊपर",
                    autostart: "Windows में साइन इन होने पर शुरू करें",
                    quit: "बाहर निकलें",
                },
                signed_in: "हो गया। यह टैब बंद करके ऐप पर लौटें।",
                sign_in_failed: "साइन इन नहीं हो सका। ऐप पर लौटकर फिर से कोशिश करें।",
                webview2_failed: "Microsoft Edge WebView2 Runtime इंस्टॉल नहीं हो सका। इंटरनेट कनेक्शन जाँचें और फिर से कोशिश करें।",
                window_given_up: "Calm Calendar की विंडो लगातार कई बार बंद हो गई।",
                calendar_given_up: "Calm Calendar की विंडो लगातार कई बार बंद हो गई। जब तक यह फिर से नहीं खुलती, कैलेंडर अपडेट नहीं होगा।",
            },
            Lang::Ar => Texts {
                code: "ar",
                hl: "ar",
                langid: 0x01,
                rtl: true,
                tray: TrayText {
                    open: "فتح التقويم",
                    widget: "أداة سطح المكتب",
                    on_top: "الأداة دائمًا في المقدمة",
                    autostart: "التشغيل عند تسجيل الدخول إلى Windows",
                    quit: "خروج",
                },
                signed_in: "تم. يمكنك إغلاق علامة التبويب هذه والعودة إلى التطبيق.",
                sign_in_failed: "تعذّر تسجيل الدخول. ارجع إلى التطبيق وحاول مرة أخرى.",
                webview2_failed: "تعذّر تثبيت Microsoft Edge WebView2 Runtime. تحقّق من اتصالك بالإنترنت وحاول مرة أخرى.",
                window_given_up: "توقفت نافذة Calm Calendar عن العمل عدة مرات متتالية.",
                calendar_given_up: "توقفت نافذة Calm Calendar عن العمل عدة مرات متتالية. لن يتم تحديث التقويم حتى تُفتح من جديد.",
            },
            Lang::Bn => Texts {
                code: "bn",
                hl: "bn",
                langid: 0x45,
                rtl: false,
                tray: TrayText {
                    open: "ক্যালেন্ডার খুলুন",
                    widget: "ডেস্কটপ উইজেট",
                    on_top: "উইজেট সবসময় উপরে",
                    autostart: "Windows-এ সাইন ইন করলে চালু করুন",
                    quit: "প্রস্থান",
                },
                signed_in: "হয়ে গেছে। এই ট্যাবটি বন্ধ করে অ্যাপে ফিরে যান।",
                sign_in_failed: "সাইন ইন হয়নি। অ্যাপে ফিরে আবার চেষ্টা করুন।",
                webview2_failed: "Microsoft Edge WebView2 Runtime ইনস্টল করা যায়নি। ইন্টারনেট সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।",
                window_given_up: "Calm Calendar-এর উইন্ডো পরপর কয়েকবার কাজ করা বন্ধ করেছে।",
                calendar_given_up: "Calm Calendar-এর উইন্ডো পরপর কয়েকবার কাজ করা বন্ধ করেছে। এটি আবার না খোলা পর্যন্ত ক্যালেন্ডার আপডেট হবে না।",
            },
        }
    }

    pub fn parse(code: &str) -> Option<Self> {
        ALL.iter().copied().find(|l| l.code() == code)
    }

    pub fn code(self) -> &'static str {
        self.texts().code
    }

    /// Google sign-in screen language
    pub fn hl(self) -> &'static str {
        self.texts().hl
    }

    /// Text direction for the browser page
    pub fn dir(self) -> &'static str {
        if self.texts().rtl { "rtl" } else { "ltr" }
    }

    fn from_langid(id: u16) -> Option<Self> {
        ALL.iter().copied().find(|l| l.texts().langid == id & 0x3ff)
    }
}

/// Windows UI language if there is a translation for it, otherwise English
#[cfg(windows)]
pub fn system_lang() -> Lang {
    let id = unsafe { windows_sys::Win32::Globalization::GetUserDefaultUILanguage() };
    Lang::from_langid(id).unwrap_or(Lang::En)
}

/// Every language of Windows, the preferred one first, as tags ("ko-KR"); the language of its interface is one of them
pub fn windows_languages() -> crate::error::Result<Vec<String>> {
    #[cfg(windows)]
    return windows::System::UserProfile::GlobalizationPreferences::Languages()
        .map(|languages| languages.into_iter().map(|tag| tag.to_string_lossy()).collect())
        .map_err(|e| crate::error::Error::other(format!("the languages of Windows: {e}")));
    #[cfg(not(windows))]
    Ok(Vec::new())
}

#[cfg(not(windows))]
fn system_lang() -> Lang {
    let env = std::env::var("LANG").unwrap_or_default();
    Lang::parse(env.get(..2).unwrap_or("")).unwrap_or(Lang::En)
}

pub fn current(app: &AppHandle) -> Lang {
    config::load_settings(app)
        .language
        .as_deref()
        .and_then(Lang::parse)
        .unwrap_or_else(system_lang)
}

/// A message over a window whose page keeps falling (pages.rs)
#[cfg(any(windows, test))]
pub fn window_given_up(lang: Lang) -> &'static str {
    lang.texts().window_given_up
}

/// The same for the main window, or for all of them; a notification when it is hidden
#[cfg(any(windows, test))]
pub fn calendar_given_up(lang: Lang) -> &'static str {
    lang.texts().calendar_given_up
}

#[cfg(any(windows, test))]
pub fn webview2_failed(lang: Lang) -> &'static str {
    lang.texts().webview2_failed
}

pub fn tray(lang: Lang) -> TrayText {
    lang.texts().tray
}

/// Text of the page the browser shows after sign-in
pub fn sign_in_page(lang: Lang, ok: bool) -> &'static str {
    let texts = lang.texts();
    if ok { texts.signed_in } else { texts.sign_in_failed }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn windows_names_its_languages_as_tags() {
        let languages = windows_languages().unwrap();
        assert!(!languages.is_empty());
        assert!(languages.iter().all(|tag| tag.split('-').next().is_some_and(|l| (2..=3).contains(&l.len()))), "{languages:?}");
    }

    #[test]
    fn parses_language_codes() {
        assert_eq!(Lang::parse("ru"), Some(Lang::Ru));
        assert_eq!(Lang::parse("en"), Some(Lang::En));
        assert_eq!(Lang::parse("xx"), None);
        assert_eq!(Lang::En.code(), "en");
    }

    #[test]
    fn every_language_round_trips() {
        for &l in ALL {
            assert_eq!(Lang::parse(l.code()), Some(l));
            assert_eq!(Lang::from_langid(l.texts().langid), Some(l));
        }
    }

    #[test]
    fn google_sign_in_gets_its_own_language_codes() {
        assert_eq!(Lang::Ru.hl(), "ru");
        assert_eq!(Lang::Pt.hl(), "pt-BR");
        assert_eq!(Lang::Zh.hl(), "zh-CN");
    }

    #[test]
    fn only_arabic_is_right_to_left() {
        for &l in ALL {
            assert_eq!(l.dir(), if l == Lang::Ar { "rtl" } else { "ltr" });
        }
    }

    #[test]
    fn the_message_about_a_window_given_up_names_the_app_in_every_language() {
        let texts: Vec<_> = ALL.iter().map(|lang| window_given_up(*lang)).collect();
        assert!(texts.iter().all(|text| text.contains("Calm Calendar")));
        assert!(ALL.iter().all(|lang| calendar_given_up(*lang).strip_prefix(window_given_up(*lang)).is_some_and(|more| more.len() > 20)));
        assert!(texts.iter().enumerate().all(|(i, text)| !texts[..i].contains(text)));
    }

    #[test]
    fn every_webview2_failure_message_names_the_required_runtime() {
        for &lang in ALL {
            assert!(webview2_failed(lang).contains("Microsoft Edge WebView2 Runtime"), "{lang:?}");
        }
    }

    #[test]
    fn sign_in_page_tells_how_it_went() {
        assert_eq!(sign_in_page(Lang::En, true), "Done. You can close this tab and go back to the app.");
        assert_eq!(sign_in_page(Lang::En, false), "Sign-in failed. Go back to the app and try again.");
    }

    #[test]
    fn tray_menu_follows_the_language() {
        assert_eq!(tray(Lang::En).quit, "Quit");
        assert_eq!(tray(Lang::Ru).open, "Открыть календарь");
    }

    #[test]
    fn maps_windows_language_ids() {
        // 0x0419 — Russian (Russia), 0x0809 — English (United Kingdom)
        assert_eq!(Lang::from_langid(0x0419), Some(Lang::Ru));
        assert_eq!(Lang::from_langid(0x0809), Some(Lang::En));
        // 0x0422 — Ukrainian, 0x0423 — Belarusian
        assert_eq!(Lang::from_langid(0x0422), Some(Lang::Uk));
        assert_eq!(Lang::from_langid(0x0423), Some(Lang::Be));
        // 0x0412 — Korean
        assert_eq!(Lang::from_langid(0x0412), Some(Lang::Ko));
        assert_eq!(Lang::from_langid(0x0415), None);
    }
}
