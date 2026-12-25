// Hindi quick add: "कल शाम 7 बजे इंग्लिश क्लास 50 मिनट #निजी @ऑफिस".
import { makeIndicParser } from "./quick-indic";

const HOUR = "घंटे|घंटा|घंटों";

export const parseQuickHi = makeIndicParser({
  today: "आज",
  // «कल» means both yesterday and tomorrow; in a calendar it's tomorrow
  tomorrow: "कल",
  dayAfterTomorrow: "परसों",
  tonight: "आज\\s+(?:रात|शाम)(?:\\s+को)?",
  inDays: "(\\d+)\\s+दिन\\s+(?:बाद|में)",
  inWeeks: "(\\d+)\\s+(?:हफ़्ते|हफ्ते|हफ़्तों|हफ्तों|सप्ताह)\\s+(?:बाद|में)",
  months: [
    "जनवरी/99|january",
    "फ़रवरी/99|फरवरी/99|february",
    "मार्च/99|march",
    "अप्रैल/99|april",
    "मई/99|may",
    "जून/99|june",
    "जुलाई/99|july",
    "अगस्त/99|august",
    "सितंबर/99|सितम्बर/99|september",
    "अक्टूबर/99|अक्तूबर/99|october",
    "नवंबर/99|नवम्बर/99|november",
    "दिसंबर/99|दिसम्बर/99|december",
  ],
  weekdays: ["सोमवार", "मंगलवार", "बुधवार", "गुरुवार|बृहस्पतिवार|वीरवार", "शुक्रवार", "शनिवार", "रविवार|इतवार"],
  weekdaySuffix: "\\s+को",
  dateSuffix: "\\s+को",
  next: "अगले|अगला|आने\\s+वाले",
  am: "सुबह|सवेरे|प्रातः",
  pm: "दोपहर|शाम",
  night: "रात",
  hourWord: "बजे",
  half: "साढ़े",
  quarterPast: "सवा",
  quarterTo: "पौने",
  oneAndHalf: "डेढ़",
  twoAndHalf: "ढाई",
  from: "से",
  until: "तक",
  midnight: "आधी\\s+रात(?:\\s+को)?",
  minute: "मिनट",
  hour: HOUR,
  halfHour: "आधा\\s+घंटा|आधे\\s+घंटे",
  forWord: "के\\s+लिए",
  prepositions: "को|में|पर|से|तक|का|के|की|और",
});
