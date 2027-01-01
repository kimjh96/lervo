import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { shardedKnowledgeArtifactPath } from "../src/artifact-paths.js";
import {
  applyKnowledgeMigrationPlan,
  type CitedEvidenceReads,
  createKnowledgeMigrationPlan,
  EvidenceWhenCited,
  lintRepositoryKnowledge,
} from "../src/index.js";
import { sha256 } from "../src/integrity.js";
import { supplementalEvidenceUnit } from "../src/repository-source-units.js";
import { loadStoredConcepts } from "../src/store-reader.js";
import { supplementalRepositorySource } from "../src/supplemental-evidence-source.js";
import type { CitedUnits } from "../src/scan-unit-lookup.js";
import type { RepositorySupplementalSource } from "../src/types.js";
import {
  PROJECT,
  removeRepositories,
  repository as unmaterialized,
} from "./followed-scan-fixture.js";

afterEach(removeRepositories);

async function repository(): Promise<string> {
  const root = await unmaterialized();
  const plan = await createKnowledgeMigrationPlan({ repositoryRoot: root });
  await applyKnowledgeMigrationPlan(plan, new Date(), () => undefined);
  return root;
}

const event = (name: string, text = "as recorded"): RepositorySupplementalSource => ({
  path: `@event/${name}`,
  kind: "execution_event",
  classification: "ordinary",
  content: `{"eventId":"${name}","text":"${text}"}\n`,
  origin: "execution_event_store",
  unitKind: "event",
  locator: `event:${name}`,
  title: name,
  adapter: "lervo.event-store",
});

/** Evidence whose index cannot answer, so all of it is collected. */
const unindexed = (collect: CitedEvidenceReads["collect"]): CitedEvidenceReads => ({
  held: () => Promise.resolve(null),
  collect,
});

const CLAIM = `claim_${"a".repeat(24)}`;

/** Stores a claim that rests on the unit of `cited`. */
async function claimOn(root: string, cited: RepositorySupplementalSource): Promise<void> {
  const unit = supplementalEvidenceUnit(
    PROJECT,
    supplementalRepositorySource(PROJECT, cited),
    cited,
  );
  const concept = (await loadStoredConcepts(root)).find(({ value }) => value !== null)!.value!;
  const statement = `Rests on ${cited.title}.`;
  const path = resolve(
    root,
    shardedKnowledgeArtifactPath(".lervo/knowledge/claims", CLAIM, "yaml"),
  );
  await mkdir(dirname(path), { recursive: true });
  // JSON is YAML too.
  await writeFile(
    path,
    JSON.stringify({
      schemaVersion: 1,
      claimId: CLAIM,
      conceptId: concept.conceptId,
      statement,
      statementDigest: sha256(statement),
      evidenceUnitVersionIds: [unit.unitVersionId],
      evidenceUnitIds: [unit.unitId],
      assurance: "human_reviewed",
      freshness: "current",
      reviewId: "review_cited",
    }),
  );
}

/** A lint that asks for `window` only when it needs it, beside one whose scan holds `window`. */
async function linted(root: string, window: RepositorySupplementalSource[]) {
  let collected = 0;
  const evidence = new EvidenceWhenCited(
    root,
    unindexed(() => {
      collected += 1;
      return Promise.resolve(window);
    }),
  );
  const { issues } = await lintRepositoryKnowledge(root, { evidence, preparationCache: "reuse" });
  const whole = await lintRepositoryKnowledge(root, { supplementalSources: window });
  expect(issues).toEqual(whole.issues);
  return {
    collected,
    asked: evidence.asked,
    cited: issues.filter(({ path }) => path.includes(CLAIM)).map(({ code }) => code),
  };
}

describe("evidence read when it is cited (ADR-1177)", () => {
  it("is not collected while no claim cites a unit outside the repository", async () => {
    const root = await repository();
    const unasked = { collected: 0, asked: false, cited: [] };
    expect(await linted(root, [event("evt_one")])).toEqual(unasked);
    // The concept of an edited document cites a unit that is gone, and asks for nothing.
    const guide = resolve(root, "docs/guide.md");
    await writeFile(guide, `${await readFile(guide, "utf8")}\nEdited.\n`);
    expect(await linted(root, [event("evt_one")])).toEqual(unasked);
  });

  it("answers a claim that cites it as a scan that holds it does", async () => {
    const root = await repository();
    await claimOn(root, event("evt_cited"));
    expect(await linted(root, [event("evt_other"), event("evt_cited")])).toEqual({
      collected: 1,
      asked: true,
      cited: [],
    });
    // The window holds the event with other content, so the unit is there and its version is not.
    const changed = await linted(root, [event("evt_cited", "written again")]);
    expect(changed).toEqual({ collected: 1, asked: true, cited: ["claim_evidence_stale"] });
    // The window has moved past the event.
    const gone = await linted(root, [event("evt_other")]);
    expect(gone).toMatchObject({ collected: 1, asked: true });
    expect(gone.cited).toEqual(["claim_evidence_stale"]);
  });

  it("is not collected while its index answers (ADR-1199)", async () => {
    const root = await repository();
    await claimOn(root, event("evt_cited"));
    const lint = async (held: (asked: CitedUnits) => CitedUnits) => {
      const { issues } = await lintRepositoryKnowledge(root, {
        evidence: new EvidenceWhenCited(root, {
          held: (asked) => Promise.resolve(held(asked)),
          collect: () => Promise.reject(new Error("collected")),
        }),
      });
      return issues.filter(({ path }) => path.includes(CLAIM)).map(({ code }) => code);
    };
    expect(await lint((asked) => asked)).toEqual([]);
    expect(await lint(() => ({ versionIds: new Set(), unitIds: new Set() }))).toEqual([
      "claim_evidence_stale",
    ]);
  });

  it("is collected once, however many ask", async () => {
    const root = await repository();
    let collected = 0;
    const evidence = new EvidenceWhenCited(
      root,
      unindexed(() => {
        collected += 1;
        return Promise.resolve([event("evt_cited")]);
      }),
    );
    const asked = { versionIds: new Set(["version"]), unitIds: new Set(["unit"]) };
    await Promise.all([evidence.held(asked), evidence.held(asked)]);
    await evidence.held(asked);
    expect(collected).toBe(1);
  });

  it("fails a lint that needs a window that cannot be read, and no other", async () => {
    const root = await repository();
    const refusal = new Error("The event log is closed.");
    const lint = () =>
      lintRepositoryKnowledge(root, {
        evidence: new EvidenceWhenCited(
          root,
          unindexed(() => Promise.reject(refusal)),
        ),
      });
    await expect(lint()).resolves.toBeDefined();
    await claimOn(root, event("evt_cited"));
    await expect(lint()).rejects.toBe(refusal);
  });
});
