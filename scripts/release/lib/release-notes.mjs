import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { inOneOrder } from "../../../packages/name-order-contract/src/index.mjs";
import { codeMentions } from "./markdown-mentions.mjs";

export const currentReleaseNotesPath = ".changes/current-release.md";

const releaseMarker =
  /^<!-- lervo-release package="(@lervo\/cli)" version="(\d+\.\d+\.\d+)" schema="1" -->$/u;

export class ReleaseNotesError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ReleaseNotesError";
    this.code = code;
  }
}

/**
 * The sorted change list that every release's notes carry, CLI and ADE alike. A bare `@word` in a
 * summary is put in code, so GitHub mentions no one (see `markdown-mentions.mjs`).
 */
export function renderChangeList(intents) {
  return intents
    .toSorted(
      (left, right) =>
        inOneOrder(left.summary, right.summary) || inOneOrder(left.intentId, right.intentId),
    )
    .map((intent) => `- ${codeMentions(intent.summary)}`);
}

export function renderCurrentReleaseNotes(version, intents) {
  return [
    `<!-- lervo-release package="@lervo/cli" version="${version}" schema="1" -->`,
    "",
    "## What's changed",
    "",
    ...renderChangeList(intents),
    "",
  ].join("\n");
}

export function parseCurrentReleaseNotes(content) {
  const [firstLine] = content.split("\n", 1);
  const marker = releaseMarker.exec(firstLine);
  if (marker === null || !content.endsWith("\n"))
    throw new ReleaseNotesError(
      "release_notes_invalid",
      "Current release notes do not satisfy the versioned release-note contract.",
    );
  if (!content.includes("\n\n## What's changed\n\n- "))
    throw new ReleaseNotesError(
      "release_notes_empty",
      "Current release notes require at least one user-facing change.",
    );
  return { package: marker[1], version: marker[2] };
}

export async function readCurrentReleaseNotes(repositoryRoot) {
  const content = await readFile(resolve(repositoryRoot, currentReleaseNotesPath), "utf8");
  return { content, ...parseCurrentReleaseNotes(content) };
}
