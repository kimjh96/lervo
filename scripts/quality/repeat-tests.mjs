// Runs test files of this checkout again and again on CI, and prints what each repetition came to
// (ADR-1142):
//
//   node scripts/quality/repeat-tests.mjs <test file>... --times <n> [--build] [--within <minutes>]
//
// The files go as they are now, changes that are not committed too. The request waits until few checks
// wait for a runner, and says for what it waits. Run it as a Lervo wait:
// `lervo work wait <item> --run -- node scripts/quality/repeat-tests.mjs ...`.
// It ends with 0 when every repetition passed, 1 when one failed, and 2 when some proved nothing or
// no result came.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

import { checkoutGit, withCiLogin } from "./lib/ci-request-login.mjs";
import { packPatch, readChange } from "./lib/repeat-tests-change.mjs";
import { refusalOf } from "./lib/repeat-tests-contract.mjs";
import { askRepetition, orNoResult } from "./lib/repeat-tests-request.mjs";
import { leftOutText, noPushedCommitText, withinNotANumberText } from "./lib/repeat-tests-text.mjs";

/** How long a request waits for its turn unless `--within` says otherwise. */
const DEFAULT_WITHIN_MINUTES = 240;

const root = resolve(import.meta.dirname, "../..");
const log = (line) => process.stdout.write(`${new Date().toISOString()} ${line}\n`);

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      times: { type: "string" },
      build: { type: "boolean", default: false },
      within: { type: "string", default: String(DEFAULT_WITHIN_MINUTES) },
    },
  });
  const files = positionals.map((file) => relative(root, resolve(file)));
  const times = Number(values.times);
  const withinMs = Number(values.within) * 60_000;
  const refusal = Number.isFinite(withinMs)
    ? refusalOf({ files, times, exists: (file) => existsSync(join(root, file)) })
    : withinNotANumberText;
  if (refusal !== null) return { exitCode: 2, text: refusal };
  const change = readChange({ git: checkoutGit(root), files });
  if (change === null) return { exitCode: 2, text: noPushedCommitText };
  if (change.left.length > 0) log(leftOutText(change.left));
  return withCiLogin(root, (login) =>
    askRepetition({
      ...login,
      request: {
        id: randomUUID().slice(0, 8),
        base: change.base,
        patch: packPatch(change.patch),
        files,
        times,
        build: values.build,
      },
      withinMs,
      log,
    }),
  );
}

const { exitCode, text } = await orNoResult(main);
process.stdout.write(`${text}\n`);
process.exitCode = exitCode;
