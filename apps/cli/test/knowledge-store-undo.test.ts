// ADR-0708's condition, driven through the CLI: a repository with two owner rules moves to the
// store, the owner retires one and restates the other, and only `lervo knowledge rules restore`
// and `lervo knowledge store status --backup` bring both back to their pre-move bytes.
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  applyKnowledgeStoreMigration,
  changeKnowledgeRule,
  planKnowledgeStoreMigration,
  readKnowledgeContent,
  readKnowledgeStore,
  writeOwnerKnowledgeRule,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FakeForge } from "../../../packages/repository-knowledge-runtime/test/knowledge-store-migration-fixture.js";
import { runKnowledgeRules } from "../src/knowledge-store-command.js";
import { runKnowledgeStoreMigration } from "../src/knowledge-store-migration-command.js";
import {
  STORE_COMMAND_RULE_ID,
  storeCommandIo,
  storeCommandRepository,
} from "./knowledge-store-command-fixture.js";

const execute = promisify(execFile);
const second = `rule_${"b".repeat(24)}`;
const text = (id: string, title: string) =>
  `---\nlervo:\n  durableInstruction:\n    schemaVersion: 1\n    ruleId: ${id}\n    authority: explicit_user\n---\n\n# ${title}\n\nKeep it so.\n`;
const roots: string[] = [];
let previousHome: string | undefined;

beforeEach(async () => {
  const home = await mkdtemp(resolve(tmpdir(), "lervo-undo-home-"));
  roots.push(home);
  previousHome = process.env.LERVO_USER_STATE_DIRECTORY;
  process.env.LERVO_USER_STATE_DIRECTORY = home;
});

afterEach(async () => {
  if (previousHome === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = previousHome;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A checkout with two committed owner rules and a remote, moved to the store; the plan ID. */
async function moved(): Promise<{ root: string; planId: string; planDigest: string }> {
  const root = await storeCommandRepository(
    roots,
    text(STORE_COMMAND_RULE_ID, "Keep replies short"),
    21,
  );
  const git = (...args: string[]) =>
    execute("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args]);
  await writeFile(
    resolve(root, `docs/instructions/generated/${second}.md`),
    text(second, "Cite sources"),
  );
  await git("add", "docs");
  await git("commit", "-q", "-m", "docs: a second rule");
  const remote = await mkdtemp(resolve(tmpdir(), "lervo-undo-remote-"));
  roots.push(remote);
  await execute("git", ["init", "-q", "--bare", "-b", "main", remote]);
  await git("remote", "add", "origin", remote);
  await git("push", "-q", "origin", "main");
  await git("remote", "set-head", "origin", "main");
  const storage = await openKnowledgeStoreStorage(root);
  try {
    const context = {
      repositoryRoot: root,
      evidenceRoot: root,
      storage,
      forge: new FakeForge(),
      restoreReady: true,
      proposalOfferingReady: true,
    };
    const planned = await planKnowledgeStoreMigration(context, { record: true });
    await applyKnowledgeStoreMigration(context, { planId: planned.plan.planId });
    const planDigest = readKnowledgeStore(storage).migrations.get(planned.plan.planId)!.planDigest;
    return { root, planId: planned.plan.planId, planDigest };
  } finally {
    await storage.close();
  }
}

async function storeVersion(root: string): Promise<number> {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    return readKnowledgeStore(storage).version;
  } finally {
    await storage.close();
  }
}

async function storeBytes(root: string, id: string): Promise<Buffer> {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    const item = readKnowledgeStore(storage).items.get(id)!;
    return Buffer.from(await readKnowledgeContent(storage, item.contentHash));
  } finally {
    await storage.close();
  }
}

describe("the store-side undo through the CLI (ADR-0708)", () => {
  it("brings a retired and a restated rule back to their pre-move bytes with no rule lost", async () => {
    const { root, planId, planDigest } = await moved();
    // Pre-move bytes, from the commit the plan read.
    const before = await Promise.all(
      [STORE_COMMAND_RULE_ID, second].map(async (id) =>
        Buffer.from(
          (await execute("git", ["-C", root, "show", `HEAD:docs/instructions/generated/${id}.md`]))
            .stdout,
        ),
      ),
    );

    // The owner retires one rule and restates the other after the move.
    const storage = await openKnowledgeStoreStorage(root);
    try {
      await changeKnowledgeRule(storage, {
        ruleId: STORE_COMMAND_RULE_ID,
        request: {
          kind: "state",
          toState: "retired",
          reason: "owner_said",
          by: "owner",
          evidenceRefs: [],
        },
      });
      await writeOwnerKnowledgeRule(storage, {
        statementId: "kic_restated",
        ruleId: second,
        text: text(second, "Cite sources").replace("Keep it so.", "Keep it so, always."),
        supersedes: [],
      });
    } finally {
      await storage.close();
    }
    const changed = storeCommandIo(root);
    expect(
      await runKnowledgeStoreMigration(["status", "--plan", planId, "--backup"], changed.value),
    ).toBe(0);
    expect(changed.stdout.join("")).toContain("0 of 2 moved owner rule(s) unchanged and active");
    expect(changed.stdout.join("")).toContain(`--text-from-backup ${planId}`);

    // The undo: only the CLI, recorded as Lervo with the plan digest as evidence.
    const state = storeCommandIo(root);
    expect(
      await runKnowledgeRules(
        ["restore", STORE_COMMAND_RULE_ID, "--evidence", planDigest],
        state.value,
      ),
      state.stderr.join(""),
    ).toBe(0);
    const textBack = storeCommandIo(root);
    expect(
      await runKnowledgeRules(
        ["restore", second, "--text-from-backup", planId, "--evidence", planDigest],
        textBack.value,
      ),
      textBack.stderr.join(""),
    ).toBe(0);
    // The owner restates it again, and the same command undoes that too: a new request.
    const restateAgain = await openKnowledgeStoreStorage(root);
    try {
      await writeOwnerKnowledgeRule(restateAgain, {
        statementId: "kic_restated_again",
        ruleId: second,
        text: text(second, "Cite sources").replace("Keep it so.", "Keep it so, once more."),
        supersedes: [],
      });
    } finally {
      await restateAgain.close();
    }
    const secondUndo = storeCommandIo(root);
    expect(
      await runKnowledgeRules(
        ["restore", second, "--text-from-backup", planId, "--evidence", planDigest],
        secondUndo.value,
      ),
      secondUndo.stderr.join(""),
    ).toBe(0);
    expect(await storeBytes(root, second)).toEqual(before[1]);
    // The owner restates it in the very words of the first restatement, and the undo still runs.
    const restateSame = await openKnowledgeStoreStorage(root);
    try {
      await writeOwnerKnowledgeRule(restateSame, {
        statementId: "kic_restated_same",
        ruleId: second,
        text: text(second, "Cite sources").replace("Keep it so.", "Keep it so, always."),
        supersedes: [],
      });
    } finally {
      await restateSame.close();
    }
    const sameUndo = storeCommandIo(root);
    expect(
      await runKnowledgeRules(
        ["restore", second, "--text-from-backup", planId, "--evidence", planDigest],
        sameUndo.value,
      ),
      sameUndo.stderr.join(""),
    ).toBe(0);
    expect(await storeBytes(root, second)).toEqual(before[1]);
    const versionBefore = await storeVersion(root);
    const again = storeCommandIo(root);
    expect(
      await runKnowledgeRules(
        ["restore", second, "--text-from-backup", planId, "--evidence", planDigest],
        again.value,
      ),
    ).toBe(0);
    expect(again.stdout.join("")).toContain("already");
    expect(await storeVersion(root)).toBe(versionBefore);

    const undone = storeCommandIo(root);
    expect(
      await runKnowledgeStoreMigration(["status", "--plan", planId, "--backup"], undone.value),
    ).toBe(0);
    expect(undone.stdout.join("")).toContain("2 of 2 file(s) whole");
    expect(undone.stdout.join("")).toContain("2 of 2 moved owner rule(s) unchanged and active");
    expect(await storeBytes(root, STORE_COMMAND_RULE_ID)).toEqual(before[0]);
    expect(await storeBytes(root, second)).toEqual(before[1]);
    const listing = storeCommandIo(root);
    expect(await runKnowledgeRules([], listing.value)).toBe(0);
    expect(listing.stdout.join("").match(/^ {2}rule_/gmu)).toHaveLength(2);
  });

  it("refuses the text restore from a backup that is not whole, and changes nothing", async () => {
    const { root, planId, planDigest } = await moved();
    const storage = await openKnowledgeStoreStorage(root);
    let version: number;
    try {
      await writeOwnerKnowledgeRule(storage, {
        statementId: "kic_restated",
        ruleId: second,
        text: text(second, "Cite sources").replace("Keep it so.", "Changed."),
        supersedes: [],
      });
      version = readKnowledgeStore(storage).version;
    } finally {
      await storage.close();
    }
    const backup = resolve(
      process.env.LERVO_USER_STATE_DIRECTORY!,
      "knowledge",
      "prj_knowledgecmd01",
      "backups",
      planId,
      "files",
      `docs/instructions/generated/${second}.md`,
    );
    await writeFile(backup, "tampered\n");
    const refused = storeCommandIo(root);
    expect(
      await runKnowledgeRules(
        ["restore", second, "--text-from-backup", planId, "--evidence", planDigest],
        refused.value,
      ),
    ).not.toBe(0);
    expect(refused.stderr.join("")).toContain("is not whole");
    const after = await openKnowledgeStoreStorage(root);
    try {
      expect(readKnowledgeStore(after).version).toBe(version);
    } finally {
      await after.close();
    }
  });
});
