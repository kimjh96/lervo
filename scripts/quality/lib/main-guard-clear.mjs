// How the mark of a red `main` ends (ADR-0725, decision 2; ADR-1215): a whole pass takes it away, but
// never before the stop it keeps is written, since without the mark nobody would know of that stop.
import { probeBranch, probedEntry } from "./main-guard-search.mjs";
import { deleteMainRed, lostMarkerRace, readMainRed, writeMainRed } from "./main-red-marker.mjs";
import { stopProofs } from "./proof-stop.mjs";

/** Deletes the mark in `read`, its probe branch, and its revert, for the pass of `commit`. */
function clear({ git, gh, repository, read, commit }) {
  deleteMainRed(git, read.commit);
  // A search still pending has nothing left to find; its probe branch is only a ref.
  const probed = read.marker.search && probedEntry(read.marker.search).commit;
  if (probed) git(["push", "--quiet", "origin", `:refs/heads/${probeBranch(probed)}`]);
  const revert = read.marker.revertPullRequest;
  if (!Number.isSafeInteger(revert)) return;
  const state = JSON.parse(
    gh(["pr", "view", String(revert), "--repo", repository, "--json", "state"]),
  ).state;
  if (state === "OPEN")
    gh([
      "pr",
      "close",
      String(revert),
      "--repo",
      repository,
      "--delete-branch",
      "--comment",
      `Main passed at ${commit}, which contains ${read.marker.redCommit}; the main guard closes this revert.`,
    ]);
}

/**
 * Clears the mark in `read` for the whole pass of `commit`. With a stop still owed, the mark first takes
 * down that pass, so that whichever guard writes the stop can clear it (`settleOwedStop`).
 */
export function clearAfterPass({ git, gh, repository, read, commit, now }) {
  if (read.marker.unwrittenStop === undefined) {
    clear({ git, gh, repository, read, commit });
    return;
  }
  writeMainRed(git, { ...read.marker, passedCommit: commit }, read.commit);
  settleOwedStop({ git, gh, repository, now });
}

/**
 * Writes the stop that an earlier guard left in the marker because it could not, takes it out there,
 * and clears a mark whose pass waited only for that. Cut off anywhere, the next guard does the rest.
 */
export function settleOwedStop({ git, gh, repository, now }) {
  for (let attempt = 1; ;) {
    const read = readMainRed(git);
    if (read.status !== "read") return;
    const { unwrittenStop: found, ...rest } = read.marker;
    try {
      if (found !== undefined) {
        stopProofs(git, { found, now });
        writeMainRed(git, rest, read.commit);
        continue;
      }
      if (rest.passedCommit !== undefined)
        clear({ git, gh, repository, read, commit: rest.passedCommit });
      return;
    } catch (error) {
      if (!lostMarkerRace(error, attempt)) throw error;
      attempt += 1;
    }
  }
}
