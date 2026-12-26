// The decision records Git holds, and the claims on their numbers (ADR-0999). A claim is a ref,
// which every worktree of a clone shares and Git creates once, at a blob with the record's name.
import { spawn } from "node:child_process";

import { decisionRecords } from "./decision-numbers.mjs";
import { gitPort } from "./pre-push-git.mjs";

const CLAIMS = "refs/lervo/decision-numbers/";
const DECISIONS = "docs/decisions";
/** The old value that makes `git update-ref` create a ref and never replace one. */
const ABSENT = "0".repeat(40);

const lines = (output) => output.split("\n").filter(Boolean);

/** Runs a Git command that reads its input, which `gitPort` does not give it. */
function gitWithInput(repositoryRoot, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, { cwd: repositoryRoot, stdio: ["pipe", "pipe", "pipe"] });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.on("error", reject);
    child.on("close", (status) =>
      status === 0
        ? resolve(Buffer.concat(stdout).toString("utf8").trim())
        : reject(new Error(`git ${args[0]} failed: ${Buffer.concat(stderr).toString("utf8")}`)),
    );
    child.stdin.end(input);
  });
}

export function decisionNumberGit(repositoryRoot) {
  const git = gitPort(repositoryRoot);

  /** The name the claim on `number` carries, or null when nobody claimed it. */
  const claimed = (number) => git.tryRun(["cat-file", "blob", `${CLAIMS}${number}`]);

  return {
    claimed,

    /** The records `revision` holds. */
    async recordsAt(revision) {
      const listed = ["ls-tree", "-r", "--name-only", revision, "--", `${DECISIONS}/`];
      return decisionRecords(lines(await git.run(listed)));
    },

    /**
     * The records the commits of `range` added; a renamed one under each of its names. `-c` lists
     * what a merge commit added itself, and leaves out what it brought from a parent.
     */
    async recordsAddedIn(range) {
      const listed = ["-c", "--no-renames", "--diff-filter=A", "--name-only", "--format="];
      return decisionRecords(lines(await git.run(["log", ...listed, ...range, "--", DECISIONS])));
    },

    /** Every claim, as its number and whether it carries `slug`. One read, however many there are. */
    async claims(slug) {
      const own = await gitWithInput(repositoryRoot, ["hash-object", "--stdin"], slug);
      const listed = await git.run(["for-each-ref", "--format=%(objectname) %(refname)", CLAIMS]);
      return lines(listed).map((line) => {
        const [name, ref] = line.split(" ");
        return { number: ref.slice(CLAIMS.length), own: name === own };
      });
    },

    /** Claims `number` for `slug`, and returns the name that has it: `slug`, or an earlier one. */
    async claim(number, slug) {
      const name = await gitWithInput(repositoryRoot, ["hash-object", "-w", "--stdin"], slug);
      try {
        await git.run(["update-ref", `${CLAIMS}${number}`, name, ABSENT]);
        return slug;
      } catch (error) {
        // Git refuses to create a ref that exists. Without one, it failed for another reason.
        const holder = await claimed(number);
        if (holder === null) throw error;
        return holder;
      }
    },

    /** Drops the claims on `numbers`. */
    async release(numbers) {
      if (numbers.length === 0) return;
      const deletions = numbers.map((number) => `delete ${CLAIMS}${number}\n`).join("");
      await gitWithInput(repositoryRoot, ["update-ref", "--stdin"], deletions);
    },
  };
}
