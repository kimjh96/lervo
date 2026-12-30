import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Disclosure } from "../src/Disclosure";
import { DisclosureCaret } from "../src/DisclosureCaret";
import { Presence } from "../src/Presence";

const caret = createElement(DisclosureCaret);
const drawn = (open: boolean, details: ReactNode, folds = false) =>
  renderToStaticMarkup(createElement(Disclosure, { open, folds, line: caret, children: details }));
/** For each caret in the order drawn, whether it points down. */
const carets = (html: string) =>
  [...html.matchAll(/<[a-z]+[^>]*data-disclosure-caret[^>]*>/gu)].map(([tag]) =>
    tag.includes("data-open"),
  );

describe("a disclosure", () => {
  it("draws its details only while open, and turns its line's caret with them", () => {
    expect(drawn(true, "details")).toContain("details");
    expect(carets(drawn(true, "details"))).toEqual([true]);
    expect(drawn(false, "details")).not.toContain("details");
    expect(carets(drawn(false, "details"))).toEqual([false]);
  });

  it("keeps details that fold drawn while closed", () => {
    expect(drawn(false, "beginning", true)).toContain("beginning");
    expect(carets(drawn(false, "beginning", true))).toEqual([false]);
  });

  it("moves the space of details that fold alone, whatever comes and goes among them", () => {
    const place = createElement(Presence, null, "whole");
    expect(drawn(true, place, true)).toContain("data-space-around");
    expect(drawn(true, place)).not.toContain("data-space-around");
  });

  it("points a caret among its details down, and one of a disclosure inside by its own state", () => {
    const inside = createElement(Disclosure, {
      key: "d",
      open: false,
      line: caret,
      children: "more",
    });
    expect(carets(drawn(true, [createElement("p", { key: "p" }, caret), inside]))).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("refuses a caret outside a disclosure", () => {
    expect(() => renderToStaticMarkup(caret)).toThrow("renders inside a Disclosure");
  });
});
