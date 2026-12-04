import { execFileSync } from "node:child_process";

/**
 * The workspace packages Git tracks, as `<parent>/<name>` for each tracked
 * `<parent>/<name>/package.json`, or `null` outside a Git checkout, where every folder counts. A
 * folder that a removed package left behind with only its build output, such as `node_modules` and
 * `dist` after #1113 deleted the hub packages, is not a package, and reading it as one failed every
 * push in every worktree that had built them.
 */
export function trackedPackages(root, parents) {
  let listed;
  try {
    listed = execFileSync(
      "git",
      ["ls-files", "-z", "--", ...parents.map((parent) => `${parent}/*/package.json`)],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
  } catch {
    return null;
  }
  return new Set(
    listed
      .split("\0")
      .map((path) => path.split("/"))
      .filter((parts) => parts.length === 3 && parts[2] === "package.json")
      .map(([parent, name]) => `${parent}/${name}`),
  );
}
