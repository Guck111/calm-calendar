import { useUnit } from "effector-react";
import { t } from "@/shared/i18n";
import { titleOf } from "@/shared/lib/title";
import { useEffect, useRef, type KeyboardEvent } from "react";
import { $calendarById } from "@/model/calendars";
import { eventOpened } from "@/model/editor";
import {
  $query,
  $results,
  $searchProblem,
  $searching,
  queryChanged,
  searchClosed,
  searchFocusRequested,
  searchRequested,
} from "@/model/search";
import { dayOpened } from "@/model/view";
import type { CalendarEvent } from "@/shared/api/types";
import { formatShortDate, formatTime } from "@/shared/lib/date";
import { eventStyle } from "./eventColor";
import { cx } from "./Button";
import { isTyping } from "./isTyping";
import { useChoice } from "./useChoice";
import s from "./Search.module.css";
import { Told } from "./Told";

const DEBOUNCE_MS = 350;
const LIST_ID = "search-list";

export const Search = () => {
  const [query, results, problem, searching, byId] = useUnit([$query, $results, $searchProblem, $searching, $calendarById]);
  const [change, close, request, openDay, openEvent] = useUnit([
    queryChanged,
    searchClosed,
    searchRequested,
    dayOpened,
    eventOpened,
  ]);
  const input = useRef<HTMLInputElement>(null);
  const found = results ?? [];
  const choice = useChoice(LIST_ID, found.length);

  // search runs after a pause in typing
  useEffect(() => {
    const t = window.setTimeout(() => request(), DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [query, request]);

  // Ctrl+F or / — to the search input
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey && e.code === "KeyF") || (!isTyping(e.target) && e.key === "/")) {
        e.preventDefault();
        // a card or a window is open over the search
        if (document.querySelector('[role="dialog"]')) return;
        input.current?.focus();
        input.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => searchFocusRequested.watch(() => input.current?.focus()), []);

  const pick = (e: CalendarEvent) => {
    openDay(e.start);
    openEvent(e);
    close();
    input.current?.blur();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // the keys choose a word while Japanese or Chinese is typed
    if (e.nativeEvent.isComposing) return;
    choice.onArrow(e);
    if (e.key === "Escape") {
      close();
      input.current?.blur();
    }
    if (e.key === "Enter" && found.length > 0) pick(found[choice.current]);
  };
  const empty = searching ? t.search.searching : t.search.nothing;
  const told = (): string => {
    if (found.length > 0) return t.search.found(found.length);
    // a problem is an alert of its own
    return results === null || problem ? "" : empty;
  };

  return (
    <div className={s.search}>
      <input
        ref={input}
        className={s.input}
        value={query}
        onChange={(e) => {
          change(e.target.value);
          choice.restart();
        }}
        onKeyDown={onKeyDown}
        placeholder={t.search.placeholder}
        spellCheck={false}
        role="combobox"
        aria-label={t.search.label}
        aria-autocomplete="list"
        aria-expanded={found.length > 0}
        aria-controls={found.length > 0 ? LIST_ID : undefined}
        aria-activedescendant={choice.rowId}
      />
      <Told text={told()} />
      {results !== null && (
        <div className={s.results}>
          {problem && (
            <div className={s.empty} role="alert">
              {problem}
            </div>
          )}
          {found.length === 0 && !problem && (
            <div className={s.empty} aria-hidden="true">
              {empty}
            </div>
          )}
          {found.length > 0 && (
            <div id={LIST_ID} role="listbox" aria-label={t.search.label}>
              {found.map((e, i) => (
                <button
                  type="button"
                  key={e.key}
                  className={cx(s.item, i === choice.current && s.active)}
                  style={eventStyle(byId.get(e.calendarId), e)}
                  tabIndex={-1}
                  onClick={() => pick(e)}
                  role="option"
                  aria-selected={i === choice.current}
                  {...choice.row(i)}
                >
                  <span className={s.when}>
                    {formatShortDate(e.start)}
                    {!e.allDay && `, ${formatTime(e.start)}`}
                  </span>
                  <span className={s.title}>{titleOf(e)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
