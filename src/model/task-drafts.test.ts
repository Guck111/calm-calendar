// What is typed in a task, whatever the order of the changes and of Google's answers
import { allSettled, fork } from "effector";
import * as fc from "fast-check";
import { expect, it } from "vitest";
import type { Task, TaskChanges } from "@/shared/api/tasks";
import { fetchStatusFx } from "./auth";
import { nextTask } from "@/shared/lib/slices";
import { $taskDrafts, taskDraftDone } from "./task-drafts";
import { $taskLists, $tasks } from "./tasks";
import { patchTaskFx, taskChanged, taskToggled } from "./tasks-changes";

const ME = "me@example.com";
const KEY = "mine\u0000bank";
const bank: Task = { key: KEY, id: "bank", listId: "mine", account: ME, title: "Call the bank", notes: "Ask", due: "2026-11-09", completed: false, position: "1" };
const FIELDS = ["title", "notes", "due"] as const;
type Field = (typeof FIELDS)[number];
/** what the person last left in a field */
type Wanted = { value?: string; isTyped: boolean };
type Texts = Partial<Record<Field, string>>;

const typed = fc.record({ title: fc.constantFrom("A", "B", "C"), notes: fc.constantFrom("a", "b", "c"), due: fc.constantFrom("2026-11-13", "2026-11-14") }, { requiredKeys: [] });
const step = fc.oneof(
  typed.map((texts) => ({ kind: "save" as const, texts })),
  fc.constantFrom("2026-11-15", "2026-11-16").map((due) => ({ kind: "drag" as const, due })),
  fc.constant({ kind: "tick" as const }),
  fc.boolean().map((ok) => ({ kind: "answer" as const, ok })),
);

it("every field typed last is in Google or waits in the task, and nothing older comes back over a newer one", async () => {
  const ends = { taken: 0, waits: 0 };
  await fc.assert(
    fc.property(fc.array(step, { maxLength: 14 }), fc.array(fc.boolean(), { minLength: 14, maxLength: 14 }), async (steps, rest) => {
      const sent: { ok?: boolean; answer: (ok: boolean) => void }[] = [];
      let google = bank;
      const wanted: Partial<Record<Field, Wanted>> = {};
      const scope = fork({
        values: [[$taskLists, [{ id: "mine", googleId: "mine", account: ME, title: "My Tasks" }]], [$tasks, [bank]]] as never,
        handlers: [[fetchStatusFx, async () => ({ clientSource: "file", accounts: [{ email: ME, signedIn: true, features: ["tasks"] }] })], [patchTaskFx, ({ changes }: { changes: TaskChanges }) =>
          new Promise<Task>((yes, no) => sent.push({
            answer: (ok) => {
              if (ok) google = { ...google, ...changes } as Task;
              if (ok) yes(google);
              else no({ kind: "network", message: "No connection" });
            },
          }))]] as never,
      });
      void allSettled(fetchStatusFx, { scope });
      const settle = nextTask;
      await settle();
      const onScreen = () => scope.getState($tasks)[0];
      const waiting = (): Texts => ({ ...scope.getState($taskDrafts)[KEY]?.back });
      const answer = async (ok: boolean) => {
        const next = sent.find((x) => x.ok === undefined);
        if (!next) return;
        next.ok = ok;
        next.answer(ok);
        await settle();
      };
      /** the editor shows what came back over the task, and sends all its fields */
      const save = (texts: Texts) => {
        const { title, notes, due } = onScreen();
        const before = { title, notes, due };
        const shown = { ...before, ...waiting(), ...texts };
        // a field left as the screen has it is not typed anew
        for (const field of FIELDS) if (shown[field] !== wanted[field]?.value) wanted[field] = { value: shown[field], isTyped: shown[field] !== before[field] };
        void allSettled(taskChanged, { scope, params: { key: KEY, changes: shown, typed: true } });
        void allSettled(taskDraftDone, { scope, params: KEY });
      };
      for (const now of steps) {
        if (now.kind === "answer") await answer(now.ok);
        else if (now.kind === "save") save(now.texts);
        else if (now.kind === "drag") {
          wanted.due = { value: now.due, isTyped: false };
          void allSettled(taskChanged, { scope, params: { key: KEY, changes: { due: now.due } } });
        } else void allSettled(taskToggled, { scope, params: KEY });
        await settle();
      }
      for (const ok of rest) await answer(ok);
      for (const [field, { value, isTyped }] of Object.entries(wanted) as [Field, Wanted][]) {
        const isTaken = google[field] === value;
        // a day the task was dragged to goes back when it is refused, and brings no older one
        if (!isTaken) expect(waiting()[field]).toBe(isTyped ? value : undefined);
        else expect([undefined, value]).toContain(waiting()[field]);
        if (isTaken) ends.taken++;
        else if (isTyped) ends.waits++;
      }
    }),
    { numRuns: 500 },
  );
  expect(Math.min(ends.taken, ends.waits)).toBeGreaterThan(30);
});
