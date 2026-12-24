/** Sections of the settings: the list at the start edge, one of them open next to it */
export const SETTINGS_SECTIONS = ["look", "calendar", "reminders", "quick", "help"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export const isSettingsSection = (v: unknown): v is SettingsSection => SETTINGS_SECTIONS.some((id) => id === v);

/** The section a new settings window opens on: Rust puts it into the address (src-tauri/src/settings.rs) */
export const sectionInAddress = (search: string): SettingsSection | undefined => {
  const section = new URLSearchParams(search).get("section");
  return isSettingsSection(section) ? section : undefined;
};
