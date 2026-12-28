// Command menu on Ctrl+K: jump to a date, create an event, search, change the view — from one keyboard input.
// The input is a combobox, commands are a listbox: arrows select, Enter runs, Esc closes.
import { useUnit } from "effector-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { t } from "@/shared/i18n";
import { titleOf } from "@/shared/lib/title";
import { $demo } from "@/model/auth";
import { $writableCalendars } from "@/model/calendars";
import { $editorOpen, $mode, $opened, createClicked, draftOpened, eventMoved, eventPatched } from "@/model/editor";
import { $events } from "@/model/events";
import { eventElement } from "./eventElement";
import type { CalendarEvent } from "@/shared/api/types";
import { queryChanged, searchFocusRequested, searchRequested } from "@/model/search";
import { shortcutsRequested } from "@/model/shortcuts";
import { welcomeRequested } from "@/model/welcome";
import { freeSlotsRequested } from "@/model/free";
import { saveTheme } from "@/shared/lib/theme";
import { dateSelected, todayClicked, viewChanged } from "@/model/view";
import { buildCommands, commandLabel, type Command } from "@/shared/lib/commands";
import { addDays, addMinutes, localTimeZone } from "@/shared/lib/date";
import { parseQuick, quickToDraft } from "@/shared/lib/quick";
import { tasksPanelRequested } from "@/model/sidebar";
import { cx } from "./Button";
import { isCovered, useLayer } from "./layers";
import { TitlePhrase } from "./TitlePhrase";
import { useChoice } from "./useChoice";
import s from "./CommandMenu.module.css";
import { Told } from "./Told";

const LIST_ID = "command-menu-list";

type DialogProps = {
  onClose: () => void;
  /** selected event that can be changed: its actions come first */
  subject: CalendarEvent | null;
  /** a window was open when the menu came over it */
  covering: boolean;
};

/** They would take the place of the open form, and what is typed in it would be lost */
const REPLACE_FORM: Command["kind"][] = ["new", "create"];
const AFTER_SIGN_IN: Command["kind"][] = ["welcome", "meet"];

/** without its place in the list: a save that closes the form under the menu puts commands above the chosen one */
const keyOf = (c: Command) => JSON.stringify(c);

const CommandDialog = ({ onClose, subject, covering }: DialogProps) => {
  const [text, setText] = useState("");
  /** the line Create could not take: there was no calendar to write to */
  const [refused, setRefused] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const [move, patch, showShortcuts, showWelcome, openFree, showTasks] = useUnit([
    eventMoved,
    eventPatched,
    shortcutsRequested,
    welcomeRequested,
    freeSlotsRequested,
    tasksPanelRequested,
  ]);
  const [writable, goTo, today, setView, create, openDraft, search, request, focusSearch] = useUnit([
    $writableCalendars,
    dateSelected,
    todayClicked,
    viewChanged,
    createClicked,
    draftOpened,
    queryChanged,
    searchRequested,
    searchFocusRequested,
  ]);
  const [demo, editorOpen, mode] = useUnit([$demo, $editorOpen, $mode]);
  const overForm = editorOpen && mode === "edit";
  const isOffered = ({ kind }: Command): boolean => {
    if (demo && AFTER_SIGN_IN.includes(kind)) return false;
    if (overForm && REPLACE_FORM.includes(kind)) return false;
    // the search is under the open window, as for "/" and Ctrl+F
    return !covering || kind !== "search";
  };
  const commands = buildCommands(
    text,
    new Date(),
    subject && { title: subject.title, allDay: subject.allDay, hasMeet: Boolean(subject.meeting) },
  ).filter(isOffered);
  const choice = useChoice(LIST_ID, text, commands.map(keyOf));
  const { current } = choice;

  useEffect(() => input.current?.focus(), []);
  const dialog = useRef<HTMLDivElement>(null);
  useLayer(dialog, onClose);

  const change = (c: Extract<Command, { kind: "tomorrow" | "later" | "meet" | "color" }>, event: CalendarEvent) => {
    switch (c.kind) {
      case "tomorrow":
        return move({ event, start: addDays(event.start, 1), end: addDays(event.end, 1) });
      case "later":
        return move({ event, start: addMinutes(event.start, 60), end: addMinutes(event.end, 60) });
      case "meet":
        return patch({ event, patch: { addMeet: true } });
      case "color":
        return patch({ event, patch: { colorId: c.colorId } });
    }
  };

  const run = (c: Command) => {
    // with no list yet, a calendar named in the line would be lost
    if (c.kind === "create" && !writable.length) return setRefused(text);
    onClose();
    switch (c.kind) {
      case "date":
        return goTo(c.date);
      case "today":
        return today();
      case "view":
        return setView(c.view);
      case "new":
        return create();
      case "shortcuts":
        return showShortcuts();
      case "free":
        return openFree();
      case "tasks":
        return showTasks();
      case "theme":
        return saveTheme(c.theme);
      case "welcome":
        return showWelcome();
      case "create": {
        // like Ctrl+Enter in quick add: the form with the parsed line
        const draft = quickToDraft(parseQuick(c.text, new Date(), writable), writable[0].id);
        return openDraft({ ...draft, timeZone: localTimeZone(), guests: [], addMeet: false, attachments: [] });
      }
      case "search":
        search(c.text);
        request();
        return focusSearch();
      case "tomorrow":
      case "later":
      case "meet":
      case "color":
        return subject && change(c, subject);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    choice.onArrow(e);
    if (e.key === "Enter") {
      e.preventDefault();
      if (commands[current]) run(commands[current]);
    }
  };

  return (
    <div className={s.backdrop} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={dialog} className={s.dialog} role="dialog" aria-modal="true" aria-label={t.commands.title}>
        <input
          ref={input}
          className={s.input}
          role="combobox"
          aria-label={t.commands.title}
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls={LIST_ID}
          aria-activedescendant={choice.rowId}
          placeholder={t.commands.placeholder}
          spellCheck={false}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <Told text={t.search.found(commands.length)} />
        {refused === text && !writable.length && <p className={s.error} role="alert">{t.errors.noWritableCalendar}</p>}
        {subject && <p className={s.subject}>{titleOf(subject)}</p>}
        <ul className={s.list} id={LIST_ID} role="listbox" aria-label={t.commands.title}>
          {commands.map((c, i) => (
            <li
              key={keyOf(c)}
              role="option"
              aria-label={commandLabel(c)}
              aria-selected={i === current}
              className={cx(s.item, "text" in c && s.phrase, i === current && s.active)}
              onClick={() => run(c)}
              {...choice.row(i)}
            >
              {c.kind === "create" || c.kind === "search" ? (
                <TitlePhrase phrase={t.commands[c.kind]} title={c.text} className={s.title} />
              ) : (
                commandLabel(c)
              )}
            </li>
          ))}
          {!commands.length && <li className={s.empty}>{t.commands.none}</li>}
        </ul>
      </div>
    </div>
  );
};

/** Ctrl+K in any layout (by key code) opens the menu, even from an input field */
export const CommandMenu = () => {
  const [over, setOver] = useState<Omit<DialogProps, "onClose"> | null>(null);
  const [events, opened, mode, writable] = useUnit([$events, $opened, $mode, $writableCalendars]);
  // fresh values for the key handler without recreating it
  // Stryker disable next-line ObjectLiteral: filled anew by the next line on every render
  const latest = useRef({ events, opened, mode, writable });
  latest.current = { events, opened, mode, writable };

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === "KeyK") {
        e.preventDefault();
        // selected event: the focused block or the open card; only what can be changed
        const { events: list, opened: shown, mode: shownAs, writable: own } = latest.current;
        // a form has fields of its own for a change of its event, and may be saving it right now
        const card = shownAs === "view" ? shown : null;
        const key = eventElement(document.activeElement)?.dataset.eventKey;
        const event = (key && list.find((x) => x.key === key)) || card;
        const subject = event && own.some((c) => c.id === event.calendarId) ? event : null;
        const covering = isCovered();
        setOver((open) => (open ? null : { subject, covering }));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return over && <CommandDialog onClose={() => setOver(null)} {...over} />;
};
