import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import { readDocumentFreshnessUncheckedChanges } from "../src/document-freshness-unchecked-store.js";
import { DOCUMENT_FRESHNESS_SUSPICION_ROOT } from "../src/document-freshness-suspicion-files.js";
import { readDocumentFreshnessSuspicionSets } from "../src/document-freshness-suspicion-store.js";
import { checkDocumentFreshnessAtTurnEnd } from "../src/document-freshness-turn-end.js";
import {
  documentFreshnessTurnDelta,
  markDocumentUnlinkedTold,
  settleDocumentFreshnessTurnEndUnresolved,
} from "../src/document-freshness-unresolved.js";
import { documentUnlinkedNotice } from "../src/document-freshness-notice.js";
import { recordUnlinkedAtSecondStop } from "../src/document-unlinked-second-stop.js";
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

const ONE_AND_TWO = ["docs/specifications/one.md", "docs/specifications/two.md"];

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
  const asSession = (name: string) => (session.sessionDigest = `sha256:${name}`);
  /** What a `Stop` knows of a turn that wrote `authoredPaths`. */
  const ending = (authoredPaths: string[], checkoutDigest: string) => ({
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
    now: minute(turn),
  });
  /** The first `Stop` of a turn. */
  const stop = async (authoredPaths: string[], checkoutDigest = "sha256:checkout") => {
    turn += 1;
    const input = ending(authoredPaths, checkoutDigest);
    const ended = await checkDocumentFreshnessAtTurnEnd({ ...input, workId: null, record: true });
    if (ended.status !== "checked") throw new Error(ended.notice);
    return ended.blockReason;
  };
  /** The second `Stop`, by which the turn wrote `authoredPaths` in all. */
  const stopAgain = async (
    authoredPaths: string[],
    { checkoutDigest = "sha256:checkout", deadlineAt = Infinity } = {},
  ) => {
    const now = minute(turn + 0.5);
    await recordUnlinkedAtSecondStop({ ...ending(authoredPaths, checkoutDigest), deadlineAt, now });
    await settleDocumentFreshnessTurnEndUnresolved({ ...session, workId: null, now });
  };
  const nextTurn = async (now = minute(turn)) =>
    (await documentFreshnessTurnDelta({ ...session, now })).unlinked;
  return { root, write, commit, stop, stopAgain, nextTurn, asSession };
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
    await repo.stop(ONE_AND_TWO);
    await repo.write(
      "docs/specifications/README.md",
      "# Docs\n\n[Guide](guide.md) [One](one.md)\n",
    );
    await repo.stopAgain([...ONE_AND_TWO, "docs/specifications/README.md"]);
    const told = await repo.nextTurn();
    expect(told?.line).toContain("no other document linked 1 document of your last turn");
    expect(told?.line).toContain("\n  docs/specifications/two.md");
    expect(await repo.nextTurn(minute(24 * 60 + 2))).toBeNull();
  });

  it("says nothing in the next turn when the turn linked what it was told of", async () => {
    const repo = await repository(LINKED);
    await repo.write("docs/specifications/one.md", "# One\n");
    await repo.stop(["docs/specifications/one.md"]);
    await repo.write(
      "docs/specifications/README.md",
      "# Docs\n\n[Guide](guide.md) [One](one.md)\n",
    );
    await repo.stopAgain(["docs/specifications/one.md", "docs/specifications/README.md"]);
    expect(await repo.nextTurn()).toBeNull();
    const sets = await readDocumentFreshnessSuspicionSets(repo.root);
    expect(sets.flatMap((set) => set.unlinkedDocuments ?? [])).toEqual([]);
  });

  it("names a document whose link an earlier turn wrote and nobody committed", async () => {
    const repo = await repository({ ...LINKED, "docs/specifications/alone.md": "# Alone\n" });
    const linking = "# Docs\n\n[Guide](guide.md) [New](new.md) [Alone](alone.md)\n";
    await repo.write("docs/specifications/new.md", "# New\n");
    await repo.write("docs/specifications/README.md", linking);
    expect(
      await repo.stop(["docs/specifications/new.md", "docs/specifications/README.md"]),
    ).toBeNull();
    await repo.write("docs/specifications/README.md", LINKED["docs/specifications/README.md"]);
    expect(await repo.stop(["docs/specifications/README.md"])).toBe(
      documentUnlinkedNotice(["docs/specifications/alone.md", "docs/specifications/new.md"]),
    );
  });

  it("names it too when the web was brought to the edit before the turn's Stop", async () => {
    const repo = await repository({
      "docs/specifications/README.md": "# Docs\n\n[Guide](guide.md) [Part](part.md)\n",
      "docs/specifications/guide.md": "# Guide\n",
      "docs/specifications/part.md": "# Part\n\n[Detail](detail.md)\n",
      "docs/specifications/detail.md": "# Detail\n",
    });
    await repo.write("docs/specifications/README.md", "# Docs\n");
    await unlink(resolve(repo.root, "docs/specifications/part.md"));
    await refreshRelationWeb(repo.root, { commands: [], now: minute(1) });
    expect(
      await repo.stop(["docs/specifications/README.md", "docs/specifications/part.md"]),
    ).toContain(
      documentUnlinkedNotice(["docs/specifications/detail.md", "docs/specifications/guide.md"])!,
    );
  });

  it("asks again of a document that a second Stop saw linked and a later turn unlinked", async () => {
    const repo = await repository(LINKED);
    const readme = "docs/specifications/README.md";
    await repo.write("docs/specifications/new.md", "# New\n");
    await repo.stop(["docs/specifications/new.md"]);
    await repo.stopAgain(["docs/specifications/new.md"]);
    await repo.write("docs/specifications/guide.md", "# Guide\n\nMore.\n");
    expect(await repo.stop(["docs/specifications/guide.md"])).toBeNull();
    await repo.write(readme, "# Docs\n\n[Guide](guide.md) [New](new.md)\n");
    await repo.stopAgain(["docs/specifications/guide.md", readme]);
    await repo.write(readme, LINKED[readme]);
    expect(await repo.stop([readme])).toBe(documentUnlinkedNotice(["docs/specifications/new.md"]));
  });

  it("records a second look whose web cannot be brought to the turn as unchecked", async () => {
    const repo = await repository(LINKED);
    await repo.write("docs/specifications/new.md", "# New\n");
    await repo.stop(["docs/specifications/new.md"]);
    await rm(resolve(repo.root, RELATION_WEB_STATE_PATH));
    await mkdir(resolve(repo.root, RELATION_WEB_STATE_PATH));
    await repo.stopAgain(["docs/specifications/new.md"]);
    expect(await readDocumentFreshnessUncheckedChanges(repo.root)).toMatchObject([
      { reasonCode: "relation_web_stale", failedStep: "relation_web" },
    ]);
    expect((await repo.nextTurn())?.line).toContain("\n  docs/specifications/new.md");
  });

  it("adds what the turn wrote after its first Stop to what that one named", async () => {
    const repo = await repository(LINKED);
    await repo.write("docs/specifications/new.md", "# New\n");
    await repo.write("docs/specifications/kept.md", "# Kept\n");
    const first = ["docs/specifications/new.md", "docs/specifications/kept.md"];
    await repo.stop(first);
    await repo.write("docs/specifications/hub.md", "# Hub\n\n[New](new.md)\n");
    await repo.stopAgain([...first, "docs/specifications/hub.md"]);
    const told = await repo.nextTurn();
    expect(told?.line.split("\n").slice(1)).toEqual([
      "  docs/specifications/hub.md",
      "  docs/specifications/kept.md",
    ]);
    expect(await readDocumentFreshnessSuspicionSets(repo.root)).toHaveLength(1);
    // Told in this checkout, so the next turn that writes it is not held for it again.
    await markDocumentUnlinkedTold(repo.root, told!.listed, minute(2));
    await repo.write("docs/specifications/hub.md", "# Hub\n\n[New](new.md) More.\n");
    expect(await repo.stop(["docs/specifications/hub.md"])).toBeNull();
  });

  describe("of a document only the second Stop found", () => {
    const hub = "docs/specifications/hub.md";
    const asked = documentUnlinkedNotice([hub]);
    async function found(first: string) {
      const repo = await repository(LINKED);
      await repo.write(first, "# First\n\nMore.\n");
      await repo.stop([first]);
      await repo.write(hub, "# Hub\n\n[New](new.md) [Guide](guide.md)\n");
      await repo.stopAgain([first, hub]);
      await repo.stopAgain([first, hub]);
      const edit = () => repo.write(hub, "# Hub\n\n[New](new.md) [Guide](guide.md) More.\n");
      return { ...repo, edit };
    }

    it.each([
      ["the first one asked", "docs/specifications/new.md"],
      ["the first one had nothing to ask", "docs/specifications/guide.md"],
    ])("asks another session that writes it before anyone was told, when %s", async (_, first) => {
      const repo = await found(first);
      repo.commit();
      repo.asSession("other");
      expect(await repo.nextTurn()).toBeNull();
      await repo.edit();
      expect(await repo.stop([hub])).toBe(asked);
      expect(await repo.stop([hub])).toBeNull();
    });

    it("asks the session's next turn when it comes too late to be told", async () => {
      const repo = await found("docs/specifications/new.md");
      expect(await repo.nextTurn(minute(25 * 60))).toBeNull();
      await repo.edit();
      expect(await repo.stop([hub])).toBe(asked);
    });

    it("asks when a newer turn end took the place of the one to tell", async () => {
      const repo = await found("docs/specifications/new.md");
      await repo.write("docs/specifications/guide.md", "# Guide\n\nMore.\n");
      expect(await repo.stop(["docs/specifications/guide.md"])).toBeNull();
      expect(await repo.nextTurn()).toBeNull();
      await repo.edit();
      expect(await repo.stop([hub])).toBe(asked);
    });

    it("tells of it once, and not at all when it was linked meanwhile", async () => {
      const repo = await found("docs/specifications/new.md");
      expect((await repo.nextTurn())?.line.match(/hub\.md/gu)).toHaveLength(1);
      const readme = "docs/specifications/README.md";
      await repo.write(readme, "# Docs\n\n[Guide](guide.md) [Hub](hub.md)\n");
      await repo.stopAgain(["docs/specifications/new.md", hub, readme]);
      expect(await repo.nextTurn()).toBeNull();
    });
  });

  describe("of more documents than a notice lists", () => {
    const readme = "docs/specifications/README.md";
    const pages = Array.from(
      { length: 12 },
      (_, at) => `docs/specifications/page-${String(at + 1).padStart(2, "0")}.md`,
    );
    const linking = (paths: readonly string[]) =>
      `# Docs\n\n[Guide](guide.md)\n${paths.map((path) => `[Page](${path.slice("docs/specifications/".length)})\n`).join("")}`;

    it("asks another session about those the first Stop only counted", async () => {
      const repo = await repository({
        ...LINKED,
        ...Object.fromEntries(pages.map((path) => [path, "# Page\n"])),
        [readme]: linking(pages),
      });
      await repo.write(readme, linking([]));
      expect(await repo.stop([readme])).toBe(documentUnlinkedNotice(pages));
      // Also when the turn ends without a second Stop.
      const listed = (await repo.nextTurn())!.line.split("\n").slice(1, 5);
      expect(listed).toEqual(pages.slice(8).map((path) => `  ${path}`));
      await repo.write(readme, linking(pages.slice(0, 8)));
      await repo.stopAgain([readme]);
      repo.commit();
      repo.asSession("other");
      for (const path of pages.slice(8)) {
        await repo.write(path, "# Page\n\nMore.\n");
        expect(await repo.stop([path])).toBe(documentUnlinkedNotice([path]));
      }
    });

    it("does not count one as told in a checkout whose own the line only counted", async () => {
      const repo = await repository(LINKED);
      const checkoutDigest = "sha256:other";
      for (const path of pages) await repo.write(path, "# Page\n");
      await repo.stop(pages);
      await repo.stopAgain(pages, { checkoutDigest });
      // It lists the last four of the first checkout, then the first four of the other.
      await markDocumentUnlinkedTold(repo.root, (await repo.nextTurn())!.listed, minute(2));
      expect(await repo.stop(pages.slice(3, 9), checkoutDigest)).toBe(
        documentUnlinkedNotice(pages.slice(4, 9)),
      );
    });

    it("lists those nobody heard of first in the next turn, and asks about the rest", async () => {
      const repo = await repository(LINKED);
      const many = [...pages, ...pages.map((path) => path.replace("page", "quiet"))];
      for (const path of many) await repo.write(path, "# Page\n");
      expect(await repo.stop(many)).toBe(documentUnlinkedNotice(many));
      await repo.stopAgain(many);
      const told = (await repo.nextTurn())!;
      const lines = told.line.split("\n").slice(1);
      expect(lines).toEqual([...many.slice(8, 16).map((path) => `  ${path}`), "  and 16 more"]);
      await markDocumentUnlinkedTold(repo.root, told.listed, minute(2));
      expect(await repo.nextTurn()).toBeNull();
      for (const path of [many[0]!, many[15]!, many[16]!])
        await repo.write(path, "# Page\n\nMore.\n");
      expect(await repo.stop([many[0]!, many[15]!, many[16]!])).toBe(
        documentUnlinkedNotice([many[16]!]),
      );
    });
  });

  it("does not tell of one another session linked, and still tells of the others", async () => {
    const repo = await repository(LINKED);
    const [guide, readme] = ["docs/specifications/guide.md", "docs/specifications/README.md"];
    await repo.write(guide, "# Guide\n\nMore.\n");
    await repo.stop([guide]);
    for (const path of ONE_AND_TWO) await repo.write(path, "# New\n");
    await repo.stopAgain([guide, ...ONE_AND_TWO]);
    repo.asSession("other");
    await repo.write(readme, "# Docs\n\n[Guide](guide.md) [One](one.md)\n");
    expect(await repo.stop([readme])).toBeNull();
    repo.asSession("session");
    expect((await repo.nextTurn())?.line.split("\n").slice(1)).toEqual([
      "  docs/specifications/two.md",
    ]);
  });

  it.each(["unlinkedDocuments", "unlinkedUntoldDocuments"])(
    "reads no set whose %s names a path outside the repository",
    async (field) => {
      const repo = await repository(LINKED);
      await repo.write("docs/specifications/new.md", "# New\n");
      await repo.stop(["docs/specifications/new.md"]);
      const path = resolve(repo.root, DOCUMENT_FRESHNESS_SUSPICION_ROOT, "sets.json");
      const stored = JSON.parse(await readFile(path, "utf8")) as { sets: object[] };
      const sets = stored.sets.map((set) => ({ ...set, [field]: ["../outside.md"] }));
      await writeFile(path, JSON.stringify({ ...stored, sets }));
      expect(await readDocumentFreshnessSuspicionSets(repo.root)).toEqual([]);
    },
  );

  it("tells of both checkouts when only the second Stop finds a change in one", async () => {
    const repo = await repository(LINKED);
    await repo.write("docs/specifications/one.md", "# One\n");
    await repo.stop(["docs/specifications/one.md"]);
    await repo.write("docs/specifications/two.md", "# Two\n");
    await repo.stopAgain(["docs/specifications/two.md"], { checkoutDigest: "sha256:other" });
    expect((await repo.nextTurn())?.listed).toHaveLength(2);
    const sets = await readDocumentFreshnessSuspicionSets(repo.root);
    expect(sets.map(({ checkedCommits }) => checkedCommits)).toEqual([[], undefined]);
  });

  it("records a second look past its deadline as unchecked and keeps the names", async () => {
    const repo = await repository(LINKED);
    await repo.write("docs/specifications/new.md", "# New\n");
    await repo.stop(["docs/specifications/new.md"]);
    await repo.stopAgain(["docs/specifications/new.md"], { deadlineAt: performance.now() - 1 });
    expect(await readDocumentFreshnessUncheckedChanges(repo.root)).toMatchObject([
      { enforcementPoint: "turn_end", reasonCode: "deadline_exceeded", failedStep: "before_check" },
    ]);
    expect((await repo.nextTurn())?.line).toContain("\n  docs/specifications/new.md");
  });

  it("tells one turn only, however many turns without a change follow", async () => {
    const repo = await repository(LINKED);
    await repo.write("docs/specifications/new.md", "# New\n");
    await repo.stop(["docs/specifications/new.md"]);
    await repo.stopAgain(["docs/specifications/new.md"]);
    // A prompt whose context never arrived marks nothing, so the next one tells it.
    expect(await repo.nextTurn()).toEqual(await repo.nextTurn());
    const { listed } = (await repo.nextTurn())!;
    await markDocumentUnlinkedTold(repo.root, listed, minute(5));
    expect(await repo.nextTurn(minute(6))).toBeNull();
  });

  it("names the checkout of a document in another one, and drops one that is gone", async () => {
    const repo = await repository(LINKED);
    await repo.write("docs/specifications/new.md", "# New\n");
    await repo.stop(["docs/specifications/new.md"]);
    const from = async (checkout: string | null) =>
      (
        await documentFreshnessTurnDelta({
          stateRoot: repo.root,
          root: "/here",
          checkoutRoot: async () => checkout,
          sessionDigest: "sha256:session",
          now: minute(1),
        })
      ).unlinked;
    expect((await from("/there"))?.line).toContain("\n  docs/specifications/new.md (in /there)");
    expect((await from("/here"))?.line).toMatch(/\n {2}docs\/specifications\/new\.md$/u);
    expect(await from(null)).toBeNull();
  });

  it("fails instead of finding none when the web or Git cannot be read", async () => {
    const repo = await repository(LINKED);
    const change = { changedPaths: ["docs/specifications/guide.md"], deletedPaths: [] };
    const blobs = async () => new Map<string, string | null>();
    const left = (git: { blobs: typeof blobs }) =>
      documentsLeftUnlinked(repo.root, git, "HEAD", change, []);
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
