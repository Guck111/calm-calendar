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
  /** the time is given as ISO 8601 */
  counted: (at: string) => string;
  /** the dashboard has read its rows of the day, and the page has no numbers kept */
  spent: string;
  noData: string;
  unknown: string;
  installs: string;
  times: string;
  of: (part: number | string, whole: number | string) => string;
  none: string;
  menu: { label: string; overview: string; errors: string; service: string; look: string };
  periods: {
    label: string;
    today: string;
    days: (days: number) => string;
    since: (day: string) => string;
    window: (from: string, to: string) => string;
    todayWindow: string;
    /** under the tiles of today */
    todayCompared: string;
    previous: (from: string, to: string, value: string) => string;
    day: (day: string, value: string) => string;
    noComparison: (days: number, firstDay: string) => string;
    points: string;
  };
  duration: { day: string; hour: string; minute: string; second: string };
  tiles: {
    active: string;
    fresh: string;
    signedIn: string;
    created: string;
    stickiness: string;
    stickinessNote: string;
    withError: string;
    withoutCrash: string;
    newKinds: string;
    newKindsNote: (day: string) => string;
  };
  funnel: { title: string; note: string; launched: string; started: string; signedIn: string; created: string };
  daily: { title: string; note: string; fresh: string; returning: string };
  retention: { title: string; note: (from: string) => string; week: string; day1: string; day7: string; day30: string };
  versions: { title: string; column: string };
  languages: { title: string; column: string };
  countries: { title: string; note: string; column: string; fresh: string; earlier: string; legacy: string };
  tasks: { title: string; note: (since: string, installs: number) => string; active: string; acted: string; open: string; all: string };
  newEvents: {
    title: string;
    since: (installs: number) => string;
    newSince: (installs: number) => string;
    window: { title: string; opened: string; trayOnly: string };
    autostart: { title: string; note: string; on: string; startup: string; manual: string };
    clicks: { title: string; perInstall: string; open: string; join: string; clickers: string };
    wait: { title: string; median: string; loaded: string };
    edits: { title: string; changed: string; deleted: string };
  };
  errorDays: { title: string; note: string; rare: string };
  versionFilter: { label: string; all: string; show: string };
  packages: { title: string; column: string; names: Record<string, string> };
  windows: { title: string; column: string };
  demo: { title: string; column: string; joined: string; unsigned: string };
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
    cause: string;
    places: (count: number) => string;
    last: string;
    placesTitle: string;
    daysTitle: string;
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
  look: {
    installs: string;
    note: string;
    styles: string;
    style: string;
    palettes: string;
    palette: string;
    palettesNote: string;
    themes: string;
    theme: string;
    widgets: string;
    widget: string;
    widgetsNote: string;
    soundsOn: string;
    switches: { title: string; note: string; column: string; fresh: string; leftCalm: string; shown: string; toCalm: string; viaCard: string };
  };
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

const clock = (at: string) => at.slice(11, 16);
const dmy = (day: string) => day.split("-").reverse().join(".");

const ruStyles = { calm: "Calm", classic: "Классика", paper: "Бумага", obsidian: "Обсидиан", showcase: "Витрина", mono: "Монохром" };
const enStyles = { calm: "Calm", classic: "Classic", paper: "Paper", obsidian: "Obsidian", showcase: "Showcase", mono: "Monochrome" };

const ru: Texts = {
  title: "Статистика Calm Calendar",
  name: "Русский",
  intro: (today) => `${today} (сутки по UTC). Установка: случайный идентификатор, созданный при первом запуске приложения.`,
  counted: (at) => `Посчитано ${dmy(at.slice(0, 10))} в ${clock(at)} UTC. Числа обновляются не чаще раза в час и пока не исчерпан дневной запас чтений базы.`,
  spent: "Дневной запас чтений базы исчерпан, а сегодняшних чисел для этой страницы нет. Попробуйте через минуту: если не откроется, то после 00:00 UTC.",
  noData: "Пока нет данных",
  unknown: "неизвестно",
  installs: "Установок",
  times: "Раз",
  of: (part, whole) => `${part} из ${whole}`,
  none: "нет данных",
  menu: { label: "Разделы", overview: "Обзор", errors: "Ошибки", service: "Служебное", look: "Внешний вид" },
  periods: {
    label: "Период",
    today: "Сегодня",
    days: (days) => `${days} дней`,
    since: (day) => `с ${dmy(day)}`,
    window: (from, to) => `С ${dmy(from)} по ${dmy(to)}.`,
    todayWindow: "Только сегодня: сутки по UTC ещё не кончились.",
    todayCompared: "Сегодня неполный день, а вчера посчитано целиком.",
    previous: (from, to, value) => `С ${dmy(from)} по ${dmy(to)}: ${value}`,
    day: (day, value) => `${dmy(day)}: ${value}`,
    noComparison: (days, firstDay) => `Сравнения ${days === 1 ? "со вчерашним днём" : `с предыдущими ${days} днями`} нет: данные хранятся с ${dmy(firstDay)}.`,
    points: "п. п.",
  },
  duration: { day: "д", hour: "ч", minute: "мин", second: "с" },
  tiles: {
    active: "Активные установки",
    fresh: "Новые установки",
    signedIn: "Вошли, из новых установок",
    created: "Создали событие, из новых установок",
    stickiness: "Липкость",
    stickinessNote: "активных за день от активных за 7 дней, в среднем",
    withError: "С ошибкой, из активных установок",
    withoutCrash: "Без падений, из активных установок",
    newKinds: "Новые виды ошибок за вчера",
    newKindsNote: (day) => `${dmy(day)}, таких не было 30 дней до того`,
  },
  funnel: {
    title: "От первого запуска до первого события",
    note: "Установки, впервые запущенные за период. Следующие шаги считаются, когда бы они ни произошли, а для сравнения с прошлым периодом только до его конца.",
    launched: "Первый запуск",
    started: "Начали вход",
    signedIn: "Вошли",
    created: "Создали событие",
  },
  daily: {
    title: "Активные установки по дням",
    note: "Установки, приславшие за день хотя бы одно событие, кроме выключения статистики. Новые впервые запущены в этот день.",
    fresh: "Новые",
    returning: "Вернувшиеся",
  },
  retention: {
    title: "Остаются после первого запуска",
    note: (from) => `Установки, впервые запущенные с ${dmy(from)}, по неделе первого запуска. За сегодня, 7 и 30 дней таблица показывает последние 12 недель. Доля тех, у кого день N уже закончился и кто был замечен в этот день или позже.`,
    week: "Неделя",
    day1: "1 день",
    day7: "7 дней",
    day30: "30 дней",
  },
  versions: { title: "Версии", column: "Версия" },
  languages: { title: "Языки", column: "Язык" },
  countries: {
    title: "Страны",
    note: "Активные установки, каждая по стране, откуда пришло её последнее событие. Полосы показывают 20 крупнейших стран, легенда считает все. Обновились с версии без статистики: первого запуска нет в записях, это и установки с первым запуском старше 13 месяцев.",
    column: "Страна",
    fresh: "Новые за период",
    earlier: "Установлены раньше",
    legacy: "Обновились с версии без статистики",
  },
  tasks: {
    title: "Google Задачи",
    note: (since, installs) =>
      `Данные с ${since}, установок на ${since} и новее: ${installs}. «Что-то делали»: создали, отметили или изменили задачу или открыли панель задач. «Есть открытые»: по последнему снимку за период, по всем спискам. Страна: откуда пришло последнее событие установки.`,
    active: "Активные",
    acted: "Что-то делали с задачами",
    open: "Есть открытые задачи",
    all: "Все страны",
  },
  packages: {
    title: "Откуда установлено",
    column: "Источник",
    names: { store: "Microsoft Store", installer: "Установщик (.exe, .msi)" },
  },
  windows: { title: "Windows", column: "Выпуск" },
  demo: { title: "Закрыли карточку входа и попробовали примеры до первого входа", column: "Чем закончилось", joined: "Затем вошли", unsigned: "Не вошли к концу периода" },
  signInSteps: {
    title: "Шаги входа",
    note: "Повторное открытие страницы считается при каждом нажатии, поэтому сравнивайте установки. Запрос ещё одного разрешения у уже вошедшего аккаунта не считается.",
    column: "Шаг",
  },
  failures: { title: "Неудачные входы", column: "Причина" },
  newEvents: {
    title: "Новое в 0.19.1",
    since: (installs) => `Данные с 0.19.1, установок на 0.19.1 и новее: ${installs}`,
    newSince: (installs) => `Новых установок на 0.19.1 и новее: ${installs}`,
    window: { title: "Главное окно", opened: "Открывали окно", trayOnly: "Только в трее" },
    autostart: {
      title: "Автозапуск",
      note: "Не больше одного запуска в сутки по UTC на установку: считается первый запуск дня.",
      on: "С автозапуском (по последнему запуску)",
      startup: "Запусков с Windows",
      manual: "Запусков вручную",
    },
    clicks: { title: "Нажатия на уведомления", perInstall: "На активную установку", open: "Открыто событие", join: "Кнопка «Подключиться»", clickers: "Нажимали" },
    wait: { title: "От первого запуска до загрузки событий", median: "Медиана", loaded: "Загрузили события" },
    edits: { title: "Изменения событий", changed: "Изменено событий (установок)", deleted: "Удалено событий (установок)" },
  },
  errorDays: { title: "Дни установок с ошибкой", note: "Установка считается раз в день по каждому виду ошибки.", rare: "Редкие виды" },
  versionFilter: { label: "Версия", all: "все версии", show: "Показать" },
  errors: {
    title: "Ошибки",
    note: "«Раз» складывает, сколько раз ошибка случилась, а «Дней установок» считает установку раз в сутки. Приходят только коды: что сломалось, вид ошибки, код ответа и код причины от Google, причина сбоя и место в наших исходниках. Текста ошибки нет.",
    column: "Ошибка",
    days: "Дней установок",
    place: "Место",
    versions: "Версии",
    otherStatus: "другой код ответа",
    otherReason: "другая причина",
    noCause: "причина не записана",
    cause: "Причина",
    places: (count) => `мест: ${count}`,
    last: "Последний день",
    placesTitle: "Места в коде: дней установок (установок)",
    daysTitle: "По дням: установок",
  },
  crashes: {
    title: "Падения",
    note: "Одинаковые падения на одной установке за сутки по UTC приходят одним событием со счётчиком, а «Раз» складывает счётчики. Текст ошибки не приходит: у падения Rust есть только файл и строка в наших исходниках, у ошибки окна только её тип и позиции в собранном файле. Строки в src по этим позициям показывает scripts/crash-source.mjs с картами исходников той же версии.",
    column: "Где",
    last: "Последний раз",
    panic: "Падение Rust",
    otherPlace: "место неизвестно",
    otherType: "другой тип",
    noFrames: "без стека",
  },
  stability: {
    title: "Стабильность версий",
    note: "По версии, которая была у установки, когда она прислала событие. Установка, приславшая только выключение статистики, не считается: о падениях она не скажет.",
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
    note: "После выключения установка присылает только это событие и больше ничего.",
    where: "Где",
    step: "Дошли до",
    nothing: "ничего не известно",
  },
  losses: {
    title: "Отброшено сервером",
    note: "Только подписанные пачки. Событие считается по первой проверке, которую не прошло; пачка, отвергнутая целиком, считается раз в сутки.",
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
  look: {
    installs: "Установки, сообщившие вид",
    note: "Вид сообщают версии 0.20.0 и новее, раз в день. Каждая установка считается один раз, по последнему сообщению за период.",
    styles: "Стиль",
    style: "Стиль",
    palettes: "Палитра Calm",
    palette: "Палитра",
    palettesNote: "Только установки на стиле Calm.",
    themes: "Тема",
    theme: "Тема",
    widgets: "Виджет на рабочем столе",
    widget: "Вид",
    widgetsNote: "Только установки, у которых виджет был на рабочем столе за период.",
    soundsOn: "Тихие звуки включены",
    switches: {
      title: "Смена стиля",
      note: "Новые установки впервые запущены за период и начинают с Calm. Обновившимся за период показали карточку о Calm. Смена стиля считается, когда бы она ни произошла; «через карточку» значит после нажатия «Открыть настройки» в ней.",
      column: "Группа",
      fresh: "Новые установки на 0.20.0 и новее",
      leftCalm: "из них ушли с Calm",
      shown: "Обновившиеся, увидели карточку о Calm",
      toCalm: "из них перешли на Calm",
      viaCard: "из них через карточку",
    },
  },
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
    demo_closed: "Закрыли карточку входа",
    demo_used: "Попробовали примеры",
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
    look: "Внешний вид (раз в день)",
    calm_hint: "Карточка о Calm",
    task_created: "Создана задача",
    task_completed: "Отмечена задача",
    task_changed: "Изменена или удалена задача",
    tasks_panel_opened: "Открыта панель задач",
    tasks_state: "Задачи (раз в день)",
    pending_delete: "Ожидающее удаление и изменённая серия",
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
    settings_changed: { style: "стиль", language: "язык", widget: "виджет", ...ruStyles },
    look: {
      ...ruStyles,
      yellow: "Жёлтая",
      scarlet: "Алая",
      violet: "Фиолетовая",
      system: "Тема как в системе",
      light: "Светлая тема",
      dark: "Тёмная тема",
      on: "Звуки включены",
      off: "Звуки выключены",
      full: "Полный виджет",
      compact: "Компактный виджет",
    },
    calm_hint: { shown: "показана", open: "открыты настройки", close: "закрыта" },
    task_created: { task: "задача", subtask: "подзадача" },
    tasks_state: { none: "открытых нет", "1-9": "открытых 1–9", "10+": "открытых 10 и больше", tasks: "панель на задачах", calendars: "панель на календарях" },
    pending_delete: {
      dropped_after_split: "снято: серию разделили здесь",
      dropped_series_cut: "снято: серию обрезали в другом месте",
      sent_to_changed_series: "отправлено в изменённую серию",
    },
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
      update_install: "Установка обновления",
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
  counted: (at) => `Counted on ${dmy(at.slice(0, 10))} at ${clock(at)} UTC. The numbers are updated once an hour at most, while the day's share of database reads lasts.`,
  spent: "The day's share of database reads is spent, and this page has no numbers of today. Try again in a minute; if it stays closed, it opens after 00:00 UTC.",
  noData: "No data yet",
  unknown: "unknown",
  installs: "Installs",
  times: "Times",
  of: (part, whole) => `${part} of ${whole}`,
  none: "no data",
  menu: { label: "Sections", overview: "Overview", errors: "Errors", service: "Service", look: "Appearance" },
  periods: {
    label: "Period",
    today: "Today",
    days: (days) => `${days} days`,
    since: (day) => `since ${dmy(day)}`,
    window: (from, to) => `From ${dmy(from)} to ${dmy(to)}.`,
    todayWindow: "Today only: the UTC day is not over yet.",
    todayCompared: "Today is not over, while the day before counts in full.",
    previous: (from, to, value) => `${dmy(from)} to ${dmy(to)}: ${value}`,
    day: (day, value) => `${dmy(day)}: ${value}`,
    noComparison: (days, firstDay) => `No comparison with ${days === 1 ? "the day before" : `the ${days} days before`}: data is kept since ${dmy(firstDay)}.`,
    points: "pp",
  },
  duration: { day: "d", hour: "h", minute: "min", second: "s" },
  tiles: {
    active: "Active installs",
    fresh: "New installs",
    signedIn: "New installs that signed in",
    created: "New installs that created an event",
    stickiness: "Stickiness",
    stickinessNote: "active in a day out of active in 7 days, on average",
    withError: "Active installs with an error",
    withoutCrash: "Active installs without a crash",
    newKinds: "New kinds of error yesterday",
    newKindsNote: (day) => `${dmy(day)}, none alike in the 30 days before`,
  },
  funnel: {
    title: "From first launch to first event",
    note: "Installs first launched in the period. The later steps count whenever they happened; for the comparison with the period before, only until its end.",
    launched: "First launch",
    started: "Sign-in started",
    signedIn: "Signed in",
    created: "Created an event",
  },
  daily: {
    title: "Active installs by day",
    note: "Installs that sent any event that day other than turning statistics off. New ones were first launched that day.",
    fresh: "New",
    returning: "Returning",
  },
  retention: {
    title: "Still active after the first launch",
    note: (from) => `Installs first launched since ${dmy(from)}, by the week of their first launch. For today, 7 and 30 days the table shows the last 12 weeks. Share of those whose day N is over that were seen on that day or later.`,
    week: "Week",
    day1: "1 day",
    day7: "7 days",
    day30: "30 days",
  },
  versions: { title: "Versions", column: "Version" },
  languages: { title: "Languages", column: "Language" },
  countries: {
    title: "Countries",
    note: "Active installs, each by the country of its last event. The bars show the 20 largest countries, the legend counts them all. Updated from a version without statistics: no first launch on record, which also covers installs first launched more than 13 months ago.",
    column: "Country",
    fresh: "New in the period",
    earlier: "Installed earlier",
    legacy: "Updated from a version without statistics",
  },
  tasks: {
    title: "Google Tasks",
    note: (since, installs) =>
      `Data since ${since}, installs on ${since} or later: ${installs}. "Did something": created, completed or changed a task, or opened the tasks panel. "Have open tasks": by the latest daily state in the period, across all lists. Country: of the install's last event.`,
    active: "Active",
    acted: "Did something with tasks",
    open: "Have open tasks",
    all: "All countries",
  },
  packages: {
    title: "Installed from",
    column: "Source",
    names: { store: "Microsoft Store", installer: "Installer (.exe, .msi)" },
  },
  windows: { title: "Windows", column: "Release" },
  demo: { title: "Dismissed the card and tried the examples before first sign-in", column: "Outcome", joined: "Signed in later", unsigned: "Still signed out at the end of the period" },
  signInSteps: {
    title: "Sign-in steps",
    note: "Opening the page again counts every press, so compare installs. Asking a signed-in account for one more permission is not counted.",
    column: "Step",
  },
  failures: { title: "Sign-in failures", column: "Reason" },
  newEvents: {
    title: "New in 0.19.1",
    since: (installs) => `Data since 0.19.1, installs on 0.19.1 or later: ${installs}`,
    newSince: (installs) => `New installs on 0.19.1 or later: ${installs}`,
    window: { title: "Main window", opened: "Opened the window", trayOnly: "Tray only" },
    autostart: {
      title: "Start with Windows",
      note: "At most one start a UTC day per install: the first start of the day counts.",
      on: "Autostart on (at the last start)",
      startup: "Started with Windows",
      manual: "Started by hand",
    },
    clicks: { title: "Notification clicks", perInstall: "Per active install", open: "Event opened", join: "Join button", clickers: "Clicked" },
    wait: { title: "From first launch to events loaded", median: "Median", loaded: "Loaded the events" },
    edits: { title: "Event edits", changed: "Events changed (installs)", deleted: "Events deleted (installs)" },
  },
  errorDays: { title: "Install-days with an error", note: "An install counts once a day for each kind of error.", rare: "Rare kinds" },
  versionFilter: { label: "Version", all: "all versions", show: "Show" },
  errors: {
    title: "Errors",
    note: "Times adds up how often an error happened, Install-days count an install once a day. Only codes come in: what failed, the kind of error, the status and reason codes from Google, the cause and the place in our sources, never the text of the error.",
    column: "Error",
    days: "Install-days",
    place: "Place",
    versions: "Versions",
    otherStatus: "another status",
    otherReason: "another reason",
    noCause: "no cause on record",
    cause: "Cause",
    places: (count) => `places: ${count}`,
    last: "Last day",
    placesTitle: "Places in the code: install-days (installs)",
    daysTitle: "By day: installs",
  },
  crashes: {
    title: "Crashes",
    note: "The same crash on one install in one UTC day comes as one event with a counter, and Times adds the counters up. No error text comes in: a Rust panic has only the file and the line in our sources, a window error only its type and positions in the built file. scripts/crash-source.mjs turns those positions into lines in src with the source maps of that version.",
    column: "Where",
    last: "Last seen",
    panic: "Rust panic",
    otherPlace: "place unknown",
    otherType: "another type",
    noFrames: "no stack",
  },
  stability: {
    title: "Stability of versions",
    note: "By the version an install had when it sent the event. An install that sent only that statistics were turned off is not counted: it can tell no crash.",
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
    note: "After turning it off an install sends this one event and nothing else.",
    where: "Where",
    step: "Got as far as",
    nothing: "nothing on record",
  },
  losses: {
    title: "Left out by the server",
    note: "Signed batches only. An event is counted by the first check it failed; a batch refused whole is counted once a day.",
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
  look: {
    installs: "Installs that told their look",
    note: "Versions 0.20.0 and later tell their look once a day. Each install counts once, by the last look it told in the period.",
    styles: "Style",
    style: "Style",
    palettes: "Calm palette",
    palette: "Palette",
    palettesNote: "Only the installs on the Calm style.",
    themes: "Theme",
    theme: "Theme",
    widgets: "Desktop widget",
    widget: "View",
    widgetsNote: "Only the installs that showed the desktop widget in the period.",
    soundsOn: "Quiet sounds on",
    switches: {
      title: "Style switches",
      note: "New installs were first launched in the period and start on Calm. Updated installs were shown the card about Calm in the period. A switch counts whenever it happened; “through the card” means after “Open Settings” was pressed in it.",
      column: "Group",
      fresh: "New installs on 0.20.0 or later",
      leftCalm: "of them left Calm",
      shown: "Updated installs shown the card about Calm",
      toCalm: "of them moved to Calm",
      viaCard: "of them through the card",
    },
  },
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
    demo_closed: "Sign-in card dismissed",
    demo_used: "Tried the examples",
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
    look: "Appearance (once a day)",
    calm_hint: "Card about Calm",
    task_created: "Task created",
    task_completed: "Task completed",
    task_changed: "Task changed or deleted",
    tasks_panel_opened: "Tasks panel opened",
    tasks_state: "Tasks (once a day)",
    pending_delete: "Pending deletion and a changed series",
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
    settings_changed: { style: "style", language: "language", widget: "widget", ...enStyles },
    look: {
      ...enStyles,
      yellow: "Yellow",
      scarlet: "Scarlet",
      violet: "Violet",
      system: "System theme",
      light: "Light theme",
      dark: "Dark theme",
      on: "Sounds on",
      off: "Sounds off",
      full: "Full widget",
      compact: "Compact widget",
    },
    calm_hint: { shown: "shown", open: "Settings opened", close: "closed" },
    task_created: { task: "task", subtask: "subtask" },
    tasks_state: { none: "none open", "1-9": "1–9 open", "10+": "10 or more open", tasks: "panel on tasks", calendars: "panel on calendars" },
    pending_delete: {
      dropped_after_split: "dropped: series split here",
      dropped_series_cut: "dropped: series cut elsewhere",
      sent_to_changed_series: "sent to a changed series",
    },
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
      update_install: "Installing an update",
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
