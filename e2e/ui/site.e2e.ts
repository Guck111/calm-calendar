// The built website (site/) in a real browser: what can only be measured on drawn pages
import { expect, test as base, type Page } from "@playwright/test";

const SITE = "https://calmcalendar.test/";
const BEACON = "https://static.cloudflareinsights.com/beacon.min.js";
const LANGS = ["en", "es", "pt", "fr", "de", "ru", "uk", "be", "zh", "ja", "ko", "hi", "bn", "ar"];
const GUIDES = ["google-calendar-desktop.html", "google-tasks.html", "multiple-accounts.html", "calendar-reminders.html", "offline-calendar.html", "outlook-calendar.html", "quick-add.html"];
const PAGES = ["index.html", "styles.html", "widget.html", ...GUIDES, "privacy.html", "terms.html"];

/** the site served from the folder; asked collects every address the pages asked for */
const test = base.extend<{ asked: string[] }>({
  asked: [
    async ({ context }, use) => {
      const asked: string[] = [];
      await context.route("**/*", (route) => {
        const url = route.request().url();
        asked.push(url);
        if (!url.startsWith(SITE)) return route.abort();
        return route.fulfill({ path: `site/${url.slice(SITE.length).replace(/[?#].*/, "") || "index.html"}` });
      });
      await use(asked);
    },
    { auto: true },
  ],
});

const open = async (page: Page, file: string, theme = "dark", palette = "yellow") => {
  await page.addInitScript(
    ([t, p]) => {
      localStorage.setItem("theme", t);
      localStorage.setItem("palette", p);
      localStorage.setItem("lang-suggest-closed", "1");
    },
    [theme, palette],
  );
  await page.goto(SITE + file);
  await page.evaluate(() => document.fonts.ready);
};

/** texts under 4.5:1 against the worst background pixel of each line of text */
const paleTexts = async (page: Page) => {
  await page.addStyleTag({ content: "details > div { display: block } img { visibility: hidden }" });
  await page.evaluate(() => document.querySelectorAll("details").forEach((d) => (d.open = true)));
  const texts = await page.evaluate(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const found = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim() || node.parentElement?.closest("script, .skip-link, .visually-hidden")) continue;
      const style = getComputedStyle(node.parentElement as Element);
      const range = document.createRange();
      range.selectNodeContents(node);
      const row = node.parentElement?.closest(".style-previews")?.getBoundingClientRect() ?? { left: -Infinity, right: Infinity };
      const boxes = [...range.getClientRects()].filter((r) => r.width && r.height && r.left >= row.left && r.right <= row.right).map((r) => [r.x, r.y + scrollY, r.width, r.height]);
      found.push({ text: node.textContent.trim().slice(0, 40), color: style.color, boxes });
    }
    return found;
  });
  await page.addStyleTag({ content: "* { color: transparent !important; text-shadow: none !important; transition: none !important }" });
  // the browser draws at most 16384 px at once and repeats the top of the page below that
  const PART = 8000;
  const { width, height } = await page.evaluate(() => ({ width: document.documentElement.clientWidth, height: document.documentElement.scrollHeight }));
  const pictures: string[] = [];
  for (let y = 0; y < height; y += PART) {
    const clip = { x: 0, y, width, height: Math.min(PART, height - y) };
    pictures.push((await page.screenshot({ fullPage: true, clip, animations: "disabled" })).toString("base64"));
  }
  return page.evaluate(
    async ({ pictures, texts, width, height, part }) => {
      const images = await Promise.all(
        pictures.map(async (picture) => {
          const image = Object.assign(new Image(), { src: `data:image/png;base64,${picture}` });
          await image.decode();
          return image;
        }),
      );
      const canvas = document.createElement("canvas");
      const g = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
      const light = (rgb: number[]) => {
        const [r, gr, b] = rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * gr + 0.0722 * b;
      };
      const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      canvas.width = 1;
      canvas.height = 1;
      const rgbOf = (color: string) => {
        g.fillStyle = color;
        g.fillRect(0, 0, 1, 1);
        return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3);
      };
      const colors = texts.map((t) => light(rgbOf(t.color)));
      canvas.width = width;
      canvas.height = height;
      images.forEach((image, i) => g.drawImage(image, 0, i * part));
      const bad: string[] = [];
      texts.forEach((t, i) => {
        for (const [x, y, w, h] of t.boxes) {
          const { data } = g.getImageData(Math.floor(x), Math.floor(y), Math.ceil(w), Math.ceil(h));
          let low = 99;
          for (let p = 0; p < data.length; p += 4) low = Math.min(low, ratio(colors[i], light([data[p], data[p + 1], data[p + 2]])));
          if (low < 4.5) bad.push(`${low.toFixed(2)} ${t.text}`);
        }
      });
      return { bad, count: texts.length };
    },
    { pictures, texts, width, height, part: PART },
  );
};

test.describe("website", () => {
  test("ko: no line begins with a particle parted from its quote or bracket, or with a word parted from its # or @", async ({ page }) => {
    for (const width of [1280, 480, 390, 360]) {
      await page.setViewportSize({ width, height: 900 });
      for (const file of PAGES) {
        await open(page, `ko/${file}`);
        const torn = await page.evaluate(() => {
          document.querySelectorAll("details").forEach((d) => (d.open = true));
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          const found: string[] = [];
          for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
            if (!node.parentElement || node.parentElement.closest("script")) continue;
            for (const m of node.data.matchAll(/[”’)#@]\u2060?(?=[가-힣])/g)) {
              const top = (at: number) => {
                const range = document.createRange();
                range.setStart(node as Text, at);
                range.setEnd(node as Text, at + 1);
                return range.getBoundingClientRect().top;
              };
              if (top(m.index + m[0].length) > top(m.index) + 4) found.push(node.data.slice(Math.max(0, m.index - 12), m.index + 8));
            }
          }
          return found;
        });
        expect(torn, `${file}, ${width} px`).toEqual([]);
      }
    }
  });

  for (const theme of ["dark", "light"]) {
    for (const palette of ["yellow", "scarlet", "violet"]) {
      test(`${theme} ${palette}: every text can be read`, async ({ page }) => {
        test.setTimeout(90_000);
        for (const width of [1440, 360]) {
          await page.setViewportSize({ width, height: 900 });
          for (const file of PAGES) {
            await open(page, file, theme, palette);
            const { bad, count } = await paleTexts(page);
            expect(count, file).toBeGreaterThan(40);
            expect(bad, `${file}, ${width} px`).toEqual([]);
          }
        }
      });
    }
  }

  for (const lang of LANGS) {
    test(`${lang}: fits a phone, and everything to press is big enough for a finger`, async ({ page }) => {
      for (const [width, name] of [360, 320].flatMap((width) => PAGES.map((name) => [width, name] as const))) {
        const file = `${name}, ${width} px`;
        await page.setViewportSize({ width, height: 780 });
        await open(page, lang === "en" ? name : `${lang}/${name}`);
        expect(await page.evaluate(() => document.scrollingElement?.scrollWidth), file).toBe(width);
        const { over, small } = await page.evaluate(() => {
          const width = document.documentElement.clientWidth;
          const texts = [...document.querySelectorAll("h1, h2, h3, p, li, a, button, figcaption, code, summary")];
          const inScroller = (e: Element) => e.closest(".table-wrap, .style-previews");
          return {
            over: texts
              .filter((e) => e.getClientRects().length && !inScroller(e) && !e.closest(".skip-link"))
              .filter((e) => e.getBoundingClientRect().right > width + 1 || e.getBoundingClientRect().left < -1 || e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline")
              .map((e) => `${e.tagName} ${e.textContent?.trim().slice(0, 30)}`),
            small: [...document.querySelectorAll(".site-header a, .site-header button, footer a, .btn, .swatch, .pill, summary, .toc a, .back-top a, .style-previews a")]
              .filter((e) => e.getClientRects().length && e.getBoundingClientRect().height < 40)
              .map((e) => `${e.getBoundingClientRect().height} ${e.textContent?.trim().slice(0, 30)}`),
          };
        });
        expect(over, file).toEqual([]);
        expect(small, file).toEqual([]);
      }
    });
  }

  for (const width of [1440, 1000, 360]) {
    test(`the line of light goes away from the text of the hero, ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      for (const file of ["index.html", "de/index.html", "ar/index.html"]) {
        await open(page, file);
        const crossed = await page.evaluate(() => {
          const line = (document.querySelector(".hero .lamp-line") as Element).getBoundingClientRect();
          return [...document.querySelectorAll(".hero-text > *")]
            .map((e) => e.getBoundingClientRect())
            .some((r) => r.left < line.right && r.right > line.left && r.top < line.bottom && r.bottom > line.top);
        });
        expect(crossed, file).toBe(false);
      }
    });
  }

  for (const theme of ["dark", "light"]) {
    test(`${theme}: shows and loads the screenshots of its own theme and palette only`, async ({ page, asked }) => {
      for (const file of ["index.html", "styles.html", "widget.html", ...GUIDES]) {
        asked.length = 0;
        await open(page, file, theme, "violet");
        const all = await page.locator(".shot").all();
        for (const shot of all) {
          await shot.scrollIntoViewIfNeeded();
          const shown = shot.locator("img:visible");
          await expect(shown).toHaveCount(1);
          await expect.poll(() => shown.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
        }
        const shots = asked.filter((url) => url.endsWith(".webp"));
        expect(all.length, file).toBeGreaterThan(0);
        expect(shots.length, file).toBeGreaterThanOrEqual(all.length);
        const firstShown = file === "index.html" ? /\/shots\/yellow\/week-dark\.webp$/ : /^$/;
        expect(shots.filter((url) => !firstShown.test(url) && (!url.endsWith(`-${theme}.webp`) || /yellow|scarlet/.test(url))), file).toEqual([]);
      }
    });
  }

  for (const lang of LANGS) {
    test(`${lang}: the name of each style is whole in its heading font`, async ({ page, context }) => {
      const cdp = await context.newCDPSession(page);
      for (const width of [1440, 1000, 900, 360]) {
        await page.setViewportSize({ width, height: 900 });
        await open(page, lang === "en" ? "styles.html" : `${lang}/styles.html`);
        const over = await page.locator(".style-name").evaluateAll((names) => names.filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent));
        expect(over, `${width} px`).toEqual([]);
      }
      await cdp.send("DOM.enable");
      await cdp.send("CSS.enable");
      const { root } = await cdp.send("DOM.getDocument");
      for (const [id, family] of Object.entries({ paper: "Cormorant Garamond", obsidian: "Manrope", showcase: "Unbounded", monochrome: "Geist Mono" })) {
        const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: `#${id} .style-name` });
        const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
        const spaces = ((await page.locator(`#${id} .style-name`).textContent()) ?? "").split(" ").length - 1;
        const used = fonts.filter((font) => !(font.isCustomFont && font.glyphCount === spaces));
        expect(used, id).toHaveLength(1);
        if (!["zh", "ja", "ko", "hi", "bn", "ar"].includes(lang)) expect(used[0].familyName, id).toContain(family);
      }
    });
  }

  test("the frame of a screenshot is as high as the screenshot, and a change of the theme moves nothing", async ({ page }) => {
    for (const file of ["index.html", "styles.html", "widget.html", ...GUIDES]) {
      await open(page, file);
      const heights = () =>
        page.locator(".shot").evaluateAll((shots) =>
          shots.map((shot) => {
            const image = [...shot.querySelectorAll("img")].find((img) => img.getClientRects().length) as Element;
            return [shot.getBoundingClientRect().height, image.getBoundingClientRect().height];
          }),
        );
      const dark = await heights();
      for (const [frame, image] of dark) expect(frame, file).toBeCloseTo(image, 1);
      await page.locator(".theme-button").click();
      expect(await heights(), file).toEqual(dark);
      for (const button of await page.locator("[data-show=dark]").all()) await button.click();
      expect(await heights(), file).toEqual(dark);
    }
  });

  for (const lang of ["hi", "bn", "ar"]) {
    test(`${lang}: the lines of a heading have room for the marks of the script`, async ({ page }) => {
      for (const file of PAGES) {
        await open(page, `${lang}/${file}`);
        const tight = await page.locator("h1, h2").evaluateAll((headings) =>
          headings
            .filter((e) => {
              const { lineHeight, fontSize } = getComputedStyle(e);
              return parseFloat(lineHeight) / parseFloat(fontSize) < 1.299;
            })
            .map((e) => e.textContent),
        );
        expect(tight, file).toEqual([]);
      }
    });
  }

  test("the high contrast mode of Windows keeps the buttons, the swatches and what is chosen", async ({ page }) => {
    await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
    await open(page, "styles.html");
    const look = (selector: string) =>
      page.locator(selector).first().evaluate((e) => {
        const { backgroundColor, borderTopWidth, borderTopStyle, borderTopColor } = getComputedStyle(e);
        return { backgroundColor, border: `${borderTopWidth} ${borderTopStyle}`, borderTopColor };
      });
    for (const button of [".btn", ".pill", ".theme-button"]) expect((await look(button)).border, button).toBe("1px solid");
    const highlight = await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement("i"));
      probe.style.cssText = "forced-color-adjust: none; background-color: Highlight";
      return getComputedStyle(probe).backgroundColor;
    });
    expect((await look(".pill[aria-pressed=true]")).backgroundColor).toBe(highlight);
    expect((await look(".pill[aria-pressed=false]")).backgroundColor).not.toBe(highlight);
    expect((await look(".swatch[aria-checked=true]")).border).toBe("2px solid");
    expect((await look(".swatch[aria-checked=false]")).border).toBe("0px none");
    const [scarlet, violet] = await Promise.all(["scarlet", "violet"].map((name) => page.locator(`[data-palette=${name}]`).screenshot()));
    expect(scarlet.equals(violet)).toBe(false);
  });

  test("the number of a two-line entry of the contents stands at its first line", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, "ru/privacy.html");
    const entries = await page.locator(".toc li").evaluateAll((items) =>
      items
        .map((li) => {
          const range = document.createRange();
          range.selectNodeContents(li.querySelector("a") as Element);
          const lines = [...range.getClientRects()];
          const { x, y, height } = li.getBoundingClientRect();
          return { lines: lines.length, firstLineEnd: lines[0].bottom - y, clip: { x: x - 24, y: y + scrollY, width: 22, height } };
        })
        .filter(({ lines }) => lines > 1),
    );
    expect(entries.length).toBeGreaterThan(0);
    for (const { clip, firstLineEnd } of entries) {
      const picture = (await page.screenshot({ fullPage: true, clip })).toString("base64");
      const inked = await page.evaluate(async (data) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
        const g = canvas.getContext("2d") as CanvasRenderingContext2D;
        g.drawImage(image, 0, 0);
        return Array.from({ length: image.height }, (_, y) => y).filter((y) => {
          const row = [...g.getImageData(0, y, image.width, 1).data].filter((_, i) => i % 4 === 0);
          return Math.max(...row) - Math.min(...row) > 60;
        });
      }, picture);
      expect(inked.length).toBeGreaterThan(5);
      expect(Math.max(...inked)).toBeLessThan(firstLineEnd);
    }
  });

  for (const width of [1440, 360]) {
    test(`widget.html: a click on a color of the palette changes the widget, ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      for (const file of ["widget.html", "ar/widget.html"]) {
        await open(page, file);
        for (const palette of ["violet", "scarlet", "yellow"]) {
          await page.locator(`[data-palette=${palette}]`).click({ timeout: 3_000 });
          await expect(page.locator(".widget-shot img:visible"), file).toHaveAttribute("src", new RegExp(`shots/${palette}/widget-dark`));
        }
      }
    });
  }

  test("the tray agenda of the install guide has the rounded corners of a Windows 11 window", async ({ page }) => {
    await open(page, "google-calendar-desktop.html");
    const shot = page.locator(".shot", { has: page.locator('img[src*="/agenda-"]') });
    const { radius, overflow } = await shot.evaluate((e) => ({ radius: parseFloat(getComputedStyle(e).borderTopLeftRadius), overflow: getComputedStyle(e).overflow }));
    expect(radius).toBeGreaterThanOrEqual(6);
    expect(overflow).toBe("hidden");
  });

  test("the reminder and the quick add windows of their guides are big enough to read", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const [file, shot, least] of [["calendar-reminders.html", "alert", 440], ["quick-add.html", "quick", 500]] as const) {
      await open(page, file);
      const width = await page.locator(`img[src*="/${shot}-dark"]:visible, img[src*="/${shot}-light"]:visible`).evaluate((e) => e.getBoundingClientRect().width);
      expect(width, file).toBeGreaterThanOrEqual(least);
    }
  });

  test("the GitHub button of the install steps is as wide as its words need", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, "google-calendar-desktop.html");
    const [button, step] = await Promise.all([".steps .btn", ".steps li"].map((s) => page.locator(s).first().evaluate((e) => e.getBoundingClientRect().width)));
    expect(button).toBeLessThan(step * 0.8);
  });

  test("the links to other guides are buttons in a row, without list markers", async ({ page }) => {
    for (const file of GUIDES) {
      await open(page, file);
      const list = page.locator(".guides");
      if (!(await list.count())) continue;
      expect(await list.evaluate((e) => [getComputedStyle(e).listStyleType, getComputedStyle(e).paddingInlineStart]), file).toEqual(["none", "0px"]);
    }
  });

  test("the line under the name in the main heading is smaller and on a line of its own", async ({ page }) => {
    for (const file of ["index.html", "ar/index.html"]) {
      await open(page, file);
      const [name, sub] = await page.locator("#hero-title").evaluate((h1) => {
        const range = document.createRange();
        range.selectNodeContents(h1.firstChild as Node);
        const line = range.getBoundingClientRect();
        const span = (h1.querySelector(".hero-sub") as Element).getBoundingClientRect();
        return [{ middle: (line.top + line.bottom) / 2, size: parseFloat(getComputedStyle(h1).fontSize) }, { top: span.top, size: parseFloat(getComputedStyle(h1.querySelector(".hero-sub") as Element).fontSize) }];
      });
      expect(sub.top, file).toBeGreaterThan(name.middle);
      expect(sub.size, file).toBeLessThan(name.size / 2);
    }
  });

  test("the button under the widget is as wide as its words need", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, "index.html");
    const [button, column] = await Promise.all(["#widget .btn", "#widget .widget-about"].map((s) => page.locator(s).evaluate((e) => e.getBoundingClientRect().width)));
    expect(button).toBeLessThan(column / 2);
  });

  test("on a wide screen the content takes the 1240 px of the design", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const file of ["index.html", "styles.html", "widget.html", ...GUIDES]) {
      await open(page, file);
      const { left, right } = await page.locator(".site-header").evaluate((e) => {
        const { left, right } = e.getBoundingClientRect();
        const { paddingLeft, paddingRight } = getComputedStyle(e);
        return { left: left + parseFloat(paddingLeft), right: right - parseFloat(paddingRight) };
      });
      expect(right - left, file).toBe(1240);
    }
  });

  for (const file of ["index.html", "ar/index.html"]) {
    test(`${file}: the previews of the styles are tall strips in one row, and each can be reached`, async ({ page }) => {
      for (const theme of ["dark", "light"]) {
        for (const width of [1440, 1150, 900, 360]) {
          await page.setViewportSize({ width, height: 900 });
          await open(page, file, theme);
          const previews = page.locator(".style-previews a");
          const tops = new Set<number>();
          for (const preview of await previews.all()) {
            await preview.evaluate((e) => e.scrollIntoView({ block: "nearest", inline: "center", behavior: "instant" }));
            const picture = await preview.locator("img:visible").evaluate(async (img: HTMLImageElement) => {
              await img.decode();
              const { left, right, top, width, height } = img.getBoundingClientRect();
              return { left, right, top: top + scrollY, shape: height / width, drawn: img.naturalHeight / img.naturalWidth, dense: img.naturalWidth / width, width };
            });
            const at = `${theme}, ${width} px`;
            expect(picture.shape, at).toBeGreaterThan(2);
            expect(picture.shape, at).toBeCloseTo(picture.drawn, 1);
            expect(picture.width, at).toBeGreaterThan(150);
            expect(picture.dense, at).toBeGreaterThan(1.9);
            expect(picture.left, at).toBeGreaterThanOrEqual(0);
            expect(picture.right, at).toBeLessThanOrEqual(width);
            tops.add(Math.round(picture.top));
          }
          expect(tops.size, `${width} px`).toBe(1);
          const room = await page.locator(".style-previews").evaluate((row) => {
            const shadowEnd = Math.max(
              ...[...getComputedStyle(row.querySelector("a") as Element).boxShadow.matchAll(/(-?\d+)px (-?\d+)px (\d+)px (\d+)px(?! inset)/g)].map(([, , down, blur]) => Number(down) + Number(blur)),
            );
            const cut = getComputedStyle(row).overflowY !== "visible";
            return cut ? row.getBoundingClientRect().bottom - (row.querySelector("a") as Element).getBoundingClientRect().bottom - shadowEnd : 0;
          });
          expect(room, `the shadow is whole, ${width} px`).toBeGreaterThanOrEqual(0);
          const gap = await page.evaluate(() => {
            const [row, next] = [".style-previews", "#languages-title"].map((s) => (document.querySelector(s) as Element).getBoundingClientRect());
            return next.top - row.bottom;
          });
          expect(gap, `the scrollbar of the row stands away from the next heading, ${width} px`).toBeGreaterThanOrEqual(24);
        }
      }
    });
  }

  test("a strip is the left edge of the window in its style, from the top to the bottom", async ({ page }) => {
    await open(page, "index.html");
    for (const name of ["classic", "paper", "obsidian", "showcase", "monochrome"]) {
      for (const theme of ["dark", "light"]) {
        const difference = await page.evaluate(
          async ([strip, window]) => {
            const [width, height] = [120, 316];
            const pixels = async (src: string, part: number) => {
              const image = new Image();
              image.src = src;
              await image.decode();
              const canvas = Object.assign(document.createElement("canvas"), { width, height });
              const g = canvas.getContext("2d") as CanvasRenderingContext2D;
              g.drawImage(image, 0, 0, image.width * part, image.height, 0, 0, width, height);
              return g.getImageData(0, 0, width, height).data;
            };
            const whole = await pixels(window, (900 * 480) / 1266 / 1440);
            const drawn = await pixels(strip, 1);
            return drawn.reduce((sum, value, i) => sum + Math.abs(value - whole[i]), 0) / drawn.length;
          },
          [`shots/strips/${name}-${theme}.webp`, `shots/styles/${name}-${theme}.webp`],
        );
        expect(difference, `${name}, ${theme}`).toBeLessThan(2);
      }
    }
  });

  test("a button of a style changes its picture alone", async ({ page }) => {
    await open(page, "styles.html");
    const shown = (id: string) => page.locator(`#${id} .shot img:visible`).getAttribute("src");
    for (const id of ["calm", "paper"]) {
      await page.locator(`#${id} [data-show=light]`).click();
      await expect(page.locator(`#${id} .shot img:visible`)).toHaveCount(1);
      expect(await shown(id)).toContain("-light.webp");
    }
    expect(await shown("classic")).toContain("-dark.webp");
  });

  test("nothing is asked from another site but the visit counter", async ({ page, asked }) => {
    for (const file of [...PAGES, "whats-new.html", "uk/styles.html", "ar/index.html"]) {
      await open(page, file);
      await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    }
    expect([...new Set(asked.filter((url) => !url.startsWith(SITE)))]).toEqual([BEACON]);
  });

  test("the keyboard shows where it is", async ({ page }) => {
    for (const theme of ["dark", "light"]) {
      await open(page, "styles.html", theme);
      const stops = new Set<string>();
      for (let i = 0; i < 30; i++) {
        await page.keyboard.press("Tab");
        const { name, width, style } = await page.evaluate(() => {
          const e = document.activeElement as HTMLElement;
          const s = getComputedStyle(e);
          return { name: e.getAttribute("aria-label") ?? e.textContent?.trim() ?? "", width: parseFloat(s.outlineWidth), style: s.outlineStyle };
        });
        expect(`${width} ${style}`, name).toBe("2 solid");
        stops.add(name);
      }
      expect(stops.size).toBeGreaterThan(15);
    }
  });
});
