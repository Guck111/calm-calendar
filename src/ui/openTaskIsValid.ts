export const openTaskIsValid = (): boolean =>
  document.querySelector<HTMLFormElement>("[data-task-editor]")?.reportValidity() ?? true;
