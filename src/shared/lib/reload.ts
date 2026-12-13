let holders = 0;
let waiting = false;

export const requestReload = (): void => {
  if (holders) waiting = true;
  else window.location.reload();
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
