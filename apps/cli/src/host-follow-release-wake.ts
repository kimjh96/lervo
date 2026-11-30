import {
  readKnowledgePublicationState,
  requestKnowledgeResidentCycle,
} from "@lervo/repository-knowledge-runtime";

type KnowledgePublicationState = Awaited<ReturnType<typeof readKnowledgePublicationState>>;

/** Reads and wakes one repository's knowledge resident; replaced only in tests. */
export interface ReleaseWakePorts {
  readPublication: (repositoryRoot: string) => Promise<KnowledgePublicationState>;
  requestCycle: (repositoryRoot: string) => Promise<void>;
}

const defaultPorts: ReleaseWakePorts = {
  readPublication: readKnowledgePublicationState,
  requestCycle: requestKnowledgeResidentCycle,
};

/** ADR-0686: a publication whose merge waits at the gate because a CLI release was in flight. */
function releaseHeld(state: KnowledgePublicationState): boolean {
  return state?.wait?.kind === "gate" && state.wait.reason === "release_in_flight";
}

/**
 * ADR-0686: once the follower sees a newer published CLI release, the release that held a
 * knowledge merge may have ended, so each repository held on `release_in_flight` gets the
 * ADR-0606 resident request, and its next cycle reads the release signals again. A repository that
 * is not held is left alone. The follower adds no timer and no polling: it acts only on the release
 * listing it already makes. A repository whose state cannot be read is skipped, and a failed
 * request is dropped; the hold still ends at the next cycle that runs for another reason.
 */
export async function wakeReleaseHeldRepositories(
  repositories: readonly string[],
  ports: ReleaseWakePorts = defaultPorts,
): Promise<string[]> {
  const woken: string[] = [];
  for (const repositoryRoot of repositories) {
    const state = await ports.readPublication(repositoryRoot).catch(() => null);
    if (!releaseHeld(state)) continue;
    await ports.requestCycle(repositoryRoot).catch(() => undefined);
    woken.push(repositoryRoot);
  }
  return woken;
}
