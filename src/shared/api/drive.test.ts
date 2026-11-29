// A file of the person's own in Google Drive: uploaded, shared with guests, moved to the trash
import { beforeEach, describe, expect, it, vi } from "vitest";
import { shareWithGuests, trashFile, uploadAttachment } from "./drive";

const bridge = vi.hoisted(() => ({ googleRequest: vi.fn(), pickAndUpload: vi.fn() }));
vi.mock("./bridge", () => bridge);

const saved = { id: "f1", name: "Report.pdf", mime_type: "application/pdf", web_view_link: "https://drive.google.com/file/d/f1/view" };

beforeEach(() => {
  bridge.googleRequest.mockClear().mockImplementation(async () => ({}));
  bridge.pickAndUpload.mockClear().mockImplementation(async () => saved);
});

describe("upload", () => {
  it("the file Drive saved becomes an attachment that remembers whose Drive it is in", async () => {
    expect(await uploadAttachment("me@x")).toEqual({
      fileUrl: saved.web_view_link,
      title: "Report.pdf",
      mimeType: "application/pdf",
      fileId: "f1",
      uploadedBy: "me@x",
    });
    expect(bridge.pickAndUpload).toHaveBeenCalledWith("me@x");
  });

  it("a file of an unknown type has no type", async () => {
    bridge.pickAndUpload.mockImplementation(async () => ({ ...saved, mime_type: "" }));
    expect(await uploadAttachment("me@x")).not.toHaveProperty("mimeType");
  });

  it("a closed dialog gives nothing", async () => {
    bridge.pickAndUpload.mockImplementation(async () => null);
    expect(await uploadAttachment("me@x")).toBeNull();
  });
});

describe("sharing with guests", () => {
  it("every guest may view every file, without a letter from Drive", async () => {
    await shareWithGuests("me@x", ["f1", "a/b"], ["anna@x", "bob@x"]);
    const permission = (path: string, emailAddress: string) => [
      "me@x",
      "POST",
      path,
      { sendNotificationEmail: "false" },
      { type: "user", role: "reader", emailAddress },
    ];
    expect(bridge.googleRequest.mock.calls).toEqual([
      permission("/drive/v3/files/f1/permissions", "anna@x"),
      permission("/drive/v3/files/f1/permissions", "bob@x"),
      permission("/drive/v3/files/a%2Fb/permissions", "anna@x"),
      permission("/drive/v3/files/a%2Fb/permissions", "bob@x"),
    ]);
  });

  it("nothing is asked without files or without guests", async () => {
    await shareWithGuests("me@x", [], ["anna@x"]);
    await shareWithGuests("me@x", ["f1"], []);
    expect(bridge.googleRequest).not.toHaveBeenCalled();
  });

  it("stops at the first refusal", async () => {
    bridge.googleRequest.mockImplementation(async () => Promise.reject({ kind: "google", message: "no" }));
    await expect(shareWithGuests("me@x", ["f1"], ["anna@x", "bob@x"])).rejects.toEqual({ kind: "google", message: "no" });
    expect(bridge.googleRequest).toHaveBeenCalledTimes(1);
  });
});

describe("trash", () => {
  it("moves the file to the Drive trash instead of deleting it", async () => {
    await trashFile("me@x", "a/b");
    expect(bridge.googleRequest.mock.calls).toEqual([["me@x", "PATCH", "/drive/v3/files/a%2Fb", undefined, { trashed: true }]]);
  });
});
