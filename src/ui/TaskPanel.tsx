// Google Tasks in the side panel: the lists of every account, with their tasks.
import { useUnit } from "effector-react";
import { Fragment, useEffect, useRef, useState, type FocusEvent, type FormEvent, type KeyboardEvent, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { $accounts } from "@/model/auth";
import { $movingTasks, completedCleared, taskChanged, taskCreated, taskDeleted, taskMoved, taskToggled } from "@/model/tasks-changes";
import {
  $newSubtaskOf,
  $openTask,
  $taskListVisibility,
  $taskLists,
  $tasks,
  $tasksError,
  subtaskStarted,
  taskListToggled,
  openTaskRequested,
  taskOpened,
} from "@/model/tasks";
import { $today } from "@/model/view";
import type { Task, TaskList } from "@/shared/api/tasks";
import { DEMO } from "@/shared/api/demo";
import { t } from "@/shared/i18n";
import { titleOf } from "@/shared/lib/title";
import { addDays, formatShortDate, fromDateKey, isSameDay } from "@/shared/lib/date";
import { isOverdue, nesting, orderTasks } from "@/shared/lib/tasks";
import { cx } from "./Button";
import { ConfirmButton } from "./ConfirmButton";
import { DateField } from "./DateField";
import { GiveAccess } from "./GiveAccess";
import { ChevronRight, Close, Plus } from "./icons";
import { openTaskIsValid } from "./openTaskIsValid";
import { TaskCheck } from "./TaskCheck";
import { TitlePhrase } from "./TitlePhrase";
import { inFieldPopup } from "./useFieldPopup";
import { useTaskDrag } from "./useTaskDrag";
import side from "./Sidebar.module.css";
import s from "./TaskPanel.module.css";

/** "Today", "Tomorrow" or a short date */
export const dueText = (due: string, today: Date): string => {
  const day = fromDateKey(due);
  if (isSameDay(day, today)) return t.common.today;
  if (isSameDay(day, addDays(today, 1))) return t.common.tomorrow;
  return formatShortDate(day, today);
};

/** A task open for editing, in the place of its line. Enter, "Save" and leaving the editor save;
 *  Esc leaves the task as it was */
const TaskEditor = ({ task, onDone }: { task: Task; onDone?: () => void }) => {
  const [change, remove, open, move, startSubtask, tasks, movingTasks] = useUnit([
    taskChanged,
    taskDeleted,
    taskOpened,
    taskMoved,
    subtaskStarted,
    $tasks,
    $movingTasks,
  ]);
  const { into, outOf, canHaveSubtasks } = nesting(tasks, task, movingTasks);
  const [title, setTitle] = useState(task.title);
  const [notes, setNotes] = useState(task.notes ?? "");
  const [due, setDue] = useState(task.due ?? "");
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  // Stryker disable next-line OptionalChaining,ArrayDeclaration: the field is mounted when the effect runs, and any constant deps run it once
  useEffect(() => input.current?.focus(), []);
  // Stryker disable next-line ArrayDeclaration: any constant list of dependencies runs the effect once, like an empty one
  useEffect(() => openTaskRequested.watch(() => requestAnimationFrame(() => form.current?.reportValidity())), []);

  const store = () => change({ key: task.key, changes: { title, notes, due: due || null } });
  const save = () => {
    store();
    open(null);
    onDone?.();
  };
  const saveAnd = (next: () => void) => (e: MouseEvent<HTMLButtonElement>) => {
    if (!(e.currentTarget.form as HTMLFormElement).reportValidity()) return;
    save();
    next();
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    save();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    // the pulled-out panel stays: Esc only closes the task
    e.stopPropagation();
    open(null);
    onDone?.();
  };
  const onBlur = (e: FocusEvent<HTMLFormElement>) => {
    // the focus went to another window or stays inside the editor, its date's calendar included: nothing to save yet
    if (!e.relatedTarget || e.currentTarget.contains(e.relatedTarget) || inFieldPopup(e.relatedTarget)) return;
    if (e.currentTarget.checkValidity()) save();
    else store();
  };

  return (
    <form ref={form} className={s.editor} data-task-editor="" onSubmit={onSubmit} onKeyDown={onKeyDown} onBlur={onBlur}>
      <input
        ref={input}
        className={s.field}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        aria-label={t.tasks.name}
        placeholder={t.tasks.name}
      />
      <textarea
        className={cx(s.field, s.notes)}
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        aria-label={t.tasks.notes}
        placeholder={t.tasks.notes}
        rows={2}
      />
      <div className={s.editorRow}>
        <DateField
          className={cx(s.field, s.date)}
          value={due}
          optional
          onChange={setDue}
          aria-label={t.tasks.due}
        />
        {due && (
          <button type="button" className={s.textButton} onClick={() => setDue("")}>
            {t.tasks.noDue}
          </button>
        )}
      </div>
      <div className={s.nesting}>
        {canHaveSubtasks && (
          <button type="button" className={s.textButton} onClick={saveAnd(() => startSubtask(task.key))}>
            {t.tasks.addSubtask}
          </button>
        )}
        {into && (
          <button
            type="button"
            className={s.textButton}
            onClick={saveAnd(() => move({ key: task.key, to: "in" }))}
            title={t.tasks.moveUnder(titleOf(into))}
          >
            <span className={s.phrase}>
              <TitlePhrase phrase={t.tasks.moveUnder} title={titleOf(into)} />
            </span>
          </button>
        )}
        {outOf && (
          <button
            type="button"
            className={s.textButton}
            onClick={saveAnd(() => move({ key: task.key, to: "out" }))}
            title={t.tasks.moveOut(titleOf(outOf))}
          >
            <span className={s.phrase}>
              <TitlePhrase phrase={t.tasks.moveOut} title={titleOf(outOf)} />
            </span>
          </button>
        )}
      </div>
      <div className={cx(s.editorRow, s.actions)}>
        <ConfirmButton
          label={t.tasks.delete}
          question={t.tasks.confirmDelete}
          onConfirm={() => remove(task.key)}
          className={s.textButton}
          askingClassName={s.danger}
        />
        <button type="submit" className={cx(s.textButton, s.save)}>
          {t.common.save}
        </button>
      </div>
    </form>
  );
};


/** Tab stays inside the open card or form, as in a modal window: from the last control it goes to the first,
 *  and back with Shift. The date field's calendar stands inside the card too (aria-modal), so it is reached */
const trapTab = (e: Pick<globalThis.KeyboardEvent, "key" | "shiftKey" | "preventDefault">, box: HTMLElement) => {
  if (e.key !== "Tab") return;
  const stops = [...box.querySelectorAll<HTMLElement>('button, input, textarea, select, [tabindex]:not([tabindex="-1"])')]
    .filter((el) => !el.hasAttribute("disabled") && getComputedStyle(el).display !== "none");
  if (!stops.length) return;
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (e.shiftKey && (document.activeElement === first || document.activeElement === box)) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
};

/** the dimmed area around a card: a mouse-only button (the keyboard closes with Escape or the card's
 *  own Close), so the backdrop is a real control and not a clickable div */
const Backdrop = ({ onClick }: { onClick: () => void }) => (
  <button type="button" className={s.backdrop} tabIndex={-1} aria-hidden="true" onClick={onClick} />
);

/** Escape and the Tab trap of an open card, heard on the window as in Shortcuts: the card itself
 *  carries no keyboard handlers */
const useCardKeys = (box: () => HTMLElement | null, onEscape?: () => void) => {
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const el = box();
      if (!el) return;
      trapTab(e, el);
      if (e.key === "Escape" && onEscape) { e.stopPropagation(); onEscape(); }
    };
    window.addEventListener("keydown", onKey, true);
    // Stryker disable next-line ArrowFunction,StringLiteral,BooleanLiteral: a listener left behind finds no card (the ref is null once it closes) and does nothing
    return () => window.removeEventListener("keydown", onKey, true);
  });
};

/** a task as a card over the app, like an event's card: title, due, notes, actions */
const TaskCard = ({ task, listTitle, onEdit, onClose }: { task: Task; listTitle?: string; onEdit: () => void; onClose: () => void }) => {
  const [toggle, remove, today] = useUnit([taskToggled, taskDeleted, $today]);
  const card = useRef<HTMLDivElement>(null);
  // Stryker disable next-line OptionalChaining,ArrayDeclaration: the card is mounted when the effect runs, and any constant deps run it once
  useEffect(() => { const back = document.activeElement as HTMLElement | null; card.current?.focus(); return () => back?.focus?.(); }, []);
  useCardKeys(() => card.current, onClose);
  return createPortal(
    <div className={s.overlay}>
      <Backdrop onClick={onClose} />
      <div ref={card} tabIndex={-1} className={s.card} role="dialog" aria-modal="true" aria-label={titleOf(task)}>
        <div className={s.cardHead}>
          <h3 className={s.cardTitle}>{titleOf(task)}</h3>
          <button type="button" className={s.remove} onClick={onClose} aria-label={t.common.close}>
            <Close size={14} />
          </button>
        </div>
        {task.due && <p className={s.cardMeta}>{dueText(task.due, today)}</p>}
        {listTitle && <p className={s.cardMeta}>{listTitle}</p>}
        {task.notes && <p className={s.cardNotes}>{task.notes}</p>}
        <div className={s.cardActions}>
          <button type="button" className={cx(s.textButton, s.cardDone)} aria-label={t.tasks.done(titleOf(task))} onClick={() => { toggle(task.key); /* Stryker disable next-line CallExpression: completing unmounts the row and its card with it */ onClose(); }}>
            {t.common.done}
          </button>
          <ConfirmButton label={t.tasks.delete} question={t.tasks.confirmDelete} onConfirm={() => { remove(task.key); /* Stryker disable next-line CallExpression: deleting unmounts the row and its card with it */ onClose(); }} className={cx(s.textButton, s.danger)} askingClassName={s.danger} />
          <button type="button" className={cx(s.textButton, s.save)} onClick={onEdit}>{t.editor.edit}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
};

/** the task form, like the event editor but only name, notes and due */
const TaskForm = ({ initial, onSave, onClose }: {
  initial: { title: string; notes: string; due: string };
  onSave: (v: { title: string; notes: string; due: string }) => void;
  onClose: () => void;
}) => {
  const [title, setTitle] = useState(initial.title);
  const [notes, setNotes] = useState(initial.notes);
  const [due, setDue] = useState(initial.due);
  const input = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  // Stryker disable next-line OptionalChaining,ArrayDeclaration: the field is mounted when the effect runs, and any constant deps run it once
  useEffect(() => input.current?.focus(), []);
  useCardKeys(() => form.current, onClose);
  return createPortal(
    <div className={s.overlay}>
      <Backdrop onClick={onClose} />
      <form ref={form} className={s.card} role="dialog" aria-modal="true" aria-label={t.tasks.name}
        onSubmit={(e) => { e.preventDefault(); if (title.trim()) { onSave({ title, notes, due }); onClose(); } }}>
        <div className={s.cardHead}>
          <input ref={input} className={cx(s.field, s.formTitle)} value={title} onChange={(e) => setTitle(e.target.value)}
            aria-label={t.tasks.name} placeholder={t.tasks.name} />
          <button type="button" className={s.remove} onClick={onClose} aria-label={t.common.close}><Close size={14} /></button>
        </div>
        <label className={s.formLabel}>{t.tasks.notes}
          <textarea className={cx(s.field, s.notes)} value={notes} onChange={(e) => setNotes(e.target.value)} rows={4} />
        </label>
        <label className={s.formLabel}>{t.tasks.due}
          <DateField className={cx(s.field, s.date)} value={due} optional onChange={setDue} aria-label={t.tasks.due} />
        </label>
        <div className={s.cardActions}>
          <button type="submit" className={cx(s.textButton, s.save)}>{t.common.save}</button>
        </div>
      </form>
    </div>,
    document.body,
  );
};

const OpenTask = ({ task, depth }: { task: Task; depth: 0 | 1 }) => {
  const [toggle, open, showOpenTask, openKey, today, movingTasks] = useUnit([
    taskToggled,
    taskOpened,
    openTaskRequested,
    $openTask,
    $today,
    $movingTasks,
  ]);
  const moving = movingTasks.includes(task.key);
  const [view, setView] = useState<"card" | "form" | null>(null);
  const editCard = useRef<HTMLDivElement>(null);
  useCardKeys(() => editCard.current);
  const lists = useUnit($taskLists);
  // opened from the widget or its day while it moves: the editor waits for Google's answer
  const editing = openKey === task.key && !moving && view === null;
  const startDrag = useTaskDrag();
  return (
    <li className={cx(s.row, depth === 1 && s.sub, editing && s.editing)} data-depth={depth}>
      <TaskCheck task={task} onToggle={() => toggle(task.key)} disabled={moving} />
      {editing ? (
        <TaskEditor task={task} />
      ) : (
        <>
          <button
            type="button"
            className={s.title}
            data-task-title=""
            disabled={moving}
            onClick={() => (openTaskIsValid() ? setView("card") : showOpenTask())}
            onPointerDown={moving ? undefined : startDrag(task)}
            title={titleOf(task)}
          >
            {titleOf(task)}
          </button>
          {task.due && (
            <span className={cx(s.due, isOverdue(task, today) && s.overdue)} data-task-due="" data-overdue={isOverdue(task, today)}>
              {dueText(task.due, today)}
            </span>
          )}
        </>
      )}
      {view === "card" && (
        // Stryker disable next-line OptionalChaining: a task is only listed under a list that exists
        <TaskCard task={task} listTitle={lists.find((l) => l.id === task.listId)?.title}
          onEdit={() => { open(task.key); setView("form"); }} onClose={() => setView(null)} />
      )}
      {view === "form" && createPortal(
        <div className={s.overlay}>
          <Backdrop onClick={() => /* Stryker disable next-line OptionalChaining: the editor's form is always inside the card */ editCard.current?.querySelector("form")?.requestSubmit()} />
          <div ref={editCard} className={s.card} role="dialog" aria-modal="true" aria-label={titleOf(task)}>
            <TaskEditor task={task} onDone={() => setView(null)} />
          </div>
        </div>,
        document.body,
      )}
    </li>
  );
};

/** the line for a new subtask, right under its task: Google puts a new subtask first. Enter adds and keeps the line
 *  for the next one; Esc closes it, and leaving it adds what is typed and closes it. Going to another window leaves
 *  it as it is */
const NewSubtask = ({ task }: { task: Task }) => {
  const [create, close] = useUnit([taskCreated, subtaskStarted]);
  const [title, setTitle] = useState("");
  const add = () => {
    if (title.trim()) create({ listId: task.listId, title, parent: task.id });
    setTitle("");
  };
  return (
    <li className={cx(s.row, s.sub)} data-depth={1}>
      <label className={s.add}>
        <Plus size={12} />
        <input
          autoFocus
          className={s.addInput}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") add();
            if (e.key !== "Escape") return;
            e.stopPropagation();
            close(null);
          }}
          onBlur={() => {
            if (!document.hasFocus()) return;
            add();
            close(null);
          }}
          placeholder={t.tasks.newSubtask}
          aria-label={t.tasks.newSubtask}
        />
      </label>
    </li>
  );
};

const NewTask = ({ list }: { list: TaskList }) => {
  const create = useUnit(taskCreated);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={cx(s.add, s.addButton)} onClick={() => setOpen(true)}>
        <Plus size={12} />
        {t.tasks.add}
      </button>
      {open && (
        <TaskForm initial={{ title: "", notes: "", due: "" }}
          onSave={(v) => create({ listId: list.id, title: v.title, notes: v.notes || undefined, due: v.due || undefined })}
          onClose={() => setOpen(false)} />
      )}
    </>
  );
};

const Completed = ({ list, tasks }: { list: TaskList; tasks: Task[] }) => {
  const [toggle, remove, clear] = useUnit([taskToggled, taskDeleted, completedCleared]);
  return (
    <details className={s.completed}>
      <summary className={s.summary}>
        <ChevronRight size={12} />
        {t.tasks.completed(tasks.length)}
      </summary>
      <ConfirmButton
        label={t.tasks.clearCompleted}
        question={t.tasks.confirmClear}
        onConfirm={() => clear(list.id)}
        className={cx(s.textButton, s.clear)}
        askingClassName={s.danger}
      />
      <ul className={s.list}>
        {tasks.map((task) => (
          <li key={task.key} className={cx(s.row, s.doneRow)}>
            <TaskCheck task={task} onToggle={() => toggle(task.key)} />
            <span className={cx(s.title, s.struck)} title={titleOf(task)}>
              {titleOf(task)}
            </span>
            <button
              type="button"
              className={s.remove}
              onClick={() => remove(task.key)}
              aria-label={t.tasks.deleteTask(titleOf(task))}
              title={t.tasks.deleteTask(titleOf(task))}
            >
              <Close size={12} />
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
};

const ListBlock = ({ list, tasks }: { list: TaskList; tasks: Task[] }) => {
  const [visibility, toggle, subtaskOf] = useUnit([$taskListVisibility, taskListToggled, $newSubtaskOf]);
  const visible = visibility[list.id] !== false;
  const open = orderTasks(tasks.filter((x) => !x.completed));
  const done = tasks.filter((x) => x.completed);
  return (
    <div className={s.block} data-task-list="">
      <label className={side.calendar} title={t.tasks.showInCalendar(list.title)}>
        <input
          type="checkbox"
          checked={visible}
          onChange={() => toggle(list.id)}
          aria-label={t.tasks.showInCalendar(list.title)}
        />
        <span className={cx(side.swatch, s.swatch, visible && s.on)} />
        <span className={cx(side.name, s.listName)}>{list.title}</span>
      </label>
      <ul className={s.list} data-open-tasks="">
        {open.map(({ task, depth }) => (
          <Fragment key={task.key}>
            <OpenTask task={task} depth={depth} />
            {subtaskOf === task.key && <NewSubtask task={task} />}
          </Fragment>
        ))}
      </ul>
      <NewTask list={list} />
      {done.length > 0 && <Completed list={list} tasks={done} />}
    </div>
  );
};

export const TaskPanel = () => {
  const [accounts, lists, tasks, error] = useUnit([$accounts, $taskLists, $tasks, $tasksError]);
  return (
    <section className={s.panel} aria-label={t.tasks.title}>
      {error && <p className={s.error}>{error}</p>}
      {accounts
        .filter((a) => a.signedIn)
        .map((a) => ({ ...a, name: a.email === DEMO ? t.demo.label : a.email }))
        .map((a) => (
          <div key={a.email} className={side.group} role="group" aria-label={a.name}>
            <div className={side.groupHead}>
              <span className={side.email} title={a.name}>
                {a.name}
              </span>
            </div>
            {a.features.includes("tasks") ? (
              lists
                .filter((l) => l.account === a.email)
                .map((l) => <ListBlock key={l.id} list={l} tasks={tasks.filter((x) => x.listId === l.id)} />)
            ) : (
              <GiveAccess account={a.email} feature="tasks" />
            )}
          </div>
        ))}
    </section>
  );
};
