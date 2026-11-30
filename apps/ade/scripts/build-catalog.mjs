// Compiles the message catalogs to ICU ASTs, so the interface ships no message parser. A test
// fails when a committed compiled catalog is stale.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
const root = resolve(import.meta.dirname, "..");

/**
 * Messages that only a conversation shows: the sentence for each Lervo command, in its tool
 * lines. They compile to their own file, which loads with the conversation's chunk, so the start
 * screen's bundle carries none of them (ADE performance, bundle budget).
 */
export const CONVERSATION_MESSAGE_PREFIX = "lervo.command.";

/**
 * Compiles `locale`'s catalog into `directory`: `<locale>.json` for the start screen, and
 * `<locale>.conversation.json` for the messages that load with the conversation.
 */
export async function compileCatalog(locale, directory) {
  const scratch = await mkdtemp(join(tmpdir(), "lervo-ade-catalog-compile-"));
  try {
    const compiled = join(scratch, "compiled.json");
    await execute(resolve(root, "node_modules/.bin/formatjs"), [
      "compile",
      resolve(root, `src/i18n/messages.${locale}.json`),
      "--ast",
      "--out-file",
      compiled,
    ]);
    const start = {};
    const conversation = {};
    for (const [id, message] of Object.entries(JSON.parse(await readFile(compiled, "utf8"))))
      (id.startsWith(CONVERSATION_MESSAGE_PREFIX) ? conversation : start)[id] = message;
    await writeFile(join(directory, `${locale}.json`), `${JSON.stringify(start, null, 2)}\n`);
    await writeFile(
      join(directory, `${locale}.conversation.json`),
      `${JSON.stringify(conversation, null, 2)}\n`,
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}`)
  await compileCatalog("en", resolve(root, "src/i18n/generated"));
