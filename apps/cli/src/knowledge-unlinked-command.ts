// `lervo knowledge unlinked [alone]` (ADR-1108): the documents no other document links, which of them
// a record asks about, and an agent's reason why one stands alone.
import { relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

import { messageText } from "@lervo/message-catalog";
import {
  everyUnlinkedDocument,
  keepDocumentAlone,
  MAXIMUM_ALONE_REASON_LENGTH,
  readUnlinkedBacklog,
  refreshRepositoryLinkWeb,
  unlinkedUnreadCode,
  withoutReason,
  type UnlinkedBacklog,
} from "@lervo/repository-knowledge";

import { CommandFailure, CommandUsageError, writeCommandError } from "./command-error-output.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

const usage = `  lervo knowledge unlinked [--root <path>] [--json]
  lervo knowledge unlinked alone <path> --reason <text> [--root <path>] [--json]`;

/** Brings the stored web of the checkout to its files as they are now. */
async function refreshWeb(root: string, now: Date): Promise<void> {
  const web = await refreshRepositoryLinkWeb(root, now);
  if ("failure" in web)
    throw new CommandFailure(
      "relation_web_stale",
      messageText("unlinked.webUnread", { failure: web.failure }),
    );
}

async function readableBacklog(evidenceRoot: string): Promise<UnlinkedBacklog> {
  const { backlog, unreadable } = await readUnlinkedBacklog(evidenceRoot);
  if (unreadable !== null)
    throw new CommandFailure(unlinkedUnreadCode(unreadable), messageText("unlinked.stateUnread"));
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

const documentLine = (path: string, reason: string | null): string =>
  messageText("unlinked.list.document", {
    path,
    ...(reason === null ? { given: "none" } : { given: "reason", reason }),
  });

function listingText({ itemId, batch, waiting, alone }: Listing): string {
  const open = batch.length + waiting.length;
  const lines = [
    messageText("unlinked.list.total", { total: open + alone.length }),
    ...(itemId === null
      ? []
      : [messageText("unlinked.list.asked", { itemId, open: batch.length })]),
    ...batch.map((path) => documentLine(path, null)),
    messageText("unlinked.list.waiting", { waiting: waiting.length }),
    ...waiting.map((path) => documentLine(path, null)),
    messageText("unlinked.list.alone", { alone: alone.length }),
    ...alone.map(({ path, reason }) => documentLine(path, reason)),
    ...(open === 0 ? [] : [messageText("unlinked.waysOut")]),
  ];
  return `${lines.join("\n")}\n`;
}

function aloneArguments(names: readonly string[], given: string | undefined) {
  const reason = given?.trim().replace(/\s+/gu, " ") ?? "";
  const [name] = names;
  if (name === undefined || names.length !== 1 || reason === "")
    throw new CommandUsageError(messageText("unlinked.alone.usage"));
  if (reason.length > MAXIMUM_ALONE_REASON_LENGTH)
    throw new CommandUsageError(
      messageText("unlinked.alone.reasonTooLong", { limit: MAXIMUM_ALONE_REASON_LENGTH }),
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
      throw new CommandUsageError(messageText("unlinked.action.unknown"));
    const kept = action === "alone" ? aloneArguments(names, values.reason) : null;
    const root = resolve(io.cwd, values.root ?? ".");
    const { evidenceRoot, executionRoot } = await resolveTerminalRoots(root);
    await refreshWeb(executionRoot, now);
    const unlinked = everyUnlinkedDocument(executionRoot);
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
        messageText("unlinked.alone.notUnlinked", { path }),
      );
    // What links it in the main checkout now is what this checkout may have taken.
    if (evidenceRoot !== executionRoot) await refreshWeb(evidenceRoot, now);
    await keepDocumentAlone(evidenceRoot, path, kept.reason, now);
    io.stdout(
      json
        ? `${JSON.stringify({ schemaVersion: 1, path, reason: kept.reason })}\n`
        : `${messageText("unlinked.alone.kept", { path })}\n`,
    );
    return 0;
  } catch (error) {
    writeCommandError(io, error, { json, usage });
    return 1;
  }
}
