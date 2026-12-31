import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { Widget } from "./widget/Widget";
import { AlertWindow } from "./alert/AlertWindow";
import { AgendaWindow } from "./agenda/AgendaWindow";
import { QuickWindow } from "./quick/QuickWindow";
import { SettingsWindow } from "./settings/SettingsWindow";
import "./styles/fonts.css";
import "./styles/global.css";
import "./styles/styles.css";
import { initGlass } from "./shared/lib/glass";
import { applyTheme, followTheme, readTheme } from "./shared/lib/theme";
import { applyAppearance, followAppearance, startingAppearance, syncSolidMain, syncTrayIcon } from "./shared/lib/appearance";
import { dropRemovedFeeds } from "./shared/api/feeds";
import { answerQuit } from "./shared/api/quit";
import { readFirstRun } from "./shared/api/install";
import { followFormat, followLang, onLocaleChange, syncLangToRust } from "./shared/i18n";
import { readDeletionsFx } from "./model/deletions";
import { followUiSound } from "./model/ui-sound";
import { keepImeKeys } from "./shared/lib/ime";
import { catchUnhandled } from "./shared/lib/log";
import { keepFocus } from "./ui/focus";
import { keepPresses } from "./ui/own-press";
import { ErrorBoundary } from "./ui/ErrorBoundary";

// one page for six windows: main, widget (?window=widget), prominent reminder
// (?window=alert), agenda at the tray icon (?window=agenda) and quick add by
// hotkey (?window=quick), settings (?window=settings)
const kind = new URLSearchParams(window.location.search).get("window");
const isWidget = kind === "widget";
const isAlert = kind === "alert";
const isAgenda = kind === "agenda";
const isQuick = kind === "quick";
const isSettings = kind === "settings";
const isSmall = isWidget || isAlert || isAgenda || isQuick || isSettings;
document.documentElement.dataset.window = isWidget
  ? "widget"
  : isAlert
    ? "alert"
    : isAgenda
      ? "agenda"
      : isQuick
        ? "quick"
        : isSettings
          ? "settings"
          : "main";

// unhandled errors of any window go to the log
catchUnhandled();
// Before anything listens to the keys. The presses first: they have to see the keys of an input method, and leave them to it
keepPresses();
keepImeKeys();
keepFocus();

// apply theme, style and fonts before the first render to avoid flicker
applyTheme(readTheme());
followTheme();
const appearance = await startingAppearance(readFirstRun);
applyAppearance(appearance);
followAppearance();
followUiSound();
answerQuit();
initGlass();
// the language, the first day of the week or the time format changed in another window: taken here too;
// the main window tells Rust the language (tray menu)
followLang();
followFormat();
if (!isSmall) void syncLangToRust();
// the main window tells Rust the tray icon's palette and whether the style takes glass: the setting lives in this page's storage
if (!isSmall) void syncTrayIcon(appearance);
if (!isSmall) void syncSolidMain(appearance);
if (!isSmall) dropRemovedFeeds();

// before an event is on the screen: one that was deleted and waits for Google is never seen. Not read, the app goes on without it
if (!isSmall) await readDeletionsFx().catch(() => undefined);

const Window = isWidget ? Widget : isAlert ? AlertWindow : isAgenda ? AgendaWindow : isQuick ? QuickWindow : isSettings ? SettingsWindow : App;

// only in npm run dev: ?crash=1 breaks window rendering so autotests can see the error screen
const Crash = () => {
  throw new Error("test crash (?crash=1)");
};
const Root = import.meta.env.DEV && new URLSearchParams(window.location.search).has("crash") ? Crash : Window;

const root = createRoot(document.getElementById("root") as HTMLElement);
const draw = () =>
  root.render(
    <StrictMode>
      <ErrorBoundary compact={isSmall}>
        <Root />
      </ErrorBoundary>
    </StrictMode>,
  );
draw();
// in place, without a new key: what is typed and the components' requests on their way to Google stay
onLocaleChange(draw);
