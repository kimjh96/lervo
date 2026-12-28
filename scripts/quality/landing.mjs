// Lands an approved pull request head together with the others that wait (ADR-1047):
//
//   node scripts/quality/landing.mjs land --pull-request <n> --head <sha> --review <pli_...>
//   node scripts/quality/landing.mjs withdraw --head <sha>
//   node scripts/quality/landing.mjs rejoin --landing <n> --cause <pli_...>
//
// `land` asks for the head, then moves the queue on until that head is on `main`. `rejoin` lets the
// heads of a failed landing stand together again when a record shows that its cause is none of them.
// It acts with the login of `gh`, because GitHub starts no workflow for a merge made with an Actions
// token. Run `land` as a Lervo wait:
// `lervo work wait <item> --run -- node scripts/quality/landing.mjs land ...`.
//
// The commands are those of `main`, whatever checkout this file is in (ADR-1080).
import { constants } from "node:os";
import { resolve } from "node:path";

import { mainLandingCode } from "./lib/landing-code.mjs";
import { driveLanding } from "./lib/landing-loop.mjs";
import { gitPort } from "./lib/main-red-marker.mjs";

const checkout = resolve(import.meta.dirname, "../..");
const log = (line) => process.stdout.write(`${new Date().toISOString()} ${line}\n`);

const code = mainLandingCode({ git: gitPort(checkout), log });
process.once("exit", () => code.remove());
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
  process.once(signal, () => process.exit(128 + constants.signals[signal]));

let made;
/** The driver of `main`'s code as it is now, made once for each version of it. */
async function load() {
  const module = await code.load();
  if (made?.module !== module) made = { module, driver: module.landingDriver({ checkout, log }) };
  return made.driver;
}

const outcome = await driveLanding({
  load,
  args: process.argv.slice(2),
  log,
});
log(`${outcome.code}: ${outcome.text}`);
process.exitCode = outcome.exitCode;
