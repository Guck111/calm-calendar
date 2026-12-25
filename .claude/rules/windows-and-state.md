---
paths:
  - "src/model/**"
  - "src/widget/**"
  - "src/agenda/**"
  - "src/quick/**"
  - "src/alert/**"
  - "src/settings/**"
  - "src/app/**"
  - "src/ui/**"
---

# Windows, state and interface

- Each window is a separate page. State shared by windows has one owner; the others get it through `src/shared/api/bus.ts` and ask for it when they start. Messages can arrive in the other order: number them or ignore the older one.
- A page cannot tell that its own window is hidden: that comes from Rust.
- Anything new that holds account data (store, cache, file, schedule) is cleared when that account signs out, in every window, also when an answer arrives after the sign-out. Other accounts stay untouched.
- An expired sign-in is not a sign-out: typed text, open forms and waiting deletions survive it.
- A setting kept in the browser storage: `createStoredSetting`, its key in both lists `SETTINGS` (`kept.ts`, `kept.rs`), or a crash takes it back. A setting saved by Rust: after a failed write go back to the last saved value, not to the previous one on screen.
- A new source of an event draft fills every field the form reads (guests, Meet, attachments, time zone): a missing field silently hides its part of the form.
- A new layer (dialog, menu, card): Escape closes only the top one, and the calendar's keys do not work under it. Test it over the open event form: typed text must stay. A new screen or state is a line in `SCREENS` of `e2e/ui/keyboard-walk.e2e.ts`.
- New text goes into all 14 dictionaries in `src/shared/i18n`. Check a doubtful translation yourself, there is nobody to pass it to.
