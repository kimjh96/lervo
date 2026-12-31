import { describe, expect, it } from "vitest";

// @ts-expect-error The check is a plain build script without type declarations.
import * as check from "../scripts/handed-down-properties.mjs";

const { handedDownInScript, handedDownViolations, ownProperties } = check;

const REGISTERED = `@property --own { syntax: "*"; inherits: false; }
  @property --shared { syntax: "*"; inherits: true; }`;

/** The names a stylesheet is refused for, in their order. */
const refused = (css: string) =>
  handedDownViolations(css, "x.css", ownProperties([REGISTERED])).map(
    (line: string) => /hands (--[\w-]+)/u.exec(line)?.[1],
  );

describe("the check of handed-down custom properties", () => {
  it("refuses a property an element hands down to all it holds", () => {
    expect(refused(".row { --room: 4px; }")).toEqual(["--room"]);
    expect(refused(".row { &[data-kind] { --room: 4px; } }")).toEqual(["--room"]);
    expect(refused("@media (width > 1px) { .row { --room: 4px; } }")).toEqual(["--room"]);
    // Registered, but still inherited.
    expect(refused(".row { --shared: 4px; }")).toEqual(["--shared"]);
    // One of the two holds elements.
    expect(refused(".row, .row::before { --room: 4px; }")).toEqual(["--room"]);
    expect(refused(".row:is(.a, .b) { --room: 4px; }")).toEqual(["--room"]);
  });

  it("lets a property stay on its own element", () => {
    expect(refused(".row [data-row-room] { --own: 4px; }")).toEqual([]);
    expect(refused(".row::before, .row::after { --room: 4px; }")).toEqual([]);
    expect(refused(".row:is(.a, .b)::before { --room: 4px; }")).toEqual([]);
    expect(refused(".row:before, .row::after:hover { --room: 4px; }")).toEqual([]);
    // Named as handed down on purpose.
    expect(refused(".card { --glass-corner: 4px; }")).toEqual([]);
  });

  it("refuses the same from a component's style", () => {
    const own = ownProperties([REGISTERED]);
    expect(handedDownInScript('style={{ "--marks": marks }}', "x.tsx", own)).toHaveLength(1);
    expect(handedDownInScript('style.setProperty("--marks", 1)', "x.tsx", own)).toHaveLength(1);
    expect(handedDownInScript("style={{ [`--marks`]: marks }}", "x.tsx", own)).toHaveLength(1);
    const cast = 'style={{ ["--marks" as string]: marks }}';
    expect(handedDownInScript(cast, "x.tsx", own)).toHaveLength(1);
    expect(handedDownInScript('style={{ "--own": marks }}', "x.tsx", own)).toEqual([]);
  });

  it("names a stylesheet it could not read", () => {
    expect(handedDownViolations(".row { --room", "x.css", new Set())).toHaveLength(1);
  });
});
