// Website screenshots of the UI with English mock data: every palette of Calm and the other styles, light and dark.
// Run by scripts/retake-screenshots.mjs site; alone: start the dev server (npm run dev), then node scripts/screenshots.mjs site/shots
// With the start of a name (strips, scarlet/week) only those are retaken
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { capture, launch } from "./lib/chrome.mjs";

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
const openEvent = () =>
  browser.evaluate(`[...document.querySelectorAll("button")].find((b) => b.textContent.startsWith("Design sync")).click()`);

const WINDOW = { path: "/", width: 1440, height: 900, size: 1600 };
const WIDGET = { path: "/?window=widget", width: 340, height: 760, clip: "[class*='card']", transparent: true, size: 600 };
const CALM = {
  week: { ...WINDOW, view: "week" },
  month: { ...WINDOW, view: "month" },
  event: { ...WINDOW, view: "week", before: openEvent },
  schedule: { ...WINDOW, view: "agenda" },
  "quick-add": { ...WINDOW, view: "week", before: typeQuickAdd },
  widget: WIDGET,
};
/** x, y, width, height of two days of the sample week, from their heads down; the panels of Showcase have margins */
const TODAY_AND_TOMORROW = [792, 56, 320, 844];
const SHOWCASE_DAYS = [797, 54, 316, 833.45];
const STYLES = { classic: "classic", paper: "paper", obsidian: "obsidian", showcase: "showcase", monochrome: "mono" };

const shots = [
  ...["yellow", "scarlet", "violet"].flatMap((accent) => Object.entries(CALM).map(([name, options]) => [`${accent}/${name}`, { ...options, accent }])),
  ...Object.entries(STYLES).map(([name, style]) => [`styles/${name}`, { ...WINDOW, style, view: name === "paper" ? "month" : "week" }]),
  ...Object.entries(STYLES).map(([name, style]) => [`strips/${name}`, { ...WINDOW, style, view: "week", size: 480, part: name === "showcase" ? SHOWCASE_DAYS : TODAY_AND_TOMORROW }]),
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
