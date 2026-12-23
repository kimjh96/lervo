import { SEARCH_MAX_SOURCE_CHARACTERS } from "@lervo/search";
import { describe, expect, it } from "vitest";

import { searchSourceParts } from "../src/search-source-parts.js";

const entry = (text: string) => ({
  conceptId: "concept_long",
  title: "Long",
  path: "docs/long.md",
  contentHash: `sha256:${"a".repeat(64)}`,
  labels: ["current"],
  text,
  projectionKey: "key",
});
const texts = (text: string) => searchSourceParts(entry(text)).map((part) => part.text);

describe("the search sources of one document (ADR-0902)", () => {
  it("keeps a document within the bound whole, under its own identity and key", () => {
    const text = "x".repeat(SEARCH_MAX_SOURCE_CHARACTERS);
    expect(searchSourceParts(entry(text))).toEqual([
      expect.objectContaining({ sourceId: "concept_long", projectionKey: "key", text }),
    ]);
  });

  it("starts each part at a heading and loses no text", () => {
    const section = `## Section\n${"a line of text\n".repeat(3_000)}`;
    const text = section.repeat(7);
    const parts = texts(text);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join("")).toBe(text);
    expect(parts.every((part) => part.startsWith("## Section\n"))).toBe(true);
    expect(parts.every((part) => part.length <= SEARCH_MAX_SOURCE_CHARACTERS)).toBe(true);
  });

  it("starts a part at a line when a section is longer than one source", () => {
    const text = "a line of text\n".repeat(20_000);
    const parts = texts(text);
    expect(parts.join("")).toBe(text);
    expect(parts.every((part) => part.startsWith("a line"))).toBe(true);
  });

  it("never splits a character", () => {
    const text = `a${"\u{1f600}".repeat(SEARCH_MAX_SOURCE_CHARACTERS)}`;
    const parts = texts(text);
    expect(parts.join("")).toBe(text);
    expect(parts.every((part) => !/\p{Surrogate}/u.test(part))).toBe(true);
  });

  it("gives parts distinct identities and keys that change with their range", () => {
    const parts = searchSourceParts(entry("a line of text\n".repeat(20_000)));
    expect(new Set(parts.map((part) => part.sourceId)).size).toBe(parts.length);
    expect(new Set(parts.map((part) => part.projectionKey)).size).toBe(parts.length);
  });
});
