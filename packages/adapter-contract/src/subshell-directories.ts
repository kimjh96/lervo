// The directory of a shell and of each subshell open inside it, as a command's statements move them:
// a `cd` in a subshell holds until the subshell's `)`.
import type { Words } from "./shell-statements.js";

type Subshells = Pick<Words, "opened" | "closed">;

/** Follows the directories of one command, whose shell starts in `start`. */
export function subshellDirectories<Directory>(start: Directory) {
  let outer: readonly Directory[] = [];
  let current = start;
  return {
    /** Opens the statement's subshells, each where the shell around it is. */
    enter({ opened = 0 }: Subshells): void {
      outer = [...outer, ...Array<Directory>(opened).fill(current)];
    },
    /** Where the statement's command runs. */
    current: (): Directory => current,
    /**
     * Where the word at `at` is read: one after a subshell's `)`, as the file of `(cd x) > a`, is
     * the outer shell's.
     */
    ofWord({ closed = [] }: Subshells, at: number): Directory {
      const left = closed.filter((before) => before <= at).length;
      return left === 0 ? current : outer[outer.length - left]!;
    },
    /** The command's `cd`, for the rest of its shell. */
    move(directory: Directory): void {
      current = directory;
    },
    /** Closes the statement's subshells. */
    leave({ closed = [] }: Subshells): void {
      if (closed.length === 0) return;
      current = outer[outer.length - closed.length]!;
      outer = outer.slice(0, outer.length - closed.length);
    },
  };
}
