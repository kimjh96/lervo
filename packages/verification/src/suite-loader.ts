import type { Stats } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { resolve } from "node:path";

import type { VerificationSuite } from "@lervo/schemas";
import { parse } from "yaml";

import { VerificationError } from "./types.js";
import { readVerificationSuiteFile } from "./suite-file-reader.js";
import { validateVerificationSuite } from "./validation.js";

const MAXIMUM_SUITE_BYTES = 64 * 1024;
const SUITE_ID = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;

function unsafeSuiteDirectory(cause: unknown): VerificationError {
  return new VerificationError(
    "verification_layout_invalid",
    "The verification suite directory is not a safe real directory.",
    { cause },
  );
}

export async function loadVerificationSuite(
  repositoryRoot: string,
  suiteId: string,
): Promise<VerificationSuite> {
  if (!SUITE_ID.test(suiteId) || suiteId.length > 150) {
    throw new VerificationError(
      "invalid_verification_suite",
      "The verification suite ID is invalid.",
    );
  }
  const root = resolve(repositoryRoot);
  const directory = resolve(root, ".lervo/verifications");
  let stats: Stats;
  try {
    stats = await lstat(directory);
  } catch (error) {
    // No suite directory holds no suite of this ID, as after a commit deleted the last one; only a
    // directory that exists can be unsafe.
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new VerificationError(
        "verification_suite_not_found",
        `Verification suite ${suiteId} was not found.`,
        { cause: error },
      );
    throw unsafeSuiteDirectory(error);
  }
  try {
    const expectedDirectory = resolve(await realpath(root), ".lervo/verifications");
    if (
      !stats.isDirectory() ||
      stats.isSymbolicLink() ||
      (await realpath(directory)) !== expectedDirectory
    ) {
      throw new Error("unsafe directory");
    }
  } catch (error) {
    throw unsafeSuiteDirectory(error);
  }
  const path = resolve(directory, `${suiteId}.yaml`);
  try {
    const bytes = await readVerificationSuiteFile(path, MAXIMUM_SUITE_BYTES);
    let value: unknown;
    try {
      value = parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch (error) {
      throw new VerificationError(
        "invalid_verification_suite",
        "The verification suite YAML could not be read.",
        { cause: error },
      );
    }
    const suite = value as VerificationSuite;
    validateVerificationSuite(suite);
    if (suite.suiteId !== suiteId) {
      throw new VerificationError(
        "invalid_verification_suite",
        "The verification suite filename and suite ID differ.",
      );
    }
    return structuredClone(suite);
  } catch (error) {
    if (error instanceof VerificationError) throw error;
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new VerificationError(
        "verification_suite_not_found",
        `Verification suite ${suiteId} was not found.`,
        { cause: error },
      );
    }
    throw new VerificationError(
      "verification_layout_invalid",
      "The verification suite file could not be read safely.",
      { cause: error },
    );
  }
}

/**
 * The suite as `loadVerificationSuite` reads it, or null when this checkout has no such suite: no
 * `.lervo/verifications` directory or no file for the ID, as for a result recorded from another
 * checkout's branch or a suite renamed or deleted since (ADR-0649). An unsafe or invalid suite
 * still throws.
 */
export async function loadVerificationSuiteIfPresent(
  repositoryRoot: string,
  suiteId: string,
): Promise<VerificationSuite | null> {
  try {
    return await loadVerificationSuite(repositoryRoot, suiteId);
  } catch (error) {
    if (error instanceof VerificationError && error.code === "verification_suite_not_found")
      return null;
    throw error;
  }
}
