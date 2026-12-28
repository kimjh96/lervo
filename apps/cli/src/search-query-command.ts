import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { loadProjectManifest } from "@lervo/project";
import { createSearchAttempt, SEARCH_MAX_RESULTS } from "@lervo/search";
import { LocalSearchObservationStore, runLocalOperationalSearch } from "@lervo/search-local";

import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import { searchCandidateRegistry } from "./search-candidate-registry.js";
import { SEARCH_FAILED, searchUsage } from "./search-command-common.js";
import { formatSearchResponse } from "./search-format.js";
import { productDefaultSearchEngine } from "./product-default-search.js";
import type { CliIo } from "./types.js";

const DEFAULT_RESULTS = 10;

/** The number `--limit` names, or null when it is none a search takes. */
function limitOf(value: string | undefined): number | null {
  if (value === undefined) return DEFAULT_RESULTS;
  const limit = Number(value);
  return Number.isSafeInteger(limit) && limit >= 1 && limit <= SEARCH_MAX_RESULTS ? limit : null;
}

export async function runSearchQueryCommand(args: string[], io: CliIo): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      options: {
        root: { type: "string" },
        limit: { type: "string" },
        json: { type: "boolean" },
      },
    });
  } catch (error) {
    writeCommandError(io, error, { usage: searchUsage });
    return 1;
  }
  if (parsed.positionals.length !== 1) {
    writeCommandError(io, new CommandUsageError("Specify exactly one search sentence."), {
      usage: searchUsage,
    });
    return 1;
  }
  const limit = limitOf(parsed.values.limit);
  if (limit === null) {
    writeCommandError(
      io,
      new CommandUsageError(`--limit is a whole number from 1 to ${SEARCH_MAX_RESULTS}.`),
      { usage: searchUsage },
    );
    return 1;
  }
  const root = resolve(io.cwd, parsed.values.root ?? ".");
  try {
    const manifest = await loadProjectManifest(root);
    const operational = await runLocalOperationalSearch({
      repositoryRoot: root,
      projectId: manifest.projectId,
      registry: searchCandidateRegistry,
      productDefault: productDefaultSearchEngine,
      query: parsed.positionals[0]!,
      limit,
    });
    const response = operational.response;
    const attempt = createSearchAttempt({
      projectId: manifest.projectId,
      observedAt: new Date(),
      nonce: randomBytes(16).toString("hex"),
      response,
      selectionTransitionId: operational.selectionTransitionId,
      productQualificationId: operational.productQualificationId,
    });
    const store = await LocalSearchObservationStore.open(root);
    await store.recordAttempt(attempt);
    io.stdout(
      parsed.values.json
        ? `${JSON.stringify(
            {
              ...response,
              selectionTransitionId: operational.selectionTransitionId,
              productQualificationId: operational.productQualificationId,
              attemptId: attempt.attemptId,
            },
            null,
            2,
          )}\n`
        : formatSearchResponse(response, attempt.attemptId),
    );
    return 0;
  } catch (error) {
    writeCommandError(io, error, {
      prefix: "Could not complete the search. ",
      fallbackCode: SEARCH_FAILED,
    });
    return 1;
  }
}
