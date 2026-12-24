// Walks a screen as a person without a mouse does: Tab until it comes round, the arrows inside a group. Every problem
// is a line of text, so a screen is covered by `expect(await walk(page)).toEqual([])`.
//
// - Everything the mouse can press (a native control or an element with a React press handler) is reached.
// - Enter and Space press a button, Space a checkbox: the click they make is caught before the app sees it.
// - The focus is seen: a picture of the control with the focus differs from the one without it.
// - The accessibility tree of Chromium has a role, a name and the state for what has the focus.
// - Tab follows the order on screen and stays inside the window on top.
import { expect, type CDPSession, type Page } from "@playwright/test";

/** What the mouse can press and the walk does not reach, each with its other way */
const OTHER_WAY: Record<string, string> = {
  "[data-drop-time]": "an empty hour starts an event there: N, Ctrl+K or Create, then its time",
  "[data-drop-day]": "an empty day starts an event there: N, Ctrl+K or Create, then its date",
  "[data-event-key] > [aria-hidden]": "the edge of an event changes its length: E opens the form with its end",
  "[data-date-field] ~ button, [data-time-field] ~ button": "Alt+Down or F4 in the field opens its calendar or list",
  "[data-field-popup] button": "Page Up, Page Down and T in the calendar of a field",
  "[data-field-popup]": "only keeps the focus where it is",
  "[data-scrim]": "Esc closes the side panel pulled out over the calendar",
};

/** Lines without a frame that show only the text cursor when they have the focus. A ring would be there with the mouse
 *  too, a new look: the user decides on it. A contrast theme draws one */
const ONLY_CURSOR = '[data-task-list] input[maxlength], [data-window="widget"] input';

type Stop = {
  id: number;
  text: string;
  /** controls that look and work alike have one kind: the slow checks run once for each */
  kind: string;
  press: "button" | "tick" | null;
  group: "ArrowRight" | "ArrowDown" | null;
  onlyCursor: boolean;
  acts: boolean;
  outside: boolean;
  options: boolean;
  box: Box;
  /** where the control before it stands now: a scroll moves both; null once Tab comes round to the start */
  previous: Box | null;
};
type Box = { left: number; right: number; top: number; bottom: number };

const install = () => {
  const ids = new Map<Element, number>();
  const idOf = (el: Element) => ids.get(el) ?? (ids.set(el, ids.size), ids.size - 1);
  const NATIVE = "button, a[href], input, select, textarea, summary";
  const propsOf = (el: Element) => {
    const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
    return (key ? (el as unknown as Record<string, unknown>)[key] : {}) as Record<string, unknown>;
  };
  const has = (el: Element, ...handlers: string[]) => handlers.some((h) => typeof propsOf(el)[h] === "function");
  const isShown = (el: Element) => {
    const { width, height } = el.getBoundingClientRect();
    return width > 0 && height > 0 && el.checkVisibility({ visibilityProperty: true }) && !el.closest("[inert]");
  };
  const textOf = (el: Element) =>
    `${el.tagName.toLowerCase()}${el.getAttribute("role") ? `[${el.getAttribute("role")}]` : ""} "${(
      el.getAttribute("aria-label") ||
      (el as HTMLInputElement).labels?.[0]?.textContent ||
      el.textContent ||
      el.className
    )
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, 50)}"`;
  const kindOf = (el: Element) => `${el.tagName}.${el.className}[${el.getAttribute("role")}] in ${el.parentElement?.className}`;
  const boxOf = (el: Element) => {
    const { left, right, top, bottom } = el.getBoundingClientRect();
    return { left, right, top, bottom };
  };
  const topWindow = () => [...document.querySelectorAll('[role="dialog"][aria-modal="true"], [data-holds-focus]')].filter(isShown).at(-1) ?? null;

  const pressOf = (el: Element) => {
    // the chosen one of the radio buttons stays chosen
    if (el.matches("[type=checkbox], [type=radio]:not(:checked)")) return "tick";
    return el.matches("button, summary, a[href]") ? "button" : null;
  };

  let part: Element | null = null;
  const entrance = document.createElement("span");
  entrance.tabIndex = 0;

  let hushed = false;
  let caught: Element | null = null;
  for (const type of ["focus", "blur", "focusin", "focusout"]) {
    window.addEventListener(type, (e) => hushed && e.stopImmediatePropagation(), true);
  }
  let catching = false;
  window.addEventListener(
    "click",
    (e) => {
      if (!catching) return;
      caught = e.target as Element;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    true,
  );
  const quiet = document.createElement("style");
  quiet.textContent = "*, ::before, ::after { transition: none !important; animation: none !important; caret-color: transparent !important }";
  document.head.append(quiet);

  let focused: HTMLElement | null = null;
  return {
    /** walk only this part of the screen: the focus goes right before it */
    enter(selector: string) {
      part = document.querySelector(selector);
      part?.before(entrance);
      entrance.focus();
    },
    leave: () => entrance.remove(),
    isInPart: () => part === null || part.contains(document.activeElement),
    /** the element that has the focus, null for the page itself */
    stop(onlyCursor: string): Stop | null {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const comesAfter = focused?.isConnected && focused.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING;
      const previous = focused && comesAfter ? boxOf(focused) : null;
      focused = el;
      const role = el.getAttribute("role") ?? (el.matches("[type=radio]") ? "radio" : null);
      const isTick = el.matches("[type=checkbox], [type=radio]");
      const top = topWindow();
      const vertical = el.closest("[role=tablist], [role=listbox], [role=menu]")?.matches("[aria-orientation=vertical], [role=listbox], [role=menu]");
      const arrow = vertical ? "ArrowDown" : "ArrowRight";
      return {
        id: idOf(el),
        text: textOf(el),
        kind: kindOf(el),
        press: pressOf(el),
        group: role && ["radio", "tab", "option", "menuitemradio"].includes(role) ? arrow : null,
        onlyCursor: el.matches(onlyCursor),
        acts: el.matches(NATIVE) || has(el, "onClick", "onKeyDown") || el.scrollHeight > el.clientHeight,
        outside: top !== null && !top.contains(el) && !el.closest("[data-field-popup]"),
        options: el.getAttribute("aria-expanded") === "true" && el.matches("[aria-controls][role=combobox]"),
        // the ring of a checkbox may be around its line
        box: boxOf((isTick && el.closest("label")) || el),
        previous,
      };
    },
    chosen() {
      const option = document.getElementById(document.activeElement?.getAttribute("aria-activedescendant") ?? "");
      return option ? idOf(option) : null;
    },
    /** the focus is taken away without the app hearing of it */
    hide() {
      hushed = true;
      focused?.blur();
    },
    show() {
      focused?.focus({ preventScroll: true });
      hushed = false;
    },
    listen() {
      catching = true;
      caught = null;
    },
    pressed() {
      catching = false;
      return caught !== null && caught === focused;
    },
    /** what the mouse can press and the walk did not reach */
    missed(reached: number[], otherWay: string[]) {
      const seen = new Set(reached);
      const scope = topWindow() ?? part ?? document.body;
      return [...scope.querySelectorAll("*")]
        .filter((el) => (el.matches(NATIVE) ? !el.matches(":disabled") : has(el, "onClick", "onMouseDown", "onPointerDown")))
        .filter((el) => isShown(el) && !seen.has(idOf(el)) && !otherWay.some((selector) => el.matches(selector)))
        // a press beside a window closes it, as Esc does; a press on the card of a small window or on a header drags the window
        .filter((el) => el.matches(NATIVE) || has(el, "onClick") || !el.querySelector(NATIVE))
        .map(textOf);
    },
  };
};
type Walker = ReturnType<typeof install>;
declare const walker: Walker;

/** The state a role cannot do without, as the accessibility tree names it */
const STATE: Record<string, string> = {
  checkbox: "checked",
  switch: "checked",
  radio: "checked",
  menuitemradio: "checked",
  tab: "selected",
  option: "selected",
  combobox: "expanded",
};

type AxNode = { ignored: boolean; role?: { value: string }; name?: { value: string }; properties?: { name: string }[] };

const spoken = async (cdp: CDPSession): Promise<AxNode> => {
  const { result } = await cdp.send("Runtime.evaluate", { expression: "document.activeElement" });
  const { nodes } = await cdp.send("Accessibility.getPartialAXTree", { objectId: result.objectId, fetchRelatives: false });
  return nodes[0] as AxNode;
};

const spokenProblems = (stop: Stop, node: AxNode): string[] => {
  const role = node.role?.value ?? "none";
  const name = node.name?.value ?? "";
  const state = STATE[role];
  return [
    ...(node.ignored || ["none", "generic"].includes(role) ? [`no role: ${stop.text}`] : []),
    // "9" does not say that it is a day, nor of which month
    ...(/\p{L}{2}|\p{Lo}/u.test(name) ? [] : [`no name that says what it is: ${stop.text}, "${name}"`]),
    ...(state && !node.properties?.some((p) => p.name === state) ? [`no state "${state}": ${stop.text}`] : []),
  ];
};

const picture = async (page: Page, cdp: CDPSession, { left, right, top, bottom }: Box): Promise<string> => {
  const { width, height } = page.viewportSize()!;
  const [x, y] = [Math.max(0, Math.floor(left) - 5), Math.max(0, Math.floor(top) - 5)];
  const clip = { x, y, width: Math.min(width, Math.ceil(right) + 5) - x, height: Math.min(height, Math.ceil(bottom) + 5) - y, scale: 1 };
  if (clip.width <= 0 || clip.height <= 0) return "";
  return (await cdp.send("Page.captureScreenshot", { clip, format: "png", optimizeForSpeed: true })).data;
};

/** Up or back at once, against the direction of reading */
const goesBack = (from: Box, to: Box, rtl: boolean): boolean => {
  const above = to.bottom <= from.top + 1;
  const sameRow = Math.min(from.bottom, to.bottom) - Math.max(from.top, to.top) > 0.5 * Math.min(from.bottom - from.top, to.bottom - to.top);
  const before = rtl ? to.left >= from.right - 1 : to.right <= from.left + 1;
  const sameColumn = Math.min(from.right, to.right) - Math.max(from.left, to.left) > 0;
  return (above && (before || sameColumn)) || (sameRow && before);
};

/** The arrow of "Refresh" turns while the calendar window reads: what comes meanwhile would stand behind Tab */
const loaded = (page: Page) => expect(page.locator('main header [class*="spinning"]')).toHaveCount(0, { timeout: 20_000 });

type Options = {
  /** a part of the screen, as a selector: the rest of it has a walk of its own */
  within?: string;
  /** the picture of the focus only, for another look of a screen already walked */
  onlySeen?: boolean;
};

const MAX_PRESSES = 400;

export const walk = async (page: Page, { within, onlySeen = false }: Options = {}): Promise<string[]> => {
  await page.evaluate(`window.walker = (${install.toString()})()`);
  const cdp = await page.context().newCDPSession(page);
  const { rtl, forced } = await page.evaluate(() => ({ rtl: document.documentElement.dir === "rtl", forced: matchMedia("(forced-colors: active)").matches }));
  const problems: string[] = [];
  const reached = new Set<number>();
  const kinds = new Set<string>();
  let last: Stop | null = null;

  const look = async (stop: Stop) => {
    reached.add(stop.id);
    if (kinds.has(stop.kind)) return;
    kinds.add(stop.kind);
    const [withFocus] = [await picture(page, cdp, stop.box), await page.evaluate(() => walker.hide())];
    const without = await picture(page, cdp, stop.box);
    await page.evaluate(() => walker.show());
    if (withFocus === "") problems.push(`outside the window: ${stop.text}`);
    else if (withFocus === without && !(stop.onlyCursor && !forced)) problems.push(`the focus is not seen: ${stop.text}`);
    if (onlySeen || !stop.press) return;
    for (const key of stop.press === "tick" ? ["Space"] : ["Enter", "Space"]) {
      await page.evaluate(() => walker.listen());
      await page.keyboard.press(key);
      if (!(await page.evaluate(() => walker.pressed()))) problems.push(`${key} does not press: ${stop.text}`);
    }
  };

  const hear = async (stop: Stop) => {
    if (onlySeen) return;
    if (!stop.acts) problems.push(`takes the focus and does nothing: ${stop.text}`);
    problems.push(...spokenProblems(stop, await spoken(cdp)));
  };

  const current = () => page.evaluate((selector) => walker.stop(selector), ONLY_CURSOR);

  /** the arrows go round a group and come back to where they started */
  const aroundGroup = async (key: string) => {
    for (;;) {
      await page.keyboard.press(key);
      const next = await current();
      if (!next || reached.has(next.id)) return;
      await look(next);
      await hear(next);
    }
  };
  const throughOptions = async () => {
    for (;;) {
      await page.keyboard.press("ArrowDown");
      const id = await page.evaluate(() => walker.chosen());
      if (id === null || reached.has(id)) return;
      reached.add(id);
    }
  };

  /** from the start of the screen, or of its part, until Tab comes round */
  const goRound = async () => {
    if (within) await page.evaluate((selector) => walker.enter(selector), within);
    let first: number | null = null;
    last = null;
    for (let nowhere = 0, presses = 0; presses < MAX_PRESSES; presses++) {
      await page.keyboard.press("Tab");
      if (!(await page.evaluate(() => walker.isInPart()))) return;
      const stop = await current();
      if (!stop) {
        if (++nowhere > 1) return;
        last = null;
        continue;
      }
      if (stop.id === first) return;
      first ??= stop.id;
      if (reached.has(stop.id)) continue;
      if (stop.outside) {
        problems.push(`Tab leaves the window on top: ${stop.text}`);
        return;
      }
      if (last && stop.previous && !onlySeen && goesBack(stop.previous, stop.box, rtl)) problems.push(`Tab goes back on screen: ${last.text} → ${stop.text}`);
      last = stop;
      await hear(stop);
      await look(stop);
      if (stop.group) {
        await aroundGroup(stop.group);
        // the arrows on the tabs go through all the views
        await loaded(page);
      }
      if (stop.options) await throughOptions();
    }
  };
  const missed = () => page.evaluate(([ids, other]) => walker.missed(ids as number[], other as string[]), [[...reached], Object.keys(OTHER_WAY)]);

  if (within && (await page.locator(within).count()) === 0) return [`no such part of the screen: ${within}`];
  await loaded(page);
  await goRound();
  if (!onlySeen) {
    problems.push(...(await missed()).map((text) => `not reached by keyboard: ${text}`));
  }
  await page.evaluate(() => walker.leave());
  await cdp.detach();
  return [...new Set(problems)];
};
