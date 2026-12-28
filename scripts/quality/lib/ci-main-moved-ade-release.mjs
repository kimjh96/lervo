// Which paths of a push to `main` are an ADE release and nothing else (ADR-1086). A release writes a
// new version and its notes and changes no behavior, so it reaches fewer pull requests than another
// change to the ADE.
import {
  ADE_PACKAGE,
  ADE_RELEASE_NOTES,
  ADE_VERSION_FILES,
  changedOnlyVersion,
} from "../../shared/ade-version-files.mjs";
import { ADE_RELEASE_INPUTS } from "./ci-ade-scope.mjs";
import { BudgetSpentError } from "./ci-github-rest.mjs";
import { textAt } from "./ci-revision-text.mjs";

/**
 * The paths among `changed` that an ADE release wrote: its notes and intents, and the version files.
 * Empty when the push carries no release, when a version file changed beyond the version, or when
 * one cannot be read, so the push then counts as any other change to the ADE.
 */
export async function adeReleasePaths({ api, repository, before, after, changed, log }) {
  if (![ADE_RELEASE_NOTES, ADE_PACKAGE].every((path) => changed?.includes(path))) return [];
  const versionFiles = changed.filter((path) => ADE_VERSION_FILES.includes(path));
  try {
    const texts = new Map();
    for (const path of versionFiles)
      texts.set(path, [
        await textAt(api, repository, path, before),
        await textAt(api, repository, path, after),
      ]);
    const [from, to] = texts.get(ADE_PACKAGE).map((text) => JSON.parse(text).version);
    const beyond = versionFiles.find(
      (path) => !changedOnlyVersion(...texts.get(path), { from, to }),
    );
    if (beyond === undefined)
      return changed.filter(
        (path) => versionFiles.includes(path) || path.startsWith(ADE_RELEASE_INPUTS),
      );
    log(`${beyond} changed beyond the ADE's version; the push counts as a change to the ADE`);
  } catch (error) {
    if (error instanceof BudgetSpentError) throw error;
    log(`The ADE release in this push could not be read (${error.message}); it counts as a change`);
  }
  return [];
}
