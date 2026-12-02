// Texts of the dashboard, in Russian (the default: its reader is Russian-speaking) and in English.
// The database keeps short codes such as app_started; the page shows these names instead.

export type Lang = "ru" | "en";

export interface Texts {
  title: string;
  /** shown as a link on the page of the other language */
  name: string;
  intro: (today: string) => string;
  noData: string;
  unknown: string;
  installs: string;
  times: string;
  last30: string;
  of: (part: number | string, whole: number | string) => string;
  tiles: { today: string; week: string; month: string; launches: string; signedIn: string };
  funnel: { title: string; note: string; launched: string; started: string; signedIn: string; created: string };
  daily: { title: string; note: string };
  retention: { title: string; note: string; week: string; day1: string; day7: string; day30: string };
  weekly: { title: string; week: string };
  launches: { title: string; day: string };
  versions: { title: string; column: string };
  languages: { title: string; column: string };
  countries: { title: string; column: string };
  packages: { title: string; column: string; names: Record<string, string> };
  windows: { title: string; column: string };
  signInSteps: { title: string; note: string; column: string };
  failures: { title: string; column: string };
  allEvents: { title: string; column: string };
  limits: { title: string; note: string; column: string; used: string; events: string; installs: string; reached: string };
  /** event code → name */
  events: Record<string, string>;
  /** event code → value of its prop → name */
  details: Record<string, Record<string, string>>;
}

const ru: Texts = {
  title: "Статистика Calm Calendar",
  name: "Русский",
  intro: (today) => `${today} (сутки по UTC). Установка: случайный идентификатор, созданный при первом запуске приложения.`,
  noData: "Пока нет данных",
  unknown: "неизвестно",
  installs: "Установок",
  times: "Раз",
  last30: "Последние 30 дней.",
  of: (part, whole) => `${part} из ${whole}`,
  tiles: {
    today: "Активны сегодня",
    week: "Активны за 7 дней",
    month: "Активны за 30 дней",
    launches: "Первых запусков за 30 дней",
    signedIn: "Вошли после первого запуска",
  },
  funnel: {
    title: "От первого запуска до первого события",
    note: "Установки, впервые запущенные за последние 30 дней. Следующие шаги считаются, когда бы они ни произошли.",
    launched: "Первый запуск",
    started: "Начали вход",
    signedIn: "Вошли",
    created: "Создали событие",
  },
  daily: {
    title: "Активные установки по дням",
    note: "Установки, приславшие за день хотя бы одно событие. Последние 30 дней.",
  },
  retention: {
    title: "Остаются после первого запуска",
    note: "Только новые установки, по неделе первого запуска. Доля тех, у кого день N уже закончился и кто был замечен в этот день или позже.",
    week: "Неделя",
    day1: "1 день",
    day7: "7 дней",
    day30: "30 дней",
  },
  weekly: { title: "Активные установки по неделям", week: "Неделя с" },
  launches: { title: "Первые запуски по дням", day: "День" },
  versions: { title: "Версии", column: "Версия" },
  languages: { title: "Языки", column: "Язык" },
  countries: { title: "Страны", column: "Страна" },
  packages: {
    title: "Откуда установлено",
    column: "Источник",
    names: { store: "Microsoft Store", installer: "Установщик (.exe, .msi)" },
  },
  windows: { title: "Windows", column: "Выпуск" },
  signInSteps: {
    title: "Шаги входа",
    note: "Последние 30 дней. Повторное открытие страницы считается при каждом нажатии, поэтому сравнивайте установки. Запрос ещё одного разрешения у уже вошедшего аккаунта не считается.",
    column: "Шаг",
  },
  failures: { title: "Неудачные входы", column: "Причина" },
  allEvents: { title: "Все события", column: "Событие" },
  limits: {
    title: "Суточные потолки",
    note: "Сутки по UTC. Сверх потолка сервис ничего не записывает: так базу не переполнить и поддельных установок за день не больше потолка.",
    column: "Что считается",
    used: "Сегодня",
    events: "Принято событий",
    installs: "Установок за день",
    reached: "Потолок достигнут: остальные события приложения придержат и пришлют завтра. Если это не наплыв настоящих пользователей, кто-то шлёт поддельные события.",
  },
  events: {
    app_started: "Приложение работало (раз в день)",
    first_launch: "Первый запуск",
    sign_in_started: "Вход начат",
    sign_in_step: "Шаг входа",
    sign_in_ok: "Вход выполнен",
    sign_in_failed: "Вход не удался",
    event_created: "Создано событие",
    widget_on: "Виджет на рабочем столе включён (раз в день)",
    alert_shown: "Показано заметное напоминание",
    settings_changed: "Изменена настройка",
  },
  details: {
    sign_in_failed: {
      cancelled: "отменён в приложении",
      timeout: "истекло время ожидания",
      denied: "отказ на странице Google",
      missing_scope: "не отмечен доступ к календарю",
      google_error: "ошибка Google",
      network: "нет связи",
      other: "другая причина",
    },
    sign_in_step: {
      browser_opened: "открыт браузер",
      page_reopened: "страница Google открыта заново",
      code_received: "Google вернул код",
    },
    event_created: { form: "в форме", quick_add: "быстрым созданием" },
    settings_changed: { style: "стиль", language: "язык", widget: "виджет" },
  },
};

const en: Texts = {
  title: "Calm Calendar statistics",
  name: "English",
  intro: (today) => `${today} (UTC days). An install is a random id created on the first launch of the app.`,
  noData: "No data yet",
  unknown: "unknown",
  installs: "Installs",
  times: "Times",
  last30: "Last 30 days.",
  of: (part, whole) => `${part} of ${whole}`,
  tiles: {
    today: "Active today",
    week: "Active in 7 days",
    month: "Active in 30 days",
    launches: "First launches in 30 days",
    signedIn: "Signed in after a first launch",
  },
  funnel: {
    title: "From first launch to first event",
    note: "Installs first launched in the last 30 days. The later steps count whenever they happened.",
    launched: "First launch",
    started: "Sign-in started",
    signedIn: "Signed in",
    created: "Created an event",
  },
  daily: {
    title: "Active installs by day",
    note: "Installs that sent any event on that day. Last 30 days.",
  },
  retention: {
    title: "Still active after the first launch",
    note: "New installs only, by the week of their first launch. Share of those whose day N is over that were seen on that day or later.",
    week: "Week",
    day1: "1 day",
    day7: "7 days",
    day30: "30 days",
  },
  weekly: { title: "Active installs by week", week: "Week from" },
  launches: { title: "First launches by day", day: "Day" },
  versions: { title: "Versions", column: "Version" },
  languages: { title: "Languages", column: "Language" },
  countries: { title: "Countries", column: "Country" },
  packages: {
    title: "Installed from",
    column: "Source",
    names: { store: "Microsoft Store", installer: "Installer (.exe, .msi)" },
  },
  windows: { title: "Windows", column: "Release" },
  signInSteps: {
    title: "Sign-in steps",
    note: "Last 30 days. Opening the page again counts every press, so compare installs. Asking a signed-in account for one more permission is not counted.",
    column: "Step",
  },
  failures: { title: "Sign-in failures", column: "Reason" },
  allEvents: { title: "All events", column: "Event" },
  limits: {
    title: "Daily limits",
    note: "UTC day. Above a limit the service writes nothing: the database cannot be filled up, and a day never gets more made-up installs than the limit.",
    column: "What is counted",
    used: "Today",
    events: "Events accepted",
    installs: "Installs seen",
    reached: "A limit is reached: the apps keep the rest and send it tomorrow. Unless real users came in a crowd, someone is sending made-up events.",
  },
  events: {
    app_started: "App was running (once a day)",
    first_launch: "First launch",
    sign_in_started: "Sign-in started",
    sign_in_step: "Sign-in step",
    sign_in_ok: "Signed in",
    sign_in_failed: "Sign-in failed",
    event_created: "Event created",
    widget_on: "Desktop widget is on (once a day)",
    alert_shown: "Hard-to-miss alert shown",
    settings_changed: "Setting changed",
  },
  details: {
    sign_in_failed: {
      cancelled: "cancelled in the app",
      timeout: "timed out",
      denied: "declined on Google's page",
      missing_scope: "calendar access not ticked",
      google_error: "Google error",
      network: "no connection",
      other: "another reason",
    },
    sign_in_step: {
      browser_opened: "browser opened",
      page_reopened: "Google page opened again",
      code_received: "code received from Google",
    },
    event_created: { form: "in the form", quick_add: "by quick add" },
    settings_changed: { style: "style", language: "language", widget: "widget" },
  },
};

export const TEXTS: Record<Lang, Texts> = { ru, en };

/** Russian unless English is asked for by name */
export function parseLang(value: string | null): Lang {
  return value === "en" ? "en" : "ru";
}
