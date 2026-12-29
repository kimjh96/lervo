// `lervo knowledge unlinked [alone]` (ADR-1108): the documents no other document links, which of them
// a record asks about, and an agent's reason why one stands alone.
import { relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

import {
  everyUnlinkedDocument,
  keepDocumentAlone,
  MAXIMUM_ALONE_REASON_LENGTH,
  readUnlinkedBacklog,
  refreshRepositoryLinkWeb,
  withoutReason,
  type UnlinkedBacklog,
} from "@lervo/repository-knowledge";

import { CommandFailure, CommandUsageError, writeCommandError } from "./command-error-output.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

const usage = `  lervo knowledge unlinked [--root <path>] [--json]
  lervo knowledge unlinked alone <path> --reason <text> [--root <path>] [--json]`;

/** The unlinked documents of the checkout as its files are now. */
async function unlinkedNow(root: string, now: Date): Promise<string[]> {
  const web = await refreshRepositoryLinkWeb(root, now);
  if ("failure" in web)
    throw new CommandFailure(
      "relation_web_stale",
      `Lervo could not look at this checkout's links (${web.failure}).`,
    );
  return everyUnlinkedDocument(root);
}

async function readableBacklog(evidenceRoot: string): Promise<UnlinkedBacklog> {
  const { backlog, unreadable } = await readUnlinkedBacklog(evidenceRoot);
  if (unreadable !== null)
    throw new CommandFailure(
      "unlinked_backlog_unreadable",
      `Lervo could not read which documents were asked about or stand alone (${unreadable}).`,
    );
  return backlog;
}

interface Listing {
  itemId: string | null;
  /** Those the open record asks about. */
  batch: string[];
  waiting: string[];
  alone: { path: string; reason: string }[];
}

function listing(backlog: UnlinkedBacklog, unlinked: readonly string[]): Listing {
  const asked = new Set(backlog.batch?.paths ?? []);
  const open = withoutReason(backlog, unlinked);
  return {
    itemId: backlog.batch?.itemId ?? null,
    batch: open.filter((path) => asked.has(path)),
    waiting: open.filter((path) => !asked.has(path)),
    alone: unlinked.flatMap((path) =>
      Object.hasOwn(backlog.alone, path) ? [{ path, reason: backlog.alone[path]!.reason }] : [],
    ),
  };
}

function listingText({ itemId, batch, waiting, alone }: Listing): string {
  const lines = [
    `No other document links ${batch.length + waiting.length + alone.length} canonical documents in this checkout.`,
    ...(itemId === null ? [] : [`Asked by ${itemId}: ${batch.length} still open.`]),
    ...batch.map((path) => `  ${path}`),
    `Not in an open record: ${waiting.length}.`,
    ...waiting.map((path) => `  ${path}`),
    `Alone for a stated reason: ${alone.length}.`,
    ...alone.map(({ path, reason }) => `  ${path}: ${reason}`),
    ...(batch.length + waiting.length === 0
      ? []
      : [
          "Link each from the document its reader starts at, retire it, or keep why it stands alone: lervo knowledge unlinked alone <path> --reason <text>",
        ]),
  ];
  return `${lines.join("\n")}\n`;
}

function aloneArguments(names: readonly string[], given: string | undefined) {
  const reason = given?.trim().replace(/\s+/gu, " ") ?? "";
  const [name] = names;
  if (name === undefined || names.length !== 1 || reason === "")
    throw new CommandUsageError("knowledge unlinked alone takes one document and --reason.");
  if (reason.length > MAXIMUM_ALONE_REASON_LENGTH)
    throw new CommandUsageError(
      `--reason takes at most ${MAXIMUM_ALONE_REASON_LENGTH} characters.`,
    );
  return { name, reason };
}

export async function runKnowledgeUnlinked(
  args: string[],
  io: CliIo,
  now: Date = new Date(),
): Promise<number> {
  const json = args.includes("--json");
  try {
    const { values, positionals } = parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      options: {
        root: { type: "string" },
        json: { type: "boolean" },
        reason: { type: "string" },
      },
    });
    const [action, ...names] = positionals;
    if (action === undefined ? values.reason !== undefined : action !== "alone")
      throw new CommandUsageError("knowledge unlinked takes no action, or alone with --reason.");
    const kept = action === "alone" ? aloneArguments(names, values.reason) : null;
    const root = resolve(io.cwd, values.root ?? ".");
    const { evidenceRoot, executionRoot } = await resolveTerminalRoots(root);
    const unlinked = await unlinkedNow(executionRoot, now);
    if (kept === null) {
      const listed = listing(await readableBacklog(evidenceRoot), unlinked);
      io.stdout(
        json
          ? `${JSON.stringify({ schemaVersion: 1, ...listed }, null, 2)}\n`
          : listingText(listed),
      );
      return 0;
    }
    const path = relative(executionRoot, resolve(root, kept.name)).split(sep).join("/");
    if (!unlinked.includes(path))
      throw new CommandFailure(
        "document_not_unlinked",
        `${path} is no canonical document of this checkout that no other document links; nothing was kept.`,
      );
    await keepDocumentAlone(evidenceRoot, path, kept.reason, now);
    io.stdout(
      json
        ? `${JSON.stringify({ schemaVersion: 1, path, reason: kept.reason })}\n`
        : `Kept why ${path} stands alone; Lervo does not ask about it again until a document links it.\n`,
    );
    return 0;
  } catch (error) {
    writeCommandError(io, error, { json, usage });
    return 1;
  }
}
