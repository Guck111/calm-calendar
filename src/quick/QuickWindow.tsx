// Quick add window: opens with a system-wide Windows hotkey (Ctrl+Alt+Space)
// on top of any windows. The input is the same as in the sidebar and the widget; data is the widget's model.
import { isDemo } from "../shared/api/demo";
import { useUnit } from "effector-react";
import { useEffect, useRef } from "react";
import { invoke } from "../shared/api/invoke";
import { broadcast, inTauri, openMain, subscribe } from "../shared/api/bus";
import { createAndShow } from "../shared/api/quick-create";
import { track } from "../shared/telemetry";
import { t } from "../shared/i18n";
import { cx } from "../ui/Button";
import { QuickAdd, type QuickAddHandle } from "../ui/QuickAdd";
import g from "../ui/WindowGlass.module.css";
import { $calendars, $signedIn, $status, $statusUnread, $calendarsTried, refreshRequested, windowShown } from "../widget/model";
import { useSmallWindow } from "../widget/useSmallWindow";
import s from "./Quick.module.css";

const hide = () => {
  if (inTauri) void invoke("hide_quick");
};

export const QuickWindow = () => {
  const [refresh, shown] = useUnit([refreshRequested, windowShown]);
  const [status, unread, signedIn, calendars, calendarsTried] = useUnit([$status, $statusUnread, $signedIn, $calendars, $calendarsTried]);
  const quick = useRef<QuickAddHandle>(null);
  const writable = calendars.filter((c) => c.accessRole === "owner" || c.accessRole === "writer");

  useSmallWindow({ schedule: false });

  useEffect(() => {
    // on every show the cursor is in the input
    const off = subscribe("quick-shown", () => {
      shown();
      quick.current?.focus();
    });
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && hide();
    window.addEventListener("keydown", onKey);
    return () => {
      off();
      window.removeEventListener("keydown", onKey);
    };
  },
  // Stryker disable next-line ArrayDeclaration: the unit never changes, so any list runs the effect once
  [shown]);

  // on first open calendars are still loading: without them the input would answer "no calendar"
  const ready = signedIn && (calendars.length > 0 || calendarsTried);

  // the input appears when calendars are loaded: that's when we put the cursor in it
  useEffect(() => {
    if (ready) quick.current?.focus();
  }, [ready]);

  return (
    <div className={cx(g.glass, s.panel)}>
      {isDemo(status) && <p className={cx(s.note, s.example)}>{t.demo.label}</p>}
      {!status ? (
        unread && (
          <button type="button" className={cx(s.note, s.failed)} onClick={() => refresh()}>
            {t.quick.loadFailed}
          </button>
        )
      ) : !signedIn ? (
        <p className={s.note}>{t.widget.signInHint}</p>
      ) : !ready ? (
        <p className={s.note}>{t.common.loading}</p>
      ) : (
        <QuickAdd
          ref={quick}
          variant="popup"
          calendars={writable}
          onCreate={async (draft) => {
            await createAndShow(draft, () => broadcast("events-changed", { calendarId: draft.calendarId }));
            track("event_created", { via: "quick_add" });
            hide();
          }}
          onExpand={(draft) => {
            openMain(draft.startDate);
            broadcast("open-draft", draft);
            hide();
          }}
        />
      )}
    </div>
  );
};
