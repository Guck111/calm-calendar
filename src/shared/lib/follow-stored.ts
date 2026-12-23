import { subscribe, type BusEvent } from "@/shared/api/bus";

export type Stored = { key: string; reread: () => void };

export const followStored = (changed: BusEvent, settings: readonly Stored[]): (() => void) => {
  const onStorage = (e: StorageEvent) => settings.filter(({ key }) => key === e.key).forEach(({ reread }) => reread());
  window.addEventListener("storage", onStorage);
  const off = subscribe(changed, () => settings.forEach(({ reread }) => reread()));
  return () => {
    window.removeEventListener("storage", onStorage);
    off();
  };
};
