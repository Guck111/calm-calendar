// @vitest-environment jsdom
// A file from the computer in the event form, and the question about the guests' access before saving
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { allSettled, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { signInFx } from "@/model/auth";
import { $draft, draftOpened, eventOpened, saveFx } from "@/model/editor";
import { shareFx, trashFx, uploadFx } from "@/model/upload";
import type { Attachment, EventDraft } from "@/shared/api/types";
import { setLang } from "@/shared/i18n";
import { MAX_ATTACHMENTS } from "@/shared/lib/attachments";
import { ME, MINE, appScope, event, renderIn } from "./app-scope.test-utils";
import { EventEditor } from "./EventEditor";

beforeEach(() => setLang("en"));
afterEach(() => {
  cleanup();
  setLang("ru");
});

const report: Attachment = {
  fileUrl: "https://drive.google.com/file/d/f1/view",
  title: "Report.pdf",
  fileId: "f1",
  uploadedBy: ME,
};

const draft = (over: Partial<EventDraft> = {}): EventDraft => ({
  calendarId: MINE,
  title: "Planning",
  allDay: false,
  startDate: "2026-11-12",
  startTime: "10:00",
  endDate: "2026-11-12",
  endTime: "11:00",
  location: "",
  description: "",
  recurrence: [],
  guests: [],
  attachments: [],
  ...over,
});

type Options = { opened?: EventDraft; allowed?: boolean; upload?: () => Promise<Attachment | null>; save?: () => Promise<void> };

const show = async ({ opened = draft(), allowed = true, upload = async () => report, save = async () => {} }: Options = {}) => {
  const sent = {
    uploads: [] as string[],
    saved: [] as EventDraft[],
    shared: [] as unknown[],
    trashed: [] as unknown[],
    signIns: [] as unknown[],
  };
  const scope = await appScope({
    features: { [ME]: allowed ? ["drive"] : [] },
    handlers: [
      [uploadFx, async ({ account }: { account: string }) => (sent.uploads.push(account), upload())],
      [saveFx, async ({ draft: d }: { draft: EventDraft }) => (sent.saved.push(d), save())],
      [shareFx, async (shares: unknown[]) => void sent.shared.push(...shares)],
      [trashFx, async (files: unknown[]) => void sent.trashed.push(...files)],
      [signInFx, async (hint: unknown) => (sent.signIns.push(hint), ME)],
    ],
  });
  await allSettled(draftOpened, { scope, params: opened });
  renderIn(scope, <EventEditor />);
  if (!screen.queryByRole("textbox", { name: "Paste a Google Drive link" }) && (opened.attachments?.length ?? 0) < MAX_ATTACHMENTS) {
    fireEvent.click(screen.getByRole("button", { name: /More/ }));
  }
  return { scope, sent };
};

const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const click = (element: HTMLElement) => act(async () => void fireEvent.click(element));

describe("upload from the computer", () => {
  it("puts the file into the attachments of the event", async () => {
    const { sent } = await show();
    await click(button("Upload from computer"));
    expect(sent.uploads).toEqual([ME]);
    expect(screen.getByText("Report.pdf")).toBeTruthy();
  });

  it("while uploading neither another upload nor Save can be pressed", async () => {
    await show({ upload: () => new Promise(() => {}) });
    expect(button("Save").disabled).toBe(false);
    const told = () => button(/Upload/).previousElementSibling?.textContent;
    expect(told()).toBe("");
    await click(button("Upload from computer"));
    expect(told()).toBe("Uploading…");
    expect(button("Uploading…").disabled).toBe(true);
    expect(button("Save").disabled).toBe(true);
  });

  it("says why the upload failed", async () => {
    await show({ upload: () => Promise.reject({ kind: "file_too_large", message: "The file is larger than 100 MB" }) });
    expect(screen.queryByRole("alert")).toBeNull();
    await click(button("Upload from computer"));
    expect(screen.getByRole("alert").textContent).toBe("The file is larger than 100 MB");
    expect(button("Upload from computer").disabled).toBe(false);
  });

  it("the error of an upload goes away when the event is saved", async () => {
    await show({ upload: () => Promise.reject({ kind: "network", message: "No connection" }), save: () => new Promise(() => {}) });
    await click(button("Upload from computer"));
    expect(screen.getByRole("alert").textContent).toBe("No connection");
    await click(button("Save"));
    expect(button("Saving…").disabled).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("the error of an upload goes away as Save is pressed, before the question which days of the series to save", async () => {
    await show({ opened: draft({ id: "e1", recurringEventId: "master" }), upload: () => Promise.reject({ kind: "network", message: "No connection" }) });
    await click(button("Upload from computer"));
    expect(screen.getByRole("alert").textContent).toBe("No connection");
    await click(button("Save"));
    expect(screen.getByRole("group", { name: "Save recurring event" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("the error of an upload that failed while a question was open goes away when the answer saves the event", async () => {
    const uploads = [async () => report, () => Promise.reject({ kind: "network", message: "No connection" })];
    await show({
      opened: draft({ guests: [{ email: "anna@example.com" }] }),
      upload: () => (uploads.shift() as () => Promise<Attachment>)(),
      save: () => new Promise(() => {}),
    });
    await click(button("Upload from computer"));
    await click(button("Save"));
    await click(button("Upload from computer"));
    expect(screen.getByRole("alert").textContent).toBe("No connection");
    await click(button("Don't share"));
    expect(button("Saving…").disabled).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a save and an upload that failed for one reason say it once, for two reasons both", async () => {
    const reasons = ["No connection", "The file is larger than 100 MB"];
    await show({
      save: () => Promise.reject({ kind: "network", message: "No connection" }),
      upload: () => Promise.reject({ kind: "network", message: reasons.shift() }),
    });
    const said = () => screen.getAllByRole("alert").map((alert) => alert.textContent);
    await click(button("Save"));
    await click(button("Upload from computer"));
    expect(said()).toEqual(["No connection"]);
    await click(button("Upload from computer"));
    expect(said()).toEqual(["No connection", "The file is larger than 100 MB"]);
  });

  it("an account without the permission is asked for it when the button is pressed", async () => {
    const { sent } = await show({ allowed: false });
    expect(screen.queryByRole("button", { name: "Give access" })).toBeNull();
    await click(button("Upload from computer"));
    expect(sent.uploads).toEqual([]);
    await click(button("Give access"));
    expect(sent.signIns).toEqual([ME]);
  });

  it("is not offered past the limit of attachments", async () => {
    const files = Array.from({ length: MAX_ATTACHMENTS }, (_, i) => ({ fileUrl: `https://drive.google.com/file/d/${i}/view`, title: `File ${i}` }));
    await show({ opened: draft({ attachments: files }) });
    expect(screen.queryByRole("button", { name: "Upload from computer" })).toBeNull();
  });

  it("the cross removes an uploaded file and sends it to the Drive trash", async () => {
    const { scope, sent } = await show();
    await click(button("Upload from computer"));
    await click(button("Remove Report.pdf"));
    expect(scope.getState($draft)?.attachments).toEqual([]);
    expect(sent.trashed).toEqual([{ account: ME, fileId: "f1" }]);
  });
});

describe("an upload belongs to the form that started it", () => {
  const lost = { kind: "network", message: "No connection" };
  const more = () => fireEvent.click(button(/More/));
  /** an upload whose answer comes when the test says so */
  const later = () => {
    let done!: (file: Attachment) => void;
    let fail!: (e: unknown) => void;
    const answer = new Promise<Attachment>((resolve, reject) => ([done, fail] = [resolve, reject]));
    return { upload: () => answer, done: () => act(async () => done(report)), fail: () => act(async () => fail(lost)) };
  };
  /** a saved event in its form, opened by "Edit" */
  const edited = async (options: Options) => {
    const shown = await show(options);
    await act(async () => void (await allSettled(eventOpened, { scope: shown.scope, params: event() })));
    await click(button("Edit"));
    more();
    return shown;
  };
  // not awaited: it would wait for the upload too
  const openLunch = (scope: Scope) => act(async () => void allSettled(draftOpened, { scope, params: draft({ title: "Lunch" }) }));
  const title = () => (screen.getByPlaceholderText("Title") as HTMLInputElement).value;

  it("one that fails after its form was closed says nothing in the form of another event", async () => {
    const { upload, fail } = later();
    const { scope } = await show({ upload });
    await click(button("Upload from computer"));
    await openLunch(scope);
    await fail();
    expect(title()).toBe("Lunch");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("the error of one does not go over to the form of another event", async () => {
    const { scope } = await show({ upload: () => Promise.reject(lost) });
    await click(button("Upload from computer"));
    expect(screen.getByRole("alert").textContent).toBe("No connection");
    await openLunch(scope);
    expect(title()).toBe("Lunch");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("the error of one leaves with Cancel and is not there when the event is edited again", async () => {
    await edited({ upload: () => Promise.reject(lost) });
    await click(button("Upload from computer"));
    expect(screen.getByRole("alert").textContent).toBe("No connection");
    await click(button("Cancel"));
    await click(button("Edit"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("one that fails after Cancel says nothing when the event is edited again", async () => {
    const { upload, fail } = later();
    await edited({ upload });
    await click(button("Upload from computer"));
    await click(button("Cancel"));
    await click(button("Edit"));
    await fail();
    expect(button("Save")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a file that comes after its event was saved goes to the Drive trash", async () => {
    const { upload, done } = later();
    const { sent } = await show({ opened: draft({ id: "e1", recurringEventId: "master" }), upload });
    await click(button("Save"));
    await click(button("Upload from computer"));
    await click(button("This event"));
    expect(sent.saved).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    await done();
    expect(sent.trashed).toEqual([{ account: ME, fileId: "f1" }]);
  });

  it("a file that comes after Cancel goes to the Drive trash, not into the event edited again", async () => {
    const { upload, done } = later();
    const { sent } = await edited({ upload });
    await click(button("Upload from computer"));
    await click(button("Cancel"));
    await click(button("Edit"));
    more();
    await done();
    expect(screen.queryByText("Report.pdf")).toBeNull();
    expect(sent.trashed).toEqual([{ account: ME, fileId: "f1" }]);
  });
});

describe("the guests' access to uploaded files", () => {
  const QUESTION = "Let the guests view the uploaded files?";
  const asked = async () => {
    const shown = await show({ opened: draft({ guests: [{ email: "anna@example.com" }] }) });
    await click(button("Upload from computer"));
    await click(button("Save"));
    expect(screen.getByRole("group", { name: QUESTION })).toBeTruthy();
    expect(shown.sent.saved).toEqual([]);
    return shown;
  };
  const question = () => screen.queryByRole("group", { name: QUESTION });

  it("Give access saves the event and shares the files with the guests", async () => {
    const { sent } = await asked();
    expect(button("Give access").className).toContain("accentGlass");
    expect(button("Don't share").className).not.toContain("accentGlass");
    await click(button("Give access"));
    await waitFor(() => expect(sent.shared).toHaveLength(1));
    expect(sent.saved).toHaveLength(1);
    expect(sent.shared).toEqual([{ account: ME, fileIds: ["f1"], emails: ["anna@example.com"] }]);
  });

  it("a wrong time typed while the question about sharing is open is not saved", async () => {
    const { sent } = await asked();
    fireEvent.change(screen.getByLabelText("Start time"), { target: { value: "24:30" } });
    for (const name of ["Don't share", "Give access"]) await click(button(name));
    expect(sent.saved).toEqual([]);
  });

  it("Don't share saves the event only", async () => {
    const { sent } = await asked();
    await click(button("Don't share"));
    await waitFor(() => expect(sent.saved).toHaveLength(1));
    expect(sent.shared).toEqual([]);
  });

  it("Cancel returns to the form without saving", async () => {
    const { sent } = await asked();
    await click(button("Cancel"));
    expect(question()).toBeNull();
    expect(sent.saved).toEqual([]);
    expect(button("Save")).toBeTruthy();
  });

  it("Esc closes the question first, the form stays", async () => {
    const { scope } = await asked();
    await act(async () => void fireEvent.keyDown(window, { key: "Escape" }));
    expect(question()).toBeNull();
    expect(scope.getState($draft)).not.toBeNull();
    expect(button("Save")).toBeTruthy();
  });

  it("is not asked without uploaded files", async () => {
    const { sent } = await show({ opened: draft({ guests: [{ email: "anna@example.com" }] }) });
    await click(button("Save"));
    await waitFor(() => expect(sent.saved).toHaveLength(1));
    expect(question()).toBeNull();
  });
});
