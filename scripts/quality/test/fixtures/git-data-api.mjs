// A GitHub repository as a bare Git repository, for code that writes through GitHub's Git data API:
// refs, trees, and commits are real objects. Its merges API answers 409, as GitHub does for a head
// it calls a conflict.
import { execFileSync } from "node:child_process";
import { join } from "node:path";

import { GitHubCallError } from "../../lib/ci-github-rest.mjs";

const AUTHOR = { name: "Test", email: "test@example.com" };
const IDENTITY = {
  GIT_AUTHOR_NAME: AUTHOR.name,
  GIT_AUTHOR_EMAIL: AUTHOR.email,
  GIT_COMMITTER_NAME: AUTHOR.name,
  GIT_COMMITTER_EMAIL: AUTHOR.email,
};

/** Runs Git in `cwd` and answers its output. */
export function gitIn(cwd, args, { input, env } = {}) {
  const options = { cwd, input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] };
  return execFileSync("git", args, {
    ...options,
    env: { ...process.env, ...IDENTITY, ...env },
  }).trimEnd();
}

/** The `api` of the bare repository at `directory`, and every call made. */
export function gitDataApi({ directory, repository }) {
  const calls = [];
  const git = (args, options) => gitIn(directory, args, options);

  function writeTree({ base_tree: base, tree }) {
    const env = { GIT_INDEX_FILE: join(directory, `index-${calls.length}`) };
    git(["read-tree", base], { env });
    const entries = tree.map(({ path, mode, sha, content }) => {
      if (sha === null) return `0 ${"0".repeat(40)}\t${path}`;
      const object =
        content === undefined ? sha : git(["hash-object", "-w", "--stdin"], { input: content });
      // GitHub refuses an object it does not have.
      git(["cat-file", "-e", object]);
      return `${mode} ${object}\t${path}`;
    });
    git(["update-index", "--index-info"], { env, input: `${entries.join("\n")}\n` });
    return git(["write-tree"], { env });
  }

  async function api(path, { method = "GET", body } = {}) {
    const call = `${method} ${path.replace(`repos/${repository}/`, "")}`;
    calls.push({ call, body });
    if (call === "POST merges") throw new GitHubCallError("HTTP 409", 409);
    if (call === "POST git/trees") return { sha: writeTree(body) };
    if (call === "POST git/commits") {
      const parents = body.parents.flatMap((parent) => ["-p", parent]);
      return { sha: git(["commit-tree", body.tree, ...parents], { input: body.message }) };
    }
    const [, ref] = /^GET git\/ref\/(.+)$/u.exec(call) ?? [];
    if (ref) return { object: { sha: git(["rev-parse", `refs/${ref}`]) } };
    const [, moved] = /^PATCH git\/refs\/(.+)$/u.exec(call) ?? [];
    if (!moved) throw new Error(`no answer: ${call}`);
    // GitHub moves a ref only forward unless it is forced.
    git(["merge-base", "--is-ancestor", `refs/${moved}`, body.sha]);
    git(["update-ref", `refs/${moved}`, body.sha]);
    return {};
  }

  return { api, calls };
}
