// Google Tasks in the side panel: the lists of every account, with their tasks.
import { useUnit } from "effector-react";
import { Fragment, useEffect, useId, useRef, type ClipboardEvent, type FocusEvent, type FormEvent, type KeyboardEvent, type MouseEvent } from "react";
import { $accounts } from "@/model/auth";
import { actionFailed } from "@/model/events";
import { $movingTasks, completedCleared, taskChanged, taskCreated, taskDeleted, taskMoved, taskToggled } from "@/model/tasks-changes";
import {
  $cameBack,
  $collapsedTaskLists,
  $newSubtaskOf,
  $openTask,
  $taskListVisibility,
  $taskLists,
  $tasks,
  $tasksError,
  subtaskStarted,
  taskListFolded,
  taskListToggled,
  openTaskRequested,
  taskOpened,
} from "@/model/tasks";
import { $taskDrafts, $typedLines, lineLeft, lineTyped, taskDraftDone, taskTyped, type TaskDraft, type TypedLine } from "@/model/task-drafts";
import { $today } from "@/model/view";
import { NOTES_MAX, TITLE_MAX, type Task, type TaskList } from "@/shared/api/tasks";
import { DEMO } from "@/shared/api/demo";
import { t } from "@/shared/i18n";
import { titleOf } from "@/shared/lib/title";
import { addDays, formatShortDate, fromDateKey, isSameDay } from "@/shared/lib/date";
import { isOverdue, isTemp, nesting, orderTasks } from "@/shared/lib/tasks";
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

/** A title is one line for Google: line breaks of a text dragged in become spaces, and the cursor stays where it was. Other text is
 *  left alone: a value written while a word is composed would end the composing */
const onOneLine = (field: HTMLTextAreaElement): string => {
  if (field.value.includes("\n")) {
    const { selectionStart } = field;
    field.value = field.value.replaceAll("\n", " ");
    field.setSelectionRange(selectionStart, selectionStart);
  }
  return field.value;
};

/** The cursor where it stands in a field of one line. A task or a line opened again after a sign-in does not take the
 *  focus from where it is now */
const focusAtEnd = (field: HTMLTextAreaElement | HTMLInputElement, resumed: boolean) => {
  if (!resumed || document.activeElement === document.body) field.focus();
  field.setSelectionRange(-1, -1);
};

/** a paste goes in as one line too, by the browser's own command: Ctrl+Z takes it back */
const pasteOnOneLine = (e: ClipboardEvent<HTMLTextAreaElement>) => {
  const text = e.clipboardData.getData("text/plain");
  if (!/[\r\n]/.test(text)) return;
  e.preventDefault();
  // oxlint-disable-next-line typescript/no-deprecated -- a value set by the script clears the history of the field
  document.execCommand("insertText", false, text.replace(/\r\n?|\n/g, " "));
};

/** the browser cuts a paste at the end of the field and says nothing */
const useCutPaste = () => {
  const failed = useUnit(actionFailed);
  return (e: ClipboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    const { value, selectionStart, selectionEnd, maxLength } = e.currentTarget;
    const text = e.clipboardData.getData("text/plain").replaceAll("\r\n", "\n");
    const kept = value.length - (Number(selectionEnd) - Number(selectionStart));
    if (kept + text.length > maxLength) failed(t.tasks.pasteCut(maxLength));
  };
};

/** the field of a title grows like a text, and Enter saves in it as in a field of one line */
const saveOnEnter = (e: KeyboardEvent<HTMLTextAreaElement>) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  // the key that opened the task is still down
  if (e.repeat) return;
  (e.currentTarget.form as HTMLFormElement).requestSubmit();
};

/** A task open for editing, in the place of its line. Enter, "Save" and leaving the editor save;
 *  Esc leaves the task as it was */
const TaskEditor = ({ task }: { task: Task }) => {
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
  const [drafts, keepTyped, done] = useUnit([$taskDrafts, taskTyped, taskDraftDone]);
  const { back, typed } = drafts[task.key] ?? {};
  const { title, notes, due } = { title: task.title, notes: task.notes ?? "", due: task.due ?? "", ...back, ...typed };
  const type = (change: TaskDraft) => keepTyped({ task, typed: change });
  const sayIfCut = useCutPaste();
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const resumed = useRef(useUnit($cameBack));
  // Stryker disable next-line ArrayDeclaration: any constant list of dependencies runs the effect once, like an empty one
  useEffect(() => focusAtEnd(input.current as HTMLTextAreaElement, resumed.current), []);
  // Stryker disable next-line ArrayDeclaration: any constant list of dependencies runs the effect once, like an empty one
  useEffect(() => openTaskRequested.watch(() => requestAnimationFrame(() => form.current?.reportValidity())), []);

  const store = () => change({ key: task.key, changes: { title, notes, due: due || null }, typed: true });
  // another task opened from the widget or its day takes this one's place
  useEffect(() => taskOpened.watch((key) => {
    if (key === null || key === task.key) return;
    store();
    done(task.key);
  }));
  const close = () => {
    done(task.key);
    open(null);
  };
  const save = () => {
    store();
    close();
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
    close();
  };
  const onBlur = (e: FocusEvent<HTMLFormElement>) => {
    // the focus went to another window or stays inside the editor, its date's calendar included: nothing to save yet
    if (!e.relatedTarget || e.currentTarget.contains(e.relatedTarget) || inFieldPopup(e.relatedTarget)) return;
    if (e.currentTarget.checkValidity()) save();
    else store();
  };

  return (
    <form ref={form} className={s.editor} data-task-editor="" onSubmit={onSubmit} onKeyDown={onKeyDown} onBlur={onBlur}>
      <textarea
        ref={input}
        className={cx(s.field, s.name)}
        value={title}
        maxLength={TITLE_MAX}
        onChange={(e) => type({ title: onOneLine(e.target) })}
        onPaste={(e) => {
          sayIfCut(e);
          pasteOnOneLine(e);
        }}
        onKeyDown={saveOnEnter}
        rows={1}
        aria-label={t.tasks.name}
        placeholder={t.tasks.name}
      />
      <textarea
        className={cx(s.field, s.notes)}
        value={notes}
        maxLength={NOTES_MAX}
        onChange={(e) => type({ notes: e.target.value })}
        onPaste={sayIfCut}
        aria-label={t.tasks.notes}
        placeholder={t.tasks.notes}
        rows={2}
      />
      <div className={s.editorRow}>
        <DateField
          className={cx(s.field, s.date)}
          value={due}
          optional
          onChange={(day) => type({ due: day })}
          aria-label={t.tasks.due}
        />
        {due && (
          <button type="button" className={s.textButton} onClick={() => type({ due: "" })}>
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

const OpenTask = ({ task, depth }: { task: Task; depth: 0 | 1 }) => {
  const [toggle, open, showOpenTask, openKey, today, movingTasks] = useUnit([
    taskToggled,
    taskOpened,
    openTaskRequested,
    $openTask,
    $today,
    $movingTasks,
  ]);
  // a new task changes its key with Google's answer: open before that, it would close with what was typed
  const moving = movingTasks.includes(task.key) || isTemp(task);
  // opened from the widget or its day while it moves: the editor waits for Google's answer
  const editing = openKey === task.key && !moving;
  const startDrag = useTaskDrag();
  const line = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  useEffect(() => {
    if (editing) wasEditing.current = true;
    // the editor took the focus away with it. While the task moves its button is off and takes none, so once more after
    // Stryker disable next-line OptionalChaining: the button is not there only while the editor has the focus
    if (wasEditing.current && document.activeElement === document.body) line.current?.focus();
  }, [editing, moving]);
  return (
    <li className={cx(s.row, depth === 1 && s.sub, editing && s.editing)} data-depth={depth}>
      <TaskCheck task={task} onToggle={() => toggle(task.key)} disabled={moving} />
      {editing ? (
        <TaskEditor task={task} />
      ) : (
        <div className={s.text}>
          <button
            ref={line}
            type="button"
            className={s.title}
            data-task-title=""
            data-day={task.due && dueText(task.due, today)}
            onKeyDown={(e) => {
              // Enter that saved the task is still down: it must not open it again
              if (e.key === "Enter" && e.repeat) e.preventDefault();
            }}
            disabled={moving}
            onClick={() => (openTaskIsValid() ? open(task.key) : showOpenTask())}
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
        </div>
      )}
    </li>
  );
};

/** the line for a new subtask, right under its task: Google puts a new subtask first. Enter adds and keeps the line
 *  for the next one; Esc closes it, and leaving it adds what is typed and closes it. While titles of refused saves wait
 *  behind the one in the line, it stays open with the next of them. One that Google may have added already goes again only
 *  by Enter: leaving closes the line, and the title waits in it. Going to another window leaves it as it is */
const NewSubtask = ({ task }: { task: Task }) => {
  const [create, close, allLines, typed, left] = useUnit([taskCreated, subtaskStarted, $typedLines, lineTyped, lineLeft]);
  const lines = allLines[task.key]?.lines ?? [];
  const { text: title, doubt } = lines[0] ?? { text: "" };
  const setTitle = (text: string) => typed({ id: task.key, account: task.account, text });
  const sayIfCut = useCutPaste();
  const input = useRef<HTMLInputElement>(null);
  const resumed = useRef(useUnit($cameBack));
  // Stryker disable next-line ArrayDeclaration: any constant list of dependencies runs the effect once, like an empty one
  useEffect(() => focusAtEnd(input.current as HTMLInputElement, resumed.current), []);
  const send = ({ text, doubt }: TypedLine) => {
    if (text.trim()) create({ listId: task.listId, title: text, parent: task.id, doubted: doubt !== undefined });
  };
  const add = () => {
    send({ text: title, doubt });
    setTitle("");
  };
  const closeIfLast = () => {
    if (lines.length < 2) close(null);
  };
  // another task opened from the widget or its day closes the line
  useEffect(() => taskOpened.watch((key) => {
    if (key === null) return;
    lines.filter((line) => line.doubt === undefined).forEach(send);
    left(task.key);
  }));
  return (
    <li className={cx(s.row, s.sub)} data-depth={1}>
      <label className={s.add}>
        <Plus size={12} />
        <input
          ref={input}
          className={s.addInput}
          data-new-subtask=""
          value={title}
          maxLength={TITLE_MAX}
          onChange={(e) => setTitle(e.target.value)}
          onPaste={sayIfCut}
          onKeyDown={(e) => {
            // Enter of the button that opened the line may still be down
            if (e.key === "Enter" && !e.repeat) add();
            if (e.key !== "Escape") return;
            e.stopPropagation();
            setTitle("");
            closeIfLast();
          }}
          onBlur={() => {
            if (!document.hasFocus()) return;
            if (doubt !== undefined) close(null);
            else {
              add();
              closeIfLast();
            }
          }}
          placeholder={t.tasks.newSubtask}
          aria-label={t.tasks.newSubtask}
        />
      </label>
    </li>
  );
};

const NewTask = ({ list }: { list: TaskList }) => {
  const [create, lines, typed] = useUnit([taskCreated, $typedLines, lineTyped]);
  const { text: title, doubt }: TypedLine = lines[list.id]?.lines[0] ?? { text: "" };
  const sayIfCut = useCutPaste();
  const setTitle = (text: string) => typed({ id: list.id, account: list.account, text });
  return (
    <label className={s.add}>
      <Plus size={12} />
      <input
        className={s.addInput}
        value={title}
        maxLength={TITLE_MAX}
        onChange={(e) => setTitle(e.target.value)}
        onPaste={sayIfCut}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.repeat || !title.trim()) return;
          create({ listId: list.id, title, doubted: doubt !== undefined });
          setTitle("");
        }}
        placeholder={t.tasks.add}
        aria-label={t.tasks.add}
      />
    </label>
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
  const [collapsedLists, fold] = useUnit([$collapsedTaskLists, taskListFolded]);
  const visible = visibility[list.id] !== false;
  const collapsed = collapsedLists[list.id] === true;
  const open = orderTasks(tasks.filter((x) => !x.completed));
  const done = tasks.filter((x) => x.completed);
  const body = useId();
  return (
    <div className={s.block} data-task-list="">
      <div className={s.head}>
        <label className={cx(side.calendar, s.switch)} title={t.tasks.showInCalendar(list.title)}>
          <input
            type="checkbox"
            checked={visible}
            onChange={() => toggle(list.id)}
            aria-label={t.tasks.showInCalendar(list.title)}
          />
          <span className={cx(side.swatch, s.swatch, visible && s.on)} />
          <span className={cx(side.name, s.listName)}>{list.title}</span>
        </label>
        {/* outside of the label: a click on the number must not switch the list off in the calendar */}
        {collapsed && <span className={s.count}>{open.length}</span>}
        <button
          type="button"
          className={s.fold}
          onClick={(e) => {
            // leaving an editor saves it; one that had lost the focus before would be hidden unsaved
            const block = e.currentTarget.closest("[data-task-list]") as HTMLElement;
            const editor = block.querySelector<HTMLFormElement>("[data-task-editor]");
            if (editor && !editor.contains(document.activeElement) && editor.checkValidity()) editor.requestSubmit();
            // so does a typed subtask in a line that came back after a sign-in and never had the focus
            block.querySelector<HTMLInputElement>("[data-new-subtask]")?.focus({ preventScroll: true });
            // an editor closed by this click has taken the focus back to its task, which is about to be hidden
            e.currentTarget.focus();
            fold(list.id);
          }}
          onKeyDown={(e) => {
            // a held Enter would collapse and expand the list over and over
            if (e.key === "Enter" && e.repeat) e.preventDefault();
          }}
          aria-expanded={!collapsed}
          aria-controls={body}
          aria-label={collapsed ? `${list.title} ${open.length}` : list.title}
          title={collapsed ? t.widget.expand : t.widget.collapse}
        >
          <ChevronRight size={12} />
        </button>
      </div>
      {/* hidden, not removed. Collapsing by hand saves and closes an open task and adds a typed subtask, as by any click
          elsewhere; a task with a wrong date stays open in here with its text */}
      <div id={body} className={s.body} hidden={collapsed}>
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
    </div>
  );
};

export const TaskPanel = () => {
  const [accounts, lists, tasks, error] = useUnit([$accounts, $taskLists, $tasks, $tasksError]);
  return (
    <section className={s.panel} aria-label={t.tasks.title}>
      {error && <p className={s.error} role="alert">{error}</p>}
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
