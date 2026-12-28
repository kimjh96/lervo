import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import { readDocumentFreshnessSuspicionSets } from "../src/document-freshness-suspicion-store.js";
import { checkDocumentFreshnessAtTurnEnd } from "../src/document-freshness-turn-end.js";
import {
  documentFreshnessTurnDelta,
  settleDocumentFreshnessTurnEndUnresolved,
} from "../src/document-freshness-unresolved.js";
import { documentUnlinkedNotice } from "../src/document-freshness-notice.js";
import { documentsLeftUnlinked } from "../src/document-unlinked-turn-end.js";
import { refreshRelationWeb } from "../src/relation-web-refresh.js";
import { RELATION_WEB_STATE_PATH } from "../src/relation-web-store.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const minute = (count: number) => new Date(Date.parse("2026-12-29T10:00:00.000Z") + count * 60_000);
const LINKED = {
  "docs/specifications/README.md": "# Docs\n\n[Guide](guide.md)\n",
  "docs/specifications/guide.md": "# Guide\n",
};

/** A checkout whose turns start at the last commit, each one minute after the one before. */
async function repository(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "lervo-unlinked-"));
  roots.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_unlinkedcheck" }));
  const write = async (path: string, content: string) => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  };
  for (const [path, content] of Object.entries(files)) await write(path, content);
  const commit = () => {
    git("add", "-A");
    git("commit", "-q", "-m", "change");
  };
  commit();
  let turn = 0;
  await refreshRelationWeb(root, { commands: [], now: minute(turn) });
  const session = { stateRoot: root, root, sessionDigest: "sha256:session" };
  /** The first `Stop` of a turn that wrote `authoredPaths`. */
  const stop = async (authoredPaths: string[], checkoutDigest = "sha256:checkout") => {
    turn += 1;
    const ended = await checkDocumentFreshnessAtTurnEnd({
      ...session,
      change: {
        baseRevision: git("rev-parse", "HEAD"),
        headRevision: git("rev-parse", "HEAD"),
        authoredPaths,
        createdCommits: [],
        commitStarts: [],
      },
      turnStartedAt: minute(turn - 1),
      checkoutDigest,
      workId: null,
      now: minute(turn),
      record: true,
    });
    if (ended.status !== "checked") throw new Error(ended.notice);
    return ended.blockReason;
  };
  const stopAgain = () =>
    settleDocumentFreshnessTurnEndUnresolved({ ...session, workId: null, now: minute(turn) });
  const nextTurn = (now = minute(turn)) => documentFreshnessTurnDelta({ ...session, now });
  return { root, write, commit, stop, stopAgain, nextTurn };
}

describe("ADR-1088 unlinked documents at the turn end", () => {
  it("names a document the turn wrote that nothing links, and no linked one", async () => {
    const repo = await repository(LINKED);
    await repo.write("docs/specifications/new.md", "# New\n");
    await repo.write("docs/specifications/linked.md", "# Linked\n");
    await repo.write(
      "docs/specifications/README.md",
      "# Docs\n\n[Guide](guide.md) [Linked](linked.md)\n",
    );
    expect(
      await repo.stop([
        "docs/specifications/new.md",
        "docs/specifications/linked.md",
        "docs/specifications/README.md",
      ]),
    ).toBe(documentUnlinkedNotice(["docs/specifications/new.md"]));
  });

  it("names a document whose last link an edit, a deletion, or a superseded status took", async () => {
    const link = (name: string) => `# ${name}\n\n[Target](${name}-target.md)\n`;
    const repo = await repository({
      "docs/specifications/README.md":
        "# Docs\n\n[E](edited.md) [D](deleted.md) [S](superseded.md)\n",
      ...Object.fromEntries(
        ["edited", "deleted", "superseded"].flatMap((name) => [
          [`docs/specifications/${name}.md`, link(name)],
          [`docs/specifications/${name}-target.md`, "# Target\n"],
        ]),
      ),
    });
    await repo.write("docs/specifications/edited.md", "# edited\n");
    await unlink(resolve(repo.root, "docs/specifications/deleted.md"));
    await repo.write("docs/specifications/README.md", "# Docs\n\n[E](edited.md)\n");
    await repo.write(
      "docs/specifications/superseded.md",
      link("superseded").replace("\n\n", "\n\nStatus: `superseded`\n\n"),
    );
    expect(
      await repo.stop([
        "docs/specifications/edited.md",
        "docs/specifications/deleted.md",
        "docs/specifications/superseded.md",
        "docs/specifications/README.md",
      ]),
    ).toBe(
      documentUnlinkedNotice([
        "docs/specifications/deleted-target.md",
        "docs/specifications/edited-target.md",
        "docs/specifications/superseded-target.md",
      ]),
    );
  });

  it("does not blame a turn for the links of a document that was historical before it", async () => {
    const old = "# Old\n\nStatus: `superseded`\n\n[Alone](alone.md)\n";
    const repo = await repository({
      ...LINKED,
      "docs/specifications/old.md": old,
      "docs/specifications/alone.md": "# Alone\n",
    });
    await repo.write("docs/specifications/old.md", `${old}\nMore.\n`);
    expect(await repo.stop(["docs/specifications/old.md"])).toBeNull();
  });

  it("leaves a document nobody linked to the turn that writes it next", async () => {
    const repo = await repository({ ...LINKED, "docs/specifications/alone.md": "# Alone\n" });
    await repo.write("docs/specifications/guide.md", "# Guide\n\nMore.\n");
    expect(await repo.stop(["docs/specifications/guide.md"])).toBeNull();
    await repo.write("docs/specifications/alone.md", "# Alone\n\nMore.\n");
    expect(await repo.stop(["docs/specifications/alone.md"])).toBe(
      documentUnlinkedNotice(["docs/specifications/alone.md"]),
    );
  });

  it("names a document once in a checkout, and again when it lost a link it got", async () => {
    const repo = await repository(LINKED);
    await repo.write("docs/specifications/new.md", "# New\n");
    expect(await repo.stop(["docs/specifications/new.md"])).toContain("docs/specifications/new.md");
    await repo.write("docs/specifications/new.md", "# New\n\nMore.\n");
    expect(await repo.stop(["docs/specifications/new.md"])).toBeNull();
    expect(await repo.stop(["docs/specifications/new.md"], "sha256:other")).toContain(
      "docs/specifications/new.md",
    );
    await repo.write(
      "docs/specifications/README.md",
      "# Docs\n\n[Guide](guide.md) [New](new.md)\n",
    );
    expect(await repo.stop(["docs/specifications/README.md"])).toBeNull();
    repo.commit();
    await repo.write("docs/specifications/README.md", LINKED["docs/specifications/README.md"]);
    expect(await repo.stop(["docs/specifications/README.md"])).toBe(
      documentUnlinkedNotice(["docs/specifications/new.md"]),
    );
  });

  it("tells the session's next turn what is still unlinked, for a day", async () => {
    const repo = await repository(LINKED);
    await repo.write("docs/specifications/one.md", "# One\n");
    await repo.write("docs/specifications/two.md", "# Two\n");
    await repo.stop(["docs/specifications/one.md", "docs/specifications/two.md"]);
    await repo.write(
      "docs/specifications/README.md",
      "# Docs\n\n[Guide](guide.md) [One](one.md)\n",
    );
    await repo.stopAgain();
    const [line, ...rest] = await repo.nextTurn();
    expect(rest).toEqual([]);
    expect(line).toContain("no other document linked 1 document of your last turn");
    expect(line).toContain("\n  docs/specifications/two.md");
    expect(await repo.nextTurn(minute(24 * 60 + 2))).toEqual([]);
  });

  it("says nothing in the next turn when the turn linked what it was told of", async () => {
    const repo = await repository(LINKED);
    await repo.write("docs/specifications/one.md", "# One\n");
    await repo.stop(["docs/specifications/one.md"]);
    await repo.write(
      "docs/specifications/README.md",
      "# Docs\n\n[Guide](guide.md) [One](one.md)\n",
    );
    await repo.stopAgain();
    expect(await repo.nextTurn()).toEqual([]);
    const sets = await readDocumentFreshnessSuspicionSets(repo.root);
    expect(sets.flatMap((set) => set.unlinkedDocuments ?? [])).toEqual([]);
  });

  it("fails instead of finding none when the web or Git cannot be read", async () => {
    const repo = await repository(LINKED);
    const change = { changedPaths: ["docs/specifications/guide.md"], deletedPaths: [] };
    const blobs = async () => new Map<string, string | null>();
    const left = (git: { blobs: typeof blobs }) =>
      documentsLeftUnlinked(repo.root, git, "HEAD", change);
    expect(await left({ blobs })).toEqual([]);
    await expect(left({ blobs: () => Promise.reject(new Error("no Git")) })).rejects.toThrow();
    await rm(resolve(repo.root, RELATION_WEB_STATE_PATH));
    await expect(left({ blobs })).rejects.toThrow("could not be read");
  });

  it("lists eight documents and counts the rest", () => {
    const notice = documentUnlinkedNotice(
      Array.from({ length: 10 }, (_, at) => `docs/specifications/${at}.md`),
    )!;
    expect(notice.split("\n")).toHaveLength(10);
    expect(notice).toContain("  and 2 more");
    expect(documentUnlinkedNotice([])).toBeNull();
  });
});
