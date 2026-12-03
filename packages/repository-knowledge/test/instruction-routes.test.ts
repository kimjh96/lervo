import { describe, expect, it } from "vitest";

import { repositoryInstructionRouteBlock } from "../src/instruction-routes.js";

describe("the AGENTS.md instruction route block (pli_261323f5)", () => {
  const input = { instructions: [], skills: [] };

  it("names the store's rule reader, not the removed folder, once the store holds the rules", () => {
    const block = repositoryInstructionRouteBlock({ ...input, rulesInStore: true });
    expect(block).not.toContain("docs/instructions/generated");
    expect(block).toContain(
      "`lervo knowledge instruction intake`, which writes to the Lervo store. Follow every owner rule Lervo delivers; read the current set with `lervo knowledge rules`.",
    );
  });

  it("names the rule folder while the repository holds the rules", () => {
    expect(repositoryInstructionRouteBlock(input)).toContain(
      "Follow every applied rule under `docs/instructions/generated/`.",
    );
  });
});
