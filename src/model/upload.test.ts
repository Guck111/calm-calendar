// A file from the computer in the event form: uploaded to Google Drive, kept only if the event is saved,
// shared with the guests only when the person says so
import { allSettled, fork, type Scope } from "effector";
import { describe, expect, it } from "vitest";
import { draftToBody } from "../shared/api/calendar";
import type { Attachment, EventDraft } from "../shared/api/types";
import { MAX_ATTACHMENTS } from "../shared/lib/attachments";
import { $draft, draftChanged, draftOpened, editCancelled, editorClosed, saveFx } from "./editor";
import { $actionError } from "./events";
import { t } from "../shared/i18n";
import {
  $askShare,
  $uploadError,
  attachmentRemoved,
  saveRequested,
  shareAnswered,
  shareCancelled,
  shareFx,
  trashFx,
  uploadClicked,
  uploadFx,
} from "./upload";

const ME = "me@example.com";
const WORK = "work@example.com";

const draft = (over: Partial<EventDraft> = {}): EventDraft => ({
  calendarId: `${ME}\u0000primary`,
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

const report: Attachment = {
  fileUrl: "https://drive.google.com/file/d/f1/view",
  title: "Quarterly report.pdf",
  mimeType: "application/pdf",
  fileId: "f1",
  uploadedBy: ME,
};
const link: Attachment = { fileUrl: "https://docs.google.com/document/d/d1/edit", title: "Google Docs", fileId: "d1" };

const deferred = <T>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((ok) => (resolve = ok));
  return { promise, resolve };
};

type Sent = { uploads: string[]; trashed: { account: string; fileId: string }[]; shared: unknown[]; saved: EventDraft[] };

const form = async (opened: EventDraft, handlers: unknown[] = []): Promise<{ scope: Scope; sent: Sent }> => {
  const sent: Sent = { uploads: [], trashed: [], shared: [], saved: [] };
  const scope = fork({
    handlers: [
      [uploadFx, async ({ account }: { account: string }) => (sent.uploads.push(account), { ...report, uploadedBy: account })],
      [trashFx, async (files: Sent["trashed"]) => void sent.trashed.push(...files)],
      [shareFx, async (shares: unknown[]) => void sent.shared.push(...shares)],
      [saveFx, async ({ draft: d }: { draft: EventDraft }) => void sent.saved.push(d)],
      ...handlers,
    ] as Parameters<typeof fork>[0] extends { handlers?: infer H } | undefined ? H : never,
  });
  await allSettled(draftOpened, { scope, params: opened });
  return { scope, sent };
};

const files = (scope: Scope) => scope.getState($draft)?.attachments?.map((a) => a.title);

describe("upload from the computer", () => {
  it("goes to the Drive of the account whose calendar the event is in, and the file joins the attachments", async () => {
    const { scope, sent } = await form(draft({ calendarId: `${WORK}\u0000team`, attachments: [link] }));
    await allSettled(uploadClicked, { scope });
    expect(sent.uploads).toEqual([WORK]);
    expect(files(scope)).toEqual(["Google Docs", "Quarterly report.pdf"]);
    // the list changed: it goes to Google with the event, without the app's own mark on the file
    const saved = scope.getState($draft) as EventDraft;
    expect(saved.attachmentsChanged).toBe(true);
    expect(draftToBody(saved).attachments).toEqual([
      { fileUrl: link.fileUrl, title: "Google Docs", fileId: "d1" },
      { fileUrl: report.fileUrl, title: "Quarterly report.pdf", mimeType: "application/pdf", fileId: "f1" },
    ]);
  });

  it("the dialog closed without a file: nothing changes", async () => {
    const { scope } = await form(draft(), [[uploadFx, async () => null]]);
    await allSettled(uploadClicked, { scope });
    expect(files(scope)).toEqual([]);
    expect(scope.getState($draft)?.attachmentsChanged).toBeUndefined();
  });

  it("a refusal is shown in the form and goes away with the next try", async () => {
    let fail = true;
    const { scope } = await form(draft(), [
      [uploadFx, async () => (fail ? Promise.reject({ kind: "file_too_large", message: "The file is larger than 100 MB" }) : report)],
    ]);
    await allSettled(uploadClicked, { scope });
    expect(scope.getState($uploadError)).toContain("The file is larger than 100 MB");
    expect(files(scope)).toEqual([]);
    fail = false;
    await allSettled(uploadClicked, { scope });
    expect(scope.getState($uploadError)).toBeNull();
    expect(files(scope)).toEqual(["Quarterly report.pdf"]);
  });

  it("an event with the most attachments Google allows takes no more", async () => {
    const full = Array.from({ length: MAX_ATTACHMENTS }, (_, i) => ({ ...link, fileUrl: `${link.fileUrl}${i}` }));
    const { scope, sent } = await form(draft({ attachments: full }));
    await allSettled(uploadClicked, { scope });
    expect(sent.uploads).toEqual([]);
  });

  it("the form was closed while the file was on its way: the file goes to the Drive trash", async () => {
    const upload = deferred<Attachment | null>();
    const { scope, sent } = await form(draft(), [[uploadFx, () => upload.promise]]);
    const clicked = allSettled(uploadClicked, { scope });
    // allSettled waits for everything in the scope, so the form closes while the upload is still open
    const closed = allSettled(editorClosed, { scope });
    upload.resolve(report);
    await Promise.all([clicked, closed]);
    expect(scope.getState($draft)).toBeNull();
    expect(sent.trashed).toEqual([{ account: ME, fileId: "f1" }]);
  });
});

describe("a file that did not end up in a saved event", () => {
  it("closing the form without saving trashes what was uploaded in it, and leaves links alone", async () => {
    const { scope, sent } = await form(draft({ attachments: [link] }));
    await allSettled(uploadClicked, { scope });
    await allSettled(editorClosed, { scope });
    expect(sent.trashed).toEqual([{ account: ME, fileId: "f1" }]);
  });

  it("\"Cancel\" in the form of an existing event does the same", async () => {
    const { scope, sent } = await form(draft({ id: "e1" }));
    await allSettled(uploadClicked, { scope });
    await allSettled(editCancelled, { scope });
    expect(sent.trashed).toEqual([{ account: ME, fileId: "f1" }]);
  });

  it("removing the uploaded file from the list trashes it; removing a link trashes nothing", async () => {
    const { scope, sent } = await form(draft({ attachments: [link] }));
    await allSettled(uploadClicked, { scope });
    const uploaded = scope.getState($draft)?.attachments?.[1] as Attachment;
    await allSettled(attachmentRemoved, { scope, params: uploaded });
    expect(files(scope)).toEqual(["Google Docs"]);
    expect(sent.trashed).toEqual([{ account: ME, fileId: "f1" }]);
    await allSettled(attachmentRemoved, { scope, params: link });
    expect(files(scope)).toEqual([]);
    expect(sent.trashed).toHaveLength(1);
    // nothing is left to trash when the form closes
    await allSettled(editorClosed, { scope });
    expect(sent.trashed).toHaveLength(1);
  });

  it("a saved event keeps its file", async () => {
    const { scope, sent } = await form(draft());
    await allSettled(uploadClicked, { scope });
    await allSettled(saveRequested, { scope });
    await allSettled(editorClosed, { scope });
    expect(sent.saved).toHaveLength(1);
    expect(sent.trashed).toEqual([]);
  });

  it("a trash that fails stays out of the person's way", async () => {
    const { scope } = await form(draft(), [[trashFx, async () => Promise.reject({ kind: "network", message: "offline" })]]);
    await allSettled(uploadClicked, { scope });
    await allSettled(editorClosed, { scope });
    expect(scope.getState($actionError)).toBeNull();
  });
});

describe("guests and an uploaded file", () => {
  const guests = [
    { email: ME, self: true, organizer: true },
    { email: "anna@example.com" },
    { email: "ivan@example.com" },
  ];

  it("saving asks whether the guests may view the file; \"yes\" saves and then shares", async () => {
    const { scope, sent } = await form(draft({ guests }));
    await allSettled(uploadClicked, { scope });
    await allSettled(saveRequested, { scope });
    expect(scope.getState($askShare)).toBe(true);
    expect(sent.saved).toEqual([]);
    await allSettled(shareAnswered, { scope, params: true });
    expect(scope.getState($askShare)).toBe(false);
    expect(sent.saved).toHaveLength(1);
    expect(sent.shared).toEqual([{ account: ME, fileIds: ["f1"], emails: ["anna@example.com", "ivan@example.com"] }]);
  });

  it("sharing the file after the save keeps the error the save reported", async () => {
    const { scope, sent } = await form(draft({ guests }), [
      [saveFx, async () => ({ notMarked: [{ account: "work@x", error: { kind: "google", message: "Can't reach Google" } }] })],
    ]);
    await allSettled(uploadClicked, { scope });
    await allSettled(saveRequested, { scope });
    await allSettled(shareAnswered, { scope, params: true });
    expect(sent.shared).toHaveLength(1);
    expect(scope.getState($actionError)).toBe(t.errors.markNotCopied(["work@x"], "Can't reach Google", 1));
  });

  it("a save whose mark did not reach a copy and whose file could not be shared says both", async () => {
    const { scope } = await form(draft({ guests }), [
      [saveFx, async () => ({ notMarked: [{ account: "work@x", error: { kind: "google", message: "Can't reach Google" } }] })],
      [shareFx, async () => Promise.reject({ kind: "google", message: "Google returned error 403" })],
    ]);
    await allSettled(uploadClicked, { scope });
    await allSettled(saveRequested, { scope });
    await allSettled(shareAnswered, { scope, params: true });
    expect(scope.getState($actionError)?.split(" · ")).toEqual([
      t.errors.markNotCopied(["work@x"], "Can't reach Google", 1),
      t.editor.shareFailed("Google returned error 403"),
    ]);
  });

  it("\"no\" saves and shares nothing", async () => {
    const { scope, sent } = await form(draft({ guests }));
    await allSettled(uploadClicked, { scope });
    await allSettled(saveRequested, { scope });
    await allSettled(shareAnswered, { scope, params: false });
    expect(sent.saved).toHaveLength(1);
    expect(sent.shared).toEqual([]);
  });

  it("the question can be closed, and a change in the form withdraws it", async () => {
    const { scope, sent } = await form(draft({ guests }));
    await allSettled(uploadClicked, { scope });
    await allSettled(saveRequested, { scope });
    await allSettled(shareCancelled, { scope });
    expect(scope.getState($askShare)).toBe(false);
    await allSettled(saveRequested, { scope });
    expect(scope.getState($askShare)).toBe(true);
    await allSettled(draftChanged, { scope, params: { title: "Planning, part two" } });
    expect(scope.getState($askShare)).toBe(false);
    expect(sent.saved).toEqual([]);
  });

  it("no question without guests, without an uploaded file, or for someone else's meeting", async () => {
    const alone = await form(draft());
    await allSettled(uploadClicked, { scope: alone.scope });
    await allSettled(saveRequested, { scope: alone.scope });
    expect(alone.sent.saved).toHaveLength(1);

    const linked = await form(draft({ guests, attachments: [link] }));
    await allSettled(saveRequested, { scope: linked.scope });
    expect(linked.sent.saved).toHaveLength(1);
    expect(linked.sent.shared).toEqual([]);

    const invited = await form(draft({ guests: undefined }));
    await allSettled(uploadClicked, { scope: invited.scope });
    await allSettled(saveRequested, { scope: invited.scope });
    expect(invited.sent.saved).toHaveLength(1);
    expect(scopeAsk(invited.scope)).toBe(false);
  });

  it("the event is saved even when sharing fails, and the reason is shown", async () => {
    const { scope, sent } = await form(draft({ guests }), [
      [shareFx, async () => Promise.reject({ kind: "google", message: "Google returned error 403" })],
    ]);
    await allSettled(uploadClicked, { scope });
    await allSettled(saveRequested, { scope });
    await allSettled(shareAnswered, { scope, params: true });
    expect(sent.saved).toHaveLength(1);
    expect(scope.getState($actionError)).toContain("Google returned error 403");
    expect(sent.trashed).toEqual([]);
  });
});

const scopeAsk = (scope: Scope) => scope.getState($askShare);
