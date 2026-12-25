import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { readAgentMemory, type StoredAgentMemory } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { NOTHING_SEEN, writeBase } from "../src/agent-memory-seen.js";
import { checkWorkArguments, parseWorkArguments } from "../src/work-command-arguments.js";
import {
  existingLesson,
  keepLearned,
  learnedEntry,
  learnedFillerReason,
  notKeptAfterChangeText,
  prepareLearned,
  refusedFirstText,
} from "../src/work-learned.js";
import { learnedPaths } from "../src/work-learned-paths.js";
import { chooseLearnedSubject } from "../src/work-learned-subject.js";

vi.mock("@lervo/repository-knowledge-runtime", async (actual) => {
  const runtime = await actual<typeof import("@lervo/repository-knowledge-runtime")>();
  return { ...runtime, readAgentMemory: vi.fn(runtime.readAgentMemory) };
});

const record = {
  title: "Bound memory by flow",
  doneWhen: "Merge, supersede, and retire keep it level",
};
const lesson = (subject: string, paths: string[], subjectFrom?: "paths"): StoredAgentMemory =>
  ({
    itemId: `memory_${subject}`,
    contentHash: `sha256:${subject}`,
    version: 1,
    entry: {
      subject,
      kind: "decision",
      text: "x",
      scope: { paths, actions: [] },
      ...(subjectFrom === undefined ? {} : { subjectFrom }),
    },
  }) as unknown as StoredAgentMemory;

/** A checkout with an empty file at each of `files`. */
async function checkoutWith(files: readonly string[]): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "lervo-learned-path-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  for (const file of files) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), "");
  }
  return root;
}

describe("what an agent learned, kept with its work command (ADR-0726 decision 1)", () => {
  it("refuses filler and keeps a lesson that says something", () => {
    expect(learnedFillerReason("Fixed it.", record)).toMatch(/under 40 characters/u);
    expect(
      learnedFillerReason("pli_0123456789abcdef01234567 #1237 e49d470d1 commit:abcdef1234", record),
    ).toMatch(/only names a reference/u);
    expect(
      learnedFillerReason(
        "Bound memory by flow: merge, supersede, and retire keep it level.",
        record,
      ),
    ).toMatch(/restates the work/u);
    expect(
      learnedFillerReason(
        "writePrivateJsonFile indents JSON, so measure the bytes you write, not a compact copy.",
        record,
      ),
    ).toBeNull();
  });

  it("never replaces a lesson by paths alone, and otherwise starts one (pli_c7f6360a)", () => {
    const entries = [
      lesson("apps/cli/src", ["apps/cli/src/work-words-store.ts"], "paths"),
      lesson("release/ci", [".github/workflows/ci.yml"]),
    ];
    const met = chooseLearnedSubject({ paths: ["apps/cli/src/work-words-store.ts"], entries });
    expect(met).toMatchObject({
      refusal: expect.stringContaining(
        'your lesson "apps/cli/src" is on the same files (apps/cli/src/work-words-store.ts)',
      ),
      lesson: entries[0],
    });
    expect(met).toMatchObject({
      refusal: expect.stringContaining("--learned-subject apps/cli/src"),
    });
    expect(met).toMatchObject({ refusal: expect.stringContaining("--learned-new-subject") });
    // Named, the lesson takes the new text.
    expect(
      chooseLearnedSubject({
        paths: ["apps/cli/src/work-words-store.ts"],
        entries,
        subject: "apps/cli/src",
      }),
    ).toEqual({ subject: "apps/cli/src", joins: entries[0] });
    // No overlap, but the paths name the same directory: another topic there, never that lesson.
    expect(chooseLearnedSubject({ paths: ["apps/cli/src/work-room.ts"], entries })).toMatchObject({
      refusal: expect.stringContaining('"apps/cli/src" is on other files'),
    });
    expect(chooseLearnedSubject({ paths: ["packages/schemas/src/a.ts"], entries })).toEqual({
      subject: "packages/schemas/src",
      joins: null,
      fromPaths: true,
    });
    // With no path, an existing subject or a new one is named; a near miss is listed.
    expect(chooseLearnedSubject({ paths: [], entries })).toMatchObject({
      refusal: expect.stringContaining("names no path and no subject"),
    });
    expect(chooseLearnedSubject({ paths: [], entries, subject: "release/cd" })).toMatchObject({
      refusal: expect.stringContaining("near: release/ci"),
    });
    expect(chooseLearnedSubject({ paths: [], entries, newSubject: "host/hooks" })).toEqual({
      subject: "host/hooks",
      joins: null,
    });
  });

  it("never joins a topic the agent named by paths alone, however its globs overlap (pli_16fa3fdf)", () => {
    // 2026-12-07 08:13Z: a lesson on the memory report joined "plan/where-verdicts-live", recorded
    // with globs on both agent-memory packages, and replaced its text whole.
    const topic = lesson("plan/where-verdicts-live", [
      "apps/cli/src/agent-memory*",
      "packages/repository-knowledge/src/agent-memory*",
    ]);
    const paths = [
      "apps/cli/src/agent-memory-report-command.ts",
      "packages/repository-knowledge/src/agent-memory-targets.ts",
    ];
    expect(chooseLearnedSubject({ paths, entries: [topic] })).toEqual({
      subject: "apps/cli/src",
      joins: null,
      fromPaths: true,
    });
    // A lesson Lervo named from paths on those files is shown, never replaced (pli_c7f6360a).
    const directory = lesson(
      "apps/cli/src",
      ["apps/cli/src/agent-memory-report-command.ts"],
      "paths",
    );
    expect(chooseLearnedSubject({ paths, entries: [topic, directory] })).toMatchObject({
      refusal: expect.stringContaining('your lesson "apps/cli/src" is on the same files'),
      lesson: directory,
    });
    // Named, the topic takes it.
    expect(
      chooseLearnedSubject({ paths, entries: [topic], subject: "plan/where-verdicts-live" }),
    ).toMatchObject({ subject: "plan/where-verdicts-live", joins: topic });
  });

  it("reads who named a subject from the entry, never from its shape (Orin, #1381)", () => {
    // Repro 1: a topic the agent named "apps/ade", with globs on its sources, is a directory's name
    // that holds the path, and still never takes a lesson by paths alone.
    const ade = lesson("apps/ade", ["apps/ade/src/**"]);
    expect(chooseLearnedSubject({ paths: ["apps/ade/src/features/a.ts"], entries: [ade] })).toEqual(
      { subject: "apps/ade/src/features", joins: null, fromPaths: true },
    );
    // The same subject, named by Lervo, is met on its files and shown (pli_c7f6360a).
    const adeFromPaths = lesson("apps/ade", ["apps/ade/src/**"], "paths");
    expect(
      chooseLearnedSubject({ paths: ["apps/ade/src/features/a.ts"], entries: [adeFromPaths] }),
    ).toMatchObject({ lesson: adeFromPaths });

    // Repro 2 (memory_edaf123f): a named topic with no paths is the subject the paths would name.
    // It is refused, not joined, and the refusal says how to name either.
    const src = lesson("apps/ade/src", []);
    const refused = chooseLearnedSubject({ paths: ["apps/ade/src/a.ts"], entries: [src] });
    expect(refused).toMatchObject({
      refusal: expect.stringContaining('"apps/ade/src" is a topic you named'),
    });
    expect(refused).toMatchObject({
      refusal: expect.stringContaining("--learned-subject apps/ade/src"),
    });
    expect(refused).toMatchObject({ refusal: expect.stringContaining("--learned-new-subject") });
    // A resting topic of the agent's counts too: the store has one item per subject.
    expect(
      chooseLearnedSubject({ paths: ["apps/ade/src/a.ts"], entries: [], named: [src] }),
    ).toMatchObject({ refusal: expect.stringContaining("is a topic you named") });
    // Named by Lervo, the same subject on its files is refused too, with its text (pli_c7f6360a).
    const srcFromPaths = lesson("apps/ade/src", ["apps/ade/src/"], "paths");
    expect(
      chooseLearnedSubject({ paths: ["apps/ade/src/a.ts"], entries: [srcFromPaths] }),
    ).toMatchObject({
      refusal: expect.stringContaining("is on the same files"),
      lesson: srcFromPaths,
    });
  });

  it("never replaces a lesson on other files of the same directory by paths alone (pli_c82764ba)", () => {
    // 2026-12-07 19:31Z: a lesson on terminal-context-serve.ts replaced "apps/cli/src", Lervo's
    // lesson on work-room*.ts, because both name that directory and the store keeps one per subject.
    const room = lesson("apps/cli/src", ["apps/cli/src/work-room*.ts"], "paths");
    const serve = ["apps/cli/src/terminal-context-serve.ts"];
    const refused = chooseLearnedSubject({ paths: serve, entries: [room] });
    expect(refused).toMatchObject({
      refusal: expect.stringContaining(
        'your lesson "apps/cli/src" is on other files (apps/cli/src/work-room*.ts)',
      ),
    });
    expect(refused).toMatchObject({ refusal: expect.stringContaining("--learned-new-subject") });
    expect(refused).toMatchObject({
      refusal: expect.stringContaining("--learned-subject apps/cli/src"),
    });
    // A resting lesson is the same item, so it is refused too.
    expect(chooseLearnedSubject({ paths: serve, entries: [], named: [room] })).toMatchObject({
      refusal: expect.stringContaining("is on other files"),
    });
    // Two topics in one directory: each named subject takes only its own.
    const topic = { paths: serve, entries: [room], newSubject: "terminal-context/serve" };
    expect(chooseLearnedSubject(topic)).toEqual({ subject: "terminal-context/serve", joins: null });
    // By paths alone, neither is replaced: each refusal shows the lesson on those files.
    const both = [room, lesson("terminal-context/serve", serve, "paths")];
    expect(chooseLearnedSubject({ paths: serve, entries: both })).toMatchObject({
      lesson: both[1],
    });
    expect(
      chooseLearnedSubject({ paths: ["apps/cli/src/work-room.ts"], entries: both }),
    ).toMatchObject({ lesson: room });
    // Naming the directory's lesson writes its text, as asked.
    expect(
      chooseLearnedSubject({ paths: serve, entries: [room], subject: "apps/cli/src" }),
    ).toEqual({ subject: "apps/cli/src", joins: room });
    // A resting lesson on these files is the same item and refused the same way; so is one whose
    // files a directory holds, as a large change names it.
    const resting = lesson("apps/cli/src", serve, "paths");
    expect(chooseLearnedSubject({ paths: serve, entries: [], named: [resting] })).toMatchObject({
      refusal: expect.stringContaining("is on the same files"),
      lesson: resting,
    });
    expect(
      chooseLearnedSubject({ paths: ["apps/cli/src/"], entries: [], named: [room] }),
    ).toMatchObject({ refusal: expect.stringContaining("is on the same files"), lesson: room });
  });

  it("meets a lesson Lervo named only on overlapping paths, by Orin's mutant inputs (#1381)", () => {
    // A subject that is a prefix of a file name is no directory of it.
    const memory = lesson("apps/cli/src/agent-memory", ["apps/cli/src/agent-memory/a.ts"], "paths");
    expect(
      chooseLearnedSubject({
        paths: ["apps/cli/src/agent-memory-report-command.ts"],
        entries: [memory],
      }),
    ).toEqual({ subject: "apps/cli/src", joins: null, fromPaths: true });
    // A path kept without its directory's `/` (before pli_9d9575ab) holds only what is under it.
    const sibling = lesson(
      "packages/repository-knowledge",
      ["packages/repository-knowledge"],
      "paths",
    );
    for (const path of [
      "packages/repository-knowledge-runtime/src/a.ts",
      "packages/repository-knowledge.ts",
    ])
      expect(chooseLearnedSubject({ paths: [path], entries: [sibling] }), path).not.toMatchObject({
        lesson: sibling,
      });
    for (const path of ["packages/repository-knowledge", "packages/repository-knowledge/src/a.ts"])
      expect(chooseLearnedSubject({ paths: [path], entries: [sibling] }), path).toMatchObject({
        lesson: sibling,
      });
    // A directory kept with its `/` is met by the subject it names.
    const kept = lesson("packages/x", ["packages/x/"], "paths");
    expect(chooseLearnedSubject({ paths: ["packages/x/a.ts"], entries: [kept] })).toMatchObject({
      lesson: kept,
    });
    // A glob still matches any text from its first `*`; a lone `*` names no prefix.
    const glob = lesson("apps/cli/src/work-*", ["apps/cli/src/work-*.ts"], "paths");
    expect(
      chooseLearnedSubject({ paths: ["apps/cli/src/work-learned.ts"], entries: [glob] }),
    ).toMatchObject({ lesson: glob });
    const lone = lesson("anything", ["**"], "paths");
    expect(
      chooseLearnedSubject({ paths: ["apps/cli/src/work-learned.ts"], entries: [lone] }),
    ).not.toMatchObject({ lesson: lone });
    // The repository root's lesson is met by a lesson one of whose paths it holds.
    const root = lesson(".", ["README.md"], "paths");
    expect(
      chooseLearnedSubject({ paths: ["apps/x/a.ts", "README.md"], entries: [root] }),
    ).toMatchObject({ lesson: root });
    // One overlapping path of several is enough.
    const work = lesson("apps/cli/src/work", ["apps/cli/src/work/a.ts"], "paths");
    expect(
      chooseLearnedSubject({
        paths: ["packages/x/b.ts", "apps/cli/src/work/a.ts"],
        entries: [work],
      }),
    ).toMatchObject({ lesson: work });
    // A directory, as a large change names it, meets the lesson on that directory.
    const host = lesson("apps/ade/session-host/src", ["apps/ade/session-host/src/"], "paths");
    expect(
      chooseLearnedSubject({ paths: ["apps/ade/session-host/src/"], entries: [host] }),
    ).toMatchObject({ lesson: host });
    expect(
      chooseLearnedSubject({ paths: ["apps/ade/session-host/src/"], entries: [] }),
    ).toMatchObject({ subject: "apps/ade/session-host/src", joins: null });
  });

  it("meets a lesson that kept directories only by its subject, as a large change widens its paths (pli_34cf6939)", () => {
    // 2026-12-19 13:52Z, the third time: Noel's lesson on a whole-hook timer, named from its first
    // path, kept the directories of a 40-file commit, apps/cli/src/ among them. A lesson on
    // checkout-lervo-sync.ts was refused as "on the same files", which it never was.
    const view = lesson(
      "apps/ade/src/features/conversation/view",
      [
        ".changes/",
        "apps/ade/src/features/conversation/view/",
        "apps/cli/src/",
        "apps/cli/test/",
        "scripts/",
      ],
      "paths",
    );
    for (const path of [
      "apps/cli/src/checkout-lervo-sync.ts",
      "apps/cli/test/repository-health-projection.test.ts",
    ])
      expect(chooseLearnedSubject({ paths: [path], entries: [view] }), path).not.toMatchObject({
        lesson: view,
      });
    expect(
      chooseLearnedSubject({ paths: ["apps/cli/src/checkout-lervo-sync.ts"], entries: [view] }),
    ).toEqual({ subject: "apps/cli/src", joins: null, fromPaths: true });
    // Its subject still meets it; so does a file it names anywhere.
    expect(
      chooseLearnedSubject({
        paths: ["apps/ade/src/features/conversation/view/ConversationView.tsx"],
        entries: [view],
      }),
    ).toMatchObject({ lesson: view });
    // A directory inside its subject, the subject's own among them, meets no file under it either:
    // a 40-file change to apps/cli keeps apps/cli/ and apps/cli/src/, and is no lesson on one file.
    const cli = lesson("apps/cli", ["apps/cli/", "apps/cli/src/", "packages/x/"], "paths");
    for (const path of [
      "apps/cli/src/checkout-lervo-sync.ts",
      "apps/cli/src/deep/a.ts",
      "apps/cli/test/b.test.ts",
      "packages/x/c.ts",
    ])
      expect(chooseLearnedSubject({ paths: [path], entries: [cli] }), path).not.toMatchObject({
        lesson: cli,
      });
    expect(
      chooseLearnedSubject({ paths: ["apps/cli/package.json"], entries: [cli] }),
    ).toMatchObject({ lesson: cli });
    const named = lesson("apps/ade/src", ["apps/ade/src/a.ts", "apps/cli/src/b.ts"], "paths");
    expect(chooseLearnedSubject({ paths: ["apps/cli/src/b.ts"], entries: [named] })).toMatchObject({
      refusal: expect.stringContaining("is on the same files (apps/cli/src/b.ts)"),
    });
  });

  it("records that Lervo named the subject only when it named it from paths (#1381)", async () => {
    const request = {
      text: "A subject's shape says nothing of who named it; the entry records it.",
      paths: ["apps/ade/src/a.ts"],
      commit: null,
      record: { itemId: "pli_0123456789abcdef01234567", ...record },
      agent: { agentId: "agt_juno", workspaceId: "wsp_room" },
      sessionDigest: "sha256:s",
      seen: NOTHING_SEEN,
      repositoryRoot: "/repo",
      storage: null as never,
      readPlanLedger: null as never,
      now: new Date(),
    };
    const fromPaths = await learnedEntry(
      request,
      { subject: "apps/ade/src", joins: null, fromPaths: true },
      "decision",
      request.paths,
    );
    expect(fromPaths.subjectFrom).toBe("paths");
    const named = await learnedEntry(
      request,
      { subject: "plan/topic", joins: null },
      "decision",
      request.paths,
    );
    // Said either way, so a later backfill never reads the agent's directory-shaped name as Lervo's.
    expect(named.subjectFrom).toBe("agent");
  });

  it("names a subject a key spells, or refuses up front, for .changes and root files (pli_cb221ec2)", async () => {
    // The agent has no lesson yet; nothing is read but its own entries.
    vi.mocked(readAgentMemory).mockResolvedValue({ entries: [], unreadable: [] });
    const repositoryRoot = await checkoutWith([
      ".changes/relint_c7797300f1ecb1f33969ac66.yaml",
      ".changes/a.yaml",
      "AGENTS.md",
      "README.md",
      "apps/cli/src/work-learned.ts",
      "packages/repository-knowledge/src/agent-memory-subject.ts",
      "packages/repository-knowledge/test/agent-memory-subject.test.ts",
      "pnpm-lock.yaml",
    ]);
    const request = (paths: string[]) => ({
      text: "A release intent beside two packages names the lesson from the packages.",
      paths,
      commit: null,
      record: { itemId: "pli_0123456789abcdef01234567", ...record },
      agent: { agentId: `agt_${"a".repeat(24)}`, workspaceId: `wsp_${"b".repeat(24)}` },
      sessionDigest: `sha256:${"c".repeat(64)}`,
      seen: NOTHING_SEEN,
      repositoryRoot,
      storage: null as never,
      readPlanLedger: null as never,
      now: new Date("2026-12-07T10:00:00.000Z"),
    });
    // Git lists `.changes/` first; before, that named ".changes", which the validator refused.
    const kept = await prepareLearned(
      request([
        ".changes/relint_c7797300f1ecb1f33969ac66.yaml",
        "apps/cli/src/work-learned.ts",
        "packages/repository-knowledge/src/agent-memory-subject.ts",
      ]),
    );
    expect(kept).toMatchObject({
      entry: { subject: "apps/cli/src", subjectFrom: "paths" },
      base: null,
      existing: null,
    });
    const sameTree = await prepareLearned(
      request([
        ".changes/relint_c7797300f1ecb1f33969ac66.yaml",
        "packages/repository-knowledge/src/agent-memory-subject.ts",
        "packages/repository-knowledge/test/agent-memory-subject.test.ts",
      ]),
    );
    expect(sameTree).toMatchObject({ entry: { subject: "packages/repository-knowledge" } });
    // Root files alone name nothing: refused before the work changes, naming the way out.
    for (const paths of [
      ["README.md", "AGENTS.md"],
      ["./"],
      [".changes/a.yaml", "pnpm-lock.yaml"],
    ]) {
      const refused = await prepareLearned(request(paths));
      expect(refused, paths.join(" ")).toMatchObject({
        refusal: expect.stringContaining("its paths name no subject"),
      });
      expect(refused).toMatchObject({ refusal: expect.stringContaining("--learned-new-subject") });
    }
    // Named, a root lesson is kept.
    expect(
      await prepareLearned({ ...request(["README.md"]), newSubject: "repository/readme" }),
    ).toMatchObject({ entry: { subject: "repository/readme" } });
    vi.mocked(readAgentMemory).mockReset();
  });

  it("shows a lesson the paths meet and keeps it until the agent names it (pli_c7f6360a)", async () => {
    // 2026-12-09: a hook had delivered the lesson on the work-records spec, so the seen check passed,
    // and a lesson on the #1501 release order replaced its text by the same files' paths alone.
    const mentions = {
      itemId: "memory_cdd8c61b98d965c7075f9016",
      contentHash: `sha256:${"d".repeat(64)}`,
      version: 3,
      entry: {
        subject: "docs/specifications/knowledge/work-records",
        subjectFrom: "paths",
        kind: "result",
        level: "agent",
        text: "A turn's @mentions name the hand-over; a mention with no record calls nobody.",
        scope: { paths: ["docs/specifications/knowledge/work-records/"], actions: [] },
      },
    } as unknown as StoredAgentMemory;
    vi.mocked(readAgentMemory).mockResolvedValue({ entries: [mentions], unreadable: [] });
    const request = {
      text: "Release the CLI before the ADE, since the ADE pins the CLI version it bundles.",
      paths: ["docs/specifications/knowledge/work-records/release-order.md"],
      commit: null,
      record: { itemId: "pli_0123456789abcdef01234567", ...record },
      agent: { agentId: `agt_${"a".repeat(24)}`, workspaceId: `wsp_${"b".repeat(24)}` },
      sessionDigest: `sha256:${"c".repeat(64)}`,
      seen: { shown: {}, delivered: [{ [mentions.itemId]: mentions.contentHash }] },
      repositoryRoot: await checkoutWith([
        "docs/specifications/knowledge/work-records/release-order.md",
      ]),
      storage: null as never,
      readPlanLedger: null as never,
      now: new Date("2026-12-09T02:00:00.000Z"),
    };
    const refused = await prepareLearned(request);
    expect(refused).toEqual({
      refusal: expect.stringContaining(
        'your lesson "docs/specifications/knowledge/work-records" is on the same files',
      ),
      shown: { itemId: mentions.itemId, contentHash: mentions.contentHash },
      names: true,
    });
    const said = refusedFirstText(refused as Extract<typeof refused, { refusal: string }>);
    expect(said).toContain(`Its text now:\n${mentions.entry.text}`);
    expect(said).toContain("--learned-subject docs/specifications/knowledge/work-records");
    expect(said).toContain("--learned-new-subject <name>");
    // The same command would be refused again, so the reply never asks for it.
    expect(said).not.toContain("Run the same command again");
    // A topic of its own starts beside it; naming the lesson writes its whole new text from the
    // version the session saw.
    expect(await prepareLearned({ ...request, newSubject: "release/order" })).toMatchObject({
      entry: { subject: "release/order", subjectFrom: "agent" },
      base: null,
      existing: null,
    });
    expect(
      await prepareLearned({ ...request, subject: "docs/specifications/knowledge/work-records" }),
    ).toMatchObject({ base: mentions.contentHash, existing: mentions });
    vi.mocked(readAgentMemory).mockReset();
  });

  it("reads a --learned-path the checkout has as a directory as that directory, slash or not (pli_9d9575ab)", async () => {
    const root = await checkoutWith(["apps/cli/src/work-learned.ts"]);
    await mkdir(join(root, "apps/cli/src/work"));
    vi.mocked(readAgentMemory).mockResolvedValue({ entries: [], unreadable: [] });
    onTestFinished(() => {
      vi.mocked(readAgentMemory).mockReset();
    });
    const prepared = (paths: string[]) =>
      prepareLearned({
        text: "A directory given without its slash names that directory, not its parent.",
        paths,
        commit: null,
        record: { itemId: "pli_0123456789abcdef01234567", ...record },
        agent: { agentId: `agt_${"a".repeat(24)}`, workspaceId: `wsp_${"b".repeat(24)}` },
        sessionDigest: `sha256:${"c".repeat(64)}`,
        seen: NOTHING_SEEN,
        repositoryRoot: root,
        storage: null as never,
        readPlanLedger: null as never,
        now: new Date("2026-12-07T11:00:00.000Z"),
      });
    // Before, `apps/cli/src/work` was read as a file and named its parent, `apps/cli/src`.
    for (const given of ["apps/cli/src/work", "apps/cli/src/work/"])
      expect(await prepared([given]), given).toMatchObject({
        entry: { subject: "apps/cli/src/work", scope: { paths: ["apps/cli/src/work/"] } },
      });
    // A file and a glob stay as given.
    for (const [given, subject] of [
      ["apps/cli/src/work-learned.ts", "apps/cli/src"],
      ["apps/cli/src/work/**", "apps/cli/src/work"],
    ] as const)
      expect(await prepared([given]), given).toMatchObject({
        entry: { subject, scope: { paths: [given] } },
      });
  });

  it("refuses a --learned-path that nothing is at, and keeps a glob and a path only the commit has (pli_86f36fb3)", async () => {
    const root = await checkoutWith(["apps/cli/src/work.ts", "apps/cli/src/later/only.ts"]);
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"]
          .concat(["-c", "core.hooksPath=/dev/null"])
          .concat(args),
        { cwd: root, encoding: "utf8" },
      ).trim();
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "one");
    const commit = git("rev-parse", "HEAD");
    await rm(join(root, "apps/cli/src/later"), { recursive: true });
    const given = (paths: string[], named: string | null = null) =>
      learnedPaths({ repositoryRoot: root, paths, commit: named });

    // memory_b3bbce0e kept a path nothing was at, so no read or write ever brought its lesson.
    const missing = {
      code: "work_learned_path_missing",
      refusal: expect.stringContaining("--learned-path apps/cli/src/gone.ts"),
    };
    expect(await given(["apps/cli/src/work.ts", "apps/cli/src/gone.ts"])).toEqual(missing);
    expect(await given(["apps/cli/src/gone.ts"], commit)).toEqual(missing);
    // A path below a file, and a directory written with its slash, are looked up too.
    for (const path of ["apps/cli/src/work.ts/below", "apps/cli/gone/"])
      expect(await given([path]), path).toMatchObject({ code: "work_learned_path_missing" });

    expect(await given(["apps/cli/src/gone*.ts", "apps/gone/**"])).toEqual({
      paths: ["apps/cli/src/gone*.ts", "apps/gone/**"],
    });
    // Work whose commit is not checked out here names what the commit has.
    expect(await given(["apps/cli/src/later", "apps/cli/src/later/only.ts"])).toMatchObject({
      code: "work_learned_path_missing",
    });
    expect(await given(["apps/cli/src/later", "apps/cli/src/later/only.ts"], commit)).toEqual({
      paths: ["apps/cli/src/later/", "apps/cli/src/later/only.ts"],
    });

    // What cannot be looked up is not known to be missing, and is never kept as if it were there.
    expect(await given([`apps/${"n".repeat(300)}`])).toEqual({
      code: "work_learned_path_unreadable",
      refusal: expect.stringContaining("ENAMETOOLONG"),
    });
    expect(await given(["apps/cli/src/gone.ts"], "0".repeat(40))).toEqual({
      code: "work_learned_path_unreadable",
      refusal: expect.stringContaining("git ls-tree"),
    });
  });

  it("keeps nothing for `none`, and says why filler or an unknown kind is not kept", async () => {
    const base = {
      paths: [],
      commit: null,
      record: { itemId: "pli_0123456789abcdef01234567", ...record },
      agent: { agentId: "agt_juno", workspaceId: "wsp_room" },
      sessionDigest: "sha256:s",
      seen: NOTHING_SEEN,
      repositoryRoot: "/repo",
      storage: null as never,
      readPlanLedger: null as never,
      now: new Date(),
    };
    expect((await keepLearned({ ...base, text: "none" })).line).toBe("");
    expect((await keepLearned({ ...base, text: "ok" })).line).toMatch(/not kept: it is under 40/u);
    expect(
      (
        await keepLearned({
          ...base,
          text: "A cap evicts useful entries; bound memory by flow instead of a size.",
          kind: "commitment",
        })
      ).line,
    ).toMatch(/--learned-kind is one of result, decision, feedback/u);
  });

  it("requires a lesson or `none` on a result or a fix with a commit, never on a verdict", () => {
    const check = (args: string[]) => {
      const { values, positionals } = parseWorkArguments(args);
      checkWorkArguments(positionals[0], positionals, values);
    };
    expect(() => check(["done", "--commit", "abc1234"])).toThrow(
      /--learned <text>, or --learned none/u,
    );
    expect(() => check(["return", "pli_0123456789abcdef01234567", "--commit", "abc1234"])).toThrow(
      /--learned/u,
    );
    expect(() => check(["done", "--commit", "abc1234", "--learned", "none"])).not.toThrow();
    expect(() => check(["done", "--commit", "abc1234", "--approve"])).not.toThrow();
    expect(() => check(["done", "pli_0123456789abcdef01234567"])).not.toThrow();
    expect(() => check(["done", "--learned-path", "a.ts"])).toThrow(/goes with --learned/u);
    expect(() =>
      check(["ask", "--learned", "x", "--learned-subject", "a", "--learned-new-subject", "b"]),
    ).toThrow(/one of --learned-subject and --learned-new-subject/u);
  });

  it("takes as a lesson's base only the agent's own item on the subject, never a risen one (Orin, #1240)", () => {
    const at = (level: string, subject: string, dormant: unknown = null) =>
      ({
        itemId: `memory_${level}_${subject}`,
        contentHash: `sha256:${level}`,
        version: 1,
        entry: {
          subject,
          level,
          dormant,
          kind: "decision",
          text: level,
          scope: { paths: [], actions: [] },
        },
      }) as unknown as StoredAgentMemory;
    const risen = at("role", "apps/cli/src");
    const retired = at("agent", "apps/cli/src", { reason: "retired", at: "t" });
    expect(existingLesson([risen], "apps/cli/src")).toBeNull();
    expect(existingLesson([risen, retired], "apps/cli/src")).toBe(retired);
  });

  it("bases a write on the version the session saw, preferring the current one (ADR-0726 decision 5)", () => {
    const seen = {
      shown: { memory_a: "sha256:shown" },
      delivered: [{ memory_a: "sha256:hook" }, { memory_a: "sha256:subagent" }],
    };
    expect(writeBase(seen, "memory_a", "sha256:hook")).toBe("sha256:hook");
    expect(writeBase(seen, "memory_a", "sha256:subagent")).toBe("sha256:subagent");
    expect(writeBase(seen, "memory_a", "sha256:other")).toBe("sha256:shown");
    expect(writeBase(NOTHING_SEEN, "memory_a", "sha256:other")).toBeNull();
  });

  it("asks for the same command again only before the work changed (Bora, #1276)", () => {
    const refusal =
      'your lesson "a" holds text this session had not seen, so it was not replaced. Its text now:\nOld.';
    const shown = { itemId: "memory_a", contentHash: "sha256:a" };
    expect(refusedFirstText({ refusal, shown })).toContain("Run the same command again");
    // A refusal only a subject answers names it instead (pli_c7f6360a).
    expect(refusedFirstText({ refusal, shown, names: true })).not.toContain(
      "Run the same command again",
    );
    const after = notKeptAfterChangeText(refusal, " Gate a new code behind a capability. ");
    expect(after).toMatch(/^The work changed, but what you learned was not kept: your lesson/u);
    expect(after).toContain("Keep it with `lervo agent memory record`: Gate a new code");
    expect(after).not.toContain("Run the same command again");
  });
});
