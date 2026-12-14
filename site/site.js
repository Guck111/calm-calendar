// Theme button, palettes of Calm and the light or dark screenshot of a style.
// The classes on <html> are already set by the script in the head (templates/parts/theme.js)
(() => {
  const root = document.documentElement;
  const remember = (key, value) => {
    try {
      localStorage.setItem(key, value);
    } catch {}
  };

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
    root.classList.remove("t-dark", "t-light");
    root.classList.add(`t-${next}`);
    remember("theme", next);
    render();
  };

  const setPalette = (next) => {
    root.classList.remove("p-yellow", "p-scarlet", "p-violet");
    root.classList.add(`p-${next}`);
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

  render();
})();
