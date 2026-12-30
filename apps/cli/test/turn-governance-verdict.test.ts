// ADR-0852, section 5, as ADR-0874 amends it: which selected canon governs a turn's edits, and
// which the turn missed.
import { describe, expect, it } from "vitest";

import {
  buildRelationWeb,
  governingDocumentsFor,
  governingIndexFromRelationWeb,
} from "@lervo/repository-knowledge";

import type { PartReadStep, TurnFileStep } from "../src/terminal-turn-reads.js";
import { turnGovernanceVerdict } from "../src/turn-governance-verdict.js";

const checkout = "/work/repo";
const DECISION = "docs/decisions/0001-upgrade.md";
const SPECIFICATION = "docs/specifications/cli.md";
const CHANGE = "apps/cli/src/upgrade.ts";
const README = "apps/cli/README.md";
const OTHER_DECISION = "docs/decisions/0002-other.md";
const OTHER = "apps/cli/src/other.ts";

const index = governingIndexFromRelationWeb(
  buildRelationWeb({
    documents: [
      { path: DECISION, content: `# Upgrade\n\n\`${CHANGE}\`\n`, role: "canonical_documents" },
      {
        path: SPECIFICATION,
        content: `# CLI\n\n\`apps/cli/\` holds \`${CHANGE}\`.\n`,
        role: "canonical_documents",
      },
      { path: OTHER_DECISION, content: `# Other\n\n\`${OTHER}\`\n`, role: "canonical_documents" },
    ],
    trackedFiles: [DECISION, SPECIFICATION, OTHER_DECISION, CHANGE, README, OTHER],
    packages: [],
    commands: [],
    lineage: [],
    archiveScopes: [],
    observedRevision: null,
  }).web,
  [],
);

const read = (...paths: string[]) => ({
  kind: "read" as const,
  paths: paths.map((path) => `${checkout}/${path}`),
});
const wrote = (...paths: string[]) => ({
  kind: "write" as const,
  paths: paths.map((path) => `${checkout}/${path}`),
});
const mayWrite = (...paths: string[]) => ({
  kind: "unproven_write" as const,
  paths: paths.map((path) => `${checkout}/${path}`),
});
const observed = (...steps: TurnFileStep[]) => ({
  status: "observed" as const,
  steps,
  unjudged: [],
});
/** A shell command Lervo holds as a possible write: it may have written any path. */
const anyWrite = { kind: "unbounded_write" as const };

function verdict(input: {
  changedPaths?: string[];
  selectedPaths?: string[];
  steps: Parameters<typeof turnGovernanceVerdict>[0]["steps"];
}) {
  const { changedPaths = [CHANGE], ...turn } = input;
  return turnGovernanceVerdict({
    index,
    told: [{ checkout, paths: changedPaths }],
    checkouts: [checkout],
    selectedPaths: [DECISION, SPECIFICATION],
    query: "ran",
    ...turn,
  });
}

describe("the turn's governance verdict", () => {
  it("misses a source read only after the edit, and not one read before it", () => {
    expect(
      verdict({
        steps: {
          status: "observed",
          steps: [read(DECISION), wrote(CHANGE), read(SPECIFICATION)],
          unjudged: [],
        },
      }),
    ).toEqual({
      namedChanges: [CHANGE],
      governedChanges: [CHANGE],
      governing: [DECISION, SPECIFICATION],
      missed: [SPECIFICATION],
      query: "ran",
    });
  });

  it("counts a source read in the checkout a turn left before it edited in the other", () => {
    const moved = "/moved";
    const edit = { kind: "write" as const, paths: [`${moved}/${CHANGE}`] };
    const missed = (...steps: TurnFileStep[]) =>
      turnGovernanceVerdict({
        index,
        told: [{ checkout: moved, paths: [CHANGE] }],
        checkouts: [checkout, moved],
        selectedPaths: [DECISION, SPECIFICATION],
        query: "ran",
        steps: observed(...steps),
      }).missed;
    expect(missed(read(DECISION, SPECIFICATION), edit)).toEqual([]);
    expect(missed(read(DECISION), edit, read(SPECIFICATION))).toEqual([SPECIFICATION]);
  });

  it("takes an edit no file tool shows as the turn's last step", () => {
    // A shell command made the edit, so a read anywhere in the turn came before it.
    expect(
      verdict({ steps: { status: "observed", steps: [read(SPECIFICATION)], unjudged: [] } }).missed,
    ).toEqual([DECISION]);
  });

  it("misses a source no call showed before the edit, whatever other calls ran", () => {
    // A shell command whose output showed the source is a read step; one whose output did not is no
    // step, so it leaves nothing unknown.
    expect(verdict({ steps: observed(read(DECISION), wrote(CHANGE)) }).missed).toEqual([
      SPECIFICATION,
    ]);
    expect(verdict({ steps: observed(wrote(CHANGE), read(DECISION)) }).missed).toEqual([
      DECISION,
      SPECIFICATION,
    ]);
  });

  it("keeps a source whose text cannot be compared unknown, unless a file tool read it in time", () => {
    // SPECIFICATION could not be read, or has no line long enough to count: only a read step proves
    // it was read.
    const unjudged = (...steps: TurnFileStep[]) =>
      verdict({ steps: { status: "observed", steps, unjudged: [`${checkout}/${SPECIFICATION}`] } })
        .missed;
    expect(unjudged(read(DECISION), wrote(CHANGE))).toBeNull();
    expect(unjudged(read(DECISION, SPECIFICATION), wrote(CHANGE))).toEqual([]);
    // A proven miss of another source is still listed.
    expect(unjudged(wrote(CHANGE))).toEqual([DECISION]);
  });

  it("keeps a source shown only inside other text before the edit unknown, not read", () => {
    const shownInside = (...paths: string[]) => ({
      kind: "possible_read" as const,
      paths: paths.map((path) => `${checkout}/${path}`),
    });
    const missed = (...steps: TurnFileStep[]) =>
      verdict({ steps: { status: "observed", steps, unjudged: [] } }).missed;
    expect(missed(read(DECISION), shownInside(SPECIFICATION), wrote(CHANGE))).toBeNull();
    // Shown inside other text only after the edit: still missed.
    expect(missed(read(DECISION), wrote(CHANGE), shownInside(SPECIFICATION))).toEqual([
      SPECIFICATION,
    ]);
    // A proven read settles it, whatever else showed it.
    expect(
      missed(shownInside(SPECIFICATION), read(DECISION, SPECIFICATION), wrote(CHANGE)),
    ).toEqual([]);
    // A proven miss of another source is still listed.
    expect(missed(shownInside(SPECIFICATION), wrote(CHANGE))).toEqual([DECISION]);
  });

  it("keeps a read after a point where the path may have been written unknown (pli_bb129cd6)", () => {
    const missed = (...steps: TurnFileStep[]) =>
      verdict({ steps: { status: "observed", steps, unjudged: [] } }).missed;
    // `prettier --write apps/cli/src/upgrade.ts`, then the rules: the command may have made the edit
    // before they were read.
    expect(missed(anyWrite, read(DECISION), read(SPECIFICATION))).toBeNull();
    // `git log -- apps/cli/src/upgrade.ts`, then the rules, then a proven edit.
    expect(missed(anyWrite, read(DECISION), read(SPECIFICATION), wrote(CHANGE))).toBeNull();
    // A file tool's write with no result mark, then the rules.
    expect(missed(mayWrite(CHANGE), read(DECISION), read(SPECIFICATION))).toBeNull();
    // Reads before that point are proven early, and a source never read is still proven missed.
    expect(missed(read(DECISION), read(SPECIFICATION), mayWrite(CHANGE), wrote(CHANGE))).toEqual(
      [],
    );
    expect(missed(read(DECISION), mayWrite(CHANGE))).toEqual([SPECIFICATION]);
    // The first such point decides, and one for another path does not end the stretch.
    expect(
      missed(
        read(DECISION),
        mayWrite(CHANGE),
        read(SPECIFICATION),
        mayWrite(CHANGE),
        wrote(CHANGE),
      ),
    ).toBeNull();
    expect(missed(mayWrite(OTHER), read(DECISION), read(SPECIFICATION), wrote(CHANGE))).toEqual([]);
  });

  it("takes a possible write as a point where any path may have been written (pli_ab411afb)", () => {
    const missed = (...steps: TurnFileStep[]) =>
      verdict({ steps: { status: "observed", steps, unjudged: [] } }).missed;
    // `prettier --write .`, `prettier --write apps/cli/src`, `sed -i '' s/a/b/ apps/cli/src/*.ts`,
    // or `pnpm format`, then the rules: none names apps/cli/src/upgrade.ts, and each may have
    // written it before they were read.
    expect(missed(anyWrite, read(DECISION), read(SPECIFICATION))).toBeNull();
    expect(missed(anyWrite, read(DECISION), read(SPECIFICATION), wrote(CHANGE))).toBeNull();
    // Reads before it are proven early, and so are reads before the edit when it comes after.
    expect(missed(read(DECISION), read(SPECIFICATION), anyWrite, wrote(CHANGE))).toEqual([]);
    expect(missed(read(DECISION), read(SPECIFICATION), wrote(CHANGE), anyWrite)).toEqual([]);
    // The first one decides.
    expect(
      missed(read(DECISION), anyWrite, read(SPECIFICATION), anyWrite, wrote(CHANGE)),
    ).toBeNull();
  });

  it("lists a proven miss even when another source's read is unknown", () => {
    // DECISION was not read before CHANGE's edit; whether OTHER_DECISION, whose text cannot be
    // compared, was read before OTHER's edit is unknown.
    expect(
      verdict({
        changedPaths: [CHANGE, OTHER],
        selectedPaths: [DECISION, OTHER_DECISION],
        steps: {
          status: "observed",
          steps: [wrote(CHANGE), wrote(OTHER)],
          unjudged: [`${checkout}/${OTHER_DECISION}`],
        },
      }).missed,
    ).toEqual([DECISION]);
  });

  it("does not miss a source the turn changed itself", () => {
    const own = verdict({
      changedPaths: [CHANGE, DECISION],
      steps: { status: "observed", steps: [wrote(CHANGE)], unjudged: [] },
    });
    expect(own.namedChanges).toEqual([CHANGE]);
    expect(own.missed).toEqual([SPECIFICATION]);
  });

  it("lets a source that names only a folder above the change govern nothing (ADR-1132)", () => {
    // SPECIFICATION names apps/cli/ and CHANGE, not OTHER.
    expect(governingDocumentsFor(index, OTHER)).toEqual([OTHER_DECISION, SPECIFICATION]);
    const other = (selectedPaths: string[]) =>
      verdict({ changedPaths: [OTHER], selectedPaths, steps: observed(wrote(OTHER)) });
    expect(other([SPECIFICATION])).toEqual({
      namedChanges: [OTHER],
      governedChanges: [],
      governing: [],
      missed: [],
      query: "ran",
    });
    // A change that only a folder names still asks for a query.
    const third = verdict({ changedPaths: ["apps/cli/src/third.ts"], steps: observed() });
    expect(third).toMatchObject({ namedChanges: ["apps/cli/src/third.ts"], governing: [] });
    expect(other([SPECIFICATION, OTHER_DECISION])).toMatchObject({
      governing: [OTHER_DECISION],
      missed: [OTHER_DECISION],
    });
  });

  it("counts the part that names the change as the source read for that change only (ADR-1132)", () => {
    const part = (names: string, kind: PartReadStep["kind"] = "part_read") => ({
      kind,
      source: `${checkout}/${SPECIFICATION}`,
      names,
    });
    const missed = (...steps: TurnFileStep[]) =>
      verdict({ steps: observed(read(DECISION), ...steps) }).missed;
    expect(missed(part(CHANGE), wrote(CHANGE))).toEqual([]);
    expect(missed(part(OTHER), wrote(CHANGE))).toEqual([SPECIFICATION]);
    expect(missed(wrote(CHANGE), part(CHANGE))).toEqual([SPECIFICATION]);
    // Shown cut short, or after a point where the path may have been written: unknown.
    expect(missed(part(CHANGE, "possible_part_read"), wrote(CHANGE))).toBeNull();
    expect(missed(anyWrite, part(CHANGE), wrote(CHANGE))).toBeNull();
  });

  it("skips a Markdown change even when canon names it", () => {
    expect(governingDocumentsFor(index, README)).toEqual([SPECIFICATION]);
    expect(
      verdict({
        changedPaths: [README],
        steps: { status: "observed", steps: [wrote(README)], unjudged: [] },
      }),
    ).toMatchObject({ namedChanges: [], governedChanges: [], governing: [], missed: [] });
  });

  it("lets only selected canon govern, and keeps unknown reads unknown", () => {
    const unselected = verdict({
      selectedPaths: [],
      steps: { status: "observed", steps: [wrote(CHANGE)], unjudged: [] },
    });
    expect(unselected).toMatchObject({
      namedChanges: [CHANGE],
      governedChanges: [],
      governing: [],
      missed: [],
    });
    expect(
      verdict({ steps: { status: "unknown", reason: "transcript_truncated" } }).missed,
    ).toBeNull();
  });
});
