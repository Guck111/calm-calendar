// The attachments in the event form: links to Drive, uploads, and the question about giving the guests access.
import { useUnit } from "effector-react";
import { useState } from "react";
import { $accounts, hasFeature } from "@/model/auth";
import { attachmentRemoved, shareAnswered, shareCancelled, uploadClicked, $uploadError, $uploading } from "@/model/upload";
import type { Attachment } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import { MAX_ATTACHMENTS, parseDriveLink } from "@/shared/lib/attachments";
import { Button } from "./Button";
import { CardKey } from "./CardKey";
import s from "./EventEditor.module.css";
import { GiveAccess } from "./GiveAccess";
import { Close, Paperclip } from "./icons";
import { fieldsAreValid } from "./ScopePrompt";
import { Told } from "./Told";

/** "Upload from computer": the file goes to the Google Drive of the event's account. An account that has not
 *  allowed it is asked for the permission when the button is pressed, not before */
const UploadButton = ({ account }: { account: string }) => {
  const [upload, uploading, error, accounts] = useUnit([uploadClicked, $uploading, $uploadError, $accounts]);
  const [asked, setAsked] = useState(false);
  const allowed = hasFeature(accounts, account, "drive");
  if (!allowed && asked) return <GiveAccess account={account} feature="drive" />;
  return (
    <>
      <Told text={uploading ? t.editor.uploading : ""} />
      <button
        type="button"
        className={s.upload}
        onClick={() => (allowed ? upload() : setAsked(true))}
        disabled={uploading}
      >
        <Paperclip /> {uploading ? t.editor.uploading : t.editor.upload}
      </button>
      {error && <small className={s.error} role="alert">{error}</small>}
    </>
  );
};

/** Question before saving an event with guests and files uploaded in this form */
export const SharePrompt = () => {
  const [answer, cancel] = useUnit([shareAnswered, shareCancelled]);
  return (
    <div className={s.scope} role="group" aria-label={t.editor.shareTitle}>
      <p className={s.scopeTitle}>{t.editor.shareTitle}</p>
      <div className={s.actions}>
        <div className={s.spacer} />
        <Button variant="ghost" onClick={() => cancel()}>
          {t.common.cancel}
        </Button>
        <Button onClick={(e) => fieldsAreValid(e) && answer(false)}>{t.editor.noShare}</Button>
        <CardKey main onClick={(e) => fieldsAreValid(e) && answer(true)} autoFocus>
          {t.editor.share}
        </CardKey>
      </div>
    </div>
  );
};

/** Attachments in the form: Google Drive files; a new one by link (Enter or leaving the field)
 *  or uploaded from the computer */
export const AttachmentsField = ({
  files,
  account,
  onChange,
}: {
  files: Attachment[];
  /** whose Google Drive an uploaded file goes to */
  account: string;
  onChange: (files: Attachment[]) => void;
}) => {
  const remove = useUnit(attachmentRemoved);
  const [text, setText] = useState("");
  const [bad, setBad] = useState(false);
  const add = () => {
    if (!text.trim()) return;
    const file = parseDriveLink(text);
    if (!file) {
      setBad(true);
      return;
    }
    if (!files.some((f) => f.fileUrl === file.fileUrl)) onChange([...files, file]);
    setText("");
  };
  return (
    <div className={s.field}>
      <span>{t.editor.attachments}</span>
      {files.length > 0 && (
        <ul className={s.files}>
          {files.map((f) => (
            <li key={f.fileUrl} className={s.guest}>
              <span className={s.guestName} title={f.fileUrl}>
                <Paperclip /> {f.title}
              </span>
              <button
                type="button"
                className={s.removeGuest}
                onClick={() => remove(f)}
                aria-label={t.editor.removeAttachment(f.title)}
                title={t.editor.removeAttachment(f.title)}
              >
                <Close size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {files.length < MAX_ATTACHMENTS && (
        <input
          type="url"
          value={text}
          placeholder={t.editor.addAttachment}
          aria-label={t.editor.addAttachment}
          aria-invalid={bad}
          onChange={(e) => {
            setText(e.target.value);
            setBad(false);
          }}
          onKeyDown={(e) => {
            // Enter with a link in the field attaches the file instead of saving the form
            if (e.key === "Enter" && text.trim()) {
              e.preventDefault();
              add();
            }
          }}
          onBlur={() => add()}
        />
      )}
      {bad && <small className={s.error} role="alert">{t.editor.badAttachment}</small>}
      {files.length < MAX_ATTACHMENTS && <UploadButton account={account} />}
    </div>
  );
};
