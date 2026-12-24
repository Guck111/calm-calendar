// A file of the person's own in Google Drive, for an event's attachment. Needs the optional "drive" feature
// (the drive.file permission): the app reaches only the files it uploaded itself.
import { googleRequest, pickAndUpload } from "./bridge";
import type { Attachment } from "./types";
import { asWrite } from "./write-queue";

const filePath = (fileId: string) => `/drive/v3/files/${encodeURIComponent(fileId)}`;

/** The system dialog picks a file and Rust uploads it to the account's Drive. null — the dialog was closed */
export const uploadAttachment = async (account: string): Promise<Attachment | null> => {
  const file = await pickAndUpload(account);
  return (
    file && {
      fileUrl: file.web_view_link,
      title: file.name,
      ...(file.mime_type ? { mimeType: file.mime_type } : {}),
      fileId: file.id,
      uploadedBy: account,
    }
  );
};

/** View access for the guests. No letter from Drive: the invitation from Calendar already tells them */
export const shareWithGuests = (account: string, fileIds: string[], emails: string[]): Promise<void> =>
  asWrite(async () => {
    for (const fileId of fileIds) {
      for (const emailAddress of emails) {
        await googleRequest(
          account,
          "POST",
          `${filePath(fileId)}/permissions`,
          { sendNotificationEmail: "false" },
          { type: "user", role: "reader", emailAddress },
        );
      }
    }
  });

/** To the Drive trash, not deleted for good: the person can still take it back there */
export const trashFile = async (account: string, fileId: string): Promise<void> => {
  await googleRequest(account, "PATCH", filePath(fileId), undefined, { trashed: true });
};
