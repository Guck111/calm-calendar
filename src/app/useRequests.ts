// What the widget, the tray agenda, quick add and the tray ask the main window to open. They do not wait for its page: one
// that starts, also after a crash, takes what was asked meanwhile from Rust (src-tauri/src/held.rs)
import { useUnit } from "effector-react";
import { useEffect, useRef } from "react";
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

/** ready: the calendar is on screen, signed in or with the examples: only then what was held can be shown */
export const useRequests = (ready: boolean, demo: boolean): void => {
  const [openDay, sendDraft, openTask, openTasks, showOpenTask, revealSignIn] = useUnit([
    dayOpened, draftSent, taskOpened, tasksPanelRequested, openTaskRequested, signInPanelRequested,
  ]);

  /** the drafts that came to the page until Rust gave what it held, also before the calendar was on screen: it held the
   *  last of those too. After that it holds nothing more for this page */
  const taken = useRef<Set<string> | null>(new Set());

  useEffect(() => {
    const show = {
      "open-date": ({ date }: { date: string }) => openDay(fromDateKey(date)),
      // Ctrl+Enter in the widget input: the form with filled fields, after the one that is open
      "open-draft": (sent: FromJson<EventDraft>, fromRust = false) => {
        const draft = draftFromJson(sent);
        const { account } = splitRef(draft.calendarId);
        if ((account === DEMO) !== demo || isRemoved(account)) return;
        const text = JSON.stringify(sent);
        // Stryker disable next-line OptionalChaining: Rust gives this page drafts only with its first answer
        if (fromRust && taken.current?.has(text)) return;
        taken.current?.add(text);
        openDay(fromDateKey(draft.startDate));
        sendDraft(draft);
      },
      "open-tasks": ({ key }: { key?: string }) => (!key ? openTasks() : openTaskIsValid() ? openTask(key) : showOpenTask()),
      ...(demo ? { "open-sign-in": () => revealSignIn() } : {}),
    } as Record<string, (payload: unknown, fromRust?: boolean) => void>;
    const requests = Object.entries(show);
    let closed = false;
    /** what came to the page itself: what Rust held of the same kind is that, or older. An older draft is no less typed: it opens too */
    const heard = new Set<string>();
    let unheard = requests.length;
    const takeHeld = async () => {
      const held = await invoke<Held[]>("take_held");
      if (!closed) held.filter(({ name }) => name === "open-draft" || !heard.has(name)).forEach(({ name, payload }) => show[name]?.(payload, true));
      taken.current = null;
    };
    // once every listener is there, so that nothing falls between the two
    const listening = () => {
      if (--unheard === 0 && ready && inTauri) void takeHeld();
    };
    const offs = requests.map(([name, open]) => {
      const hear = (payload: unknown) => {
        heard.add(name);
        open(payload);
      };
      return subscribe(name as BusEvent, hear, listening);
    });
    return () => {
      closed = true;
      offs.forEach((off) => off());
    };
  }, [ready, demo, openDay, sendDraft, openTask, openTasks, showOpenTask, revealSignIn]);
};
