// Document proposals for a Lervo setup nobody committed (ADR-0987): each is judged against the file
// the view read, which only the working tree holds.
import { rm } from "node:fs/promises";
import { join } from "node:path";

import {
  inspectDocumentProposals,
  type InspectedDocumentProposal,
} from "@lervo/repository-knowledge-runtime";
import { lintRepositoryKnowledge, sha256 } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { runKnowledgeProposal } from "../src/knowledge-proposal-command.js";
import {
  defaultProposalOfferPorts,
  offerDocumentProposals,
} from "../src/knowledge-proposal-offer.js";
import { git, write } from "./knowledge-store-fixture.js";
import {
  KNOWLEDGE_CYCLE_TEST_TIMEOUT_MS,
  runKnowledgeCycle,
} from "./knowledge-store-view-cycle.js";
import {
  bridge,
  isolateUncommittedSetups,
  LAYOUT,
  project,
  text,
  viewText,
  withStore,
} from "./knowledge-uncommitted-setup-fixture.js";

isolateUncommittedSetups();

/** Long enough after a cycle stored a proposal that its age alone would offer it. */
const AGED = new Date(Date.now() + 10 * 86_400_000);

/** Changes `path` in the view as upkeep would, or removes it for null, and stores the proposal. */
async function propose(root: string, path: string, content: string | null): Promise<void> {
  const viewRoot = await runKnowledgeCycle(root);
  if (content === null) await rm(join(viewRoot, path));
  else await write(viewRoot, path, content);
  await runKnowledgeCycle(root);
  expect(await pending(root)).toContain(path);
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
      // Each session is another agent's, so one agent's rest between batches holds none back.
      sessionAgent: async () => ({
        status: "agent",
        agent: {
          agentId: `agt_${sha256(providerSessionId).slice(7, 31)}`,
          conversationId: null,
        },
      }),
    },
  });
  expect(answer.status).not.toBe("unchecked");
  return answer.status === "offered" ? answer.text : null;
}

const bridgeIssues = async (root: string) =>
  (await lintRepositoryKnowledge(root)).issues
    .map(({ code }) => code)
    .filter((code) => code.includes("bridge"));

describe(
  "a proposal for a Lervo setup nobody committed",
  { timeout: KNOWLEDGE_CYCLE_TEST_TIMEOUT_MS },
  () => {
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
      await write(root, "AGENTS.md", "# Agents\n\nRead the guide.\n");
      const record = await bridge(root);
      git(root, "add", "AGENTS.md", "CLAUDE.md");
      git(root, "commit", "--quiet", "-m", "docs: add the entrypoints");
      await propose(root, record, null);
      expect(await pending(root)).toEqual([record]);
      expect(await offered(root, "before")).toContain("applies cleanly over the uncommitted file");
      expect(await apply(root, (await inspect(root))[0]!)).toEqual({ code: 0, errors: [] });
      await expect(text(root, record)).rejects.toMatchObject({ code: "ENOENT" });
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
    ])(
      "applies a bridge record beside its committed entrypoint, %s",
      async (_order, recordFirst) => {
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
      },
    );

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
  },
);
