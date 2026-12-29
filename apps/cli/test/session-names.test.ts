// ADR-1095: the names of a session that Lervo keeps for its compactions, read from its transcript.
import { appendFile, mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  namesIn,
  namesLine,
  readSessionNames,
  type SessionNames,
  SESSION_NAMES_KEPT,
  withNamesUsed,
  writeSessionNames,
} from "../src/session-names.js";
import { keepSessionNames, NAMES_READ_BYTES } from "../src/session-names-capture.js";
import { runTerminalCheckpointCommand } from "../src/terminal-checkpoint-command.js";
import { checkpointCompletionArguments } from "../src/terminal-checkpoint-hook.js";

let root = "";
let path = "";
let directory = "";
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lervo-names-"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(root, "claude"));
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", join(root, "state"));
  await mkdir(join(root, "claude", "projects", "repo"), { recursive: true });
  path = join(root, "claude", "projects", "repo", "session.jsonl");
  directory = join(root, "names");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

const line = (type: string, content: unknown, over: object = {}) =>
  `${JSON.stringify({ type, message: { content }, ...over })}\n`;
const said = (text: string, over?: object) => line("assistant", [{ type: "text", text }], over);
const reading = () => readSessionNames("s-1", directory);
const names = async () => {
  const found = await reading();
  return found.status === "read" ? found.kept.names : found.status;
};
const kept = (over: Partial<SessionNames> = {}): SessionNames => ({
  schemaVersion: 1,
  at: new Date().toISOString(),
  offset: 0,
  names: [],
  ...over,
});
const keep = () => keepSessionNames({ sessionId: "s-1", transcriptPath: path, directory });

it("takes records, commits, pull requests, and files, and no other word", () => {
  expect(
    namesIn(
      "pli_0123456789abcdef01234567 at 1c993d8366aa, #2876: `packages/core/src/a.ts`. deadbeef " +
        "12345678 #7 1,284 and/or https://example.com/a.html ~/.lervo/x/RESULT.md --names",
    ),
  ).toEqual([
    "pli_01234567",
    "1c993d83",
    "#2876",
    "packages/core/src/a.ts",
    "~/.lervo/x/RESULT.md",
  ]);
});

it.each([
  ["a token", "git push https://user:ghp_0123456789abcdef@example.com/org/repo.git docs/a.md"],
  ["a token alone", "https://ghp_0123456789abcdef@example.com/org/repo.git, docs/a.md"],
  ["a password", "postgres://admin:S3cret/Pass@db.example.com/app.sql docs/a.md"],
  ["a signature", "https://example.com/a/b.png?sig=0123456789abcdef0123 docs/a.md"],
])("takes nothing from an address that holds %s", (_what, text) => {
  expect(namesIn(text)).toEqual(["docs/a.md"]);
});

it("takes a file's name in any script, without the letters of the sentence after it", () => {
  expect(
    namesIn(
      "docs/한글.md를 packages/세나/문서.md, docs/設計.md docs/a.md와 #2903을 커밋1c993d8366aa이",
    ),
  ).toEqual([
    "docs/한글.md",
    "packages/세나/문서.md",
    "docs/設計.md",
    "docs/a.md",
    "#2903",
    "1c993d83",
  ]);
  // macOS gives a file's name with its letters taken apart.
  expect(namesIn("docs/한글.md".normalize("NFD"))).toEqual(["docs/한글.md".normalize("NFD")]);
});

it("takes a path out of text written without spaces", () => {
  expect(namesIn("これはdocs/a.mdです 파일은docs/b.md와docs/c.md를 見る./d/e.ts")).toEqual([
    "docs/a.md",
    "docs/b.md",
    "docs/c.md",
    "./d/e.ts",
  ]);
  // What the sentence names before the path counts too.
  expect(namesIn("#2907과docs/a.md 커밋10faa94c와docs/b.md pli_0123456789ab의docs/c.md")).toEqual([
    "#2907",
    "docs/a.md",
    "10faa94c",
    "docs/b.md",
    "pli_01234567",
    "docs/c.md",
  ]);
  expect(namesIn("naïve/a.ts café/b.md docs/naïve.md")).toEqual([
    "naïve/a.ts",
    "café/b.md",
    "docs/naïve.md",
  ]);
});

it.each([
  ["hexadecimal digits", "a1"],
  ["letters", "Ab9"],
  ["another script", "가"],
  ["folders", "a/"],
  ["extensions", "b."],
  ["extensions in another script", "가.b"],
  ["dashes", "-"],
])("reads a word of 400,000 characters of %s in time by its length", (_what, unit) => {
  const word = `x${unit.repeat(400_000 / unit.length)}x`;
  const start = performance.now();
  expect(namesIn(`${word} docs/a.md`)).toContain("docs/a.md");
  // Time by the square of the length takes minutes here.
  expect(performance.now() - start).toBeLessThan(5_000);
});

it("puts the latest use first and lets the longest unused go", () => {
  expect(withNamesUsed(["a", "b", "c"], ["d", "b", "d"])).toEqual(["d", "b", "a", "c"]);
  const many = Array.from({ length: SESSION_NAMES_KEPT }, (_, at) => `n${at}`);
  expect(withNamesUsed(many, ["new"])).toEqual(["new", ...many.slice(0, -1)]);
});

it("gives as many whole names as there is room for", () => {
  expect(namesLine(["ab", "cd", "ef"], 6)).toBe("ab, cd");
  expect(namesLine(["ab"], 1)).toBe("");
});

it("keeps what the agent said and passed to its tools, not what it was given", async () => {
  await writeFile(
    path,
    line("user", "see docs/given.md") +
      said("docs/said.md") +
      line("assistant", [
        { type: "tool_use", id: "t", name: "Edit", input: { deep: [{ file: "docs/edited.md" }] } },
      ]) +
      line("user", [{ type: "tool_result", tool_use_id: "t", content: "docs/result.md" }]) +
      said("docs/subagent.md", { isSidechain: true }),
  );
  await keep();
  expect(await names()).toEqual(["docs/edited.md", "docs/said.md"]);
});

it("reads only what came since, and a line that was not whole once it is", async () => {
  const cut = said("docs/later.md");
  await writeFile(path, said("docs/first.md") + cut.slice(0, 40));
  await keep();
  expect(await names()).toEqual(["docs/first.md"]);
  await appendFile(path, cut.slice(40));
  await keep();
  expect(await names()).toEqual(["docs/later.md", "docs/first.md"]);
  await keep();
  expect(await names()).toEqual(["docs/later.md", "docs/first.md"]);
});

it("reads a transcript that became shorter from its start, and keeps the names it had", async () => {
  await writeFile(path, said("docs/a-long-first-name.md"));
  await keep();
  await writeFile(path, said("docs/b.md"));
  await keep();
  expect(await names()).toEqual(["docs/b.md", "docs/a-long-first-name.md"]);
});

it("reads no more than its bound of a long transcript", async () => {
  const padding = `${"x".repeat(1024 * 1024 - 1)}\n`;
  await writeFile(path, said("docs/old.md"));
  for (let at = 0; at < NAMES_READ_BYTES / padding.length; at += 1) await appendFile(path, padding);
  await appendFile(path, said("docs/new.md"));
  await keep();
  expect(await names()).toEqual(["docs/new.md"]);
});

it("tells a damaged file from none, and writes it anew from the start", async () => {
  expect(await reading()).toEqual({ status: "absent" });
  await writeSessionNames("s-1", kept({ offset: 5, names: ["a"] }), directory);
  const [file] = await readdir(directory);
  await writeFile(join(directory, file!), "{ not json");
  expect(await reading()).toEqual({ status: "unreadable" });
  await writeFile(path, said("docs/a.md"));
  await keep();
  expect(await names()).toEqual(["docs/a.md"]);
});

it("removes the names of a session that wrote none for 30 days", async () => {
  await writeSessionNames("gone", kept(), directory);
  const old = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
  await utimes(join(directory, "claude-gone.json"), old, old);
  await writeFile(path, said("docs/a.md"));
  await keep();
  expect(await readdir(directory)).toEqual(["claude-s-1.json"]);
});

it("runs from the detached command only for a compaction, and reports names it could not keep", async () => {
  const errors: string[] = [];
  const io = {
    cwd: root,
    stdout: () => undefined,
    stderr: (text: string) => void errors.push(text),
  };
  const run = (trigger: "stop" | "pre_compact", transcript: string) =>
    runTerminalCheckpointCommand(
      checkpointCompletionArguments("s-1", transcript, trigger).slice(2),
      io,
    );
  await writeFile(path, said("docs/a.md"));
  expect(await run("stop", path)).toBe(0);
  expect(await readSessionNames("s-1")).toEqual({ status: "absent" });
  expect(errors).toEqual([]);
  // A path outside the provider's own transcripts is not read.
  const outside = join(root, "outside.jsonl");
  await writeFile(outside, said("docs/b.md"));
  expect(await run("pre_compact", outside)).toBe(1);
  expect(errors.join("")).not.toBe("");
  expect(await readSessionNames("s-1")).toEqual({ status: "absent" });
  expect(await run("pre_compact", path)).toBe(0);
  expect(await readSessionNames("s-1")).toMatchObject({
    status: "read",
    kept: { names: ["docs/a.md"] },
  });
});
