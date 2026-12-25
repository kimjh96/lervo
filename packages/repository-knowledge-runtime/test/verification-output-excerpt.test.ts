import { expect, it } from "vitest";

import { verificationOutputExcerpt } from "../src/verification-output-excerpt.js";

const excerpt = (text: string) => verificationOutputExcerpt(new TextEncoder().encode(text));

it("keeps the message of an uncaught error, not its stack (ADR-0921)", () => {
  // What the stopped repository's prepare script printed, with its paths shortened.
  const uncaught = [
    `file:///${"workspace/".repeat(16)}prepare-dependencies.mjs:21`,
    "if (!bun) throw new Error(`Bun ${version} is unavailable for isolated verification.`);",
    "                ^",
    "",
    "Error: Bun 1.3.3 is unavailable for isolated verification.",
    ...Array.from(
      { length: 4 },
      () => `    at file:///${"workspace/".repeat(16)}prepare.mjs:21:17`,
    ),
    "",
    "Node.js v26.5.1",
    "",
  ].join("\n");
  const shown = excerpt(uncaught);
  expect(shown).toBe(
    "Error: Bun 1.3.3 is unavailable for isolated verification. | Node.js v26.5.1",
  );
});

it("goes on with the detail below the last message while it fits", () => {
  const record = ".lervo/instruction-bridges/agents.yaml: AGENTS.md changed";
  const listed = `Instruction bridge bindings are stale (1):\n  - ${record}`;
  expect(excerpt(`${listed}\n`)).toBe(`Instruction bridge bindings are stale (1): | - ${record}`);
  const long = excerpt(`${listed}; ${"set the hash again ".repeat(10)}\n`);
  expect(long).toContain(record);
  expect(long).toMatch(/…$/u);
  expect(Buffer.byteLength(long)).toBeLessThanOrEqual(160);
});

it("never lets detail take the room of an earlier message", () => {
  const cause = "The cause of it. ".repeat(6).trim();
  expect(excerpt(`${cause}\nFailed:\n  ${"detail ".repeat(30)}\n`)).toMatch(
    /^The cause of it\..* \| Failed: \| detail .*…$/u,
  );
});

it("hides a key that starts in the last message and goes on below it", () => {
  const shown = excerpt("-----BEGIN PRIVATE KEY-----\n  c2hvcnQ\n  a2V5\n");
  expect(shown).toBe("[redacted:private_key]");
});

it("keeps indented lines when a command printed nothing else", () => {
  expect(excerpt("  first\n  second\n")).toBe("first | second");
  // Its end, as for messages: the last line is whole however long the earlier ones are.
  expect(excerpt(`  ${"earlier ".repeat(30)}\n  second\n`)).toBe("second");
});

it("bounds the excerpt in bytes and marks a line it cut", () => {
  const long = excerpt("가".repeat(200));
  expect(Buffer.byteLength(long)).toBeLessThanOrEqual(160);
  expect(long).toMatch(/^가+…$/u);
  // Earlier lines are left out whole.
  expect(excerpt(`${"a ".repeat(70)}\n${"b ".repeat(30)}`)).toBe("b ".repeat(30).trim());
});

it("removes terminal colour and credentials", () => {
  expect(excerpt("\u001b[31mfailed\u001b[39m token=abcdefgh12345678\n")).toBe(
    "failed token=[redacted]",
  );
});

it("says nothing was printed only when nothing was", () => {
  expect(excerpt("")).toBe("");
  expect(excerpt("\n \n")).toBe("");
});

it("reads only the end of a long stream and drops what that read cut", () => {
  const lines = Array.from({ length: 4000 }, (_, index) => `line ${index}`).join("\n");
  expect(excerpt(lines)).toMatch(/line 3998 \| line 3999$/u);
  // One line longer than the read is still shown as output, never as silence.
  expect(excerpt("x".repeat(20_000))).toBe("…");
  expect(excerpt("ab ".repeat(8_000))).toMatch(/^… ab ab /u);
});
