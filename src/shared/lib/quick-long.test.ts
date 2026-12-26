// A long text pasted into the quick add field must not freeze it, in any language. Such a text takes some tens of milliseconds;
// the limit is far above that, for a slow computer and for the mutation tests, and far below what work that grows with the
// square of the length would take.
import { expect, it } from "vitest";
import type { Lang } from "@/shared/i18n";
import { parseQuick } from "./quick";

const now = new Date(2026, 10, 4, 18, 0);
const MARK = "\u200b";

it.each<[Lang, string, string]>([
  ["en", "tomorrow", "dinner at 7pm"],
  ["ru", "завтра", "ужин в 7 вечера"],
  ["uk", "завтра", "вечеря о 7 вечора"],
  ["be", "заўтра", "вячэра а 7 вечара"],
  ["es", "mañana", "cena a las 9 hs"],
  ["fr", "demain", "dîner à 19h"],
  ["pt", "amanhã", "jantar às 9hs"],
  ["de", "morgen", "Essen um 7 abends"],
  ["ar", "غدا", "عشاء الساعة 7 مساء"],
  ["hi", "कल", "शाम 7 बजे मीटिंग"],
  ["bn", "কাল", "সন্ধ্যা 7টায় মিটিং"],
  ["ja", "明日", "午後7時 会議"],
  ["zh", "明天", "晚上7点 开会"],
  ["ko", "내일", "오후 7시 회의"],
])("quick add in %s reads a long text quickly", (lang, day, plan) => {
  const texts = [
    `${day} `.repeat(2000),
    `${plan} `.repeat(1000),
    day.repeat(4000),
    `${plan} `.replaceAll(" ", MARK).repeat(1000),
    `${day[0]}${MARK}${day.slice(1)} `.repeat(2000),
    `${"1".repeat(64_000)}x`,
    `${day} ${plan} ${"12 ".repeat(6000)}`,
    `${plan} #${"3".repeat(64_000)}`,
  ];
  const started = performance.now();
  for (const text of texts) parseQuick(text, now, [], lang);
  expect(performance.now() - started).toBeLessThan(4000);
});

// the forms that look at the phrase around them (quick-spoken.ts)
it.each<[Lang, string[]]>([
  ["ru", ["в 9 часов ", "в 5 часов вечера ", "вечером в 8 ", "в 9 врач, "]],
  ["en", ["half past 7 ", "evening half past 7 ", "monday 9 at 5 High ", "tomorrow evening at 8 "]],
  ["de", ["halb 8 ", "Abend halb 8 ", "morgen Abend halb 8 "]],
  ["es", ["de 5pm a 7 ", "5 a 7pm ", "entre las 3 y las 5pm "]],
  ["fr", ["7h et demie ", "demain soir 7h et demie ", "2h de l'après-midi à 4h de l'après-midi "]],
])("the hour as people say it in %s, said a thousand times", (lang, forms) => {
  const started = performance.now();
  for (const form of forms) parseQuick(form.repeat(1000), now, [], lang);
  parseQuick(forms.join("").repeat(300), now, [], lang);
  expect(performance.now() - started).toBeLessThan(4000);
});
