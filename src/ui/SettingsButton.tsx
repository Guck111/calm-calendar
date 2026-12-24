// Gear in the toolbar. In the app settings open in a separate window
// (it can be dragged outside the calendar), in the browser — in a window on top of the page.
import { useUnit } from "effector-react";
import { t } from "@/shared/i18n";
import { reloadRequested } from "@/model/events";
import { $settingsDialogOpen, $settingsDialogSection, settingsClosed, settingsRequested } from "@/model/settings-window";
import { Button } from "./Button";
import { Gear } from "./icons";
import { SettingsDialog } from "./Settings";

export const SettingsButton = () => {
  const [open, section, request, close, reload] = useUnit([$settingsDialogOpen, $settingsDialogSection, settingsRequested, settingsClosed, reloadRequested]);
  return (
    <>
      <Button variant="ghost" icon onClick={() => request()} title={t.common.settings} aria-label={t.common.settings}>
        <Gear />
      </Button>
      {open && <SettingsDialog startSection={section} onClose={() => close()} onReschedule={reload} />}
    </>
  );
};
