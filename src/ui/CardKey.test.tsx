// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CardKey } from "./CardKey";

describe("CardKey", () => {
  it("only Save is the wider key and only Join the taller one", () => {
    render(
      <>
        <CardKey main>Edit</CardKey>
        <CardKey main wide>
          Save
        </CardKey>
        <CardKey main join>
          Join
        </CardKey>
      </>,
    );
    const classes = (name: string) => screen.getByRole("button", { name }).className;
    expect(classes("Edit")).not.toMatch(/wide|join/);
    expect(classes("Save")).toMatch(/wide/);
    expect(classes("Save")).not.toMatch(/join/);
    expect(classes("Join")).toMatch(/join/);
    expect(classes("Join")).not.toMatch(/wide/);
  });
});
