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
    Zh,
    Hi,
    Ar,
    Bn,
}

/// Order doesn't matter: it's only used to look up the code and the Windows language
const ALL: &[Lang] = &[Lang::En, Lang::Ru, Lang::Uk, Lang::Be, Lang::Es, Lang::Fr, Lang::Pt, Lang::De, Lang::Ja, Lang::Zh, Lang::Hi, Lang::Ar, Lang::Bn];

pub struct TrayText {
    pub open: &'static str,
    pub widget: &'static str,
    pub on_top: &'static str,
    pub on_desktop: &'static str,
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
                    on_desktop: "Widget on the desktop",
                    autostart: "Launch at Windows sign-in",
                    quit: "Quit",
                },
                signed_in: "Done. You can close this tab and go back to the app.",
                sign_in_failed: "Sign-in failed. Go back to the app and try again.",
                webview2_failed: "Calm Calendar couldn’t install Microsoft Edge WebView2 Runtime. Check your internet connection and try again.",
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
                    on_desktop: "Закрепить виджет на рабочем столе",
                    autostart: "Запускать при входе в Windows",
                    quit: "Выход",
                },
                signed_in: "Готово. Эту вкладку можно закрыть и вернуться в приложение.",
                sign_in_failed: "Вход не выполнен. Вернитесь в приложение и попробуйте ещё раз.",
                webview2_failed: "Не удалось установить Microsoft Edge WebView2 Runtime. Проверьте подключение к интернету и попробуйте ещё раз.",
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
                    on_desktop: "Закріпити віджет на робочому столі",
                    autostart: "Запускати під час входу у Windows",
                    quit: "Вихід",
                },
                signed_in: "Готово. Цю вкладку можна закрити й повернутися до застосунку.",
                sign_in_failed: "Не вдалося увійти. Поверніться до застосунку й спробуйте ще раз.",
                webview2_failed: "Не вдалося встановити Microsoft Edge WebView2 Runtime. Перевірте підключення до інтернету й спробуйте ще раз.",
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
                    on_desktop: "Замацаваць віджэт на працоўным стале",
                    autostart: "Запускаць пры ўваходзе ў Windows",
                    quit: "Выхад",
                },
                signed_in: "Гатова. Гэтую ўкладку можна закрыць і вярнуцца ў праграму.",
                sign_in_failed: "Не ўдалося ўвайсці. Вярніцеся ў праграму і паспрабуйце яшчэ раз.",
                webview2_failed: "Не ўдалося ўсталяваць Microsoft Edge WebView2 Runtime. Праверце злучэнне з інтэрнэтам і паспрабуйце яшчэ раз.",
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
                    on_desktop: "Widget en el escritorio",
                    autostart: "Iniciar con Windows",
                    quit: "Salir",
                },
                signed_in: "Listo. Puedes cerrar esta pestaña y volver a la aplicación.",
                sign_in_failed: "No se pudo iniciar sesión. Vuelve a la aplicación e inténtalo de nuevo.",
                webview2_failed: "No se pudo instalar Microsoft Edge WebView2 Runtime. Comprueba tu conexión a Internet e inténtalo de nuevo.",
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
                    on_desktop: "Widget sur le bureau",
                    autostart: "Lancer au démarrage de Windows",
                    quit: "Quitter",
                },
                signed_in: "C’est fait. Vous pouvez fermer cet onglet et revenir à l’application.",
                sign_in_failed: "La connexion a échoué. Revenez à l’application et réessayez.",
                webview2_failed: "Impossible d’installer Microsoft Edge WebView2 Runtime. Vérifiez votre connexion Internet et réessayez.",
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
                    on_desktop: "Fixar widget na área de trabalho",
                    autostart: "Iniciar com o Windows",
                    quit: "Sair",
                },
                signed_in: "Pronto. Você pode fechar esta aba e voltar ao aplicativo.",
                sign_in_failed: "Não foi possível fazer login. Volte ao aplicativo e tente de novo.",
                webview2_failed: "Não foi possível instalar o Microsoft Edge WebView2 Runtime. Verifique sua conexão com a internet e tente novamente.",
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
                    on_desktop: "Widget auf dem Desktop",
                    autostart: "Mit Windows starten",
                    quit: "Beenden",
                },
                signed_in: "Fertig. Du kannst diesen Tab schließen und zur App zurückkehren.",
                sign_in_failed: "Anmeldung fehlgeschlagen. Kehre zur App zurück und versuche es erneut.",
                webview2_failed: "Microsoft Edge WebView2 Runtime konnte nicht installiert werden. Prüfe deine Internetverbindung und versuche es erneut.",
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
                    on_desktop: "ウィジェットをデスクトップに",
                    autostart: "Windows のサインイン時に起動",
                    quit: "終了",
                },
                signed_in: "完了しました。このタブを閉じてアプリに戻ってください。",
                sign_in_failed: "ログインできませんでした。アプリに戻ってもう一度お試しください。",
                webview2_failed: "Microsoft Edge WebView2 Runtime をインストールできませんでした。インターネット接続を確認して、もう一度お試しください。",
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
                    on_desktop: "小组件放在桌面上",
                    autostart: "登录 Windows 时启动",
                    quit: "退出",
                },
                signed_in: "完成。你可以关闭此标签页并返回应用。",
                sign_in_failed: "登录失败。请返回应用后重试。",
                webview2_failed: "无法安装 Microsoft Edge WebView2 Runtime。请检查网络连接，然后重试。",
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
                    on_desktop: "विजेट डेस्कटॉप पर",
                    autostart: "Windows में साइन इन होने पर शुरू करें",
                    quit: "बाहर निकलें",
                },
                signed_in: "हो गया। यह टैब बंद करके ऐप पर लौटें।",
                sign_in_failed: "साइन इन नहीं हो सका। ऐप पर लौटकर फिर से कोशिश करें।",
                webview2_failed: "Microsoft Edge WebView2 Runtime इंस्टॉल नहीं हो सका। इंटरनेट कनेक्शन जाँचें और फिर से कोशिश करें।",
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
                    on_desktop: "الأداة على سطح المكتب",
                    autostart: "التشغيل عند تسجيل الدخول إلى Windows",
                    quit: "خروج",
                },
                signed_in: "تم. يمكنك إغلاق علامة التبويب هذه والعودة إلى التطبيق.",
                sign_in_failed: "تعذّر تسجيل الدخول. ارجع إلى التطبيق وحاول مرة أخرى.",
                webview2_failed: "تعذّر تثبيت Microsoft Edge WebView2 Runtime. تحقّق من اتصالك بالإنترنت وحاول مرة أخرى.",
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
                    on_desktop: "উইজেট ডেস্কটপে",
                    autostart: "Windows-এ সাইন ইন করলে চালু করুন",
                    quit: "প্রস্থান",
                },
                signed_in: "হয়ে গেছে। এই ট্যাবটি বন্ধ করে অ্যাপে ফিরে যান।",
                sign_in_failed: "সাইন ইন হয়নি। অ্যাপে ফিরে আবার চেষ্টা করুন।",
                webview2_failed: "Microsoft Edge WebView2 Runtime ইনস্টল করা যায়নি। ইন্টারনেট সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।",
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
        assert_eq!(Lang::from_langid(0x0415), None);
    }
}
