// Files an ADE check names by path. A check that looks a name up in a set passes silently once the
// name matches no file, as when the design system moves (ADR-0742), so each check reports every
// name that is gone as a violation of its own.
import { access } from "node:fs/promises";
import { join } from "node:path";

const exists = (path) =>
  access(path).then(
    () => true,
    () => false,
  );

/** The violation of a file a check names that is gone. */
export const missingNamed = (file, check) =>
  `${file}: named by the ${check} check but missing; move the check with it`;

/** The violations of the files under `root` that `check` names and that are gone, in order. */
export async function missingFiles(root, files, check) {
  const violations = [];
  for (const file of new Set(files))
    if (!(await exists(join(root, file)))) violations.push(missingNamed(file, check));
  return violations;
}

/** The files a set of `"<file> .<class>"` entries names. */
export const filesOfClasses = (entries) => [...entries].map((entry) => entry.split(" ")[0]);
