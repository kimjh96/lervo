import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, expect, it } from "vitest";
import { sha256, type KnowledgeConvergenceInput } from "@lervo/repository-knowledge";

import {
  convergenceAssessmentSources,
  newAssessmentPass,
  obligationCapturedSources,
  rebindAssessmentSources,
} from "../src/assessment-scope.js";
import { prepareCanonicalAssessmentSources } from "../src/canonical-assessment-workset.js";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

const PATHS = ["docs/a.md", "docs/b.md", "docs/c.md", "docs/d.md"];
const bound = (path: string, bytes = "before") => ({ path, contentHash: sha256(bytes) });
const captured = (path: string, bytes?: string) => ({ ...bound(path, bytes), kind: "text" });

/** An obligation over four documents, all captured with the bytes `before`. */
function obligation(stageData: Record<string, unknown> = {}): KnowledgeConvergenceInput {
  return {
    baseline: { sources: PATHS.map((path) => captured(path)), assessmentPaths: PATHS },
    stageData,
  } as unknown as KnowledgeConvergenceInput;
}

const nothing = { settled: new Set<string>(), held: [], written: [] };

it("assesses a source ahead of the cursor by the approved bytes written over it, in its own place", () => {
  const { assessmentRebound } = rebindAssessmentSources(obligation(), {
    ...nothing,
    offset: 1,
    // A package guide outside the assessment list has no assessment to bind.
    written: [bound("docs/c.md", "after"), bound("packages/tool/README.md", "after")],
  });
  expect(assessmentRebound).toEqual([bound("docs/c.md", "after")]);
  expect(convergenceAssessmentSources(obligation({ assessmentRebound }))).toEqual([
    captured("docs/a.md"),
    captured("docs/b.md"),
    captured("docs/c.md", "after"),
    captured("docs/d.md"),
  ]);
});

it("keeps the judged bytes of a source behind the cursor and of one already settled ahead of it", () => {
  // An earlier integration rebound `d`, which was then settled out of order after a held source.
  const state = obligation({ assessmentRebound: [bound("docs/d.md", "judged")] });
  expect(
    rebindAssessmentSources(state, {
      ...nothing,
      offset: 1,
      settled: new Set(["docs/a.md", "docs/d.md"]),
      written: [bound("docs/a.md", "after"), bound("docs/d.md", "after")],
    }).assessmentRebound,
  ).toEqual([bound("docs/d.md", "judged")]);
});

it("keeps the rejected bytes of a parked source behind the cursor, which no decision settled", () => {
  expect(
    rebindAssessmentSources(obligation(), {
      ...nothing,
      offset: 2,
      written: [bound("docs/b.md", "after"), bound("docs/c.md", "after")],
    }).assessmentRebound,
  ).toEqual([bound("docs/c.md", "after")]);
});

it("starts a new pass by the bytes of its own list, not by an earlier pass's writes", () => {
  const earlier = { assessmentRebound: [bound("docs/a.md", "earlier")] };
  const sources = [captured("docs/a.md", "present")];
  expect(
    convergenceAssessmentSources(
      obligation({ ...earlier, ...newAssessmentPass(sources as never) }),
    ),
  ).toEqual(sources);
});

it("binds the last of several writes over one source and keeps the other rebound sources", () => {
  const state = obligation({
    assessmentRebound: [bound("docs/c.md", "first"), bound("docs/d.md", "first")],
  });
  expect(
    rebindAssessmentSources(state, {
      ...nothing,
      offset: 2,
      written: [bound("docs/c.md", "second")],
    }).assessmentRebound,
  ).toEqual([bound("docs/d.md", "first"), bound("docs/c.md", "second")]);
});

it("keeps a held source held by the bytes written over it (ADR-0858)", () => {
  expect(
    rebindAssessmentSources(obligation(), {
      ...nothing,
      offset: 1,
      held: [bound("docs/b.md"), bound("docs/d.md")],
      written: [bound("docs/b.md", "after")],
    }).canonicalHeldSources,
  ).toEqual([bound("docs/b.md", "after"), bound("docs/d.md")]);
});

it("still refuses a rebound source that someone else changed", async () => {
  const repositoryRoot = await mkdtemp(join(tmpdir(), "lervo-assessment-scope-"));
  directories.push(repositoryRoot);
  const path = join(repositoryRoot, "docs/b.md");
  await mkdir(dirname(path), { recursive: true });
  const workset = () =>
    prepareCanonicalAssessmentSources({
      repositoryRoot,
      sources: convergenceAssessmentSources(
        obligation({ assessmentRebound: [bound("docs/b.md", "after")] }),
      ) as never,
      offset: 1,
      ceilings: { maximumDocuments: 1, maximumSourceBytes: 1_024 } as never,
    });
  await writeFile(path, "after");
  expect(workset()).toEqual([{ ...captured("docs/b.md", "after"), content: "after" }]);
  await writeFile(path, "edited by the owner");
  expect(workset).toThrow(expect.objectContaining({ code: "source_bytes_changed" }));
});

it("reads the obligation's last settled capture, and the baseline when it wrote nothing", () => {
  expect(obligationCapturedSources(obligation())).toEqual(PATHS.map((path) => captured(path)));
  const sources = [captured("docs/a.md", "after")];
  expect(obligationCapturedSources(obligation({ sourceCapture: { sources } }))).toEqual(sources);
});
