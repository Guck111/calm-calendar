// The afternoon and the evening in words that the parsers of Chinese, Japanese, Arabic and French did not know, and the end
// of a range that begins in the morning
import { expect, it } from "vitest";
import type { Lang } from "@/shared/i18n";
import { parseQuick } from "./quick";

/** Wednesday, November 4, 2026 */
const now = new Date(2026, 10, 4, 6);
const at = (day: number, h: number, m = 0) => new Date(2026, 10, day, h, m);

it.each<[Lang, string, { title: string; start: Date; end: Date }]>([
  ["zh", "明晚7点 晚饭", { title: "晚饭", start: at(5, 19), end: at(5, 20) }],
  ["zh", "明晚 晚饭 7点", { title: "晚饭", start: at(5, 19), end: at(5, 20) }],
  ["zh", "明晚7点到9点 晚饭", { title: "晚饭", start: at(5, 19), end: at(5, 21) }],
  ["zh", "明早9点 开会", { title: "开会", start: at(5, 9), end: at(5, 10) }],
  ["ja", "明晩7時 夕食", { title: "夕食", start: at(5, 19), end: at(5, 20) }],
  ["ar", "غدا الساعة 3 بعد الظهر", { title: "", start: at(5, 15), end: at(5, 16) }],
  ["ar", "من 2 إلى 4 بعد الظهر اجتماع غدا", { title: "اجتماع", start: at(5, 14), end: at(5, 16) }],
  ["ar", "غدا الساعة 4 العصر اجتماع", { title: "اجتماع", start: at(5, 16), end: at(5, 17) }],
  ["fr", "demain à 3h de l'après-midi dentiste", { title: "Dentiste", start: at(5, 15), end: at(5, 16) }],
  ["fr", "demain de 2h à 4h de l’après-midi atelier", { title: "Atelier", start: at(5, 14), end: at(5, 16) }],
  ["fr", "sieste demain à 14h après-midi", { title: "Sieste après-midi", start: at(5, 14), end: at(5, 15) }],
])("quick add in %s: «%s»", (lang, phrase, event) => {
  expect(parseQuick(phrase, now, [], lang)).toMatchObject({ ...event, allDay: false });
});

it.each<[Lang, string, Date, Date]>([
  ["ja", "午前10時から12時まで", at(4, 10), at(4, 12)],
  ["ja", "朝9時から5時まで 仕事", at(4, 9), at(4, 17)],
  ["ja", "午前9時30分から9時45分 会議", at(4, 9, 30), at(4, 9, 45)],
  ["ja", "午後7時から9時 会議", at(4, 19), at(4, 21)],
  ["ja", "午前11時から午前1時 会議", at(4, 11), at(5, 1)],
  ["zh", "上午10点到12点 开会", at(4, 10), at(4, 12)],
  ["zh", "上午10点到1点 开会", at(4, 10), at(4, 13)],
  ["zh", "晚上10点到2点 聚会", at(4, 22), at(5, 2)],
  ["zh", "今晚11点到12点 聚会", at(4, 23), at(5, 0)],
  ["hi", "कल सुबह 10 से 12 बजे मीटिंग", at(5, 10), at(5, 12)],
  ["hi", "कल रात 10 से 2 बजे पार्टी", at(5, 22), at(6, 2)],
  ["bn", "কাল সকাল ১০টা থেকে ১২টা মিটিং", at(5, 10), at(5, 12)],
])("quick add in %s: the range of «%s» ends right after its start", (lang, phrase, start, end) => {
  expect(parseQuick(phrase, now, [], lang)).toMatchObject({ start, end });
});

it("quick add in French: an afternoon with no hour is not noon", () => {
  expect(parseQuick("vendredi après-midi réunion", now, [], "fr")).toMatchObject({ title: "Après-midi réunion", start: at(6, 0), allDay: true });
});
