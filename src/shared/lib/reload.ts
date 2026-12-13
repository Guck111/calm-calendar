let holders = 0;
let waiting = false;
const savers = new Set<() => void>();

export const beforeReload = (save: () => void): (() => void) => {
  savers.add(save);
  return () => void savers.delete(save);
};

export const requestReload = (): void => {
  if (holders) {
    waiting = true;
    return;
  }
  savers.forEach((save) => save());
  window.location.reload();
};

export const holdReload = (): (() => void) => {
  holders++;
  return () => {
    holders--;
    if (!waiting) return;
    waiting = false;
    requestReload();
  };
};

export const reloadHolder = (): ((hold: boolean) => void) => {
  let release: (() => void) | undefined;
  return (hold) => {
    if (hold) release ??= holdReload();
    else {
      release?.();
      release = undefined;
    }
  };
};
