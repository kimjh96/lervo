import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import {
  INSTRUCTION_BRIDGE_DIRECTORY,
  rebindInstructionBridgeRecord,
  sha256,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { retireCapacityBlockedRefDrafts } from "../src/canonical-capacity-recovery.js";
import { synchronizeIntegrationTarget } from "../src/integration-target-sync.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const ref = "refs/heads/knowledge-integration";
const RECORD = `${INSTRUCTION_BRIDGE_DIRECTORY}/ab/kbridge_ab.yaml`;
const BASE = { "AGENTS.md": "# Instructions\n", "CLAUDE.md": "@AGENTS.md\n" };
const AGENTS = "# Instructions\n\nIntegrated rule.\n";
const CLAUDE = "@AGENTS.md\n\nIntegrated note.\n";

const git = (root: string, ...args: string[]) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });

/** The bridge record bound to these entrypoint bytes. */
function bridge(agents: string, claude: string): string {
  const unbound = JSON.stringify({
    schemaVersion: 1,
    bridgeId: "kbridge_ab",
    profile: {
      id: "claude_agents_import_v1",
      version: 1,
      provider: "claude",
      discoveryContract: "claude-code-memory-import",
    },
    canonical: { path: "AGENTS.md", contentHash: sha256("unbound") },
    target: {
      path: "CLAUDE.md",
      contentHash: sha256("unbound"),
      blockId: "provider_entry",
      managedContentHash: sha256("block"),
    },
  });
  return rebindInstructionBridgeRecord(new TextEncoder().encode(unbound), (path) =>
    sha256(path === "AGENTS.md" ? agents : claude),
  )!;
}

async function write(root: string, files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  }
}

/**
 * A bridged repository on `main`, whose record is `record`, and an integration ref one commit ahead
 * with `onRef`. Root apply left the same bytes, uncommitted, in the working tree.
 */
async function ahead(
  onRef: Record<string, string>,
  record = bridge(BASE["AGENTS.md"], BASE["CLAUDE.md"]),
) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-integration-bridge-"));
  roots.push(root);
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "Test");
  await write(root, { ...BASE, [RECORD]: record });
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "base");
  git(root, "checkout", "-q", "-b", "knowledge-integration");
  await write(root, onRef);
  git(root, "commit", "-qam", "integration");
  git(root, "checkout", "-q", "main");
  await write(root, onRef);
  return root;
}

/** The ledger's answer: it names entrypoint drafts and never a bridge record. */
const integrated = (path: string, hash: string) =>
  (path === "AGENTS.md" && hash === sha256(AGENTS)) ||
  (path === "CLAUDE.md" && hash === sha256(CLAUDE));

const synchronize = (root: string) =>
  synchronizeIntegrationTarget({ repositoryRoot: root, ref, integrated });

describe("a bridge record on the integration ref (ADR-0912)", () => {
  it("merges with the working branch when the record is only rebound to an integrated draft", async () => {
    const root = await ahead({
      "AGENTS.md": AGENTS,
      [RECORD]: bridge(AGENTS, BASE["CLAUDE.md"]),
    });
    git(root, "commit", "-qam", "root apply");
    expect(await synchronize(root)).toBe("synchronized");
    expect(git(root, "rev-parse", `${ref}^{tree}`)).toBe(git(root, "rev-parse", "HEAD^{tree}"));
  });

  it("does not merge over a record the owner changed in another way", async () => {
    const owned = bridge(AGENTS, BASE["CLAUDE.md"]).replace("kbridge_ab", "kbridge_owned");
    const root = await ahead({ "AGENTS.md": AGENTS, [RECORD]: owned });
    git(root, "checkout", "-q", "--", RECORD);
    git(root, "commit", "-qam", "root apply");
    const before = git(root, "rev-parse", ref);
    expect(await synchronize(root)).toBe("unchanged");
    expect(git(root, "rev-parse", ref)).toBe(before);
  });

  it("does not merge over a stale record the owner bound again while no entrypoint changed", async () => {
    const stale = bridge("# Older instructions\n", BASE["CLAUDE.md"]);
    const root = await ahead({ [RECORD]: bridge(BASE["AGENTS.md"], BASE["CLAUDE.md"]) }, stale);
    git(root, "checkout", "-q", "--", RECORD);
    git(root, "commit", "-q", "--allow-empty", "-m", "later work");
    const before = git(root, "rev-parse", ref);
    expect(await synchronize(root)).toBe("unchanged");
    expect(git(root, "rev-parse", ref)).toBe(before);
  });

  it("returns the record with a discarded entrypoint, though the working tree still holds it", async () => {
    const root = await ahead({
      "AGENTS.md": AGENTS,
      [RECORD]: bridge(AGENTS, BASE["CLAUDE.md"]),
    });
    git(root, "checkout", "-q", "--", "AGENTS.md");
    expect(await synchronize(root)).toBe("restored");
    expect(git(root, "rev-parse", `${ref}^{tree}`)).toBe(git(root, "rev-parse", "HEAD^{tree}"));
  });

  it("binds the record to the draft that stays when only one entrypoint returns", async () => {
    const root = await ahead({
      "AGENTS.md": AGENTS,
      "CLAUDE.md": CLAUDE,
      [RECORD]: bridge(AGENTS, CLAUDE),
    });
    git(root, "checkout", "-q", "--", "AGENTS.md");
    expect(await synchronize(root)).toBe("restored");
    expect(git(root, "show", `${ref}:CLAUDE.md`)).toBe(CLAUDE);
    expect(git(root, "show", `${ref}:${RECORD}`)).toBe(bridge(BASE["AGENTS.md"], CLAUDE));
  });

  it("keeps the record while its draft waits, though the developer edited the other entrypoint", async () => {
    const root = await ahead({
      "AGENTS.md": AGENTS,
      [RECORD]: bridge(AGENTS, BASE["CLAUDE.md"]),
    });
    const edited = "@AGENTS.md\n\nDeveloper note.\n";
    await write(root, { "CLAUDE.md": edited, [RECORD]: bridge(AGENTS, edited) });
    const before = git(root, "rev-parse", ref);
    expect(await synchronize(root)).toBe("unchanged");
    expect(git(root, "rev-parse", ref)).toBe(before);
  });

  it("returns the record when a full layout retires the entrypoint draft", async () => {
    const root = await ahead({
      "AGENTS.md": AGENTS,
      [RECORD]: bridge(AGENTS, BASE["CLAUDE.md"]),
    });
    git(root, "checkout", "-q", "--", ".");
    const effect = await retireCapacityBlockedRefDrafts({
      repositoryRoot: root,
      ref,
      target: git(root, "rev-parse", ref).trim(),
      drafts: [{ path: "AGENTS.md", beforeHash: sha256(BASE["AGENTS.md"]), content: AGENTS }],
      assertCurrent: async () => {},
    });
    expect(effect.paths).toEqual(["AGENTS.md", RECORD]);
    expect(git(root, "show", `${ref}:${RECORD}`)).toBe(
      await readFile(resolve(root, RECORD), "utf8"),
    );
  });
});
