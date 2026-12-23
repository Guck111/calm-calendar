// @vitest-environment jsdom
// An event without a title has the placeholder of the app language wherever it is shown
import { cleanup, screen } from "@testing-library/react";
import { allSettled } from "effector";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { eventOpened } from "@/model/editor";
import { queryChanged, searchFx, searchRequested } from "@/model/search";
import { $now, $today, dateSelected, viewChanged } from "@/model/view";
import { setLang } from "@/shared/i18n";
import { CALENDARS, WORK, WORK_CAL, appScope, event, invited, renderIn } from "./app-scope.test-utils";
import { EventEditor } from "./EventEditor";
import { MonthView } from "./MonthView";
import { ScheduleView } from "./ScheduleView";
import { Search } from "./Search";
import { TimeGrid } from "./TimeGrid";
import "@/model/tasks-reading";
import "@/model/tasks-shared";

vi.hoisted(() => {
  window.matchMedia ??= ((media: string) => ({ matches: false, media, addEventListener() {}, removeEventListener() {} })) as never;
  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as never;
});

const PLACEHOLDER = "(no title)";
const untitled = event({ title: "" });
const other = event({ key: "k2", id: "e2", title: "", calendarId: WORK_CAL, account: WORK });
const allDay = event({ key: "k3", id: "e3", title: "", allDay: true, start: new Date(2026, 10, 11), end: new Date(2026, 10, 12), ...invited("declined") });

const opened = async (view: "week" | "month" | "agenda", handlers: [unknown, unknown][] = []) => {
  const scope = await appScope({
    accounts: ["me@example.com", WORK],
    calendars: CALENDARS,
    events: [untitled, other, allDay],
    values: [[$now, new Date(2026, 10, 11, 12)], [$today, new Date(2026, 10, 11)]],
    handlers,
  });
  await allSettled(viewChanged, { scope, params: view });
  await allSettled(dateSelected, { scope, params: new Date(2026, 10, 11) });
  return scope;
};

beforeEach(() => setLang("en", "en-GB"));
afterEach(() => {
  cleanup();
  setLang("ru");
});

it.each([
  ["week", TimeGrid],
  ["month", MonthView],
  ["agenda", ScheduleView],
] as const)("in the %s view, with its overlaps", async (view, View) => {
  const { container } = renderIn(await opened(view), <View />);
  const blocks = [...container.querySelectorAll<HTMLElement>("[data-event-key]")];
  expect(blocks.map((b) => b.dataset.eventKey).sort()).toEqual(["k1", "k2", "k3"]);
  for (const block of blocks) expect(block.textContent).toContain(PLACEHOLDER);
  const hints = [...container.querySelectorAll<HTMLElement>("[title]")].map((el) => el.title);
  if (view !== "agenda") expect(hints.filter((h) => h.includes(PLACEHOLDER)).length).toBeGreaterThanOrEqual(3);
  if (view !== "month") expect(hints.some((h) => h.includes(`Overlaps with: ${PLACEHOLDER}`))).toBe(true);
});

it("in its card, with its overlaps; the form leaves the title empty", async () => {
  const scope = await opened("week");
  await allSettled(eventOpened, { scope, params: untitled });
  renderIn(scope, <EventEditor />);
  expect(screen.getByRole("heading", { name: PLACEHOLDER })).toBeTruthy();
  expect(screen.getByText((text) => text.includes(`${PLACEHOLDER} 16:00–16:45 (${WORK})`))).toBeTruthy();
});

it("in the search results", async () => {
  const answer = async ({ id }: { id: number }) => ({ id, results: [untitled], failed: [], cut: false });
  const scope = await opened("week", [[searchFx, answer]]);
  await allSettled(queryChanged, { scope, params: "room" });
  await allSettled(searchRequested, { scope });
  renderIn(scope, <Search />);
  expect(screen.getByText(PLACEHOLDER)).toBeTruthy();
});
