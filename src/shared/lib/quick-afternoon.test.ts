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
  ["zh", "明早上8点 开会", { title: "开会", start: at(5, 8), end: at(5, 9) }],
  ["zh", "明晚上7点 晚饭", { title: "晚饭", start: at(5, 19), end: at(5, 20) }],
  ["zh", "明晚7点 上课", { title: "上课", start: at(5, 19), end: at(5, 20) }],
  ["zh", "和小王，明晚7点吃饭", { title: "和小王， 吃饭", start: at(5, 19), end: at(5, 20) }],
  ["zh", "明晚0点 值班", { title: "值班", start: at(5, 0), end: at(5, 1) }],
  // an hour of the night is the one that is said
  ["zh", "明晚1点 看球", { title: "看球", start: at(5, 1), end: at(5, 2) }],
  ["ja", "明晩1時 番組", { title: "番組", start: at(5, 1), end: at(5, 2) }],
  ["zh", "出发 明早8点", { title: "出发", start: at(5, 8), end: at(5, 9) }],
  // «明» may be the end of a name or of another word: 小明, 昆明, 说明, 宏明
  ["zh", "小明晚上7点吃饭", { title: "小明 吃饭", start: at(4, 19), end: at(4, 20) }],
  ["zh", "昆明晚上8点航班", { title: "昆明 航班", start: at(4, 20), end: at(4, 21) }],
  ["zh", "周六和小明早上9点跑步", { title: "和小明 跑步", start: at(7, 9), end: at(7, 10) }],
  ["zh", "11月13日和王明早上9点开会", { title: "和王明 开会", start: at(13, 9), end: at(13, 10) }],
  ["zh", "周五去昆明早上9点航班", { title: "去昆明 航班", start: at(6, 9), end: at(6, 10) }],
  ["ja", "宏明晩ご飯 19時", { title: "宏明晩ご飯", start: at(4, 19), end: at(4, 20) }],
  // at the very start no name can end in it, so it is the day whatever stands further on
  ["zh", "明早9点 2号会议室", { title: "2号会议室", start: at(5, 9), end: at(5, 10) }],
  ["zh", "明早10点坐10号线去机场", { title: "坐10号线去机场", start: at(5, 10), end: at(5, 11) }],
  ["zh", "明早9点准备周一的会议", { title: "准备周一的会议", start: at(5, 9), end: at(5, 10) }],
  ["zh", "#work 明晚7点 2号会议室", { title: "2号会议室", start: at(5, 19), end: at(5, 20) }],
  ["ja", "明晩7時 金曜日の準備", { title: "金曜日の準備", start: at(5, 19), end: at(5, 20) }],
  ["zh", "明晚期末复习 7点", { title: "期末复习", start: at(5, 19), end: at(5, 20) }],
  // further on, when the line names another day
  ["zh", "周六 明早上9点跑步", { title: "明 跑步", start: at(7, 9), end: at(7, 10) }],
  ["ja", "土曜日 明晩ご飯 19時", { title: "明晩ご飯", start: at(7, 19), end: at(7, 20) }],
  ["zh", "产品说明晚上7点", { title: "产品说明", start: at(4, 19), end: at(4, 20) }],
  ["zh", "清明早8点扫墓", { title: "清明早 扫墓", start: at(4, 8), end: at(4, 9) }],
  ["zh", "周五交证明早上9点", { title: "交证明", start: at(6, 9), end: at(6, 10) }],
  ["zh", "周五说明晚会流程 9点", { title: "说明晚会流程", start: at(6, 9), end: at(6, 10) }],
  ["ar", "غدا بعد الظهر الساعة 3:30 اجتماع", { title: "اجتماع", start: at(5, 15, 30), end: at(5, 16, 30) }],
  ["ja", "明晩7時 夕食", { title: "夕食", start: at(5, 19), end: at(5, 20) }],
  ["ar", "غدا الساعة 3 بعد الظهر", { title: "", start: at(5, 15), end: at(5, 16) }],
  ["ar", "من 2 إلى 4 بعد الظهر اجتماع غدا", { title: "اجتماع", start: at(5, 14), end: at(5, 16) }],
  ["ar", "غدا الساعة 3 والنصف بعد الظهر اجتماع", { title: "اجتماع", start: at(5, 15, 30), end: at(5, 16, 30) }],
  ["ar", "غدا الساعة 3 وربع بعد الظهر اجتماع", { title: "اجتماع", start: at(5, 15, 15), end: at(5, 16, 15) }],
  ["ar", "غدا الساعة 12 والنصف بعد الظهر اجتماع", { title: "اجتماع", start: at(5, 12, 30), end: at(5, 13, 30) }],
  ["ar", "غدا الساعة 12:30 اجتماع بعد الظهر", { title: "اجتماع بعد الظهر", start: at(5, 12, 30), end: at(5, 13, 30) }],
  ["ar", "غدا الساعة 3 والربع بعد الظهر اجتماع", { title: "اجتماع", start: at(5, 15, 15), end: at(5, 16, 15) }],
  ["ar", "غدا الساعة 4 إلا ربعا بعد الظهر اجتماع", { title: "اجتماع", start: at(5, 15, 45), end: at(5, 16, 45) }],
  ["ar", "غدا الساعة 1 إلا ربع بعد الظهر اجتماع", { title: "اجتماع", start: at(5, 12, 45), end: at(5, 13, 45) }],
  ["ar", "غدا بعد الظهر الساعة 3 ونصف اجتماع", { title: "اجتماع", start: at(5, 15, 30), end: at(5, 16, 30) }],
  // the hour has a part of the day of its own
  ["ar", "غدا الساعة 9 صباحا التحضير لاجتماع بعد الظهر", { title: "التحضير لاجتماع بعد الظهر", start: at(5, 9), end: at(5, 10) }],
  // an hour of 24 is the one that is said
  ["ar", "غدا الساعة 15:00 اجتماع بعد الظهر", { title: "اجتماع بعد الظهر", start: at(5, 15), end: at(5, 16) }],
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
  ["zh", "今晚8点到0点 值班", at(4, 20), at(5, 0)],
  ["zh", "晚上8点到0点 值班", at(4, 20), at(5, 0)],
  ["zh", "明晚11点到1点 聚会", at(5, 23), at(6, 1)],
  ["zh", "明晚1点到3点 看球", at(5, 1), at(5, 3)],
  ["zh", "明晚8点到0点 值班", at(5, 20), at(6, 0)],
  // an hour of 24 is the one that is said
  ["zh", "明天晚上10点到15:00 值班", at(5, 22), at(6, 15)],
  ["hi", "कल शाम 6 से 15:00 बजे काम", at(5, 18), at(6, 15)],
  ["ar", "اجتماع غدا بعد الظهر الساعة 3 إلى 5", at(5, 15), at(5, 17)],
  ["ar", "اجتماع غدا بعد الظهر من 2 إلى 4", at(5, 14), at(5, 16)],
  ["ar", "اجتماع غدا بعد الظهر الساعة 3.30", at(5, 15, 30), at(5, 16, 30)],
  ["ar", "اجتماع غدا بعد الظهر الساعة 3–5", at(5, 15), at(5, 17)],
  ["ar", "اجتماع غدا بعد الظهر الساعة 3 — 5", at(5, 15), at(5, 17)],
  // a length and not the end of a range
  ["ar", "اجتماع غدا بعد الظهر الساعة 3 – 50 دقيقة", at(5, 15), at(5, 15, 50)],
  ["ar", "اجتماع غدا بعد الظهر الساعه 3", at(5, 15), at(5, 16)],
  ["zh", "明晚4点 看球", at(5, 16), at(5, 17)],
  ["zh", "明晚4点到6点 看球", at(5, 16), at(5, 18)],
  // without a part of the day both hours are as they are said
  ["zh", "明天10点到9点 值班", at(5, 10), at(6, 9)],
  ["hi", "कल शाम 6 से 8 बजे काम", at(5, 18), at(5, 20)],
  ["hi", "कल शाम 6 से 0:30 बजे काम", at(5, 18), at(6, 0, 30)],
  ["hi", "कल दोपहर 2 से 1 बजे काम", at(5, 14), at(6, 1)],
  // the end is earlier in the same hour
  ["ja", "午前10時30分から10時15分 会議", at(4, 10, 30), at(4, 22, 15)],
  // said as midnight, or a whole day
  ["zh", "上午10点到0点 值班", at(4, 10), at(5, 0)],
  ["hi", "कल सुबह 10 से 0:30 बजे ड्यूटी", at(5, 10), at(6, 0, 30)],
  ["ja", "午後0時から0時30分 会議", at(4, 12), at(4, 12, 30)],
  ["zh", "早上8点到8点 值班", at(4, 8), at(5, 8)],
  ["hi", "कल सुबह 10 से 12 बजे मीटिंग", at(5, 10), at(5, 12)],
  ["hi", "कल रात 10 से 2 बजे पार्टी", at(5, 22), at(6, 2)],
  ["bn", "কাল সকাল ১০টা থেকে ১২টা মিটিং", at(5, 10), at(5, 12)],
])("quick add in %s: the range of «%s» ends right after its start", (lang, phrase, start, end) => {
  expect(parseQuick(phrase, now, [], lang)).toMatchObject({ start, end });
});

it.each<[string, Date, boolean]>([
  ["اجتماع بعد الظهر 6 نوفمبر", at(6, 0), true],
  ["اجتماع بعد الظهر 6/11", at(6, 0), true],
  ["اجتماع غدا بعد الظهر 50 دقيقة", at(5, 0), true],
  ["اجتماع غدا بعد الظهر 3 أشخاص", at(5, 0), true],
])("quick add in Arabic: the number of «%s» is no hour", (phrase, start, allDay) => {
  expect(parseQuick(phrase, now, [], "ar")).toMatchObject({ start, allDay });
});

it("quick add in Chinese: an exam tomorrow morning with no hour is tomorrow", () => {
  expect(parseQuick("明早期末考试", now, [], "zh")).toMatchObject({ title: "期末考试", start: at(5, 0), allDay: true });
});

it("quick add in Chinese: an evening party of a name that ends in «明» stays on the day of the line", () => {
  expect(parseQuick("周五小明晚会", now, [], "zh")).toMatchObject({ title: "小明晚会", start: at(6, 0), allDay: true });
});

it("quick add in Arabic: the noon is taken out of the line, as up to 0.22.3", () => {
  expect(parseQuick("غدا بعد الظهر في الساعة 3 اجتماع", now, [], "ar").title).toBe("بعد في الساعة 3 اجتماع");
});

// in the first one «ص» begins a word and is not "a. m."
it.each(["غدا الساعة 3 صيانة بعد الظهر", "غدا بعد الظهر في الساعة 3 اجتماع", "غدا بعد الظهر، الساعة 3 اجتماع", "غدا وبعد الظهر الساعة 3 اجتماع", "غدا 3 والنصف بعد الظهر اجتماع"])(
  "quick add in Arabic: the hour of «%s», which the afternoon does not touch, is not at night",
  (phrase) => {
    expect(parseQuick(phrase, now, [], "ar")).toMatchObject({ start: at(5, 12), allDay: false });
  },
);

it("quick add in French: an afternoon with no hour is not noon", () => {
  expect(parseQuick("vendredi après-midi réunion", now, [], "fr")).toMatchObject({ title: "Après-midi réunion", start: at(6, 0), allDay: true });
});

it.each<[string, Date]>([
  ["غدا الساعة 1 والنصف ليلا سفر", at(5, 1)],
  ["غدا الساعة 2 إلا ربع ليلا سفر", at(5, 2)],
  ["غدا من الساعة 1 والنصف إلى 2 ليلا اجتماع", at(5, 1)],
  ["غدا الساعة 11 والنصف ظهرا اجتماع", at(5, 11)],
  ["غدا الساعة 12 إلا ربعا ظهرا غداء", at(5, 12)],
  // 11:45 is another half of the day
  ["غدا الساعة 12 إلا ربعا بعد الظهر غداء", at(5, 12)],
  ["غدا الساعة 9 والنصف اجتماع", at(5, 9)],
])("quick add in Arabic: with no afternoon the minutes in words of «%s» do not move the hour", (phrase, start) => {
  expect(parseQuick(phrase, now, [], "ar")).toMatchObject({ start, allDay: false });
});

it("quick add in Arabic: a word joined to the afternoon does not put the hour at night", () => {
  expect(parseQuick("اجتماع غدا لبعد الظهر الساعة 3", now, [], "ar")).toMatchObject({ start: at(5, 12) });
});
