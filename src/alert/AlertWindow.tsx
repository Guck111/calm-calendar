// Prominent reminder window: Rust opens it on top of all windows a minute before the event starts.
// The list of open reminders lives in Rust (get_alerts); the window only shows it and responds
// with buttons: "Join", "Snooze 5 min", "Close".
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { invoke } from "@/shared/api/invoke";
import { inTauri, subscribe } from "@/shared/api/bus";
import { openExternal } from "@/shared/api/open";
import { t } from "@/shared/i18n";
import { eventColor } from "@/shared/lib/colors";
import { formatTimeRange } from "@/shared/lib/date";
import { Button, cx } from "@/ui/Button";
import { Video } from "@/ui/icons";
import { CardKey } from "@/ui/CardKey";
import g from "@/ui/WindowGlass.module.css";
import s from "./Alert.module.css";

export type AlertItem = { key: string; title: string; start: number; end: number; url?: string; provider?: string; color?: string };

const WIDTH = 460;
const SNOOZE_MINUTES = 5;

/** in a plain browser (npm run dev) — a sample, to see the window without Tauri */
const demo = (): AlertItem[] => {
  const start = Date.now() + 60_000;
  return [
    {
      key: "demo",
      title: "Design sync",
      start,
      end: start + 30 * 60_000,
      url: "https://meet.google.com/abc-defg-hij",
      provider: "Google Meet",
      color: "#e8a33d",
    },
  ];
};

const span = (ms: number): string => {
  const total = Math.max(1, Math.ceil(ms / 60_000));
  return t.time.span(Math.floor(total / 60), total % 60);
};

/** "in 1 min", "starting now", "in progress, 25 min left" */
export const alertStatus = (a: Pick<AlertItem, "start" | "end">, now: number): string => {
  if (a.start - now > 30_000) return t.time.in(span(a.start - now));
  if (a.start > now - 60_000) return t.reminders.startsNow;
  return t.time.ongoing(span(a.end - now));
};

const startDrag = async (e: MouseEvent) => {
  if (e.button !== 0 || !inTauri || (e.target as HTMLElement).closest("button")) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().startDragging();
};

export const AlertWindow = () => {
  const [items, setItems] = useState<AlertItem[]>(() => (inTauri ? [] : demo()));
  const [now, setNow] = useState(Date.now);
  const cardRef = useRef<HTMLDivElement>(null);

  const load = useCallback(() => {
    if (inTauri) void invoke<AlertItem[]>("get_alerts").then(setItems);
  }, []);

  useEffect(() => {
    // read once it listens: a reminder that came just before would be missed
    const off = subscribe("alerts-changed", load, load);
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => {
      off();
      window.clearInterval(timer);
    };
  }, [load]);

  // window height follows content, like the widget. Fitted right away too, for every list of reminders: while
  // the page is not drawn (a locked screen) the observer is not called until something draws it
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card || !inTauri || !items.length) return;
    let cancelled = false;
    const resize = async () => {
      const { getCurrentWindow, LogicalSize } = await import("@tauri-apps/api/window");
      if (!cancelled) await getCurrentWindow().setSize(new LogicalSize(WIDTH, Math.ceil(card.offsetHeight)));
    };
    void resize();
    const observer = new ResizeObserver(() => void resize());
    observer.observe(card);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [items]);

  const drop = (key: string) => setItems((list) => list.filter((a) => a.key !== key));
  const dismiss = (key: string) => (inTauri ? void invoke("dismiss_alert", { key }) : drop(key));
  const snooze = (key: string) => (inTauri ? void invoke("snooze_alert", { key, minutes: SNOOZE_MINUTES }) : drop(key));
  const join = (a: AlertItem) => {
    if (a.url) void openExternal(a.url);
    dismiss(a.key);
  };

  // Enter — join (or close if there is no meeting), Esc — close
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const first = items[0];
      // held down it would answer all the reminders, one after another
      if (!first || e.repeat) return;
      if (e.key === "Escape") dismiss(first.key);
      if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement)) (first.url ? join(first) : dismiss(first.key));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className={cx(g.glass, s.card)} ref={cardRef} onMouseDown={(e) => void startDrag(e)}>
      {items.map((a, i) => (
        <section key={a.key} role="group" aria-label={`${a.title}, ${alertStatus(a, now)}`} className={s.item} data-event-card style={{ "--c": a.color ?? eventColor(undefined, undefined) } as CSSProperties}>
          <div className={s.status}>{alertStatus(a, now)}</div>
          <h1 className={s.title}>{a.title}</h1>
          <div className={s.when}>
            {formatTimeRange(new Date(a.start), new Date(a.end))}
            {a.provider && <span className={s.provider}> · {a.provider}</span>}
          </div>
          <div className={s.actions}>
            {a.url && (
              <CardKey main join onClick={() => join(a)} autoFocus={i === 0}>
                <Video size={15} /> {t.meeting.join}
              </CardKey>
            )}
            <Button variant="ghost" onClick={() => snooze(a.key)}>
              {t.alert.snooze}
            </Button>
            <Button variant="ghost" className={s.dismiss} onClick={() => dismiss(a.key)} autoFocus={i === 0 && !a.url}>
              {t.alert.dismiss}
            </Button>
          </div>
        </section>
      ))}
    </div>
  );
};
