// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CardKey } from "./CardKey";

describe("CardKey", () => {
  it("only Join is the taller key", () => {
    render(
      <>
        <CardKey main>Edit</CardKey>
        <CardKey main join>
          Join
        </CardKey>
      </>,
    );
    expect(screen.getByRole("button", { name: "Edit" }).className).not.toMatch(/join/);
    expect(screen.getByRole("button", { name: "Join" }).className).toMatch(/join/);
  });
});
