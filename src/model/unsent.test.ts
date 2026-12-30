// What is told of the deletions, in the app as it runs: with no scope. In a file of its own, as a test with a scope leaves
// it behind for the next one
import { expect, it, vi } from "vitest";
import { t } from "@/shared/i18n";
import { fetchStatusFx } from "./auth";
import { fetchCalendarsFx } from "./calendars";
import { connectionChanged } from "./connection";
import type { Deletion } from "./deletion";
import { readDeletionsFx } from "./deletions";
import { $unsentList } from "./unsent";

const waiting: Deletion = {
  id: "w", kind: "delete", scope: "this", before: { title: "Dentist", from: { at: Date.UTC(2030, 0, 9, 9) } },
  copies: [{ calendarId: "a@x\u0000a@x", id: "d", state: "waiting" }],
};
vi.mock("@/shared/api/bridge", async (original) => ({ ...(await original<typeof import("@/shared/api/bridge")>()), mineRead: async () => [["w", JSON.stringify(waiting)]], mineWrite: async () => {} }));

it("one that waits from the start is told of after ten seconds, though nothing was tried: there is no network", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  fetchStatusFx.use(async () => ({ clientSource: "file" as const, accounts: [{ email: "a@x", signedIn: true, features: [] }] }));
  fetchCalendarsFx.use(() => new Promise(() => {}));
  await readDeletionsFx();
  await fetchStatusFx();
  connectionChanged(Date.now());
  await vi.advanceTimersByTimeAsync(9_900);
  expect($unsentList.getState().unsent).toEqual([]);
  await vi.advanceTimersByTimeAsync(100);
  expect($unsentList.getState().unsent.map(({ title, text }) => [title, text])).toEqual([["Dentist", t.unsent.waitsForNetwork]]);
});
