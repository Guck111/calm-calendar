// What the widget, the tray agenda, quick add and the tray ask the main window to open. They do not wait for its page: one
// that starts, also after a crash, takes what was asked meanwhile from Rust (src-tauri/src/held.rs)
import { useUnit } from "effector-react";
import { useEffect, useState } from "react";
import { inTauri, subscribe, type BusEvent } from "@/shared/api/bus";
import { isRemoved } from "@/shared/api/active-account";
import { DEMO } from "@/shared/api/demo";
import { draftFromJson } from "@/shared/api/google-events";
import { invoke } from "@/shared/api/invoke";
import { splitRef } from "@/shared/api/ref";
import type { EventDraft } from "@/shared/api/types";
import { fromDateKey } from "@/shared/lib/date";
import type { FromJson } from "@/shared/lib/json";
import { signInPanelRequested, tasksPanelRequested } from "@/model/sidebar";
import { openTaskRequested, taskOpened } from "@/model/tasks";
import { dayOpened } from "@/model/view";
import { draftSent } from "@/model/waiting-drafts";
import { openTaskIsValid } from "@/ui/openTaskIsValid";

type Held = { name: string; payload: unknown };

/** meant for the examples while an account is on screen, or the other way round */
const NOT_SHOWN = "not shown";

/** ready: the calendar is on screen, signed in or with the examples: only then what was held can be shown */
export const useRequests = (ready: boolean, demo: boolean): void => {
  const [openDay, sendDraft, openTask, openTasks, showOpenTask, revealSignIn] = useUnit([
    dayOpened, draftSent, taskOpened, tasksPanelRequested, openTaskRequested, signInPanelRequested,
  ]);

  /** what came to the page itself, also before the calendar was on screen: what Rust held of the same kind is that, or older */
  const [heard] = useState(() => new Set<string>());

  useEffect(() => {
    const show = {
      "open-date": ({ date }: { date: string }) => openDay(fromDateKey(date)),
      // Ctrl+Enter in the widget input: the form with filled fields, after the one that is open
      "open-draft": (sent: FromJson<EventDraft>) => {
        const draft = draftFromJson(sent);
        const { account } = splitRef(draft.calendarId);
        if ((account === DEMO) !== demo || isRemoved(account)) return NOT_SHOWN;
        openDay(fromDateKey(draft.startDate));
        sendDraft(draft);
        return undefined;
      },
      "open-tasks": ({ key }: { key?: string }) => (!key ? openTasks() : openTaskIsValid() ? openTask(key) : showOpenTask()),
      ...(demo ? { "open-sign-in": () => revealSignIn() } : {}),
    } as Record<string, (payload: unknown) => unknown>;
    const requests = Object.entries(show);
    let closed = false;
    let unheard = requests.length;
    const takeHeld = async () => {
      const held = await invoke<Held[]>("take_held");
      if (!closed) held.filter(({ name }) => !heard.has(name)).forEach(({ name, payload }) => show[name]?.(payload));
    };
    // once every listener is there, so that nothing falls between the two
    const listening = () => {
      if (--unheard === 0 && ready && inTauri) void takeHeld();
    };
    const offs = requests.map(([name, open]) => {
      const hear = (payload: unknown) => {
        if (open(payload) !== NOT_SHOWN) heard.add(name);
      };
      return subscribe(name as BusEvent, hear, listening);
    });
    return () => {
      closed = true;
      offs.forEach((off) => off());
    };
  }, [ready, demo, openDay, sendDraft, openTask, openTasks, showOpenTask, revealSignIn, heard]);
};
