// Document proposals for a Lervo setup nobody committed (ADR-0987): each is judged against the file
// the view read, which only the working tree holds.
import { rm } from "node:fs/promises";
import { join } from "node:path";

import {
  inspectDocumentProposals,
  type InspectedDocumentProposal,
} from "@lervo/repository-knowledge-runtime";
import { lintRepositoryKnowledge } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { harvestKnowledgeStoreView } from "../../../packages/repository-knowledge-runtime/src/knowledge-store-view-harvest.js";
import { runKnowledgeProposal } from "../src/knowledge-proposal-command.js";
import {
  defaultProposalOfferPorts,
  offerDocumentProposals,
} from "../src/knowledge-proposal-offer.js";
import { git, write } from "./knowledge-store-fixture.js";
import {
  bridge,
  isolateUncommittedSetups,
  LAYOUT,
  project,
  sync,
  text,
  viewText,
  withStore,
} from "./knowledge-uncommitted-setup-fixture.js";

isolateUncommittedSetups();

const STORED = new Date("2026-12-26T00:00:00.000Z");
const AGED = new Date("2027-01-10T00:00:00.000Z");

/** Changes `path` in the view as upkeep would, or removes it for null, and stores the proposal. */
async function propose(root: string, path: string, content: string | null): Promise<void> {
  const location = await sync(root);
  if (content === null) await rm(join(location.viewRoot, path));
  else await write(location.viewRoot, path, content);
  const harvested = await withStore(root, (storage) =>
    harvestKnowledgeStoreView({ location, storage, now: () => STORED }),
  );
  expect(harvested.status).toBe("stored");
}

const inspect = async (root: string): Promise<InspectedDocumentProposal[]> =>
  (await withStore(root, (store) => inspectDocumentProposals(store, root))).proposals;
const pending = async (root: string) =>
  (await inspect(root)).filter((proposal) => proposal.pending).map(({ path }) => path);

async function apply(root: string, proposal: InspectedDocumentProposal) {
  const errors: string[] = [];
  const code = await runKnowledgeProposal(["apply", proposal.proposalId], {
    cwd: root,
    stdin: async () => "",
    stdout: () => undefined,
    stderr: (message) => errors.push(message),
  });
  return { code, errors };
}

async function offered(root: string, providerSessionId: string): Promise<string | null> {
  const answer = await offerDocumentProposals({
    evidenceRoot: root,
    executionRoot: root,
    provider: "claude",
    providerSessionId,
    now: AGED,
    ports: {
      ...defaultProposalOfferPorts(),
      sessionAgent: async () =>
        ({
          status: "agent",
          session: { provider: "claude", providerSessionId },
        }) as never,
    },
  });
  expect(answer.status).not.toBe("unchecked");
  return answer.status === "offered" ? answer.text : null;
}

const bridgeIssues = async (root: string) =>
  (await lintRepositoryKnowledge(root)).issues
    .map(({ code }) => code)
    .filter((code) => code.includes("bridge"));

describe("a proposal for a Lervo setup nobody committed", () => {
  it("is offered over the file, applies to it, and is then no longer pending", async () => {
    const root = await project();
    const changed = `${await text(root, LAYOUT)}# Changed by Lervo.\n`;
    await propose(root, LAYOUT, changed);
    expect(await viewText(root, LAYOUT)).toBe(changed);
    expect(await pending(root)).toEqual([LAYOUT]);
    expect(await offered(root, "before")).toContain("applies cleanly over the uncommitted file");
    expect(await apply(root, (await inspect(root))[0]!)).toEqual({ code: 0, errors: [] });
    expect(await text(root, LAYOUT)).toBe(changed);
    expect(await pending(root)).toEqual([]);
    expect(await offered(root, "after")).toBeNull();
    expect(await viewText(root, LAYOUT)).toBe(changed);
  });

  it("offers the removal of a file no branch holds, until it is applied", async () => {
    const root = await project();
    await propose(root, LAYOUT, null);
    expect(await pending(root)).toEqual([LAYOUT]);
    expect(await offered(root, "before")).toContain("applies cleanly over the uncommitted file");
    expect(await apply(root, (await inspect(root))[0]!)).toEqual({ code: 0, errors: [] });
    await expect(text(root, LAYOUT)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await offered(root, "after")).toBeNull();
  });

  it("gives way to an edit the owner makes later, which the view then shows", async () => {
    const root = await project();
    const own = await text(root, LAYOUT);
    await propose(root, LAYOUT, `${own}# Changed by Lervo.\n`);
    const edited = `# The owner's line.\n${own}`;
    await write(root, LAYOUT, edited);
    expect(await viewText(root, LAYOUT)).toBe(edited);
    expect(await pending(root)).toEqual([]);
    expect(await offered(root, "edited")).toBeNull();
  });

  it("is settled once a commit on the base branch holds it", async () => {
    const root = await project();
    await propose(root, LAYOUT, `${await text(root, LAYOUT)}# Changed by Lervo.\n`);
    await apply(root, (await inspect(root))[0]!);
    git(root, "add", ".lervo");
    git(root, "commit", "--quiet", "-m", "chore: set up Lervo");
    expect(await offered(root, "committed")).toBeNull();
    expect(await inspect(root)).toEqual([]);
  });

  it.each([
    ["the entrypoint first", false],
    ["the record first", true],
  ])("applies a bridge record beside its committed entrypoint, %s", async (_order, recordFirst) => {
    const root = await project();
    await write(root, "AGENTS.md", "# Agents\n\nRead the guide.\n");
    const record = await bridge(root);
    git(root, "add", "AGENTS.md", "CLAUDE.md");
    git(root, "commit", "--quiet", "-m", "docs: add the entrypoints");
    await propose(root, "AGENTS.md", "# Agents\n\nRead the new guide.\n");
    const proposals = await inspect(root);
    expect(proposals.map(({ path }) => path).sort()).toEqual([record, "AGENTS.md"].sort());
    const ordered = [...proposals].sort(
      (left, right) =>
        (Number(right.path === record) - Number(left.path === record)) * (recordFirst ? 1 : -1),
    );
    expect(await apply(root, ordered[0]!)).toEqual({ code: 0, errors: [] });
    expect(await bridgeIssues(root)).toEqual(["instruction_bridge_binding_stale"]);
    expect(await apply(root, ordered[1]!)).toEqual({ code: 0, errors: [] });
    expect(await bridgeIssues(root)).toEqual([]);
    git(root, "commit", "--quiet", "-m", "docs: name the new guide", "--", "AGENTS.md");
    expect(await offered(root, "landed")).toBeNull();
    expect(await pending(root)).toEqual([]);
    expect(await viewText(root, record)).toBe(await text(root, record));
  });

  it("still offers the record when only its entrypoint was applied and committed", async () => {
    const root = await project();
    await write(root, "AGENTS.md", "# Agents\n\nRead the guide.\n");
    const record = await bridge(root);
    git(root, "add", "AGENTS.md", "CLAUDE.md");
    git(root, "commit", "--quiet", "-m", "docs: add the entrypoints");
    await propose(root, "AGENTS.md", "# Agents\n\nRead the new guide.\n");
    await apply(
      root,
      (await inspect(root)).find(({ path }) => path === "AGENTS.md")!,
    );
    git(root, "commit", "--quiet", "-m", "docs: name the new guide", "--", "AGENTS.md");
    expect(await pending(root)).toEqual([record]);
    expect(await offered(root, "half")).toContain(record);
  });
});
