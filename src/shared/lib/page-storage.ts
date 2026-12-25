// localStorage as it is: shared by the windows, and on the disk about a minute after a write (src/shared/api/kept.ts)

export const readText = (key: string): string | null => {
  let text: string | null = null;
  try {
    text = localStorage.getItem(key);
  } catch {
    // storage disabled — nothing is stored
  }
  return text;
};

/** Must not fail silently: throws when there is no space or storage is disabled */
export const saveText = (key: string, text: string): void => {
  localStorage.setItem(key, text);
};

export const removeText = (key: string): void => {
  try {
    localStorage.removeItem(key);
  } catch {
    // storage disabled — nothing is stored either
  }
};
