// Refuses new wording for a person in core and CLI code (ADR-1027): it belongs in the message
// catalog. It compares only the files a change touched, so the wording code already holds needs no
// shared list, and moving it is free. `--count` prints what is left instead.
import { execFile as execFileCallback } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";

import { holdsCoreWording, newWording, readInlineWording } from "./lib/inline-wording.mjs";
import { changedPaths, gitPort } from "./lib/pre-push-git.mjs";

const execFile = promisify(execFileCallback);
const READ_AT_ONCE = 16;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
/** Enough of a refused text to find it by. */
const SHOWN_CHARACTERS = 120;

async function git(root, args) {
  const { stdout } = await execFile("git", args, { cwd: root, maxBuffer: MAX_OUTPUT_BYTES });
  return stdout;
}

/** The wording at `commit` of the paths it holds, or of every core and CLI file without paths. */
async function wordingAt(root, commit, paths = []) {
  const listed = await git(root, [
    ...["ls-tree", "-r", "-z", "--name-only", "--full-tree", commit, "--"],
    ...paths,
  ]);
  const present = listed.split("\0").filter(holdsCoreWording);
  const files = [];
  for (let start = 0; start < present.length; start += READ_AT_ONCE) {
    const reading = present.slice(start, start + READ_AT_ONCE).map(async (path) => {
      const content = await git(root, ["cat-file", "blob", `${commit}:${path}`]);
      return { path, ...readInlineWording(path, content) };
    });
    files.push(...(await Promise.all(reading)));
  }
  return files;
}

const textsOf = (files) =>
  files.flatMap(({ path, texts }) => texts.map((text) => ({ path, ...text })));

/**
 * What `head` adds since it left `base`: new wording, and marks that do not read. A base that moved
 * on is read where the two parted, so wording it dropped since is not taken for new.
 */
export async function inspectNewWording({ root, base: against, head }) {
  const base = (await git(root, ["merge-base", against, head])).trim();
  const paths = (await changedPaths(gitPort(root), base, head)).filter(holdsCoreWording);
  if (paths.length === 0) return { files: 0, wording: [], invalidMarks: [] };
  const [before, after] = await Promise.all([
    wordingAt(root, base, paths),
    wordingAt(root, head, paths),
  ]);
  return {
    files: paths.length,
    wording: newWording(textsOf(before), textsOf(after)),
    invalidMarks: after.flatMap(({ path, invalidMarks }) =>
      invalidMarks.map((line) => ({ path, line })),
    ),
  };
}

/** How many prose texts each app and package holds at `head`, by who reads them. */
export async function countWording({ root, head }) {
  const counts = {};
  for (const { path, reader, thrown } of textsOf(await wordingAt(root, head))) {
    const owner = path.split("/").slice(0, 2).join("/");
    const count = (counts[owner] ??= { person: 0, personThrown: 0, model: 0, program: 0 });
    count[reader === "person" && thrown ? "personThrown" : reader] += 1;
  }
  return counts;
}

async function main() {
  const { values } = parseArgs({
    options: {
      root: { type: "string", default: resolve(dirname(fileURLToPath(import.meta.url)), "../..") },
      base: { type: "string" },
      head: { type: "string", default: "HEAD" },
      count: { type: "boolean", default: false },
    },
  });
  const { root } = values;
  if (values.count) {
    console.table(await countWording({ root, head: values.head }));
    return;
  }
  if (values.base === undefined) throw new Error("check-inline-wording needs --base <commit>.");
  const { files, wording, invalidMarks } = await inspectNewWording({
    root,
    base: values.base,
    head: values.head,
  });
  for (const { path, line, text } of wording)
    console.error(
      `inline_wording ${path}:${line} ${JSON.stringify(text.slice(0, SHOWN_CHARACTERS))}`,
    );
  for (const { path, line } of invalidMarks) console.error(`reader_mark_invalid ${path}:${line}`);
  if (wording.length + invalidMarks.length > 0) {
    console.error(
      "Word it in packages/message-catalog/src/messages.en.json and call messageText (ADR-1027). Text only a model or a program reads is marked on its declaration: @reader model <reason>, or @reader program <reason>.",
    );
    process.exitCode = 1;
    return;
  }
  console.log(`Inline wording: ${files} changed core or CLI files, no new text.`);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main();
