// What the widget, the tray agenda, quick add and the tray ask the main window to open. They do not wait for its page: one
// that starts, also after a crash, takes what was asked meanwhile from Rust (src-tauri/src/held.rs)
import { useUnit } from "effector-react";
import { useEffect } from "react";
import { inTauri, subscribe, type BusEvent } from "@/shared/api/bus";
import { DEMO } from "@/shared/api/demo";
import { draftFromJson } from "@/shared/api/google-events";
import { invoke } from "@/shared/api/invoke";
import { splitRef } from "@/shared/api/ref";
import type { EventDraft } from "@/shared/api/types";
import { fromDateKey } from "@/shared/lib/date";
import type { FromJson } from "@/shared/lib/json";
import { draftOpened } from "@/model/editor";
import { signInPanelRequested, tasksPanelRequested } from "@/model/sidebar";
import { openTaskRequested, taskOpened } from "@/model/tasks";
import { dayOpened } from "@/model/view";
import { openTaskIsValid } from "@/ui/openTaskIsValid";

type Held = { name: string; payload: unknown };

/** ready: the calendar is on screen, signed in or with the examples: only then what was held can be shown */
export const useRequests = (ready: boolean, demo: boolean): void => {
  const [openDay, openDraft, openTask, openTasks, showOpenTask, revealSignIn] = useUnit([
    dayOpened, draftOpened, taskOpened, tasksPanelRequested, openTaskRequested, signInPanelRequested,
  ]);

  useEffect(() => {
    const show = {
      "open-date": ({ date }: { date: string }) => openDay(fromDateKey(date)),
      // Ctrl+Enter in the widget input: open the form with filled fields
      "open-draft": (sent: FromJson<EventDraft>) => {
        const draft = draftFromJson(sent);
        if ((splitRef(draft.calendarId).account === DEMO) !== demo) return;
        openDay(fromDateKey(draft.startDate));
        openDraft(draft);
      },
      "open-tasks": ({ key }: { key?: string }) => (!key ? openTasks() : openTaskIsValid() ? openTask(key) : showOpenTask()),
      ...(demo ? { "open-sign-in": () => revealSignIn() } : {}),
    } as Partial<Record<BusEvent, (payload: unknown) => void>>;
    const names = Object.keys(show) as BusEvent[];
    let closed = false;
    let unheard = names.length;
    const takeHeld = async () => {
      const held = await invoke<Held[]>("take_held");
      if (!closed) held.forEach(({ name, payload }) => show[name as BusEvent]?.(payload));
    };
    // once every listener is there, so that nothing falls between the two
    const listening = () => {
      if (--unheard === 0 && ready && inTauri) void takeHeld();
    };
    const offs = names.map((name) => subscribe(name, (payload) => show[name]?.(payload), listening));
    return () => {
      closed = true;
      offs.forEach((off) => off());
    };
  }, [ready, demo, openDay, openDraft, openTask, openTasks, showOpenTask, revealSignIn]);
};
