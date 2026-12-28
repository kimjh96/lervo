import { describe, expect, it } from "vitest";

import { withMessages } from "../src/i18n/catalog";

describe("the words a measurement scene looks for", () => {
  it("are the catalog's, with an unknown value left out", async () => {
    const { words } = await withMessages("measure", () => import("../src/platform/measure/words"));
    const shown = (code: string) => words("agents.profile.failed", { code });
    expect(shown("agent_name_taken")).toBe(`agent_name_taken${shown("")}`);
  });

  it("stop the scene when the catalog has no such message", async () => {
    const { words } = await withMessages("measure", () => import("../src/platform/measure/words"));
    expect(() => words("agents.noSuchMessage")).toThrow("measure_words_unknown");
  });
});
