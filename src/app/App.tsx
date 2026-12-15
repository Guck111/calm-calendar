import { useUnit } from "effector-react";
import { useEffect } from "react";
import { subscribe } from "../shared/api/bus";
import { isRtl, t } from "../shared/i18n";
import { fromDateKey } from "../shared/lib/date";
import { $signedIn, $status, $statusError, appStarted, statusRetryClicked } from "../model/auth";
import { $editorOpen, draftOpened } from "../model/editor";
import { quickFocusRequested } from "../model/quick";
import { tasksPanelRequested } from "../model/sidebar";
import { openTaskRequested, taskOpened, taskSavedElsewhere, tasksShareAsked, tasksSyncDue, tasksWindowShown } from "../model/tasks";
import type { Task } from "../shared/api/tasks";
import "../model/reminders";
import "../model/look";
import "../model/tasks-telemetry";
import type { EventDraft } from "../shared/api/types";
import { $actionError, $loadError, $loading, actionErrorClosed, refreshRequested, reloadRequested } from "../model/events";
import { retryClicked } from "../model/sync";
import { followDisplay } from "../model/display";
import { $offlineText } from "../model/connection";
import {
  $view,
  dayOpened,
  minuteTicked,
  nextClicked,
  prevClicked,
  todayClicked,
  viewChanged,
} from "../model/view";
import { AuthScreen } from "../ui/AuthScreen";
import { eventElement, useEventKeys } from "./useEventKeys";
import { EventEditor } from "../ui/EventEditor";
import { CommandMenu } from "../ui/CommandMenu";
import { UndoToast } from "../ui/UndoToast";
import { TaskDragLayer } from "../ui/TaskDragLayer";
import { Welcome } from "../ui/Welcome";
import { RateCard } from "../ui/RateCard";
import { CalmHint } from "../ui/CalmHint";
import { UpdateCard } from "../ui/UpdateCard";
import { StatsNotice } from "../ui/StatsNotice";
import { Shortcuts } from "../ui/Shortcuts";
import { MonthView } from "../ui/MonthView";
import { ScheduleView } from "../ui/ScheduleView";
import { Sidebar } from "../ui/Sidebar";
import { TimeGrid } from "../ui/TimeGrid";
import { Toolbar } from "../ui/Toolbar";
import { isTyping } from "../ui/isTyping";
import { openTaskIsValid } from "../ui/openTaskIsValid";
import s from "./App.module.css";

const AUTO_REFRESH_MS = 5 * 60_000;
/** Google limits the Tasks requests of the whole app a day: the tasks are read far less often than the events */
const TASKS_SYNC_MS = 60 * 60_000;


/** Timers, refresh on returning to the window, and hotkeys */
const useAppEffects = (signedIn: boolean, editorOpen: boolean) => {
  const [start, tick, refresh] = useUnit([appStarted, minuteTicked, refreshRequested]);
  const [prev, next, today, setView, create] = useUnit([
    prevClicked,
    nextClicked,
    todayClicked,
    viewChanged,
    quickFocusRequested,
  ]);

  const [openDay, openDraft, reload] = useUnit([dayOpened, draftOpened, reloadRequested]);
  const [savedElsewhere, shareTasks, openTask, openTasks, showOpenTask] = useUnit([
    taskSavedElsewhere,
    tasksShareAsked,
    taskOpened,
    tasksPanelRequested,
    openTaskRequested,
  ]);
  const [syncTasks, windowShown] = useUnit([tasksSyncDue, tasksWindowShown]);

  useEffect(() => start(), [start]);

  // widget asks to open a specific day
  useEffect(() => {
    const fromQuery = new URLSearchParams(window.location.search).get("date");
    if (fromQuery) openDay(fromDateKey(fromQuery));
    const offDate = subscribe<{ date: string }>("open-date", ({ date }) => openDay(fromDateKey(date)));
    // Ctrl+Enter in the widget input: open the form with filled fields
    const offDraft = subscribe<EventDraft>("open-draft", (draft) => {
      openDay(fromDateKey(draft.startDate));
      openDraft(draft);
    });
    // event was created from the widget
    const offChanged = subscribe<{ from?: string }>("events-changed", (p) => p?.from !== "main" && reload());
    // a task was ticked off in the widget or the tray agenda, or one of them asks for its tasks or to show a task
    const offTasks = subscribe<{ task?: Task }>("tasks-changed", (p) => p?.task && savedElsewhere(p.task));
    const offShare = subscribe("tasks-asked", () => shareTasks());
    const offOpenTasks = subscribe<{ key?: string }>("open-tasks", ({ key }) => (!key ? openTasks() : openTaskIsValid() ? openTask(key) : showOpenTask()));
    // second time zone, week numbers, holidays changed in the settings window
    const offDisplay = followDisplay();
    return () => {
      offDisplay();
      offDate();
      offDraft();
      offChanged();
      offTasks();
      offShare();
      offOpenTasks();
    };
  }, [openDay, openDraft, reload, savedElsewhere, shareTasks, openTask, openTasks]);

  useEffect(() => {
    // tick exactly at the minute boundary so the "now" line doesn't lag
    let interval: number | undefined;
    const timeout = window.setTimeout(() => {
      tick(new Date());
      interval = window.setInterval(() => tick(new Date()), 60_000);
    }, 60_000 - (Date.now() % 60_000));
    return () => {
      window.clearTimeout(timeout);
      window.clearInterval(interval);
    };
  }, [tick]);

  useEffect(() => {
    if (!signedIn) return;
    let last = Date.now();
    const maybeRefresh = () => {
      if (Date.now() - last < 30_000) return;
      last = Date.now();
      refresh();
    };
    const onShown = () => {
      maybeRefresh();
      windowShown();
    };
    const onVisible = () => document.visibilityState === "visible" && onShown();
    const interval = window.setInterval(() => {
      last = Date.now();
      refresh();
    }, AUTO_REFRESH_MS);
    const tasksInterval = window.setInterval(() => syncTasks(), TASKS_SYNC_MS);
    window.addEventListener("focus", onShown);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(interval);
      window.clearInterval(tasksInterval);
      window.removeEventListener("focus", onShown);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [signedIn, refresh, syncTasks, windowShown]);

  useEffect(() => {
    if (!signedIn || editorOpen) return;
    const actions: Record<string, () => void> = {
      // in right-to-left, the left arrow goes forward, like the buttons
      ArrowLeft: () => (isRtl() ? next() : prev()),
      ArrowRight: () => (isRtl() ? prev() : next()),
      t: () => today(),
      d: () => setView("day"),
      w: () => setView("week"),
      m: () => setView("month"),
      a: () => setView("agenda"),
      n: () => create(),
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      // on a selected event, arrows move between events (useEventKeys), not between weeks
      if (e.key.startsWith("Arrow") && eventElement(e.target)) return;
      // e.code doesn't depend on the keyboard layout: works with Russian too
      const key = e.key.startsWith("Arrow") ? e.key : e.code.replace(/^Key/, "").toLowerCase();
      const action = actions[key];
      if (action) {
        e.preventDefault();
        action();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [signedIn, editorOpen, prev, next, today, setView, create]);
};

/** Bar above the calendar: load error or "offline", with a "Retry" button.
 *  Retry happens on its own anyway after 5 seconds, 15 seconds and a minute (model/sync) */
const Banner = ({ text }: { text: string }) => {
  const [loading, retry] = useUnit([$loading, retryClicked]);
  return (
    <div className={s.banner} role="status">
      <span>{text}</span>
      <button type="button" className={s.retry} onClick={() => retry()} disabled={loading}>
        {loading ? t.sync.retrying : t.sync.retry}
      </button>
    </div>
  );
};

/** Bar above the calendar: an action failed. Retrying the action is the user's call, so the bar only closes */
const ActionErrorBar = ({ text }: { text: string }) => {
  const close = useUnit(actionErrorClosed);
  return (
    <div className={s.banner} role="status">
      <span>{text}</span>
      <button type="button" className={s.retry} onClick={() => close()}>
        {t.common.close}
      </button>
    </div>
  );
};

/** Sign-in status couldn't be read on start: say so and offer to try again instead of a blank window */
const StatusFailed = ({ message }: { message: string }) => {
  const retry = useUnit(statusRetryClicked);
  return (
    <div className={s.splash}>
      <div className={s.statusFailed} role="alert">
        <strong>{t.errors.crashTitle}</strong>
        <span>{message}</span>
        <button type="button" className={s.retry} onClick={() => retry()}>
          {t.sync.retry}
        </button>
      </div>
    </div>
  );
};

export const App = () => {
  const [status, statusError, signedIn, view, editorOpen, actionError, loadError, offline] = useUnit([
    $status,
    $statusError,
    $signedIn,
    $view,
    $editorOpen,
    $actionError,
    $loadError,
    $offlineText,
  ]);
  useAppEffects(signedIn, editorOpen);
  useEventKeys(signedIn);

  if (!status) return statusError ? <StatusFailed message={statusError} /> : <div className={s.splash} />;
  if (!signedIn)
    return (
      <div className={s.signIn}>
        <AuthScreen />
        <UpdateCard />
        <StatsNotice />
      </div>
    );

  return (
    <div className={s.app}>
      <Sidebar />
      <main className={s.main}>
        <Toolbar />
        {actionError && <ActionErrorBar text={actionError} />}
        {loadError ? <Banner text={loadError} /> : offline && <Banner text={offline} />}
        <div className={s.view}>{view === "month" ? <MonthView /> : view === "agenda" ? <ScheduleView /> : <TimeGrid />}</div>
      </main>
      <EventEditor />
      <UndoToast />
      <TaskDragLayer />
      <Welcome />
      <RateCard />
      <CalmHint />
      <UpdateCard />
      <StatsNotice />
      <CommandMenu />
      <Shortcuts />
    </div>
  );
};
