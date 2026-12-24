// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { setLang } from "@/shared/i18n";
import { choice, ChoiceGroup } from "./ChoiceGroup";
import { openLayer } from "./layers";

afterEach(() => {
  cleanup();
  setLang("en");
});

const Group = ({ of: role }: { of: "radio" | "tab" }) => {
  const [chosen, choose] = useState("b");
  return (
    <ChoiceGroup role={role === "tab" ? "tablist" : "radiogroup"} aria-label="Letters">
      {["a", "b", "c"].map((id) => (
        <button key={id} type="button" {...choice(role, chosen === id)} onClick={() => choose(id)}>
          {id}
        </button>
      ))}
    </ChoiceGroup>
  );
};

const press = (init: KeyboardEventInit) => !fireEvent.keyDown(document.activeElement as Element, init);
const stops = () => screen.getAllByRole("radio").filter((b) => b.tabIndex === 0).map((b) => b.textContent);
const focused = () => document.activeElement?.textContent;

it("Tab stops at the chosen one; arrows, Home and End move the focus and choose, round the ends", () => {
  render(<Group of="radio" />);
  expect(stops()).toEqual(["b"]);
  screen.getByRole("radio", { name: "b" }).focus();
  const way = ["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft", "Home", "End"].map((key) => {
    expect(press({ key })).toBe(true);
    expect(stops()).toEqual([focused()]);
    expect(screen.getByRole("radio", { checked: true }).textContent).toBe(focused());
    return focused();
  });
  expect(way).toEqual(["c", "a", "c", "b", "a", "c"]);
});

it("the left arrow goes forward in right to left; tabs work the same", () => {
  setLang("ar");
  render(<Group of="tab" />);
  screen.getByRole("tab", { name: "b" }).focus();
  press({ key: "ArrowLeft" });
  expect(screen.getByRole("tab", { selected: true }).textContent).toBe("c");
  press({ key: "ArrowRight" });
  expect(focused()).toBe("b");
});

it("chosen with the mouse on the page, once or twice, the arrows are the page's; after Tab, and in a window, the group's", () => {
  const press2 = (name: string) => {
    fireEvent.pointerDown(screen.getByRole("radio", { name }));
    screen.getByRole("radio", { name }).focus();
    fireEvent.click(screen.getByRole("radio", { name }));
  };
  const { unmount } = render(<><Group of="radio" /><input /></>);
  press2("a");
  expect(press({ key: "ArrowRight" })).toBe(false);
  press2("c");
  expect(press({ key: "ArrowRight" })).toBe(false);
  expect(focused()).toBe("c");
  // back from another program or from a window over the page
  screen.getByRole("textbox").focus();
  press({ key: "Tab", altKey: true });
  screen.getByRole("radio", { name: "c" }).focus();
  expect(press({ key: "ArrowRight" })).toBe(false);
  screen.getByRole("textbox").focus();
  const close = openLayer(document.body.appendChild(document.createElement("div")), () => {});
  press({ key: "Tab" });
  press({ key: "Escape" });
  close();
  screen.getByRole("radio", { name: "c" }).focus();
  expect(press({ key: "ArrowRight" })).toBe(false);
  // a click after Tab
  screen.getByRole("textbox").focus();
  press({ key: "Tab" });
  press2("c");
  expect(press({ key: "ArrowRight" })).toBe(false);
  screen.getByRole("textbox").focus();
  press({ key: "Tab" });
  screen.getByRole("radio", { name: "c" }).focus();
  expect(press({ key: "ArrowRight" })).toBe(true);
  expect(focused()).toBe("a");
  unmount();
  render(<div role="dialog"><Group of="radio" /></div>);
  press2("a");
  expect(press({ key: "ArrowRight" })).toBe(true);
});

it("a press between the buttons leaves the arrows to the group, and so does one in the panel over the calendar", () => {
  render(<Group of="radio" />);
  fireEvent.pointerDown(screen.getByRole("radiogroup"));
  screen.getByRole("radio", { name: "b" }).focus();
  expect(press({ key: "ArrowRight" })).toBe(true);
  expect(focused()).toBe("c");
  const close = openLayer(screen.getByRole("radiogroup"), () => {});
  fireEvent.pointerDown(screen.getByRole("radio", { name: "c" }));
  expect(press({ key: "ArrowRight" })).toBe(true);
  close();
});

it("the page does not hear the arrows it took, and hears the other keys and shortcuts", () => {
  const heard = vi.fn();
  window.addEventListener("keydown", heard);
  render(<Group of="radio" />);
  screen.getByRole("radio", { name: "b" }).focus();
  press({ key: "ArrowRight" });
  expect(heard).not.toHaveBeenCalled();
  for (const init of [{ key: "d" }, { key: "ArrowLeft", ctrlKey: true }, { key: "ArrowLeft", altKey: true }, { key: "ArrowLeft", metaKey: true }, { key: "ArrowLeft", shiftKey: true }]) expect(press(init)).toBe(false);
  expect(heard).toHaveBeenCalledTimes(5);
  expect(focused()).toBe("c");
  window.removeEventListener("keydown", heard);
});
