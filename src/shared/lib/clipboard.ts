/** Copy to clipboard: the Tauri window and the browser have the Clipboard API, the fallback is via selection */
export const copyText = async (text: string): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    document.body.append(area);
    area.select();
    // oxlint-disable-next-line typescript/no-deprecated -- the only way left when the page has no Clipboard API
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  }
};
