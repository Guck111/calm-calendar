// Any order of sent drafts, forms, saves, deletions and a sign-out: an open form is never replaced, and no draft is lost
// but with its account.
import { allSettled, type EventCallable } from "effector";
import * as fc from "fast-check";
import { expect, it } from "vitest";
import type { EventDraft } from "@/shared/api/types";
import { appScope, event, ME, MINE, WORK, WORK_CAL } from "@/ui/app-scope.test-utils";
import { fetchStatusFx } from "./auth";
import { $draft, $mode, createClicked, deleteRequested, draftChanged, editCancelled, editClicked, editorClosed, eventOpened, saveClicked, saveFx } from "./editor";
import { undoClicked, undoTimerFx } from "./undo-bar";
import { $waitingDrafts, coveredByWindow, draftSent } from "./waiting-drafts";

const draft = (title: string, calendarId: string): EventDraft => ({
  calendarId, title, allDay: false, startDate: "2026-11-19", endDate: "2026-11-19", startTime: "18:00", endTime: "19:00",
  location: "", description: "", recurrence: [], guests: [],
});
const ACTIONS = ["send", "send for work", "send", "create", "type", "close", "save", "save fails", "card", "edit", "cancel", "delete", "undo", "sign out of work", "a window opens", "it closes"] as const;

it("whatever comes in between: an open form stays, and the drafts open one by one in their order", async () => {
  await fc.assert(fc.property(fc.array(fc.constantFrom(...ACTIONS), { minLength: 5, maxLength: 25 }), async (actions) => {
    let [accounts, fails, sent] = [[ME, WORK], false, 0];
    /** a window is open over the calendar, and nothing was sent since to drafts that wait for it alone */
    let isHeldBack = false;
    const scope = await appScope({
      accounts,
      handlers: [
        [saveFx, () => (fails ? Promise.reject({ kind: "network", message: "No connection" }) : Promise.resolve(undefined))],
        [fetchStatusFx, async () => ({ clientSource: "build", accounts: accounts.map((email) => ({ email, signedIn: true, features: [] })) })],
        // the bar of a deletion stays until it is used
        [undoTimerFx, async () => -1],
      ],
    });
    const run = (unit: unknown, params?: unknown) => allSettled(unit as EventCallable<unknown>, { scope, params });
    const form = () => (scope.getState($mode) === "edit" ? (scope.getState($draft)?.title ?? null) : null);
    let queue: string[] = [];
    const send = async (calendarId: string) => {
      if (form() === null && queue.length) isHeldBack = false;
      queue.push(`sent ${++sent}`);
      await run(draftSent, draft(queue.at(-1)!, calendarId));
    };
    const save = async (refused: boolean) => {
      fails = refused;
      await run(saveClicked);
    };
    const cover = (isOpen: boolean) => {
      isHeldBack = isOpen;
      return run(coveredByWindow, isOpen);
    };
    /** a line sent with nothing open and nothing waiting opens whatever covers the calendar */
    const mayOpen = (action: string) => !isHeldBack || (form() === null && !queue.length && action.startsWith("send"));
    const inForm: Partial<Record<(typeof ACTIONS)[number], () => Promise<unknown>>> = {
      type: () => run(draftChanged, { title: `${form()} typed` }),
      close: () => run(editorClosed),
      save: () => save(false),
      "save fails": () => save(true),
      cancel: () => run(editCancelled),
      delete: () => run(deleteRequested, { event: event({ id: `deleted ${sent}` }), scope: "this" }),
    };
    const besideForm: typeof inForm = {
      create: () => run(createClicked),
      card: () => run(eventOpened, event()),
      edit: () => (scope.getState($draft) ? run(editClicked) : Promise.resolve()),
      undo: () => run(undoClicked),
    };
    for (const action of actions) {
      const before = form();
      const couldOpen = mayOpen(action);
      const last = { gone: false };
      if (action === "send") await send(MINE);
      else if (action === "send for work") {
        if (accounts.length === 2) await send(WORK_CAL);
      } else if (action === "a window opens") await cover(true);
      else if (action === "it closes") await cover(false);
      else if (action === "sign out of work") {
        accounts = [ME];
        const forWork = new Set(scope.getState($waitingDrafts).filter((d) => d.calendarId === WORK_CAL).map((d) => d.title));
        queue = queue.filter((title) => !forWork.has(title));
        await run(fetchStatusFx);
      } else {
        last.gone = before !== null && ["close", "save", "cancel", "delete"].includes(action);
        await (before === null ? besideForm : inForm)[action]?.();
      }
      const waiting = scope.getState($waitingDrafts).map(({ title }) => title);
      const opened = queue.slice(0, queue.length - waiting.length);
      const said = JSON.stringify({ actions, action });
      expect(opened.length, said).toBeLessThanOrEqual(1);
      expect([...opened, ...waiting], said).toEqual(queue);
      if (opened.length) expect(form(), said).toBe(opened[0]);
      if (before !== null && !last.gone && action !== "type") expect(form(), said).toBe(before);
      if (form() === null && !isHeldBack) expect(waiting, said).toEqual([]);
      if (isHeldBack && !couldOpen) expect(opened, said).toEqual([]);
      queue = waiting;
    }
  }), { numRuns: 300 });
}, 60_000);
