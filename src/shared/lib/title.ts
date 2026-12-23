// The name an event or a task is shown under. Without a title it is a placeholder in the app language: the data keeps
// the title empty, so the placeholder changes with the language and never goes to Google.
import { t } from "@/shared/i18n";

export const titleOf = (item: { title: string }): string => item.title || t.common.untitled;
