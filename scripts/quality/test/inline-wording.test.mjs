import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, it } from "vitest";

import { inspectNewWording } from "../check-inline-wording.mjs";
import { holdsCoreWording, newWording, readInlineWording } from "../lib/inline-wording.mjs";

const SCRIPT = fileURLToPath(new URL("../check-inline-wording.mjs", import.meta.url));

const read = (content) => readInlineWording("a.ts", content);
const texts = (content) => read(content).texts.map(({ text }) => text);

describe("the prose of one file", () => {
  it("finds a sentence in a string, in a template with its values as {}, and in a throw", () => {
    const { texts: found } = read(
      'const a = "Nothing was written.";\nconst b = `Lervo read ${n} of the files.`;\nthrow new Error("The file is gone.");\n',
    );
    assert.deepEqual(
      found.map(({ text, line, thrown, reader }) => [text, line, thrown, reader]),
      [
        ["Nothing was written.", 1, false, "person"],
        ["Lervo read {} of the files.", 2, false, "person"],
        ["The file is gone.", 3, true, "person"],
      ],
    );
  });

  it("leaves out names, commands, quoted code, SQL, imports, and types", () => {
    assert.deepEqual(
      texts(
        [
          'import x from "one two three";',
          'type T = "one two three";',
          'const a = "work_call_held";',
          'const b = "lervo work done now";',
          'const c = "`one two three four`";',
          'const d = "SELECT id FROM work items";',
          'const e = "two words";',
        ].join("\n"),
      ),
      [],
    );
  });

  it("reads on over a value, a number, and punctuation between the words", () => {
    const found = [
      "Role {} already exists.",
      "Lervo read 3 files.",
      "Failed. Try again.",
      "lervo host upgrade supports macOS and Linux hosts.",
    ];
    const left = [
      "{} of {}",
      "{} bytes, {} files",
      "lervo host upgrade <version> <host>",
      "  lervo work installed --check <check-id> -- <lervo argument>...",
    ];
    assert.deepEqual(
      texts([...found, ...left].map((text) => `f(${JSON.stringify(text)});`).join("\n")),
      found,
    );
  });

  it("takes an option as a word of a sentence, and as an argument of a command", () => {
    const found = [
      "--lead needs --started-by.",
      "Choose either --minimal or --onboard.",
      "\nRe-run with --apply {} --write.",
      "Specify report --since <time>.",
    ];
    const left = [
      "See --help.",
      "git rev-parse --is-inside-work-tree",
      "node {} --provider {} --contract 2",
      "git log --oneline\n--stat --no-color",
    ];
    assert.deepEqual(
      texts([...found, ...left].map((text) => `f(${JSON.stringify(text)});`).join("\n")),
      found,
    );
  });

  it("takes the reader from the nearest marked declaration around a text", () => {
    const { texts: found, invalidMarks } = read(
      [
        "/** @reader model The judge's instruction. */",
        'const prompt = ["Read the rule first.", "Answer with JSON only."];',
        "/** @reader program A schema title. */",
        'const schema = { title: "Lervo work receipt" };',
        'const shown = "Nothing was written.";',
      ].join("\n"),
    );
    assert.deepEqual(
      found.map(({ reader }) => reader),
      ["model", "model", "program", "person"],
    );
    assert.deepEqual(invalidMarks, []);
  });

  it("reports a mark without a reason or with another reader, and does not follow it", () => {
    const { texts: found, invalidMarks } = read(
      '/** @reader model */\nconst a = "Read the rule first.";\n/** @reader owner It is shown. */\nconst b = "Nothing was written.";\n',
    );
    assert.deepEqual(invalidMarks, [1, 3]);
    assert.deepEqual(
      found.map(({ reader }) => reader),
      ["person", "person"],
    );
  });
});

describe("what a change adds", () => {
  const person = (text) => ({ text, reader: "person" });

  it("counts a copy as new and a move as known", () => {
    const base = [person("Nothing was written.")];
    assert.deepEqual(newWording(base, [person("Nothing was written.")]), []);
    assert.equal(newWording(base, [...base, ...base]).length, 1);
  });

  it("holds a text whose mark was removed as new, and never a marked one", () => {
    const marked = { text: "Read the rule first.", reader: "model" };
    assert.equal(newWording([marked], [person(marked.text)]).length, 1);
    assert.deepEqual(newWording([], [marked]), []);
  });
});

describe("the files the catalog's rule covers", () => {
  it("covers CLI and core source, and leaves tests, the ADE, and interface packages out", () => {
    const covered = ["apps/cli/src/a.ts", "packages/core/src/deep/a.mts"];
    const left = [
      "apps/cli/test/a.test.ts",
      "apps/ade/src/a.tsx",
      "packages/ui/src/a.tsx",
      "packages/catalog/src/a.tsx",
      "packages/core/src/a.d.ts",
    ];
    assert.deepEqual([...covered, ...left].filter(holdsCoreWording), covered);
  });
});

describe("a change between two commits", () => {
  let root;
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd: root,
      encoding: "utf8",
    }).trim();
  const commit = (files) => {
    for (const [path, content] of Object.entries(files)) {
      if (content === null) {
        rmSync(join(root, path));
        continue;
      }
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    git("add", "-A");
    git("commit", "-q", "--no-verify", "-m", "x");
    return git("rev-parse", "HEAD");
  };

  it("passes a text that moved to a new file and names the one that was added", async () => {
    root = mkdtempSync(join(tmpdir(), "lervo-inline-wording-"));
    git("init", "-q");
    const base = commit({
      "apps/cli/src/old.ts": 'const a = "Nothing was written.";\n',
      "packages/core/src/same.ts": 'const b = "An untouched file says this.";\n',
    });
    const head = commit({
      "apps/cli/src/old.ts": null,
      "apps/cli/src/new.ts":
        'const a = "Nothing was written.";\nconst c = "Lervo wrote one file.";\n',
      "apps/cli/test/new.test.ts": 'const d = "A test may say this.";\n',
    });
    const { files, wording } = await inspectNewWording({ root, base, head });
    assert.equal(files, 2);
    assert.deepEqual(
      wording.map(({ path, line, text }) => [path, line, text]),
      [["apps/cli/src/new.ts", 2, "Lervo wrote one file."]],
    );
  });

  it("compares with where the change left a base that has since dropped a text", async () => {
    root = mkdtempSync(join(tmpdir(), "lervo-inline-wording-"));
    git("init", "-q");
    const parted = commit({ "apps/cli/src/a.ts": 'const a = "Nothing was written.";\n' });
    const base = commit({ "apps/cli/src/a.ts": "const a = 1;\n" });
    git("checkout", "-q", "--detach", parted);
    const head = commit({
      "apps/cli/src/a.ts": 'const a = "Nothing was written.";\nconst b = 1;\n',
    });
    const { files, wording } = await inspectNewWording({ root, base, head });
    assert.deepEqual([files, wording], [1, []]);
  });

  it("ends with a failure for new wording and for a mark that does not read, and not without", () => {
    root = mkdtempSync(join(tmpdir(), "lervo-inline-wording-"));
    git("init", "-q");
    const base = commit({ "apps/cli/src/a.ts": "const a = 1;\n" });
    const run = (content) => {
      const head = commit({ "apps/cli/src/a.ts": content });
      const args = [SCRIPT, "--root", root, "--base", base, "--head", head];
      const { status, stderr } = spawnSync(process.execPath, args, { encoding: "utf8" });
      return [status, stderr.split("\n")[0]];
    };
    assert.deepEqual(run('const a = "Nothing was written.";\n'), [
      1,
      'inline_wording apps/cli/src/a.ts:1 "Nothing was written."',
    ]);
    assert.deepEqual(run("/** @reader model */\nconst a = 1;\n"), [
      1,
      "reader_mark_invalid apps/cli/src/a.ts:1",
    ]);
    assert.deepEqual(run("const a = 2;\n"), [0, ""]);
  });
});
