// Texts of the dashboard, in Russian (the default: its reader is Russian-speaking) and in English.
// The database keeps short codes such as app_started; the page shows these names instead.
import type { Rejection } from "./events";
import type { Refusal } from "./rejections";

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
  tiles: { today: string; week: string; month: string; launches: string; signedIn: string; legacy: string; legacyNote: string };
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
  errors: {
    title: string;
    note: string;
    column: string;
    days: string;
    place: string;
    versions: string;
    otherStatus: string;
    otherReason: string;
    noCause: string;
  };
  crashes: { title: string; note: string; column: string; last: string; panic: string; otherPlace: string; otherType: string; noFrames: string };
  stability: {
    title: string;
    note: string;
    version: string;
    installs: string;
    withoutPanic: string;
    withoutWindowError: string;
    errors: string;
    crashes: string;
  };
  updates: { title: string; note: string; version: string; released: string; updated: string; median: string };
  statsOff: { title: string; note: string; where: string; step: string; nothing: string };
  losses: { title: string; note: string; reason: string; days: string; reasons: Record<Rejection | Refusal, string> };
  allEvents: { title: string; column: string };
  limits: { title: string; note: string; column: string; used: string; events: string; installs: string; reached: string };
  digest: {
    subject: (day: string) => string;
    crashes: (dayBefore: string, day: string) => string;
    errors: string;
    limits: string;
    statsOff: string;
    nearShare: string;
    refusedOnce: string;
    times: (count: number, installs: number) => string;
    rising: (installs: number, average: number) => string;
    of: (used: number, limit: number) => string;
  };
  /** urgent alerts: the subjects, then the lines */
  alerts: {
    newCrash: string;
    /** under new crashes: what counts as one seen before */
    crashKnown: string;
    newError: string;
    risingError: string;
    signIn: string;
    installs: (installs: number) => string;
    rising: (installs: number, average: number) => string;
    signInFailed: (hours: number, installs: number) => string;
  };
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
    legacy: "Активны без первого запуска",
    legacyNote: "обновились с версии без статистики или первый запуск старше 13 месяцев",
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
  errors: {
    title: "Ошибки",
    note: "Последние 30 дней. «Раз» складывает, сколько раз ошибка случилась, а «Дней установок» считает установку раз в сутки. Приходят только коды: что сломалось, тип ошибки, код ответа и код причины от Google, причина сбоя и место в наших исходниках. Текста ошибки нет.",
    column: "Ошибка",
    days: "Дней установок",
    place: "Место",
    versions: "Версии",
    otherStatus: "другой код ответа",
    otherReason: "другая причина",
    noCause: "причина не записана",
  },
  crashes: {
    title: "Падения",
    note: "Последние 30 дней. Одинаковые падения на одной установке за сутки по UTC приходят одним событием со счётчиком, а «Раз» складывает счётчики. Текст ошибки не приходит: у падения Rust есть только файл и строка в наших исходниках, у ошибки окна только её тип и позиции в собранном файле. Строки в src по этим позициям показывает scripts/crash-source.mjs с картами исходников той же версии.",
    column: "Где",
    last: "Последний раз",
    panic: "Падение Rust",
    otherPlace: "место неизвестно",
    otherType: "другой тип",
    noFrames: "без стека",
  },
  stability: {
    title: "Стабильность версий",
    note: "Последние 30 дней, по версии, которая была у установки, когда она прислала событие. Установка, приславшая только выключение статистики, не считается: о падениях она не скажет.",
    version: "Версия",
    installs: "Активных установок",
    withoutPanic: "Без падения Rust",
    withoutWindowError: "Без ошибки окна",
    errors: "Ошибок на 100 установок",
    crashes: "Падений на 100 установок",
  },
  updates: {
    title: "Обновления",
    note: "Дни считаются от первого дня, когда версию заметили на любой установке.",
    version: "Версия",
    released: "Впервые замечена",
    updated: "Обновились",
    median: "Медиана дней до обновления",
  },
  statsOff: {
    title: "Выключили статистику",
    note: "Последние 30 дней. После выключения установка присылает только это событие и больше ничего.",
    where: "Где",
    step: "Дошли до",
    nothing: "ничего не известно",
  },
  losses: {
    title: "Отброшено сервером",
    note: "Последние 30 дней, только подписанные пачки. Событие считается по первой проверке, которую не прошло; пачка, отвергнутая целиком, считается раз в сутки.",
    reason: "Причина",
    days: "Дней",
    reasons: {
      name: "событие не из списка",
      at: "нет времени события",
      at_old: "старше 30 дней",
      at_ahead: "из будущего",
      version: "неверная версия",
      lang: "неверный язык",
      os: "неверная версия Windows",
      pkg: "неизвестный источник установки",
      props: "значение не из списка",
      bad_request: "испорченная пачка",
      install_full: "установка превысила свою долю за сутки",
      day_full: "достигнут суточный потолок",
    },
  },
  allEvents: { title: "Все события", column: "Событие" },
  limits: {
    title: "Суточные потолки",
    note: "Сутки по UTC. Сверх потолка сервис не записывает событий, только отметку за сутки: так базу не переполнить и поддельных установок за день не больше потолка.",
    column: "Что считается",
    used: "Сегодня",
    events: "Событий пришло (с отброшенными)",
    installs: "Установок за день",
    reached: "Потолок достигнут: остальные события приложения придержат и пришлют завтра. Если это не наплыв настоящих пользователей, кто-то шлёт поддельные события.",
  },
  digest: {
    subject: (day) => `Calm Calendar: статистика за ${day}`,
    crashes: (dayBefore, day) => `Новые падения за ${dayBefore} и ${day}`,
    errors: "Ошибки, которых стало вдвое больше обычного",
    limits: "Суточные потолки заняты на 80% и больше",
    statsOff: "Статистику выключили",
    nearShare: "Установок, занявших 80% своей суточной доли",
    refusedOnce: "Пачка, отвергнутая целиком, считается раз в сутки, сколько бы их ни было.",
    times: (count, installs) => `случаев: ${count}, установок: ${installs}`,
    rising: (installs, average) => `установок: ${installs}, в среднем в день за неделю до того: ${average.toFixed(1).replace(".", ",")}`,
    of: (used, limit) => `${used} из ${limit}`,
  },
  alerts: {
    newCrash: "Calm Calendar: новое падение",
    crashKnown: "Падение того же типа в том же окне или в том же файле Rust за 30 дней считается уже известным и сюда не попадает. Все падения на дашборде.",
    newError: "Calm Calendar: новая ошибка у нескольких установок",
    risingError: "Calm Calendar: ошибка резко участилась",
    signIn: "Calm Calendar: вход не работает",
    installs: (installs) => `установок: ${installs}`,
    rising: (installs, average) => `установок сегодня: ${installs}, обычно в день: ${average.toFixed(1).replace(".", ",")}`,
    signInFailed: (hours, installs) => `За ${hours} часов не смогли войти установок: ${installs}, не вошла ни одна`,
  },
  events: {
    app_started: "Приложение работало (раз в день)",
    first_launch: "Первый запуск",
    window_opened: "Открыто главное окно (раз в день)",
    calendar_loaded: "События загрузились впервые",
    sign_in_started: "Вход начат",
    sign_in_step: "Шаг входа",
    sign_in_ok: "Вход выполнен",
    sign_in_failed: "Вход не удался",
    event_created: "Создано событие",
    event_changed: "Изменено событие",
    event_deleted: "Удалено событие",
    notification_clicked: "Нажато уведомление",
    widget_on: "Виджет на рабочем столе включён (раз в день)",
    alert_shown: "Показано заметное напоминание",
    settings_changed: "Изменена настройка",
    error: "Ошибка",
    panic: "Падение Rust",
    window_error: "Ошибка окна",
    stats_off: "Статистика выключена",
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
    app_started: { on: "автозапуск включён", off: "автозапуск выключен", startup: "запущено с Windows", manual: "запущено вручную" },
    notification_clicked: { open: "открыто событие", join: "кнопка «Подключиться»" },
    settings_changed: { style: "стиль", language: "язык", widget: "виджет" },
    stats_off: { settings: "в настройках", notice: "в карточке после обновления", sign_in: "на экране входа" },
    window_error: {
      main: "Главное окно",
      widget: "Виджет на рабочем столе",
      alert: "Заметное напоминание",
      agenda: "Повестка из трея",
      quick: "Быстрое создание",
      settings: "Настройки",
      other: "Другое окно",
    },
    error: {
      calendar_list: "Список календарей",
      events_list: "Загрузка событий",
      event_get: "Открытие события",
      event_create: "Создание события",
      event_update: "Изменение события",
      event_delete: "Удаление события",
      event_instances: "Повторы серии",
      event_move: "Перенос в другой календарь",
      free_busy: "Занятость гостей",
      task_lists: "Списки задач",
      tasks_list: "Загрузка задач",
      task_create: "Создание задачи",
      task_update: "Изменение задачи",
      task_delete: "Удаление задачи",
      task_move: "Перемещение задачи",
      file_share: "Доступ гостей к файлу",
      file_update: "Изменение файла в Drive",
      google_other: "Другой запрос к Google",
      drive_upload: "Загрузка файла в Drive",
      reminder_sound: "Звук напоминания: проигрывание (в 0.17 и 0.18: выбор своего)",
      sound_choose: "Выбор своего звука напоминания",
      settings_save: "Сохранение настроек",
      credential_store: "Диспетчер учётных данных Windows",
      browser_open: "Открытие браузера",
      logs_open: "Открытие папки журнала",
      feed_fetch: "Загрузка подписки .ics",
      hotkey_register: "Горячая клавиша быстрого добавления",
      autostart: "Автозапуск",
      notification_show: "Показ уведомления",
      not_configured: "приложение не настроено для Google",
      denied: "отказ Google",
      timeout: "истекло время ожидания",
      missing_scope: "нет доступа к календарю",
      no_access: "аккаунт не дал разрешения",
      file_too_large: "файл слишком большой",
      unsupported_file: "файл не WAV и не MP3",
      google: "ошибка Google",
      network: "нет связи",
      other: "сбой в приложении или системе",
    },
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
    legacy: "Active without a first launch",
    legacyNote: "updated from a version without statistics, or the first launch is older than 13 months",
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
  errors: {
    title: "Errors",
    note: "Last 30 days. Times adds up how often an error happened, Install-days count an install once a day. Only codes come in: what failed, the kind of error, the status and reason codes from Google, the cause and the place in our sources, never the text of the error.",
    column: "Error",
    days: "Install-days",
    place: "Place",
    versions: "Versions",
    otherStatus: "another status",
    otherReason: "another reason",
    noCause: "no cause on record",
  },
  crashes: {
    title: "Crashes",
    note: "Last 30 days. The same crash on one install in one UTC day comes as one event with a counter, and Times adds the counters up. No error text comes in: a Rust panic has only the file and the line in our sources, a window error only its type and positions in the built file. scripts/crash-source.mjs turns those positions into lines in src with the source maps of that version.",
    column: "Where",
    last: "Last seen",
    panic: "Rust panic",
    otherPlace: "place unknown",
    otherType: "another type",
    noFrames: "no stack",
  },
  stability: {
    title: "Stability of versions",
    note: "Last 30 days, by the version an install had when it sent the event. An install that sent only that statistics were turned off is not counted: it can tell no crash.",
    version: "Version",
    installs: "Active installs",
    withoutPanic: "Without a Rust panic",
    withoutWindowError: "Without a window error",
    errors: "Errors per 100 installs",
    crashes: "Crashes per 100 installs",
  },
  updates: {
    title: "Updates",
    note: "Days count from the first day the version was seen on any install.",
    version: "Version",
    released: "First seen",
    updated: "Updated installs",
    median: "Median days to update",
  },
  statsOff: {
    title: "Statistics turned off",
    note: "Last 30 days. After turning it off an install sends this one event and nothing else.",
    where: "Where",
    step: "Got as far as",
    nothing: "nothing on record",
  },
  losses: {
    title: "Left out by the server",
    note: "Last 30 days of signed batches. An event is counted by the first check it failed; a batch refused whole is counted once a day.",
    reason: "Reason",
    days: "Days",
    reasons: {
      name: "an event not on the list",
      at: "no time of the event",
      at_old: "older than 30 days",
      at_ahead: "dated in the future",
      version: "a malformed version",
      lang: "a malformed language",
      os: "a malformed Windows version",
      pkg: "an unknown package",
      props: "a value not on the list",
      bad_request: "a malformed batch",
      install_full: "an install over its share of the day",
      day_full: "the daily limit was reached",
    },
  },
  allEvents: { title: "All events", column: "Event" },
  limits: {
    title: "Daily limits",
    note: "UTC day. Above a limit the service writes no events, only a mark for the day: the database cannot be filled up, and a day never gets more made-up installs than the limit.",
    column: "What is counted",
    used: "Today",
    events: "Events received (including left out)",
    installs: "Installs seen",
    reached: "A limit is reached: the apps keep the rest and send it tomorrow. Unless real users came in a crowd, someone is sending made-up events.",
  },
  digest: {
    subject: (day) => `Calm Calendar: statistics for ${day}`,
    crashes: (dayBefore, day) => `New crashes on ${dayBefore} and ${day}`,
    errors: "Errors twice as common as usual",
    limits: "Daily limits used to 80% or more",
    statsOff: "Statistics turned off",
    nearShare: "Installs that used 80% of their daily share",
    refusedOnce: "A batch refused whole is counted once a day, however many there were.",
    times: (count, installs) => `${count} times, ${installs} installs`,
    rising: (installs, average) => `${installs} installs, ${average.toFixed(1)} a day over the week before`,
    of: (used, limit) => `${used} of ${limit}`,
  },
  alerts: {
    newCrash: "Calm Calendar: a new crash",
    crashKnown: "A crash of the same type in the same window, or in the same Rust file, within 30 days counts as known and is not listed here. Every crash is on the dashboard.",
    newError: "Calm Calendar: a new error on several installs",
    risingError: "Calm Calendar: an error suddenly rose",
    signIn: "Calm Calendar: signing in is broken",
    installs: (installs) => `${installs} installs`,
    rising: (installs, average) => `${installs} installs today, usually ${average.toFixed(1)} a day`,
    signInFailed: (hours, installs) => `In ${hours} hours ${installs} installs failed to sign in and none succeeded`,
  },
  events: {
    app_started: "App was running (once a day)",
    first_launch: "First launch",
    window_opened: "Main window opened (once a day)",
    calendar_loaded: "Events loaded for the first time",
    sign_in_started: "Sign-in started",
    sign_in_step: "Sign-in step",
    sign_in_ok: "Signed in",
    sign_in_failed: "Sign-in failed",
    event_created: "Event created",
    event_changed: "Event changed",
    event_deleted: "Event deleted",
    notification_clicked: "Notification clicked",
    widget_on: "Desktop widget is on (once a day)",
    alert_shown: "Hard-to-miss alert shown",
    settings_changed: "Setting changed",
    error: "Error",
    panic: "Rust panic",
    window_error: "Window error",
    stats_off: "Statistics turned off",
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
    app_started: { on: "autostart on", off: "autostart off", startup: "started with Windows", manual: "started by hand" },
    notification_clicked: { open: "event opened", join: "Join button" },
    settings_changed: { style: "style", language: "language", widget: "widget" },
    stats_off: { settings: "in Settings", notice: "in the notice after an update", sign_in: "on the sign-in screen" },
    window_error: {
      main: "Main window",
      widget: "Desktop widget",
      alert: "Hard-to-miss alert",
      agenda: "Tray agenda",
      quick: "Quick add",
      settings: "Settings",
      other: "Another window",
    },
    error: {
      calendar_list: "Calendar list",
      events_list: "Loading events",
      event_get: "Opening an event",
      event_create: "Creating an event",
      event_update: "Changing an event",
      event_delete: "Deleting an event",
      event_instances: "Occurrences of a series",
      event_move: "Moving to another calendar",
      free_busy: "Guests' free and busy times",
      task_lists: "Task lists",
      tasks_list: "Loading tasks",
      task_create: "Creating a task",
      task_update: "Changing a task",
      task_delete: "Deleting a task",
      task_move: "Moving a task",
      file_share: "Sharing a file with guests",
      file_update: "Changing a Drive file",
      google_other: "Another Google request",
      drive_upload: "Uploading a file to Drive",
      reminder_sound: "Reminder sound: playing (in 0.17 and 0.18: choosing a custom one)",
      sound_choose: "Choosing a custom reminder sound",
      settings_save: "Saving the settings",
      credential_store: "Windows Credential Manager",
      browser_open: "Opening the browser",
      logs_open: "Opening the log folder",
      feed_fetch: "Loading an .ics subscription",
      hotkey_register: "Quick add hotkey",
      autostart: "Start with Windows",
      notification_show: "Showing a notification",
      not_configured: "the app is not set up for Google",
      denied: "refused by Google",
      timeout: "timed out",
      missing_scope: "no calendar access",
      no_access: "the account has not given the permission",
      file_too_large: "file too large",
      unsupported_file: "not a WAV or MP3 file",
      google: "Google error",
      network: "no connection",
      other: "a failure in the app or the system",
    },
  },
};

export const TEXTS: Record<Lang, Texts> = { ru, en };

/** a reason the database keeps, by its name; an unknown one as it is */
export const reasonName = (t: Texts, reason: string): string => (t.losses.reasons as Record<string, string | undefined>)[reason] ?? reason;

/** Russian unless English is asked for by name */
export function parseLang(value: string | null): Lang {
  return value === "en" ? "en" : "ru";
}
