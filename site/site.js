// Theme button, palettes of Calm, the light or dark screenshot of a style and the tag of the Store links.
// The classes on <html> are already set by the script in the head (templates/parts/theme.js)
(() => {
  const root = document.documentElement;
  const looks = { theme: ["t-dark", "t-light"], palette: ["p-yellow", "p-scarlet", "p-violet"] };
  const apply = (key, name) => {
    if (!looks[key].includes(name)) return;
    root.classList.remove(...looks[key]);
    root.classList.add(name);
  };
  const remember = (key, value) => {
    try {
      localStorage.setItem(key, value);
    } catch {}
  };
  const recall = (key) => {
    try {
      return localStorage.getItem(key);
    } catch {}
  };

  // ?cid=<tag> in the address goes into the Store links of this page, for Partner Center; it is not stored or passed on
  const tag = new URLSearchParams(location.search).get("cid") ?? "";
  if (/^[a-z0-9-]{1,32}$/.test(tag)) {
    for (const link of document.querySelectorAll('a[href^="https://apps.microsoft.com/"]')) {
      const url = new URL(link.href);
      url.searchParams.set("cid", tag);
      link.href = url.href;
    }
  }

  const theme = () => (root.classList.contains("t-light") ? "light" : "dark");
  const button = document.querySelector(".theme-button");
  const swatches = [...document.querySelectorAll("[data-palette]")];
  const styles = [...document.querySelectorAll("[data-style]")];

  const render = () => {
    const label = theme() === "light" ? button.dataset.toDark : button.dataset.toLight;
    button.setAttribute("aria-label", label);
    button.title = label;
    document.querySelector('meta[name="color-scheme"]').content = theme();
    document.querySelector('meta[name="theme-color"]').content = getComputedStyle(root).backgroundColor;
    for (const swatch of swatches) {
      const on = root.classList.contains(`p-${swatch.dataset.palette}`);
      swatch.setAttribute("aria-checked", on);
      swatch.tabIndex = on ? 0 : -1;
    }
    for (const style of styles) {
      const shown = style.dataset.shown ?? theme();
      for (const choice of style.querySelectorAll("[data-show]")) choice.setAttribute("aria-pressed", choice.dataset.show === shown);
    }
  };

  const setTheme = (next) => {
    apply("theme", `t-${next}`);
    remember("theme", next);
    render();
  };

  const setPalette = (next) => {
    apply("palette", `p-${next}`);
    remember("palette", next);
    render();
  };

  button.addEventListener("click", () => setTheme(theme() === "light" ? "dark" : "light"));

  const forward = root.dir === "rtl" ? -1 : 1;
  const steps = { ArrowDown: 1, ArrowUp: -1, ArrowRight: forward, ArrowLeft: -forward };
  swatches.forEach((swatch, i) => {
    swatch.addEventListener("click", () => setPalette(swatch.dataset.palette));
    swatch.addEventListener("keydown", (e) => {
      const step = steps[e.key];
      if (!step) return;
      e.preventDefault();
      const next = swatches[(i + step + swatches.length) % swatches.length];
      setPalette(next.dataset.palette);
      next.focus();
    });
  });

  for (const style of styles) {
    for (const choice of style.querySelectorAll("[data-show]")) {
      choice.addEventListener("click", () => {
        style.dataset.shown = choice.dataset.show;
        render();
      });
    }
  }

  // the Back button may show a page kept in memory, and its head script does not run again
  addEventListener("pageshow", (e) => {
    if (!e.persisted) return;
    apply("theme", `t-${recall("theme")}`);
    apply("palette", `p-${recall("palette")}`);
    render();
  });

  render();
})();
