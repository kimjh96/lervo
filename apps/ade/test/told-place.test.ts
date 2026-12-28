import type { Virtualizer } from "@tanstack/react-virtual";
import { expect, it } from "vitest";

import { knowsItsPlace } from "../src/features/conversation/view/conversation-list/told-place";

type List = Virtualizer<HTMLDivElement, Element>;

/** A list told the place `told` whose element stands at `at`. */
const list = (told: number | null, at: number | null) =>
  ({
    scrollElement: at === null ? null : { scrollTop: at },
    scrollOffset: told,
  }) as unknown as List;

it("knows the place its element stands at, also a part of a pixel off it", () => {
  expect(knowsItsPlace(list(1111, 1111))).toBe(true);
  expect(knowsItsPlace(list(1111.4, 1111))).toBe(true);
});

it("does not know a place it wrote until a scroll has told of it", () => {
  expect(knowsItsPlace(list(1111, 1117))).toBe(false);
  expect(knowsItsPlace(list(1117, 1111))).toBe(false);
});

it("holds nothing back before it has an element or a place", () => {
  expect(knowsItsPlace(list(null, 0))).toBe(true);
  expect(knowsItsPlace(list(0, null))).toBe(true);
});
