import { useUnit } from "effector-react";
import { t } from "@/shared/i18n";
import { useEffect, useRef, useState } from "react";
import { AuthScreen } from "./AuthScreen";
import { $demo, $accounts, $authError, $calendarAccessMissing, $calendarAccessUnderAddAccount, $signingIn, signInClicked, signOutClicked } from "@/model/auth";
import type { Calendar } from "@/shared/api/types";
import { $calendarsWithVisibility, $writableCalendars, calendarToggled } from "@/model/calendars";
import { createClicked, draftOpened } from "@/model/editor";
import { quickCreateFx, quickFocusRequested } from "@/model/quick";
import { $sidebar, $sidebarMode, sidebarClosed, sidebarModeChanged, type SidebarMode } from "@/model/sidebar";
import { openTaskRequested } from "@/model/tasks";
import { choice, ChoiceGroup } from "./ChoiceGroup";
import { ConfirmButton } from "./ConfirmButton";
import { openTaskIsValid } from "./openTaskIsValid";
import { TaskPanel } from "./TaskPanel";
import { QuickAdd, type QuickAddHandle } from "./QuickAdd";
import { SignInActions } from "./SignInActions";
import { MissingCalendarAccess, PanelHidden } from "./MissingCalendarAccess";
import { $cursor, $range, $today, $view, dateSelected } from "@/model/view";
import { $weekNumbers } from "@/model/display";
import { $lastSynced, syncedText } from "@/model/sync";
import { $updateVersion } from "@/model/update";
import { soundPlayed } from "@/model/ui-sound";
import { $offlineText } from "@/model/connection";
import { $loadError } from "@/model/events";
import { $tier, tierLabel } from "@/model/license";
import {
  formatDayNumber,
  formatFullDate,
  formatWeekNumber,
  addMonths,
  formatMonthYear,
  isSameDay,
  isSameMonth,
  monthGrid,
  startOfMonth,
  weekdayLabels,
} from "@/shared/lib/date";
import { Button, cx } from "./Button";
import { CalendarDays, ChevronLeft, ChevronRight, Plus, Tasks } from "./icons";
import k from "./Key.module.css";
import s from "./Sidebar.module.css";
import { useLayer } from "./layers";
import { UpdateButton } from "./UpdateButton";


const MiniMonth = () => {
  const [cursor, today, range, view, select, weekNumbers] = useUnit([
    $cursor,
    $today,
    $range,
    $view,
    dateSelected,
    $weekNumbers,
  ]);
  // the mini calendar pages by itself, but catches up with the main view when it changes
  const [month, setMonth] = useState(() => startOfMonth(cursor));
  // the same month is kept as is: a new object would redraw the mini calendar once more on every date pick
  useEffect(() => setMonth((m) => (isSameMonth(m, cursor) ? m : startOfMonth(cursor))), [cursor]);
  const inRange = (d: Date) => view !== "month" && view !== "day" && d >= range.start && d < range.end;
  const picked = (d: Date) => view === "day" && isSameDay(d, cursor);

  return (
    <section className={s.mini}>
      <div className={s.miniHead}>
        <span aria-live="polite">{formatMonthYear(month)}</span>
        <div>
          <Button variant="ghost" icon onClick={() => setMonth(addMonths(month, -1))} aria-label={t.common.prevMonth}>
            <ChevronLeft size={14} />
          </Button>
          <Button variant="ghost" icon onClick={() => setMonth(addMonths(month, 1))} aria-label={t.common.nextMonth}>
            <ChevronRight size={14} />
          </Button>
        </div>
      </div>
      <div className={cx(s.miniGrid, weekNumbers && s.withWeeks)}>
        {weekNumbers && <span className={s.miniWeekday} />}
        {weekdayLabels("narrow").map((d, i) => (
          <span key={i} className={s.miniWeekday}>
            {d}
          </span>
        ))}
        {monthGrid(month).flatMap((d, i, days) => [
          ...(weekNumbers && i % 7 === 0
            ? [
                <span key={`w${d.getTime()}`} className={s.weekNo} title={t.time.week(formatWeekNumber(d))}>
                  {formatWeekNumber(d)}
                </span>,
              ]
            : []),
          <button
            type="button"
            key={d.getTime()}
            className={cx(
              s.miniDay,
              !isSameMonth(d, month) && s.outside,
              inRange(d) && s.inRange,
              inRange(d) && (i % 7 === 0 || !inRange(days[i - 1])) && s.rangeStart,
              inRange(d) && (i % 7 === 6 || !inRange(days[i + 1])) && s.rangeEnd,
              picked(d) && !isSameDay(d, today) && s.picked,
              isSameDay(d, today) && s.today,
            )}
            onClick={() => select(d)}
            // aria-current has one value: of the open day that is today the name says the second thing
            aria-label={picked(d) && isSameDay(d, today) ? `${formatFullDate(d)}, ${t.common.today}` : formatFullDate(d)}
            aria-current={picked(d) || (isSameDay(d, today) ? "date" : undefined)}
          >
            {formatDayNumber(d)}
          </button>,
        ])}
      </div>
    </section>
  );
};

const CalendarRow = ({ c, toggle }: { c: Calendar & { visible: boolean }; toggle: (id: string) => void }) => (
  <label className={cx(s.calendar, !c.visible && s.off)} title={c.name}>
    <input type="checkbox" checked={c.visible} onChange={() => toggle(c.id)} style={{ accentColor: c.color }} />
    <span
      className={cx(s.swatch, c.visible && s.lit)}
      style={{ background: c.visible ? c.color : "transparent", borderColor: c.color, color: c.color }}
    />
    <span className={s.name}>{c.name}</span>
  </label>
);

/** "Sign out" asks a second time: sign-out revokes access right away, and signing in again means the Google window again.
 *  The question disappears if focus leaves the button or after a wait */
const SignOutButton = ({ email, onConfirm }: { email: string; onConfirm: () => void }) => (
  <ConfirmButton
    label={t.sidebar.signOut}
    question={t.accounts.confirmSignOut}
    onConfirm={onConfirm}
    className={s.signOut}
    askingClassName={s.asking}
    title={t.accounts.signOutTitle(email)}
  />
);

/** Calendars or tasks under the mini month: two icons, as in the macOS calendar */
const ModeSwitch = () => {
  const [mode, change, play, showOpenTask] = useUnit([$sidebarMode, sidebarModeChanged, soundPlayed, openTaskRequested]);
  const pick = (id: SidebarMode) => {
    if (id === mode) return;
    if (!openTaskIsValid()) return showOpenTask();
    change(id);
    play("switch");
  };
  const tab = (id: SidebarMode, label: string, icon: React.ReactNode) => (
    <button
      type="button"
      {...choice("tab", mode === id)}
      aria-label={label}
      title={label}
      className={cx(s.modeTab, mode === id && cx(k.key, s.modeOn))}
      onClick={() => pick(id)}
    >
      {icon}
    </button>
  );
  return (
    <div className={s.modeRow}>
      <h3 className={s.heading}>{mode === "tasks" ? t.tasks.title : t.sidebar.calendars}</h3>
      <ChoiceGroup className={s.modes} role="tablist" aria-label={`${t.tasks.calendarsTab}, ${t.tasks.title}`}>
        {tab("calendars", t.tasks.calendarsTab, <CalendarDays size={14} />)}
        {tab("tasks", t.tasks.title, <Tasks size={14} />)}
      </ChoiceGroup>
    </div>
  );
};

/** Calendars by account: each account has its own header with the email and "Sign out" */
const CalendarList = () => {
  const [calendars, accounts, toggle, signOut, signIn, signingIn] = useUnit([
    $calendarsWithVisibility,
    $accounts,
    calendarToggled,
    signOutClicked,
    signInClicked,
    $signingIn,
  ]);
  const holidays = calendars.filter((c) => c.holiday);
  const feeds = calendars.filter((c) => c.feed);
  return (
    <section className={s.calendars} aria-label={t.sidebar.calendars}>
      {accounts.map((a) => (
        <div key={a.email} className={s.group} role="group" aria-label={a.email}>
          <div className={s.groupHead}>
            <span className={s.email} title={a.email}>
              {a.email}
            </span>
            <SignOutButton email={a.email} onConfirm={() => signOut(a.email)} />
          </div>
          {a.signedIn ? (
            calendars
              .filter((c) => c.account === a.email && !c.holiday)
              .map((c) => <CalendarRow key={c.id} c={c} toggle={toggle} />)
          ) : (
            <p className={s.expired}>
              {t.accounts.expired}{" "}
              <button type="button" className={s.link} onClick={() => signIn()} disabled={signingIn}>
                {t.accounts.signInAgain}
              </button>
            </p>
          )}
        </div>
      ))}
      {holidays.length > 0 && (
        <div className={s.group} role="group" aria-label={t.sidebar.holidays}>
          <div className={s.groupHead}>
            <span className={s.email}>{t.sidebar.holidays}</span>
          </div>
          {holidays.map((c) => (
            <CalendarRow key={c.id} c={c} toggle={toggle} />
          ))}
        </div>
      )}
      {feeds.length > 0 && (
        <div className={s.group} role="group" aria-label={t.sidebar.feeds}>
          <div className={s.groupHead}>
            <span className={s.email}>{t.sidebar.feeds}</span>
          </div>
          {feeds.map((c) => (
            <CalendarRow key={c.id} c={c} toggle={toggle} />
          ))}
        </div>
      )}
    </section>
  );
};

const AddAccount = () => {
  const [signIn, signingIn, error, missing, here, synced, offline, loadError, update] = useUnit([
    signInClicked,
    $signingIn,
    $authError,
    $calendarAccessMissing,
    $calendarAccessUnderAddAccount,
    $lastSynced,
    $offlineText,
    $loadError,
    $updateVersion,
  ]);
  const add = useRef<HTMLButtonElement>(null);
  return (
    <div className={s.account}>
      {(synced !== null || update !== null) && (
        <div className={s.status}>
          {synced !== null && (
            <p className={s.synced}>
              <span className={cx(s.dot, !offline && !loadError && s.fresh)} aria-hidden="true" />
              {syncedText(synced)}
            </p>
          )}
          <UpdateButton />
        </div>
      )}
      {!missing && error && <p className={s.error} role="alert">{error}</p>}
      {here ? (
        <MissingCalendarAccess startButton={add} />
      ) : (
        <button ref={add} type="button" className={s.add} onClick={() => signIn()} disabled={signingIn}>
          <Plus size={12} /> {signingIn ? t.auth.finishInBrowser : t.accounts.add}
        </button>
      )}
      {signingIn && <SignInActions startButton={add} />}
    </div>
  );
};

const PreviewUpdate = () => {
  const found = useUnit($updateVersion) !== null;
  return found && (
    <div className={s.account}>
      <div className={s.status}>
        <UpdateButton />
      </div>
    </div>
  );
};

const Brand = () => {
  const tier = useUnit($tier);
  return (
    <div className={s.brand}>
      <span className={s.brandName}>Calm Calendar</span>
      <span className={s.badge}>{tierLabel(tier)}</span>
    </div>
  );
};

const SidebarQuickAdd = () => {
  const [writable, create, expand] = useUnit([$writableCalendars, quickCreateFx, draftOpened]);
  const ref = useRef<QuickAddHandle>(null);
  // on the next frame: a hidden side panel is shown first
  useEffect(() => quickFocusRequested.watch(() => requestAnimationFrame(() => ref.current?.focus())), []);
  return (
    <QuickAdd
      ref={ref}
      calendars={writable}
      onCreate={async (draft) => {
        await create(draft);
      }}
      onExpand={(draft) => expand(draft)}
    />
  );
};

export const Sidebar = ({ intro = false }: { intro?: boolean }) => {
  const demo = useUnit($demo);
  const [create, { shown, over }, close, mode] = useUnit([createClicked, $sidebar, sidebarClosed, $sidebarMode]);
  const pulledOut = shown && over;

  const panel = useRef<HTMLElement>(null);
  // a card or a form is drawn over it
  useLayer(panel, close, { open: pulledOut, atBottom: true });

  return (
    <>
      {pulledOut && <div className={s.scrim} data-scrim="" onMouseDown={() => close()} />}
      <aside ref={panel} id="sidebar" data-holds-focus={pulledOut ? "" : undefined} className={cx(s.sidebar, !shown && s.hidden, over && s.over)}>
        <PanelHidden.Provider value={!shown}>
          <Brand />
          <button type="button" className={cx(k.key, k.accentGlass, s.create)} onClick={() => create()} title={t.common.newEvent}>
            <Plus /> {t.sidebar.create}
          </button>
          <SidebarQuickAdd />
          <MiniMonth />
          <div className={s.lists}>
            <ModeSwitch />
            {mode === "tasks" ? <TaskPanel /> : demo ? !intro && <AuthScreen compact /> : <CalendarList />}
          </div>
          {demo ? <PreviewUpdate /> : <AddAccount />}
        </PanelHidden.Provider>
      </aside>
    </>
  );
};
