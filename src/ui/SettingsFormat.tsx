// Settings: the first day of the week and the format of the time.
import { useState } from "react";
import {
  readTimeFormatSetting,
  readWeekStartSetting,
  regionUses12h,
  regionWeekStart,
  saveFormatSetting,
  t,
  TIME_FORMATS,
  type TimeFormatSetting,
  WEEK_STARTS,
  type WeekStartSetting,
} from "@/shared/i18n";
import { formatTimeAs, formatWeekdayLong } from "@/shared/lib/date";
import { dateFormat } from "@/shared/lib/date-format";
import s from "./Settings.module.css";

/** A day of the week by its number as Date.getDay() has it: 4 January 2026 is a Sunday */
const weekday = (day: number): Date => new Date(2026, 0, 4 + day);
const DAY_OF: Record<Exclude<WeekStartSetting, "system">, number> = { sunday: 0, monday: 1, saturday: 6 };
/** 13:00, the hour that tells the formats apart */
const ONE_PM = new Date(2000, 0, 1, 13, 0);

/** First day of the week and 12 or 24 hours: the region's by default */
export const FormatSection = () => {
  const [weekStart, setWeekStart] = useState(readWeekStartSetting);
  const [timeFormat, setTimeFormat] = useState(readTimeFormatSetting);
  const pickWeekStart = (setting: WeekStartSetting) => {
    setWeekStart(setting);
    saveFormatSetting({ weekStart: setting });
  };
  const pickTimeFormat = (setting: TimeFormatSetting) => {
    setTimeFormat(setting);
    saveFormatSetting({ timeFormat: setting });
  };
  const regionDay = dateFormat({ weekday: "long" }).format(weekday(regionWeekStart()));
  const timeLabel: Record<TimeFormatSetting, string> = {
    system: t.settings.formatAuto(formatTimeAs(ONE_PM, regionUses12h())),
    "12h": t.settings.hours12(formatTimeAs(ONE_PM, true)),
    "24h": t.settings.hours24(formatTimeAs(ONE_PM, false)),
  };
  return (
    <>
      <section className={s.section}>
        <h4>{t.settings.firstDay}</h4>
        <select
          className={s.select}
          aria-label={t.settings.firstDay}
          value={weekStart}
          onChange={(e) => pickWeekStart(e.target.value as WeekStartSetting)}
        >
          {WEEK_STARTS.map((id) => (
            <option key={id} value={id}>
              {id === "system" ? t.settings.formatAuto(regionDay) : formatWeekdayLong(weekday(DAY_OF[id]))}
            </option>
          ))}
        </select>
      </section>

      <section className={s.section}>
        <h4>{t.settings.timeFormat}</h4>
        <select
          className={s.select}
          aria-label={t.settings.timeFormat}
          value={timeFormat}
          onChange={(e) => pickTimeFormat(e.target.value as TimeFormatSetting)}
        >
          {TIME_FORMATS.map((id) => (
            <option key={id} value={id}>
              {timeLabel[id]}
            </option>
          ))}
        </select>
      </section>
    </>
  );
};
