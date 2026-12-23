import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);
const maxBuffer = 4 * 1024 * 1024;

/** What the repository watch asks Git, always from the watched root. */
export interface RepositoryChangeGit {
  read(args: string[]): Promise<string>;
  /** Returns those of the given root-relative paths that Git ignores. */
  ignored(paths: string[]): Promise<ReadonlySet<string>>;
}

export function repositoryChangeGit(root: string): RepositoryChangeGit {
  return {
    read: async (args) => (await execute("git", ["-C", root, ...args], { maxBuffer })).stdout,
    ignored: async (paths) => {
      // `./` keeps a name that starts with `:` from being read as a pathspec option.
      const asked = new Map(paths.map((path) => [`./${path}`, path]));
      const checking = execute("git", ["-C", root, "check-ignore", "-z", "--stdin"], { maxBuffer });
      // Git that ends early closes the pipe; its exit below says why.
      checking.child.stdin?.on("error", () => undefined);
      checking.child.stdin?.end([...asked.keys()].map((path) => `${path}\0`).join(""));
      try {
        const answered = (await checking).stdout.split("\0").filter(Boolean);
        return new Set(answered.flatMap((path) => asked.get(path) ?? []));
      } catch (error) {
        // Exit 1 is Git's answer that it ignores none of them.
        if ((error as { code?: unknown }).code === 1) return new Set();
        throw error;
      }
    },
  };
}
