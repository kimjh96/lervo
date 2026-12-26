import { describe, expect, it } from "vitest";

import {
  knowledgeRuleScopeCheckRequest,
  knowledgeRuleScopeProbeHits,
  parseKnowledgeRuleScopeResponse,
  type KnowledgeRuleScopeProposal,
} from "../src/index.js";

const proposal: KnowledgeRuleScopeProposal = {
  reach: "narrower",
  paths: [{ glob: "apps/ade/**", quote: "Interface text" }],
  actions: [],
  documents: [],
  language: null,
  confidence: "high",
  probes: ["Lervo could not"],
};
const text = "Lervo could not";
const hits = (
  matches: [path: string, lines: number, text?: string][],
  areaPaths: readonly string[] = ["apps/ade/", "packages/core/"],
) =>
  knowledgeRuleScopeProbeHits({
    matches: matches.map(([path, lines, found = text]) => ({ path, lines, text: found })),
    globs: ["apps/ade/**"],
    areaPaths,
  });

describe("where a proposal's texts occur outside its scope (ADR-1010)", () => {
  it("counts them by area, without the files the scope covers and without prose", () => {
    expect(
      hits([
        ["apps/ade/src/app.tsx", 9],
        ["packages/core/README.md", 7],
        ["packages/core/src/a.ts", 2],
        ["packages/core/src/b.ts", 3],
      ]),
    ).toEqual([
      { area: "packages/core/", text, lines: 5, fileCount: 2, files: ["src/b.ts", "src/a.ts"] },
    ]);
  });

  it("puts a file in the narrowest area that holds it, and names the top level apart", () => {
    expect(
      hits(
        [
          ["packages/core/src/a.ts", 1],
          ["packages/other.ts", 1],
          ["build.mjs", 1],
        ],
        ["packages/", "packages/core/"],
      ).map(({ area, files }) => [area, files]),
    ).toEqual([
      ["(top level)", ["build.mjs"]],
      ["packages/", ["other.ts"]],
      ["packages/core/", ["src/a.ts"]],
    ]);
  });

  it("names four files of an area and counts the rest", () => {
    const [hit] = hits(["e", "d", "c", "b", "a"].map((name) => [`packages/core/${name}.ts`, 1]));
    expect(hit).toMatchObject({ lines: 5, fileCount: 5, files: ["a.ts", "b.ts", "c.ts", "d.ts"] });
  });

  it("keeps two texts in one area apart, in one order whatever order Git found them in", () => {
    const matches: [string, number, string][] = [
      ["packages/core/a.ts", 1, "unknown"],
      ["packages/core/a.ts", 2, "evidence"],
    ];
    expect(hits(matches).map((hit) => [hit.text, hit.lines])).toEqual([
      ["evidence", 2],
      ["unknown", 1],
    ]);
    expect(hits([...matches].reverse())).toEqual(hits(matches));
  });
});

describe("the texts a proposal names (ADR-1010)", () => {
  const parse = (probes: unknown) =>
    parseKnowledgeRuleScopeResponse({ ...proposal, schemaVersion: 1, probes }).probes;

  it("reads up to twelve one-line texts of 4 to 80 characters, each once", () => {
    expect(parse([])).toEqual([]);
    expect(parse(["four", "x".repeat(80), "four"])).toEqual(["four", "x".repeat(80)]);
    expect(parse(Array.from({ length: 12 }, (_, index) => `text ${index}`))).toHaveLength(12);
  });

  it.each([
    ["too short", "abc"],
    ["too long", "x".repeat(81)],
    ["two lines", "first\nsecond"],
    ["not a text", 1234],
  ])("leaves out one that is %s, and keeps the proposal and its other texts", (_name, probe) => {
    expect(parse([probe, "four"])).toEqual(["four"]);
    expect(parse([probe])).toEqual([]);
  });

  it("keeps the first twelve it can search", () => {
    const texts = Array.from({ length: 13 }, (_, index) => `text ${index}`);
    expect(parse(["abc", "text 0", ...texts])).toEqual(texts.slice(0, 12));
  });

  it.each([
    ["no list", undefined],
    ["a text instead of a list", "Lervo could not"],
  ])("refuses %s", (_name, probes) => {
    expect(() => parse(probes)).toThrow(TypeError);
  });

  it("shows the check what was found, and not which texts found nothing or how sure the proposal was", () => {
    const probeHits = hits([["packages/core/src/a.ts", 2]]);
    const request = knowledgeRuleScopeCheckRequest({
      rule: { ruleId: "rule_x", title: "Interface text", text: "Interface text" },
      map: { areas: [], documents: [] },
      proposal,
      probeHits,
    });
    expect(request.probeHits).toEqual(probeHits);
    const unsearched = knowledgeRuleScopeCheckRequest({
      rule: { ruleId: "rule_x", title: "Interface text", text: "Interface text" },
      map: { areas: [], documents: [] },
      proposal: { ...proposal, probes: [] },
      probeHits: null,
    });
    // Nothing searched reaches the check as null, never as a list with nothing found.
    expect(unsearched.probeHits).toBeNull();
    const { confidence: _confidence, probes: _probes, ...scope } = proposal;
    expect(request.proposedScope).toEqual(scope);
  });
});
