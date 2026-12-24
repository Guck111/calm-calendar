// Microsoft Store screenshots that the website does not use, 2880x1800.
// Run by scripts/retake-screenshots.mjs; alone: start the dev server (npm run dev), then node scripts/screenshot-store.mjs docs/store [frame]
// With a frame name (a key of FRAMES) only that image is retaken.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { capture, launch, sleep } from "./lib/chrome.mjs";

const OUT = process.argv[2];
mkdirSync(OUT, { recursive: true });
const browser = await launch(9334);

const WINDOW = { path: "/", width: 1440, height: 900 };

const save = (name, data) => {
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, "base64"));
  console.log("saved", name);
};

const openEvent = (title) =>
  browser.evaluate(`[...document.querySelectorAll("button")].find((b) => b.textContent.startsWith(${JSON.stringify(title)})).click()`);

/** small windows (widget, alert, tray agenda) laid out over a backdrop on a 1440x900 page at 2× */
const compose = async (name, html) => {
  await browser.cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
  await browser.cdp("Emulation.setDefaultBackgroundColorOverride", {});
  await browser.cdp("Page.navigate", { url: "about:blank" });
  await sleep(300);
  await browser.evaluate(`document.open(); document.write(${JSON.stringify(html)}); document.close(); new Promise((r) => setTimeout(r, 500))`);
  save(name, (await browser.cdp("Page.captureScreenshot", { format: "png" })).data);
};

const img = (shot, zoom, style = "") =>
  `<img src="data:image/png;base64,${shot.data}" style="width:${shot.width * zoom}px;height:${shot.height * zoom}px;display:block;${style}">`;

const center = (selector) =>
  browser.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, top: r.y, height: r.height }; })()`);

const mouse = (type, { x, y }) => browser.cdp("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });

/** opens the task panel and holds a task over Thursday 13:00 with the button down, so the grid shows where it lands */
const dragTaskIntoWeek = async () => {
  await browser.evaluate(`document.querySelector("[role=tab][aria-label=Tasks]").click()`);
  await sleep(800);
  const task = await browser.evaluate(`(() => { const b = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Renew passport");
    const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  const column = await center(`main [data-drop-time="${await browser.evaluate("new Date(Date.now() + 864e5).toLocaleDateString('sv')")}"]`);
  const target = { x: column.x, y: column.top + (column.height * 13) / 24 + 4 };
  await mouse("mouseMoved", task);
  await mouse("mousePressed", task);
  for (let i = 1; i <= 10; i++) {
    await mouse("mouseMoved", { x: task.x + ((target.x - task.x) * i) / 10, y: task.y + ((target.y - task.y) * i) / 10 });
    await sleep(30);
  }
};

const INK = "#2a2212";
const SOFT_INK = "#5a4e36";
const SHADOW = "box-shadow:0 30px 80px rgba(84,62,16,.30);border-radius:14px;overflow:hidden";
const pill = (text, colors = `background:${INK};color:#ffe08a`) =>
  `<span style="display:inline-block;padding:10px 22px;border-radius:999px;${colors};font-size:22px;font-weight:500">${text}</span>`;
/** the frames go light and dark in turn; on a dark one the app is dark too, a light widget lies on white */
const LIGHT = {
  scheme: "light",
  backdrop: "radial-gradient(900px 620px at 78% 8%,#ffe9ae 0%,transparent 70%),linear-gradient(135deg,#fdf9ee 0%,#faf1da 55%,#f6e6cf 100%)",
  ink: INK,
  softInk: SOFT_INK,
  shadow: SHADOW,
  chip: "background:rgba(255,255,255,.75);border:1px solid #e6d8b4",
  panel: "#fdfcf7",
  window: { bg: "#f7f8fb", bar: "#eceff5", line: "#e3e7ef", heading: "#dfe4ee", text: "#e6e9f0", mark: "#8a93a8" },
};
const DARK = {
  scheme: "dark",
  backdrop: "radial-gradient(900px 620px at 78% 8%,rgba(255,196,64,.30) 0%,transparent 70%),linear-gradient(135deg,#1c160c 0%,#15110a 55%,#0f0c07 100%)",
  ink: "#fbf1da",
  softInk: "#d9c9a4",
  shadow: "box-shadow:0 30px 80px rgba(0,0,0,.6),0 0 0 1px rgba(255,236,190,.12);border-radius:14px;overflow:hidden",
  chip: "background:rgba(255,236,190,.07);border:1px solid rgba(255,236,190,.22)",
  panel: "#1b1710",
  window: { bg: "#23211d", bar: "#2c2a25", line: "#35322c", heading: "#3a3730", text: "#33302a", mark: "#8a8478" },
};
const chip = (text, look = LIGHT) =>
  `<span dir="auto" style="display:inline-block;margin:0 10px 12px 0;padding:8px 16px;border-radius:999px;${look.chip};font-size:18px;color:${look.softInk}">${text}</span>`;
const at = (style, html) => `<div style="position:absolute;${style}">${html}</div>`;

const jost = (subset, range) =>
  `@font-face{font-family:Jost;font-weight:100 900;unicode-range:${range};src:url(data:font/woff2;base64,${readFileSync(`node_modules/@fontsource-variable/jost/files/jost-${subset}-wght-normal.woff2`, "base64")})}`;
/** the font of the Calm style for the headlines and the text around the app */
const JOST = jost("latin", "U+0000-00FF,U+2000-206F") + jost("cyrillic", "U+0400-045F");

/** a feature image of the listing: headline and a line of text on the left, the app on the right; the look is light unless given */
const feature = (name, { title, text, extra = "", art, look = LIGHT }) =>
  compose(name, `<style>${JOST}</style><body style="margin:0;width:1440px;height:900px;position:relative;overflow:hidden;font-family:Jost,'Segoe UI Variable Display','Segoe UI',sans-serif;background:${look.backdrop}">
    <div style="position:absolute;left:72px;top:80px;width:420px;color:${look.ink}">
      <div style="font-size:52px;line-height:1.08;font-weight:500;letter-spacing:-.5px">${title}</div>
      <div style="margin-top:24px;font-size:24px;line-height:1.35;color:${look.softInk}">${text}</div>
      <div style="margin-top:28px">${extra}</div>
    </div>${art}</body>`);

/** another program's window drawn in plain blocks, so the app's own windows are seen over it */
const otherProgram = ({ window: c, shadow }) => `<div style="width:808px;height:756px;background:${c.bg};${shadow}">
  <div style="height:40px;background:${c.bar};display:flex;justify-content:flex-end;align-items:center;gap:26px;padding-right:20px;color:${c.mark};font-size:16px">— ▢ ✕</div>
  <div style="height:44px;border-bottom:1px solid ${c.line};display:flex;align-items:center;gap:14px;padding:0 24px">${[60, 44, 52, 38, 70].map((w) => `<div style="height:16px;width:${w}px;border-radius:6px;background:${c.line}"></div>`).join("")}</div>
  <div style="padding:40px 64px;display:grid;gap:18px"><div style="height:26px;width:46%;border-radius:8px;background:${c.heading};margin-bottom:10px"></div>${[92, 86, 95, 70, 0, 88, 93, 81, 64, 0, 90, 84, 77, 91, 58, 0, 87, 72].map((w) => (w ? `<div style="height:13px;width:${w}%;border-radius:7px;background:${c.text}"></div>` : `<div style="height:6px"></div>`)).join("")}</div></div>`;

const hero = async () => {
  const app = { path: "/", width: 1200, height: 800, before: dragTaskIntoWeek };
  const lightApp = await capture(browser, { ...app, scheme: "light" });
  await mouse("mouseReleased", { x: 0, y: 0 });
  const darkApp = await capture(browser, { ...app, scheme: "dark" });
  await mouse("mouseReleased", { x: 0, y: 0 });
  const widget = { path: "/?window=widget", width: 340, height: 760, clip: "[class*='card']", transparent: true, scale: 2.5 };
  const lightWidget = await capture(browser, { ...widget, scheme: "light" });
  const darkWidget = await capture(browser, { ...widget, scheme: "dark" });
  await feature("screenshot-hero", {
    title: "Google Calendar and Tasks on your Windows desktop",
    text: "Drag a task into your day. Keep the next event in a desktop widget.",
    extra: pill("Free · No ads", `background:#ffd257;color:${INK}`),
    look: DARK,
    art: at("left:510px;top:48px", img(lightApp, 0.68, DARK.shadow)) + at("left:600px;top:150px", img(darkApp, 0.68, DARK.shadow)) +
      at("left:72px;bottom:72px;display:flex;gap:20px", img(lightWidget, 0.54, `${DARK.shadow};background:#fff`) + img(darkWidget, 0.54, DARK.shadow)),
  });
};

const key = (label, size = 22) =>
  `<span style="display:inline-block;min-width:${size + 6}px;padding:${size * 0.36}px ${size * 0.72}px;border-radius:10px;background:#fff;border:1px solid #e0cf9f;box-shadow:0 3px 0 #e0cf9f;font-size:${size}px;font-weight:600;color:${INK};text-align:center">${label}</span>`;
const plus = `<b style="font-size:22px;color:${SOFT_INK}">+</b>`;

// phrases from the quick add table in docs/features.md, each checked against the parser of its language
const PHRASES = ["завтра 19:00 английский 50 мин", "mañana a las 19:00 clase de inglés", "demain 19h cours d'anglais", "morgen 19 Uhr Englischkurs", "明日19時 英会話 50分", "कल शाम 7 बजे इंग्लिश क्लास", "غدًا الساعة 7 مساءً درس إنجليزي"];

const quickAdd = async () => {
  const quick = await capture(browser, {
    path: "/?window=quick", width: 520, height: 200, scheme: "light",
    before: async () => {
      await browser.evaluate(`document.querySelector('input[aria-label="Quick add an event"]').focus()`);
      await browser.cdp("Input.insertText", { text: "Fri 7pm Movie night with Anna 2h #family" });
    },
  });
  await feature("screenshot-quick-add-store", {
    title: "Type it the way you say it",
    text: "One line over any window: press the shortcut, type, press Enter. Works in 14 languages.",
    extra: `${key("Ctrl")} ${plus} ${key("Alt")} ${plus} ${key("Space")}<div style="margin-top:44px">${PHRASES.map((phrase) => chip(phrase)).join("")}</div>`,
    art: at("left:560px;top:72px", otherProgram(LIGHT)) + at("left:613px;top:250px", img(quick, 1.35, SHADOW)),
  });
};

const reminders = async () => {
  const alert = await capture(browser, { path: "/?window=alert", width: 460, height: 260, clip: "[class*='card']", transparent: true, scheme: "dark" });
  const agenda = await capture(browser, { path: "/?window=agenda", width: 340, height: 440, scheme: "dark" });
  await feature("screenshot-reminders-store", {
    title: "Never miss a call",
    text: "A minute before a call a small window comes up over everything, with Join. Reminders arrive even when the calendar is closed to the tray.",
    extra: `<div style="margin-bottom:12px;font-size:18px;font-weight:600;color:${DARK.softInk}">Reminder sound</div>${["Chime", "Bell", "Marimba", "Your own sound"].map((sound) => chip(sound, DARK)).join("")}`,
    look: DARK,
    art: at("left:560px;top:72px", otherProgram(DARK)) + at("left:620px;top:170px", img(alert, 1.25, DARK.shadow)) + at("right:40px;bottom:72px", img(agenda, 0.95, DARK.shadow)),
  });
};

const account = (color, name, email) =>
  `<div style="display:flex;align-items:center;gap:14px;margin-bottom:14px;padding:12px 18px;border-radius:14px;background:rgba(255,255,255,.75);border:1px solid #e6d8b4;width:fit-content">
    <span style="width:14px;height:14px;border-radius:4px;background:${color}"></span>
    <span style="font-size:20px;font-weight:600;color:${INK}">${name}</span><span style="font-size:18px;color:${SOFT_INK}">${email}</span></div>`;

const accounts = async () => {
  // "Hiring panel" in the work account overlaps "Dentist" in the personal one; its card says so
  const app = await capture(browser, { path: "/", width: 1200, height: 800, scheme: "light" });
  const card = await capture(browser, { path: "/", width: 1200, height: 800, scheme: "light", clip: "[role=dialog]", before: () => openEvent("Hiring panel") });
  await feature("screenshot-accounts-store", {
    title: "Work and personal in one window",
    text: "Add every Google account you have. When a work meeting clashes with a personal plan, the calendar marks it.",
    extra: account("#4f8ef7", "Personal", "me@example.com") + account("#e8a33d", "Work", "work@example.com"),
    art: at("left:520px;top:64px", img(app, 0.71, SHADOW)) + at("right:72px;bottom:72px", img(card, 1.15, SHADOW)),
  });
};

// back to front: each window a little lower and to the right of the one behind it
const CASCADE = [
  { style: "paper", scheme: "light" },
  { style: "mono", scheme: "dark" },
  { style: "showcase", scheme: "light" },
  { style: "calm", accent: "violet", scheme: "dark" },
  { style: "calm", accent: "scarlet", scheme: "light" },
];

const styles = async () => {
  const shots = [];
  for (const look of CASCADE) shots.push(await capture(browser, { path: "/", width: 1200, height: 800, ...look }));
  // the picker of styles and palettes from Settings
  const picker = await capture(browser, { path: "/?window=settings", width: 760, height: 760, scheme: "dark", clip: "section:has([aria-label=Palette])", transparent: true,
    before: () => browser.evaluate(`document.querySelector("section:has([aria-label=Palette]) [class*=fonts]").style.display = "none"`) });
  await feature("screenshot-styles-store", {
    title: "Make it yours",
    text: "Six styles, each in light and dark. Calm comes in yellow, scarlet and violet. The widget, the tray and the alerts follow.",
    look: DARK,
    art: shots.map((shot, i) => at(`left:${540 + i * 52}px;top:${56 + i * 92}px`, img(shot, 0.52, DARK.shadow))).join("") +
      at("left:72px;bottom:72px", `<div style="padding:24px 24px 18px;background:${DARK.panel};${DARK.shadow}">${img(picker, 380 / picker.width)}</div>`),
  });
};

const press = async (key, code, keyCode, modifiers = 0) => {
  await browser.cdp("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: keyCode, modifiers });
  await browser.cdp("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode, modifiers });
};
const CTRL = 2;

const shortcut = (keys, label) =>
  `<div style="display:flex;align-items:center;gap:10px;margin-bottom:16px">${keys.map((k) => key(k, 17)).join(" ")}<span style="margin-left:8px;font-size:20px;color:${SOFT_INK}">${label}</span></div>`;

const keyboard = async () => {
  // an event chosen from the keyboard, then Ctrl+K: its actions come first in the menu
  const menu = await capture(browser, {
    path: "/", width: 1200, height: 800, scheme: "light",
    before: async () => {
      await browser.evaluate(`[...document.querySelectorAll("main button[data-event-key]")].find((b) => b.textContent.startsWith("Design sync")).focus()`);
      await press("k", "KeyK", 75, CTRL);
    },
  });
  const sheet = await capture(browser, { path: "/", width: 1200, height: 800, scheme: "light", clip: "[role=dialog]", before: () => press("?", "Slash", 191, 8) });
  await feature("screenshot-keyboard-store", {
    title: "Everything from the keyboard",
    text: "Pick an event with the arrows, then move it, copy it or add a call without touching the mouse.",
    extra: shortcut(["Ctrl", "K"], "Command menu") + shortcut(["N"], "Quick add") + shortcut(["D", "W", "M", "A"], "Views") + shortcut(["?"], "All shortcuts"),
    art: at("left:520px;top:64px", img(menu, 0.71, SHADOW)) + at("right:72px;bottom:72px", img(sheet, 0.8, SHADOW)),
  });
};

const clickButton = (text, scope = "document") =>
  browser.evaluate(`[...${scope}.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(text)}).click()`);

/** the edit form of "Design sync" with two guests at 14:00, when Anna is busy (see mockBusy in src/shared/api/mock.ts), and "Find a time" open */
const findTimeForm = async () => {
  await openEvent("Design sync");
  await sleep(500);
  await clickButton("Edit", `document.querySelector("[role=dialog]")`);
  await sleep(800);
  for (const email of ["anna@example.com", "sam@example.com"]) {
    await browser.evaluate(`document.querySelector('input[aria-label="Add a guest by email"]').focus()`);
    await browser.cdp("Input.insertText", { text: email });
    await press("Enter", "Enter", 13);
  }
  await browser.evaluate(`(() => { const input = document.querySelector('[role=dialog] input[data-time-field]');
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "14:00");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.blur(); })()`);
  await sleep(1200);
  await clickButton("Find a time");
  await sleep(800);
  // the fields between the time and the guests are left out of the picture, so the form fits the frame
  await browser.evaluate(`(() => { document.activeElement.blur();
    for (const field of document.querySelectorAll("[role=dialog] form > *"))
      if (["All day", "Repeat", "Calendar", "Reminder", "Remind even in Do not disturb", "Location", "Description"].includes(field.querySelector("span")?.textContent ?? field.textContent) || /more/i.test(field.className)) field.style.display = "none"; })()`);
  await sleep(300);
};

const findTime = async () => {
  const app = await capture(browser, { path: "/", width: 1200, height: 800, scheme: "dark" });
  const form = await capture(browser, { path: "/", width: 1200, height: 1000, scheme: "dark", clip: "[role=dialog]", before: findTimeForm });
  const free = await capture(browser, { path: "/", width: 1200, height: 800, scheme: "dark", clip: "[role=dialog]", before: () => browser.evaluate(`document.querySelector('button[aria-label="Free time"]').click()`) });
  await feature("screenshot-find-time-store", {
    title: "Find a time that works",
    text: "Add guests and see who is busy. One click picks the nearest hour when everyone is free. Your own free time goes out as text.",
    look: DARK,
    art: at("left:520px;top:64px", img(app, 0.71, DARK.shadow)) + at("right:72px;bottom:72px", img(form, 0.95, DARK.shadow)) +
      at("left:72px;bottom:72px", img(free, 0.9, DARK.shadow)),
  });
};

const ACCENT = "#9a6b00";
const icon = (paths) =>
  `<svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="${ACCENT}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;

// each line checked against docs/features.md → Privacy and permissions, Usage statistics, Offline
const PROMISES = [
  [icon(`<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>`), "Straight to Google", "Your events go between your computer and Google. They never reach us."],
  [icon(`<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/>`), "No ads", "The app shows no ads and sells nothing about you."],
  [icon(`<path d="M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16"/>`), "Source on GitHub", "Anyone can read the code. PolyForm Shield license."],
  [icon(`<path d="M7 18h10a4 4 0 0 0 .7-7.94A6 6 0 0 0 6.2 9.1 4.5 4.5 0 0 0 7 18z"/><path d="M3 3l18 18"/>`), "Works offline", "The weeks you last opened are there without a network."],
  [icon(`<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/>`), "You choose the access", "Tasks, Drive and guests' availability are optional: each has its own checkbox at sign-in."],
  [icon(`<rect x="2" y="7" width="20" height="10" rx="5"/><circle cx="7" cy="12" r="3"/>`), "Statistics you can turn off", "A few anonymous events, never your calendar. One switch in Settings."],
];

const promise = ([svg, title, text]) => `<div style="box-sizing:border-box;width:394px;height:238px;padding:28px 30px;border-radius:18px;background:rgba(255,255,255,.82);box-shadow:0 18px 50px rgba(84,62,16,.14)">
  ${svg}<div style="margin-top:16px;font-size:25px;font-weight:700;color:${INK}">${title}</div>
  <div style="margin-top:8px;font-size:19px;line-height:1.4;color:${SOFT_INK}">${text}</div></div>`;

const privacy = () =>
  feature("screenshot-privacy-store", {
    title: "Your calendar stays yours",
    text: "No server of ours stands between you and Google, and no ads.",
    extra: pill("Free · Source on GitHub"),
    art: at("left:560px;top:72px;display:grid;grid-template-columns:394px 394px;gap:20px", PROMISES.map(promise).join("")),
  });

const FRAMES = { hero, quickAdd, reminders, accounts, styles, keyboard, findTime, privacy };

async function rest() {
  save("screenshot-event", (await capture(browser, { ...WINDOW, scheme: "light", before: () => openEvent("Design sync") })).data);
  save("screenshot-schedule", (await capture(browser, { ...WINDOW, scheme: "light", view: "agenda" })).data);
  save("screenshot-obsidian-dark", (await capture(browser, { ...WINDOW, scheme: "dark", style: "obsidian" })).data);
  save("screenshot-paper", (await capture(browser, { ...WINDOW, scheme: "light", style: "paper", view: "month" })).data);

  // the widget is 300 CSS px wide; scale 2.5 makes it 375 px on the 2× page
  const widget = { path: "/?window=widget", width: 340, height: 760, clip: "[class*='card']", transparent: true, scale: 2.5 };
  const light = await capture(browser, { ...widget, scheme: "light" });
  const dark = await capture(browser, { ...widget, scheme: "dark" });
  const compact = await capture(browser, { ...widget, scheme: "dark", compact: true });
  await compose("screenshot-widget-store", `<body style="margin:0;width:1440px;height:900px;background:radial-gradient(900px 620px at 50% 0%,rgba(255,196,64,.30) 0%,transparent 70%),#15110a;display:flex;align-items:center;justify-content:center;gap:56px">
    ${img(light, 1.15, "background:#fff;border-radius:24px")}${img(dark, 1.15)}${img(compact, 1.15)}</body>`);

  const backdrop = await capture(browser, { ...WINDOW, scheme: "light" });
  // the alert and the agenda at their real size: where Windows puts them, over the calendar
  const alert = await capture(browser, { path: "/?window=alert", width: 460, height: 260, clip: "[class*='card']", transparent: true, scheme: "light" });
  const agenda = await capture(browser, { path: "/?window=agenda", width: 340, height: 440, scheme: "light" });
  const shadow = "box-shadow:0 24px 64px rgba(15,30,60,.28);border-radius:12px;overflow:hidden";
  await compose("screenshot-reminders", `<body style="margin:0;width:1440px;height:900px;position:relative;overflow:hidden">
    <div style="position:absolute;inset:0;filter:blur(3px) brightness(.82)">${img(backdrop, 1)}</div>
    <div style="position:absolute;left:50%;top:120px;transform:translateX(-50%)">${img(alert, 1, shadow)}</div>
    <div style="position:absolute;right:12px;bottom:12px">${img(agenda, 1, shadow)}</div></body>`);
}

try {
  const only = process.argv[3];
  if (only && !FRAMES[only]) throw new Error(`no frame "${only}", there are: ${Object.keys(FRAMES).join(", ")}`);
  for (const [name, make] of Object.entries(FRAMES)) if (!only || only === name) await make();
  if (!only) await rest();
} finally {
  browser.close();
}
