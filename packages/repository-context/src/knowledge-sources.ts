import { inOneOrder } from "@lervo/name-order-contract";
import {
  collectRecentExecutionEventSources,
  collectVerificationResultSources,
  collectVerificationResultSourcesTolerantly,
  RepositoryKnowledgeError,
  type RepositorySupplementalSource,
} from "@lervo/repository-knowledge";
import { openExistingProjectStorage } from "@lervo/project-storage";
import { loadVerificationSuiteIfPresent } from "@lervo/verification";

export const LOCAL_KNOWLEDGE_EXECUTION_EVENT_LIMIT = 4_096;

/** A project with no store yet recorded nothing, and reading it makes no store. */
export async function collectLocalKnowledgeSources(
  repositoryRoot: string,
): Promise<RepositorySupplementalSource[]> {
  const storage = await openExistingProjectStorage(repositoryRoot);
  if (storage === null) return [];
  try {
    // Verification results are a typed read; the recent window resumes after its anchor (ADR-0778).
    const verificationSources = await collectVerificationResultSources({
      events: storage.events,
      artifacts: storage.artifacts,
      loadSuite: (suiteId) => loadVerificationSuiteIfPresent(repositoryRoot, suiteId),
    });
    const recent = collectRecentExecutionEventSources({
      events: storage.events,
      maximumEvents: LOCAL_KNOWLEDGE_EXECUTION_EVENT_LIMIT,
      anchorRoot: repositoryRoot,
    });
    return [...verificationSources, ...recent].sort((left, right) =>
      inOneOrder(left.path, right.path),
    );
  } finally {
    await storage.close();
  }
}

/**
 * What an interactive query left out of its evidence sources (ADR-0649): `partial` names how many
 * recorded verification results could not be bound, and `omitted` a source whose history could not
 * be verified at all. Repository files and owner rules are never affected.
 */
export interface InteractiveKnowledgeEvidence {
  readonly verificationResults:
    | { readonly status: "complete" }
    | { readonly status: "partial"; readonly omittedCount: number }
    | { readonly status: "omitted" };
  readonly executionEvents: { readonly status: "complete" | "omitted" };
}

export interface InteractiveKnowledgeSources {
  readonly sources: RepositorySupplementalSource[];
  readonly evidence: InteractiveKnowledgeEvidence;
}

/** A project that never made a store left nothing out: it recorded no result and no event. */
const NOTHING_RECORDED: InteractiveKnowledgeSources = {
  sources: [],
  evidence: {
    verificationResults: { status: "complete" },
    executionEvents: { status: "complete" },
  },
};

function unverifiableEvidence(error: unknown): boolean {
  return (
    error instanceof RepositoryKnowledgeError && error.code === "knowledge_evidence_source_invalid"
  );
}

/**
 * The supplemental sources of an interactive query, such as `lervo knowledge query`, which must
 * return the repository's rules even when recorded evidence cannot be verified: failing closed
 * there would silently drop rule loading before a write (ADR-0649). Each evidence source degrades
 * on its own and says so. Storage that cannot open, a busy store, or a bug still fails as itself.
 */
export async function collectInteractiveKnowledgeSources(
  repositoryRoot: string,
): Promise<InteractiveKnowledgeSources> {
  const storage = await openExistingProjectStorage(repositoryRoot);
  if (storage === null) return NOTHING_RECORDED;
  try {
    let verificationResults: InteractiveKnowledgeEvidence["verificationResults"];
    let verificationSources: RepositorySupplementalSource[] = [];
    try {
      const collected = await collectVerificationResultSourcesTolerantly({
        events: storage.events,
        artifacts: storage.artifacts,
        loadSuite: (suiteId) => loadVerificationSuiteIfPresent(repositoryRoot, suiteId),
      });
      verificationSources = collected.sources;
      verificationResults =
        collected.omittedCount === 0
          ? { status: "complete" }
          : { status: "partial", omittedCount: collected.omittedCount };
    } catch (error) {
      if (!unverifiableEvidence(error)) throw error;
      verificationResults = { status: "omitted" };
    }
    let executionEvents: InteractiveKnowledgeEvidence["executionEvents"] = { status: "complete" };
    let recent: RepositorySupplementalSource[] = [];
    try {
      recent = collectRecentExecutionEventSources({
        events: storage.events,
        maximumEvents: LOCAL_KNOWLEDGE_EXECUTION_EVENT_LIMIT,
        operationalFailures: "rethrow",
        anchorRoot: repositoryRoot,
      });
    } catch (error) {
      if (!unverifiableEvidence(error)) throw error;
      executionEvents = { status: "omitted" };
    }
    return {
      sources: [...verificationSources, ...recent].sort((left, right) =>
        inOneOrder(left.path, right.path),
      ),
      evidence: { verificationResults, executionEvents },
    };
  } finally {
    await storage.close();
  }
}
