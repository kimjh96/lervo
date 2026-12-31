import { rm } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";
import { stringify } from "yaml";

import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  inspectConfiguredDocumentNormalization,
  lintRepositoryKnowledge,
  scanConfiguredKeepingFiles,
  scanConfiguredRepositoryKnowledge,
} from "../src/index.js";
import { sha256, stableId } from "../src/integrity.js";
import { heldScanUnits, scanHasUnitOf } from "../src/scan-unit-lookup.js";
import type { RepositoryKnowledgeScan, RepositorySourceUnitIdentity } from "../src/types.js";
import { files, later, removeRepositories, repository, write } from "./followed-scan-fixture.js";

type Scan = RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;

afterEach(removeRepositories);

/** The scan of a repository that follows the one kept before `edit`, and a full one of the same. */
async function followedAndFull(root: string, edit: () => Promise<void>) {
  await scanConfiguredKeepingFiles(root);
  await edit();
  later();
  const followed = await scanConfiguredKeepingFiles(root);
  // Only a followed scan makes its units when they are asked for.
  const units = Object.getOwnPropertyDescriptor(followed.scan, "units")!;
  expect(units.get).toBeDefined();
  const unitsRead = vi.fn(units.get!);
  Object.defineProperty(followed.scan, "units", { ...units, get: unitsRead });
  return { followed, unitsRead, full: (await scanConfiguredRepositoryKnowledge(root)).scan };
}

const editGuide = (root: string) => () =>
  write(root, "docs/guide.md", `${files["docs/guide.md"]}\nEdited.\n`);

it("says of any id and any source what the units of a full scan say", async () => {
  const root = await repository();
  const { followed, unitsRead, full } = await followedAndFull(root, editGuide(root));
  const lastDigitMoved = (id: string) => `${id.slice(0, -1)}${id.endsWith("0") ? "1" : "0"}`;
  const ids = full.units.flatMap(({ unitId, unitVersionId }) => [unitId, unitVersionId]);
  const strangers = [
    ...ids.map(lastDigitMoved),
    ...ids.map((id) => id.replace(/^[a-z]+_/u, "other_")),
    ...["", "uv_", "uv_short", "uv_zzzzzzzzzzzzzzzzzzzzzzzz", ids[0]!.toUpperCase()],
  ];
  // Unit ids and version ids are asked in each other's place too.
  const asked = { versionIds: new Set([...ids, ...strangers]), unitIds: new Set(ids) };
  const sorted = ({ versionIds, unitIds }: ReturnType<typeof heldScanUnits>) => [
    [...versionIds].sort(),
    [...unitIds].sort(),
  ];

  const held = heldScanUnits(followed.scan, asked);

  expect(sorted(held)).toEqual(sorted(heldScanUnits(full, asked)));
  expect(held.unitIds.size).toBe(full.units.length);
  // Asked alone, an id that shares its first digits with a held one is not hidden by that one.
  const alone = { versionIds: new Set(strangers), unitIds: new Set(strangers) };
  expect(sorted(heldScanUnits(followed.scan, alone))).toEqual([[], []]);
  const having = (scan: Scan) =>
    scan.sources.filter((source) => scanHasUnitOf(scan, source)).map(({ path }) => path);
  expect(having(followed.scan)).toEqual(having(full));
  expect(having(full).length).toBeLessThan(full.sources.length);
  expect(unitsRead).not.toHaveBeenCalled();
});

it("answers a copy of the scan that has other units from those", async () => {
  const root = await repository();
  const { followed } = await followedAndFull(root, editGuide(root));
  const [kept, left] = followed.scan.units;
  const copy = { ...followed.scan, units: [kept!] };

  const asked = {
    versionIds: new Set([kept!.unitVersionId, left!.unitVersionId]),
    unitIds: new Set<string>(),
  };

  expect([...heldScanUnits(copy, asked).versionIds]).toEqual([kept!.unitVersionId]);
  expect(copy.sources.filter((source) => scanHasUnitOf(copy, source))).toHaveLength(1);
});

it("lets a normalization check and a lint judge stored knowledge without making a unit", async () => {
  const root = await repository();
  await applyKnowledgeMigrationPlan(
    await createKnowledgeMigrationPlan({ repositoryRoot: root }),
    new Date(),
    () => undefined,
  );
  later();
  const { scan: before } = await scanConfiguredRepositoryKnowledge(root);
  const fileUnit = (path: string) => {
    const { sourceId } = before.sources.find((source) => source.path === path)!;
    return before.units.find((unit) => unit.sourceId === sourceId && unit.unitKind === "file")!;
  };
  const cite = async (name: string, path: string) => {
    const claimId = stableId("claim", name);
    const { unitId, unitVersionId } = fileUnit(path);
    await write(
      root,
      `.lervo/knowledge/claims/${claimId}.yaml`,
      stringify({
        schemaVersion: 1,
        claimId,
        conceptId: stableId("concept", name),
        statement: name,
        statementDigest: sha256(name),
        evidenceUnitVersionIds: [unitVersionId],
        evidenceUnitIds: [unitId],
        assurance: "human_reviewed",
        freshness: "current",
        reviewId: "review_cited",
      }),
    );
  };
  await cite("stands", "src/part-1.ts");
  await cite("changes", "src/main.ts");
  await cite("goes", "src/part-2.ts");
  later();

  const { followed, unitsRead, full } = await followedAndFull(root, async () => {
    await editGuide(root)();
    await write(root, "src/main.ts", "export const answer = 43;\n");
    await rm(resolve(root, "src/part-2.ts"));
  });
  const judged = async (preparedScan: Scan, facts: Partial<typeof followed>) => {
    const { documentFacts } = facts;
    const given = { preparedScan, ...(documentFacts === undefined ? {} : { documentFacts }) };
    const normalization = await inspectConfiguredDocumentNormalization({
      repositoryRoot: root,
      ...given,
    });
    const lint = await lintRepositoryKnowledge(root, {
      ...given,
      preparedNormalization: normalization,
    });
    return { normalization, lint };
  };

  const answer = await judged(followed.scan, followed);

  expect(unitsRead).not.toHaveBeenCalled();
  expect(answer).toEqual(await judged(full, {}));
  expect(answer.normalization.eligibleDocuments).toBeGreaterThan(0);
  const codes = answer.lint.issues.map(({ code }) => code);
  expect(codes.filter((code) => code === "claim_evidence_stale")).toHaveLength(2);
  // The guide's own concept and that of the category it is in; every other one still stands.
  expect(codes.filter((code) => code === "source_unit_stale")).toHaveLength(2);
  expect(answer.lint.checkedConcepts).toBeGreaterThan(2);
});
