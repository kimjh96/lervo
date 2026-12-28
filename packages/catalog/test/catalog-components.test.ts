import { readdir, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { createElement, Fragment } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { entries } from "../src";

describe("the design system catalog", () => {
  it("shows every shared component", async () => {
    // Each component sits in its own folder of `@lervo/ui`. One the barrel leaves out is drawn only by
    // another of the package, whose entry shows it.
    const ui = join(import.meta.dirname, "../../ui/src");
    const barrel = await readFile(join(ui, "index.ts"), "utf8");
    const modules = (await readdir(ui, { recursive: true }))
      .map(String)
      .filter((path) => path.endsWith(".tsx") && !/\.test\.tsx$/u.test(path))
      .filter((path) => barrel.includes(`from "./${dirname(path)}"`))
      .map((path) => basename(path, ".tsx"));
    const shown = entries.flatMap((entry) => [entry.module, ...(entry.parts ?? [])]);
    expect(modules.filter((module) => !shown.includes(module))).toEqual([]);
    expect(shown.filter((module, at) => shown.indexOf(module) !== at)).toEqual([]);
    const folders = await readdir(ui);
    expect(shown.filter((module) => !folders.includes(module))).toEqual([]);
  });

  it("renders every variant and states each component's use", () => {
    for (const entry of entries) {
      expect(entry.use.length, entry.name).toBeGreaterThan(0);
      expect(entry.avoid.length, entry.name).toBeGreaterThan(0);
      for (const variant of entry.variants)
        expect(
          renderToString(createElement(Fragment, null, variant.render())),
          `${entry.name}: ${variant.name}`,
        ).not.toBe("");
    }
  });
});
