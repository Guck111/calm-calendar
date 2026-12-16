// Website screenshots of the UI with English mock data: every palette of Calm and the other styles, light and dark.
// Run by scripts/retake-screenshots.mjs site; alone: start the dev server (npm run dev), then node scripts/screenshots.mjs site/shots
// With the start of a name (strips, scarlet/week) only those are retaken
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { capture, launch, sleep } from "./lib/chrome.mjs";

const [OUT, ONLY = ""] = process.argv.slice(2);
const browser = await launch(9333);

/** the picture, or its part given in CSS pixels, drawn at this width, as the bytes of an image file */
const encode = async (png, { size: width, part }, type, quality) => {
  const url = await browser.evaluate(`(async () => {
    const image = new Image();
    image.src = "data:image/png;base64,${png}";
    await image.decode();
    const canvas = document.createElement("canvas");
    const scale = image.width / ${WINDOW.width};
    const [x, y, w, h] = ${JSON.stringify(part ?? null)}?.map((v) => v * scale) ?? [0, 0, image.width, image.height];
    canvas.width = ${width};
    canvas.height = Math.round((h * ${width}) / w);
    const context = canvas.getContext("2d");
    context.imageSmoothingQuality = "high";
    context.drawImage(image, x, y, w, h, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("${type}", ${quality});
  })()`);
  return Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
};

const save = (name, data) => {
  const file = join(OUT, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
  console.log("saved", name);
};

const typeQuickAdd = async () => {
  await browser.evaluate(`document.querySelector('input[aria-label="Quick add an event"]').focus()`);
  await browser.cdp("Input.insertText", { text: "Fri 7pm Movie night with Anna 2h #family" });
};
const openEvent = () => browser.evaluate(`[...document.querySelectorAll("button")].find((b) => b.textContent.startsWith("Design sync")).click()`);
const openDentist = () => browser.evaluate(`[...document.querySelectorAll("button")].find((b) => b.textContent.startsWith("Dentist")).click()`);
const goOffline = async () => {
  await browser.evaluate(`globalThis.calmMock.outage = "network"; document.querySelector('button[aria-label="Refresh"]').click()`);
  await sleep(1500);
};
const openSubscriptions = async () => {
  await browser.evaluate(`document.querySelector("#settings-tab-calendar").click()`);
  await sleep(300);
  await browser.evaluate(`[...document.querySelectorAll("h4, h3, label, span")].find((e) => e.textContent.trim() === "Calendar subscriptions").scrollIntoView({ block: "start" })`);
};
const typeQuickWindow = () => browser.cdp("Input.insertText", { text: "Fri 7pm Movie night with Anna 2h #family" });
const FEED = { id: "outlook", url: "https://outlook.office365.com/owa/calendar/example/calendar.ics", name: "Studio schedule", color: "#8e63ce" };

const WINDOW = { path: "/", width: 1440, height: 900, size: 1600 };
const WIDGET = { path: "/?window=widget", width: 340, height: 760, clip: "[class*='card']", transparent: true, size: 600 };
const CALM = {
  week: { ...WINDOW, view: "week" },
  month: { ...WINDOW, view: "month" },
  event: { ...WINDOW, view: "week", before: openEvent },
  schedule: { ...WINDOW, view: "agenda" },
  "quick-add": { ...WINDOW, view: "week", before: typeQuickAdd },
  widget: WIDGET,
  agenda: { path: "/?window=agenda", width: 340, height: 440, size: 600 },
  tasks: { ...WINDOW, view: "week", sidebar: "tasks" },
  overlap: { ...WINDOW, view: "week", before: openDentist },
  offline: { ...WINDOW, view: "week", before: goOffline },
  feeds: { path: "/?window=settings", width: 720, height: 560, size: 1200, storage: { "calm.feeds": [FEED] }, before: openSubscriptions },
  alert: { path: "/?window=alert", width: 460, height: 400, clip: "[class*='card']", transparent: true, size: 690 },
  quick: { path: "/?window=quick", width: 520, height: 200, clip: "[class*='panel']", transparent: true, size: 780, before: typeQuickWindow },
};
/** x, y, width, height of the side panel and the beginning of the calendar */
const LEFT_EDGE = [0, 0, 341.2, 900];
const STYLES = { classic: "classic", paper: "paper", obsidian: "obsidian", showcase: "showcase", monochrome: "mono" };

const shots = [
  ...["yellow", "scarlet", "violet"].flatMap((accent) => Object.entries(CALM).map(([name, options]) => [`${accent}/${name}`, { ...options, accent }])),
  ...Object.entries(STYLES).flatMap(([name, style]) => {
    const picture = { ...WINDOW, style, view: name === "paper" ? "month" : "week" };
    return [[`styles/${name}`, picture], [`strips/${name}`, { ...picture, size: 480, part: LEFT_EDGE }]];
  }),
];

try {
  for (const [name, { size, part, ...options }] of shots.filter(([name]) => name.startsWith(ONLY))) {
    for (const scheme of ["light", "dark"]) {
      const { data } = await capture(browser, { ...options, scheme });
      save(`${name}-${scheme}.webp`, await encode(data, { size, part }, "image/webp", 0.88));
      if (name === "yellow/week" && scheme === "dark") save("week-og.jpg", await encode(data, { size }, "image/jpeg", 0.9));
    }
  }
} finally {
  browser.close();
}
