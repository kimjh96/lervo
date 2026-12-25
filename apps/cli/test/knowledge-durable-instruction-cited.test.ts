import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import {
  citedSectionHash,
  citedSectionText,
  type CitedSectionText,
  type GroundedDurableInstruction,
} from "@lervo/repository-knowledge";
import { readRuleSource, recordOwnerTurn } from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import { runCli } from "../src/main.js";

// ADR-0809: an owner rule whose obligations live in a cited canonical document section.

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const DOCUMENT_PATH = "docs/foundation/code-convention.md";
const HEADING = "Modules";
const DOCUMENT = [
  "# Code convention",
  "",
  "## Modules",
  "",
  "Give each module one responsibility. Split a module that grows a second one.",
  "",
  "## Tests",
  "",
  "Name each test after the behavior it proves.",
  "",
].join("\n");
const OWNER_WORDS = "Follow the module section of the code convention for every source change.";

const instruction: GroundedDurableInstruction = {
  disposition: "canonical",
  speechAct: "directive",
  authority: "explicit_user",
  durability: "repository",
  operation: "add",
  scope: { kind: "repository", paths: [] },
  title: "One responsibility per module",
  statement:
    "Give each source module one responsibility, and split a module when it grows a second one.",
  exceptions: [],
  risk: "low",
  conflict: "none",
  confidence: "high",
  reasonIds: ["explicit_repository_rule"],
};

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-cited-intake-"));
  roots.push(root);
  expect(await runCli(["init"], { cwd: root, stdout: () => {}, stderr: () => {} })).toBe(0);
  await mkdir(resolve(root, "docs/foundation"), { recursive: true });
  await writeFile(resolve(root, DOCUMENT_PATH), DOCUMENT);
  return root;
}

type Verdict = { verdict: "agree" | "disagree" | "unclear"; reasonIds: string[] };

async function intake(
  root: string,
  citedSections: unknown,
  crossCheck: () => Promise<Verdict> = async () => ({ verdict: "agree", reasonIds: [] }),
) {
  await recordOwnerTurn(root, { turn: OWNER_WORDS, precedingAgentTurn: null, now: new Date() });
  const stdout: string[] = [];
  const stderr: string[] = [];
  const grounded: string[] = [];
  const checked: Array<readonly CitedSectionText[] | undefined> = [];
  const exitCode = await runCli(
    ["knowledge", "instruction", "intake", "--provider", "codex", "--stdin", "--json"],
    {
      cwd: root,
      stdout: (message) => stdout.push(message),
      stderr: (message) => stderr.push(message),
      stdin: async () =>
        JSON.stringify({
          schemaVersion: 1,
          request: OWNER_WORDS,
          ownerWords: [OWNER_WORDS],
          citedSections,
        }),
    },
    {
      groundProductionRequest: async (input: { request: string; provider: "codex" | "claude" }) => {
        grounded.push(input.request);
        return {
          proposal: {
            schemaVersion: 1,
            requestDigest: `sha256:${"a".repeat(64)}`,
            resolver: {
              kind: "provider_adapter",
              providerId: input.provider,
              resultDigest: `sha256:${"b".repeat(64)}`,
            },
            ambiguityReasons: [],
            durableInstruction: instruction,
          } as never,
          decision: {
            schemaVersion: 1,
            status: "ready",
            workflowId: "knowledge.instruction.intake",
            effectIds: ["repository.change"],
            capabilityIds: [],
            providerIds: [input.provider],
            authority: "repository_write",
            sourceClasses: ["repository_state"],
            subjectIds: [],
            retrievalQueries: [],
            reasons: [],
          } as never,
        };
      },
      crossCheckDurableInstruction: async (input) => {
        checked.push(input.citedSections);
        return crossCheck();
      },
    },
  );
  return {
    exitCode,
    stderr: stderr.join(""),
    grounded,
    checked,
    result: (stdout.length === 0 ? null : JSON.parse(stdout.join(""))) as {
      status: string;
      reasonIds: string[];
      ruleId: string | null;
    } | null,
  };
}

describe("instruction intake with cited canonical document sections (ADR-0809)", () => {
  it("judges the rule against the owner's words and the cited section, and records the citation", async () => {
    const root = await repository();
    const accepted = await intake(root, [{ path: DOCUMENT_PATH, heading: HEADING }]);
    expect(accepted.result, accepted.stderr).toMatchObject({ status: "applied" });
    const section = citedSectionText(DOCUMENT, HEADING)!;
    // Grounding restates the rule from both, and the independent check sees the section's text.
    expect(accepted.grounded).toHaveLength(1);
    expect(accepted.grounded[0]).toContain(OWNER_WORDS);
    expect(accepted.grounded[0]).toContain("Split a module that grows a second one.");
    expect(accepted.checked).toEqual([
      [
        {
          path: DOCUMENT_PATH,
          heading: HEADING,
          text: section,
          contentHash: citedSectionHash(section),
        },
      ],
    ]);
    // The document stays canonical: the rule source keeps where the section is and its hash only.
    const source = await readRuleSource(root, accepted.result!.ruleId!);
    expect(source?.citedSections).toEqual([
      { path: DOCUMENT_PATH, heading: HEADING, contentHash: citedSectionHash(section) },
    ]);
    expect(JSON.stringify(source)).not.toContain("Split a module that grows a second one.");
  });

  it("holds a rule the check finds adding to the cited section", async () => {
    const root = await repository();
    const refused = await intake(root, [{ path: DOCUMENT_PATH, heading: HEADING }], async () => ({
      verdict: "disagree",
      reasonIds: ["cited_section_obligation_added"],
    }));
    expect(refused.exitCode).toBe(1);
    expect(refused.result).toMatchObject({
      status: "held",
      ruleId: null,
      reasonIds: expect.arrayContaining(["cross_check.cited_section_obligation_added"]),
    });
    expect(refused.checked.length).toBeGreaterThan(0);
    for (const sections of refused.checked) expect(sections).toHaveLength(1);
  });

  it("stores nothing and asks nothing for a section it cannot read", async () => {
    const root = await repository();
    for (const [citedSections, reasonId] of [
      [[{ path: DOCUMENT_PATH, heading: "Naming" }], "cited_section_not_found"],
      [[{ path: "docs/missing.md", heading: HEADING }], "cited_section_not_found"],
      [[{ path: "../outside.md", heading: HEADING }], "cited_section_invalid"],
    ] as const) {
      const refused = await intake(root, citedSections);
      expect(refused.result).toMatchObject({ status: "not_stored", reasonIds: [reasonId] });
      expect(refused.grounded).toEqual([]);
      expect(refused.checked).toEqual([]);
    }
    const malformed = await intake(root, [{ path: DOCUMENT_PATH }]);
    expect(malformed.exitCode).not.toBe(0);
    expect(malformed.checked).toEqual([]);
    // The document itself is never written.
    expect(await readFile(resolve(root, DOCUMENT_PATH), "utf8")).toBe(DOCUMENT);
  });
});
