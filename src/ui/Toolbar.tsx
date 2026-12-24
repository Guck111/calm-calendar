import { useUnit } from "effector-react";
import { t } from "@/shared/i18n";
import { $loading, refreshRequested } from "@/model/events";
import { tasksRefreshClicked } from "@/model/tasks-reading";
import { $cursor, $view, nextClicked, prevClicked, todayClicked, viewChanged } from "@/model/view";
import { formatWeekNumber, startOfWeek, viewTitle, viewYear, yearFirst, type ViewMode } from "@/shared/lib/date";
import { $weekNumbers } from "@/model/display";
import { createClicked } from "@/model/editor";
import { $sidebar, sidebarToggled } from "@/model/sidebar";
import { $uiSound, uiSoundToggled } from "@/model/ui-sound";
import { Button, cx } from "./Button";
import { choice, ChoiceGroup } from "./ChoiceGroup";
import { Search } from "./Search";
import { FreeSlotsButton } from "./FreeSlots";
import { SettingsButton } from "./SettingsButton";
import { ViewMenu } from "./ViewMenu";
import { useFitText } from "./useFitText";
import { ChevronLeft, ChevronRight, Panel, Plus, Refresh, Speaker, SpeakerOff } from "./icons";
import k from "./Key.module.css";
import s from "./Toolbar.module.css";

const VIEWS: { id: ViewMode; key: string }[] = [
  { id: "day", key: "D" },
  { id: "week", key: "W" },
  { id: "month", key: "M" },
  { id: "agenda", key: "A" },
];

export const Toolbar = () => {
  const [view, cursor, loading, weekNumbers, sidebar] = useUnit([$view, $cursor, $loading, $weekNumbers, $sidebar]);
  const [onSidebar, onCreate] = useUnit([sidebarToggled, createClicked]);
  const [sound, onSound] = useUnit([$uiSound, uiSoundToggled]);
  // in the "Week" and "Day" views the week number is in the title
  const week =
    weekNumbers && (view === "week" || view === "day") ? t.time.week(formatWeekNumber(startOfWeek(cursor))) : null;
  const title = viewTitle(view, cursor);
  const year = viewYear(view, cursor);
  const [yearBefore, yearAfter] = yearFirst() ? [year, null] : [null, year];
  const titleRef = useFitText<HTMLHeadingElement>(`${title} ${year} ${week}`);
  const [onPrev, onNext, onToday, onView, onRefresh, onRefreshTasks] = useUnit([
    prevClicked,
    nextClicked,
    todayClicked,
    viewChanged,
    refreshRequested,
    tasksRefreshClicked,
  ]);

  return (
    <header className={s.bar}>
      <Button
        variant="ghost"
        icon
        onClick={() => onSidebar()}
        title={t.toolbar.sidebar}
        aria-label={t.toolbar.sidebar}
        aria-expanded={sidebar.shown}
        aria-controls="sidebar"
      >
        <Panel />
      </Button>
      {/* the Create button is in the side panel: without the panel it moves here */}
      {!sidebar.shown && (
        <Button variant="ghost" icon onClick={() => onCreate()} title={t.common.newEvent} aria-label={t.common.newEvent}>
          <Plus />
        </Button>
      )}
      <button type="button" className={cx(k.key, k.glass, s.today)} onClick={() => onToday()} title={t.toolbar.todayTitle}>
        {t.common.today}
      </button>
      <div className={s.nav}>
        <Button variant="ghost" icon onClick={() => onPrev()} title={`${t.toolbar.back} (←)`} aria-label={t.toolbar.back}>
          <ChevronLeft />
        </Button>
        <Button variant="ghost" icon onClick={() => onNext()} title={`${t.toolbar.forward} (→)`} aria-label={t.toolbar.forward}>
          <ChevronRight />
        </Button>
      </div>
      <h2 ref={titleRef} className={s.title}>
        {yearBefore && <span className={cx(s.sub, s.lead)}>{yearBefore}</span>}
        {title}
        {(yearAfter || week) && (
          <>
            {" "}
            <span className={s.sub}>
              {yearAfter}
              {week && <span className={s.week}>{yearAfter ? ` · ${week}` : week}</span>}
            </span>
          </>
        )}
      </h2>
      <div className={s.spacer} />
      <Search />
      <Button
        variant="ghost"
        icon
        onClick={() => onSound(!sound)}
        title={t.settings.uiSounds}
        aria-label={t.settings.uiSounds}
        aria-pressed={sound}
        className={cx(s.sound, sound && s.soundOn)}
      >
        {sound ? <Speaker /> : <SpeakerOff />}
      </Button>
      <FreeSlotsButton />
      <Button
        variant="ghost"
        icon
        onClick={() => {
          onRefresh();
          onRefreshTasks();
        }}
        title={t.toolbar.refresh}
        aria-label={t.toolbar.refresh}
        className={cx(loading && s.spinning)}
      >
        <Refresh />
      </Button>
      <SettingsButton />
      <ChoiceGroup className={s.segmented} role="tablist" aria-label={t.toolbar.view}>
        {VIEWS.map((v) => (
          <button
            type="button"
            key={v.id}
            {...choice("tab", view === v.id)}
            className={cx(s.segment, view === v.id && cx(k.key, s.active))}
            onClick={() => onView(v.id)}
            title={`${t.toolbar.views[v.id]} (${v.key})`}
          >
            {t.toolbar.views[v.id]}
          </button>
        ))}
      </ChoiceGroup>
      <ViewMenu className={s.viewMenu} views={VIEWS} value={view} onChange={onView} />
    </header>
  );
};
