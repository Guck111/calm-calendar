export const PERIODS = ["1", "7", "30", "all"] as const;

export type Period = (typeof PERIODS)[number];

export interface Window {
  from: string;
  to: string;
}

export interface Span {
  period: Period;
  firstDay: string;
  current: Window;
  previous: Window | null;
}

export function parsePeriod(value: string | null): Period {
  return PERIODS.find((period) => period === value) ?? "30";
}

export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function mondayOf(day: string): string {
  return addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
}

export function daysIn({ from, to }: Window): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
}

export function everyDay(window: Window): string[] {
  return Array.from({ length: daysIn(window) }, (_, i) => addDays(window.from, i));
}

export function spanOf(period: Period, today: string, firstDay: string): Span {
  if (period === "all") return { period, firstDay, current: { from: firstDay, to: today }, previous: null };
  const days = Number(period);
  const from = addDays(today, 1 - days);
  const before = { from: addDays(from, -days), to: addDays(from, -1) };
  return { period, firstDay, current: { from, to: today }, previous: before.from < firstDay ? null : before };
}
