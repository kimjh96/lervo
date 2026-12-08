import { describe, expect, it } from "vitest";

import {
  repositoryInstructionRouteBlock,
  routeBlockSpacedLike,
} from "../src/instruction-routes.js";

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

describe("the route block keeps the committed block's spacing (pli_4f7ad103)", () => {
  const block = repositoryInstructionRouteBlock({
    instructions: [],
    skills: [],
    rulesInStore: true,
  });
  /** What Prettier makes of the block: a blank line after the begin marker and before the end. */
  const formatted = block
    .replace(/-->\n## /u, "-->\n\n## ")
    .replace(/\n<!-- lervo:end/u, "\n\n<!-- lervo:end");

  it("leaves a block Prettier formatted as it is", () => {
    expect(formatted).not.toBe(block);
    expect(routeBlockSpacedLike(block, formatted)).toBe(formatted);
  });

  it("leaves a block without blank lines next to its markers as it is", () => {
    expect(routeBlockSpacedLike(block, block)).toBe(block);
  });

  it("keeps each marker's spacing on its own", () => {
    const afterBeginOnly = block.replace(/-->\n## /u, "-->\n\n## ");
    const beforeEndOnly = block.replace(/\n<!-- lervo:end/u, "\n\n<!-- lervo:end");
    expect(routeBlockSpacedLike(block, afterBeginOnly)).toBe(afterBeginOnly);
    expect(routeBlockSpacedLike(block, beforeEndOnly)).toBe(beforeEndOnly);
  });

  it("still changes the words, spaced like the committed block", () => {
    const older = repositoryInstructionRouteBlock({ instructions: [], skills: [] });
    const committed = older
      .replace(/-->\n## /u, "-->\n\n## ")
      .replace(/\n<!-- lervo:end/u, "\n\n<!-- lervo:end");
    expect(routeBlockSpacedLike(block, committed)).toBe(formatted);
  });
});
