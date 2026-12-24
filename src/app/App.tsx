import { combine } from "effector";
import { useUnit } from "effector-react";
import { useEffect, useRef, useState } from "react";
import { inTauri, subscribe } from "@/shared/api/bus";
import { isRtl, t } from "@/shared/i18n";
import { fromDateKey } from "@/shared/lib/date";
import { titleOf } from "@/shared/lib/title";
import { DEMO, INTRO_KEY } from "@/shared/api/demo";
import { splitRef } from "@/shared/api/ref";
import { draftFromJson } from "@/shared/api/google-events";
import type { EventsChanged } from "@/shared/api/changes";
import { readJson, writeJson } from "@/shared/lib/storage";
import { track } from "@/shared/telemetry";
import { $demo, $editingClient, $needsClient, clientEditCancelled, sessionLost, $signedIn, $status, $statusError, appStarted, statusRetryClicked } from "@/model/auth";
import { $editorOpen, draftOpened } from "@/model/editor";
import { quickFocusRequested } from "@/model/quick";
import { signInPanelRequested, tasksPanelRequested } from "@/model/sidebar";
import { openTaskRequested, taskOpened } from "@/model/tasks";
import { taskSavedElsewhere, tasksSyncDue, tasksWindowShown } from "@/model/tasks-reading";
import { tasksShareAsked } from "@/model/tasks-shared";
import type { Task } from "@/shared/api/tasks";
import "@/model/reminders";
import { $savedTitle } from "@/model/saved";
import { scheduleAsked, windowsShown, type WindowsShown } from "@/model/schedule";
import type { ScheduleAsked } from "@/shared/api/schedule";
import { invoke } from "@/shared/api/invoke";
import "@/model/look";
import "@/model/tasks-telemetry";
import type { EventDraft } from "@/shared/api/types";
import { $actionError, $loadError, $loading, actionErrorClosed, calendarsTouched, eventsChanged, refreshRequested, reloadRequested, rereadRequested } from "@/model/events";
import { retryClicked } from "@/model/sync";
import { followDisplay } from "@/model/display";
import { $offlineText } from "@/model/connection";
import {
  $view,
  dayOpened,
  minuteTicked,
  nextClicked,
  prevClicked,
  todayClicked,
  viewChanged,
} from "@/model/view";
import { AuthScreen } from "@/ui/AuthScreen";
import { eventElement } from "@/ui/eventElement";
import { useEventKeys } from "./useEventKeys";
import { ErrorBoundary } from "@/ui/ErrorBoundary";
import { EventEditor } from "@/ui/EventEditor";
import { CommandMenu } from "@/ui/CommandMenu";
import { UndoToast } from "@/ui/UndoToast";
import { TaskDragLayer } from "@/ui/TaskDragLayer";
import { Welcome } from "@/ui/Welcome";
import { RateCard } from "@/ui/RateCard";
import { CalmHint } from "@/ui/CalmHint";
import { KoreanHint } from "@/ui/KoreanHint";
import { UpdateCard } from "@/ui/UpdateCard";
import { StatsNotice } from "@/ui/StatsNotice";
import { Shortcuts } from "@/ui/Shortcuts";
import { MonthView } from "@/ui/MonthView";
import { ScheduleView } from "@/ui/ScheduleView";
import { Sidebar } from "@/ui/Sidebar";
import { TimeGrid } from "@/ui/TimeGrid";
import { Told } from "@/ui/Told";
import { Toolbar } from "@/ui/Toolbar";
import { isTyping } from "@/ui/isTyping";
import { openTaskIsValid } from "@/ui/openTaskIsValid";
import s from "./App.module.css";

const AUTO_REFRESH_MS = 5 * 60_000;

/** signed in, or looking at the examples */
const $ready = combine($signedIn, $demo, (signedIn, demo) => signedIn || demo);

/** Timers, messages of the other windows and refresh on returning to the window. The widget, the tray agenda and the
 *  reminders live on them, so they go on when the calendar itself fails to draw */
const Background = () => {
  const [signedIn, demo] = useUnit([$ready, $demo]);
  const [start, tick, refresh] = useUnit([appStarted, minuteTicked, refreshRequested]);
  const [openDay, openDraft, reload, reread, touched, written] = useUnit([dayOpened, draftOpened, reloadRequested, rereadRequested, calendarsTouched, eventsChanged]);
  const [savedElsewhere, shareTasks, openTask, openTasks, showOpenTask] = useUnit([
    taskSavedElsewhere,
    tasksShareAsked,
    taskOpened,
    tasksPanelRequested,
    openTaskRequested,
  ]);
  const [showWindows, shareSchedule] = useUnit([windowsShown, scheduleAsked]);
  const recheck = useUnit(sessionLost);
  const revealSignIn = useUnit(signInPanelRequested);
  const [syncTasks, windowShown] = useUnit([tasksSyncDue, tasksWindowShown]);

  useEffect(() => start(), [start]);

  // widget asks to open a specific day
  useEffect(() => {
    const fromQuery = new URLSearchParams(window.location.search).get("date");
    if (fromQuery) openDay(fromDateKey(fromQuery));
    const offAuth = subscribe<{ expired?: boolean }>("auth-changed", (payload) => { if (payload?.expired) recheck(); });
    const offSignIn = demo ? subscribe("open-sign-in", () => revealSignIn()) : undefined;
    const offDate = subscribe<{ date: string }>("open-date", ({ date }) => openDay(fromDateKey(date)));
    // Ctrl+Enter in the widget input: open the form with filled fields
    const offDraft = subscribe<EventDraft>("open-draft", (sent) => {
      const draft = draftFromJson(sent);
      if ((splitRef(draft.calendarId).account === DEMO) !== demo) return;
      openDay(fromDateKey(draft.startDate));
      openDraft(draft);
    });
    // an event was created from the widget or quick add, or the settings that change what is loaded
    const offChanged = subscribe<{ calendarId?: string }>("events-changed", (p) => {
      if (!p?.calendarId) return reload();
      touched({ calendarIds: [p.calendarId] });
      reread();
    });
    const offWritten = subscribe<EventsChanged>("events-written", written);
    // the events for the widget and the tray agenda are read here, while one of them is on screen
    const offShown = subscribe<WindowsShown>("windows-shown", showWindows, () => {
      if (inTauri) void invoke("ask_shown_windows");
    });
    const offAsked = subscribe<ScheduleAsked>("events-asked", shareSchedule);
    const offRefresh = subscribe("refresh-asked", () => refresh());
    // a task was ticked off in the widget or the tray agenda, or one of them asks for its tasks or to show a task
    const offTasks = subscribe<{ task?: Task }>("tasks-changed", (p) => p.task && (p.task.account === DEMO) === demo && savedElsewhere(p.task));
    const offShare = subscribe("tasks-asked", () => shareTasks());
    const offOpenTasks = subscribe<{ key?: string }>("open-tasks", ({ key }) => (!key ? openTasks() : openTaskIsValid() ? openTask(key) : showOpenTask()));
    // second time zone, week numbers, holidays changed in the settings window
    const offDisplay = followDisplay();
    return () => {
      offDisplay();
      offAuth();
      offSignIn?.();
      offDate();
      offDraft();
      offChanged();
      offWritten();
      offShown();
      offAsked();
      offRefresh();
      offTasks();
      offShare();
      offOpenTasks();
    };
  }, [openDay, openDraft, reload, refresh, reread, touched, written, showWindows, shareSchedule, savedElsewhere, shareTasks, openTask, openTasks, showOpenTask, demo, revealSignIn, recheck]);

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
    // the tasks decide themselves whether it is time: Google limits their requests, they are read once an hour
    const interval = window.setInterval(() => {
      last = Date.now();
      refresh();
      syncTasks();
    }, AUTO_REFRESH_MS);
    window.addEventListener("focus", onShown);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", onShown);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [signedIn, refresh, syncTasks, windowShown]);

  return null;
};

const useHotkeys = (signedIn: boolean, editorOpen: boolean) => {
  const [prev, next, today, setView, create] = useUnit([
    prevClicked,
    nextClicked,
    todayClicked,
    viewChanged,
    quickFocusRequested,
  ]);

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
      // a card or a window is open over the calendar: the keys belong to it
      if (document.querySelector('[role="dialog"]')) return;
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

const SignInCard = ({ onClose }: { onClose: () => void }) => {
  const needsClient = useUnit($needsClient);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return (
    <div className={s.overlay} role="dialog" aria-modal="true" aria-label={t.auth.signIn}>
      <div className={s.signIn}>
        <div className={s.intro}>
          <button autoFocus={!needsClient} type="button" className={s.close} aria-label={t.common.close} onClick={onClose}>×</button>
          <AuthScreen />
        </div>
        <UpdateCard />
        <StatsNotice />
      </div>
    </div>
  );
};

const SavedTold = () => {
  const title = useUnit($savedTitle);
  return <Told text={title === null ? "" : t.editor.saved(titleOf({ title }))} />;
};

const Screen = () => {
  const [status, statusError, ready, view, editorOpen, actionError, loadError, offline] = useUnit([
    $status,
    $statusError,
    $ready,
    $view,
    $editorOpen,
    $actionError,
    $loadError,
    $offlineText,
  ]);
  const [demo, editing, cancelEdit] = useUnit([$demo, $editingClient, clientEditCancelled]);
  const [dismissed, dismiss] = useState(() => readJson(INTRO_KEY, false));
  const intro = demo && (!dismissed || editing);
  const bar = useRef<HTMLButtonElement>(null);
  const introShown = useRef(intro);
  useEffect(() => {
    if (introShown.current && !intro) (document.querySelector<HTMLElement>("[data-event-card] input") ?? bar.current)?.focus();
    introShown.current = intro;
  }, [intro]);
  const closeIntro = () => {
    if (editing) cancelEdit();
    else track("demo_closed", {});
    dismiss(true);
    writeJson(INTRO_KEY, true);
  };
  useHotkeys(ready, editorOpen || intro);
  useEventKeys(ready);

  if (statusError && !ready) return <StatusFailed message={statusError} />;
  if (!status) return <div className={s.splash} />;
  if (!ready)
    return (
      <div className={s.signIn}>
        <AuthScreen />
        <UpdateCard />
        <StatsNotice />
      </div>
    );

  return (
    <>
      <div className={s.app} inert={intro}>
        <Sidebar intro={intro} />
        <main className={s.main}>
          <Toolbar />
          {demo && (
            <button ref={bar} type="button" className={s.demo} onClick={() => dismiss(false)}>
              {t.demo.label} · {t.auth.signIn}
            </button>
          )}
          {actionError && <ActionErrorBar text={actionError} />}
          {intro ? null : loadError ? <Banner text={loadError} /> : offline && <Banner text={offline} />}
          <div className={s.view} data-focus-view="">{view === "month" ? <MonthView /> : view === "agenda" ? <ScheduleView /> : <TimeGrid />}</div>
        </main>
        <EventEditor />
        <SavedTold />
        <UndoToast />
        <TaskDragLayer />
        {!demo && <><Welcome /><RateCard /><CalmHint /><KoreanHint /></>}
        {!intro && <><UpdateCard /><StatsNotice /><CommandMenu /><Shortcuts /></>}
      </div>
      {intro && <SignInCard onClose={closeIntro} />}
    </>
  );
};

export const App = () => (
  <>
    <Background />
    <ErrorBoundary>
      <Screen />
    </ErrorBoundary>
  </>
);
