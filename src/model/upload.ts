// "Upload from computer" in the event form. The file goes to Google Drive at once; if the event is not saved
// with it, the file goes to the Drive trash. Before an event with guests is saved, the person is asked whether
// the guests may view the uploaded files.
import { createEffect, createEvent, createStore, sample } from "effector";
import { hasGuests } from "@/shared/api/google-events";
import { splitRef } from "@/shared/api/ref";
import { shareWithGuests, trashFile, uploadAttachment } from "@/shared/api/drive";
import type { AppError, Attachment, EventDraft } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import { MAX_ATTACHMENTS } from "@/shared/lib/attachments";
import { logWarn } from "@/shared/lib/log";
import {
  $draft,
  $editorSession,
  createClicked,
  draftChanged,
  draftOpened,
  duplicateClicked,
  editCancelled,
  editorClosed,
  eventOpened,
  saveClicked,
  saveFx,
  slotClicked,
} from "./editor";
import { actionFailed } from "./events";
import { languageChanged } from "./locale";

export const uploadClicked = createEvent();
/** the cross next to a file in the form */
export const attachmentRemoved = createEvent<Attachment>();
/** "Save" in the form: asks about the guests' access first when there is something to ask */
export const saveRequested = createEvent();
/** true — the guests may view the uploaded files */
export const shareAnswered = createEvent<boolean>();
export const shareCancelled = createEvent();

type Uploading = { account: string; form: number };
export const uploadFx = createEffect<Uploading, Attachment | null, AppError>(({ account }) => uploadAttachment(account));

type DriveFile = { account: string; fileId: string };
export const trashFx = createEffect<DriveFile[], void, AppError>(async (files) => {
  for (const { account, fileId } of files) await trashFile(account, fileId);
});

/** the files of one account for the guests of the event */
type Share = { account: string; fileIds: string[]; emails: string[] };
export const shareFx = createEffect<Share[], void, AppError>(async (shares) => {
  for (const { account, fileIds, emails } of shares) await shareWithGuests(account, fileIds, emails);
});

export const $uploading = uploadFx.pending;

const sessionChanged = $editorSession.updates;

/** Number of the form on screen. What comes of an upload, the file or the error, belongs to the form that started it.
 *  "Cancel" ends a form too, though the card of its event stays: "Edit" opens the next one */
// Stryker disable next-line ArithmeticOperator: the numbers only have to differ
const $form = createStore(0).on([sessionChanged, editCancelled], (n) => n + 1);

const uploadFailedHere = sample({
  clock: uploadFx.fail,
  source: $form,
  filter: (form, { params }) => form === params.form,
  fn: (_, { error }) => error.message,
});

export const $uploadError = createStore<string | null>(null)
  .on(uploadFailedHere, (_, message) => message)
  .reset([uploadFx, saveRequested, saveFx, $form.updates, languageChanged]);

const asDriveFile = (a: Attachment): DriveFile[] =>
  a.uploadedBy && a.fileId ? [{ account: a.uploadedBy, fileId: a.fileId }] : [];

// --- uploading ---

sample({
  clock: uploadClicked,
  source: { draft: $draft, form: $form, uploading: $uploading },
  filter: ({ draft, uploading }) => Boolean(draft) && !uploading && (draft?.attachments?.length ?? 0) < MAX_ATTACHMENTS,
  fn: ({ draft, form }) => ({ account: splitRef((draft as EventDraft).calendarId).account, form }),
  target: uploadFx,
});

const uploaded = sample({
  clock: uploadFx.done,
  source: { draft: $draft, form: $form },
  filter: (_, { result }) => result !== null,
  fn: ({ draft, form }, { params, result }) => ({
    file: result as Attachment,
    // the form the file was uploaded for is still on screen
    wanted: draft !== null && form === params.form,
    attachments: draft?.attachments ?? [],
  }),
});

sample({
  clock: uploaded,
  filter: ({ wanted }) => wanted,
  fn: ({ file, attachments }) => ({
    attachments: [...attachments.filter((a) => a.fileUrl !== file.fileUrl), file],
  }),
  target: draftChanged,
});

/** Files uploaded in the form on screen and not yet part of a saved event */
const $unsaved = createStore<DriveFile[]>([]).on(
  sample({ clock: uploaded, filter: ({ wanted }) => wanted, fn: ({ file }) => asDriveFile(file) }),
  (list, files) => [...list, ...files],
);

// nobody is waiting for the file any more
sample({ clock: uploaded, filter: ({ wanted }) => !wanted, fn: ({ file }) => asDriveFile(file), target: trashFx });

// --- a file that did not end up in a saved event ---

sample({
  clock: attachmentRemoved,
  source: $draft,
  filter: Boolean,
  fn: (draft, file) => ({ attachments: (draft.attachments ?? []).filter((a) => a.fileUrl !== file.fileUrl) }),
  target: draftChanged,
});
const removedUpload = sample({ clock: attachmentRemoved, fn: asDriveFile });
$unsaved.on(removedUpload, (list, gone) => list.filter((f) => !gone.some((g) => g.fileId === f.fileId)));
sample({ clock: removedUpload, filter: (files) => files.length > 0, target: trashFx });

/** the form went away, or its draft was replaced: what was uploaded in it is left over, unless a save
 *  that will attach it is on the way */
const abandoned = sample({
  clock: [editorClosed, editCancelled, eventOpened, slotClicked, createClicked, draftOpened, duplicateClicked],
  source: { files: $unsaved, saving: saveFx.pending },
  fn: ({ files, saving }) => (saving ? [] : files),
});
sample({ clock: abandoned, filter: (files) => files.length > 0, target: trashFx });
$unsaved.reset([abandoned, saveFx.done]);

// the person did nothing wrong and can do nothing about it: the file just stays in their Drive
trashFx.failData.watch((e) => logWarn("an unused upload was not moved to the Drive trash", e));

// --- the guests' access ---

/** null — not asked yet in this form */
const $shareAnswer = createStore<boolean | null>(null)
  .on(shareAnswered, (_, answer) => answer)
  .reset([sessionChanged, saveFx.finally]);

const needsAnswer = (draft: EventDraft | null, unsaved: DriveFile[], answer: boolean | null): boolean =>
  draft !== null && answer === null && unsaved.length > 0 && hasGuests(draft.guests);

const saveAsked = sample({
  clock: saveRequested,
  source: { draft: $draft, unsaved: $unsaved, answer: $shareAnswer },
  fn: ({ draft, unsaved, answer }) => needsAnswer(draft, unsaved, answer),
});

export const $askShare = createStore(false)
  .on(saveAsked, (_, ask) => ask)
  // a change in the form withdraws the question: "Save" looks at the form again
  .reset([shareAnswered, shareCancelled, draftChanged, sessionChanged, saveFx]);

sample({ clock: saveAsked, filter: (ask) => !ask, target: saveClicked });
sample({ clock: shareAnswered, target: saveClicked });

/** Who to share with after the save: the answer is gone by the time Google has saved the event */
const $sharePlan = createStore<Share[]>([])
  .on(
    sample({
      clock: saveFx,
      source: $shareAnswer,
      fn: (answer, { draft }): Share[] => {
        if (answer !== true) return [];
        const emails = (draft.guests ?? []).filter((g) => !g.self).map((g) => g.email);
        const files = (draft.attachments ?? []).flatMap(asDriveFile);
        const accounts = [...new Set(files.map((f) => f.account))];
        return emails.length
          ? accounts.map((account) => ({
              account,
              fileIds: files.filter((f) => f.account === account).map((f) => f.fileId),
              emails,
            }))
          : [];
      },
    }),
    (_, plan) => plan,
  )
  .reset(saveFx.fail);

sample({ clock: saveFx.done, source: $sharePlan, filter: (plan) => plan.length > 0, target: shareFx });
sample({ clock: shareFx.failData, fn: (e) => t.editor.shareFailed(e.message), target: actionFailed });
