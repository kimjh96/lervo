// Whether a repository's structural knowledge is what a plan would leave, for an inspection that
// asks only that. After an edit the answer follows from a few reads, so no output is made.
import { accessSync, constants, type Dirent } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join, posix, resolve } from "node:path";

import { lervoRelativePaths } from "@lervo/project";

import { createKnowledgeMigrationPlan, scanConfiguredRepositoryKnowledge } from "./compiler.js";
import type { DocumentDerivations } from "./document-derivations.js";
import type { ConceptRegistryReading } from "./concept-registry-reading.js";
import { loadDocumentLayoutContract } from "./document-layout-contract.js";
import type { PreparedScanWithFacts } from "./document-text-facts.js";
import { opensForReading, pathsFreeOrGenerated } from "./generated-header-file.js";
import { archiveScopes } from "./historical-documents.js";
import { analyzeRepositoryKnowledgeImpact } from "./impact.js";
import { publicationIgnoreOutput } from "./projection-ignore.js";
import { recordedGenerations, type RecordedGenerations } from "./recorded-generations.js";
import { staleGeneratedOperations } from "./stale-generated-files.js";
import {
  inventorySurelyOutdated,
  legacyKnowledgeProjectionDeleteOperations,
} from "./state-projections.js";
import { structuralConceptsSurelyFit } from "./structural-concepts.js";
import { structuralCategoryPages, structuralDocuments } from "./structural-outputs.js";
import { structuralConceptDirectory } from "./structural-projection.js";
import { structuralPublicationHeader } from "./structural-publication-ownership.js";
import type {
  KnowledgeMigrationPlan,
  RepositoryKnowledgeScanOptions,
  RepositorySource,
  RepositorySourceUnitIdentity,
} from "./types.js";

/** What an inspection asks of structural knowledge: what a plan would say, without the plan. */
export interface StructuralKnowledgeCurrency {
  status: KnowledgeMigrationPlan["status"];
  /** Whether every file is already as the plan would leave it. */
  current: boolean;
  /** The entrypoints the repository lacks, which a plan would create. */
  createdEntrypoints: readonly string[];
  /**
   * Whether the answer was shown from the generated inventory being of other sources. It then
   * holds for any code, as long as that stays so (ADR-1191).
   */
  ofOtherSources: boolean;
}

type StructuralCurrencyRequest = {
  repositoryRoot: string;
  supplementalSources?: RepositoryKnowledgeScanOptions["supplementalSources"];
  derivations?: DocumentDerivations | undefined;
  /** The concept registry as the caller just read it; without it each of its places is looked at. */
  preparedConcepts?: ConceptRegistryReading | undefined;
  /** What the generations record, as the caller just read it; without it they are read here. */
  generations?: RecordedGenerations | undefined;
} & PreparedScanWithFacts;

/**
 * Answers for `createKnowledgeMigrationPlan`. Where Lervo has written nothing yet, or something was
 * edited since it wrote, a plan has files to write whatever they hold, so it is only left to show
 * that nothing stops them. Where that does not show, the plan itself is made and asked (ADR-1107).
 */
export async function inspectStructuralKnowledge(
  input: StructuralCurrencyRequest,
): Promise<StructuralKnowledgeCurrency> {
  const configured = await scanConfiguredRepositoryKnowledge(input.repositoryRoot, {
    ...(input.supplementalSources === undefined
      ? {}
      : { supplementalSources: input.supplementalSources }),
    ...(input.preparedScan === undefined ? {} : { preparedScan: input.preparedScan }),
  });
  const waiting = await surelyWaitsToBeWritten(input, configured);
  if (waiting !== null)
    return { status: "ready", current: false, ...waiting, ofOtherSources: true };
  const plan = await createKnowledgeMigrationPlan({
    repositoryRoot: input.repositoryRoot,
    mode: "migrate",
    preparedScan: configured.scan,
    documentFacts: input.documentFacts,
    derivations: input.derivations,
  });
  return {
    status: plan.status,
    current: plan.operations.every((operation) => operation.action === "unchanged"),
    createdEntrypoints: plan.operations.flatMap(({ action, path }) =>
      action === "create" && GENERATED_ENTRYPOINTS.includes(path) ? [path] : [],
    ),
    ofOtherSources: false,
  };
}

/**
 * What a plan would create of the entrypoints where it would surely be ready with something to
 * write. Null says only that a cheap look does not tell, and the plan then answers, refusals included. It takes each step that can stop a
 * plan: either it asks the function the plan asks, which refuses in the same words, or it shows
 * that the step has nothing to stop at.
 */
async function surelyWaitsToBeWritten(
  input: Pick<
    StructuralCurrencyRequest,
    "repositoryRoot" | "documentFacts" | "preparedConcepts" | "generations"
  >,
  {
    policy,
    scan,
  }: Pick<
    Awaited<ReturnType<typeof scanConfiguredRepositoryKnowledge<RepositorySourceUnitIdentity>>>,
    "policy" | "scan"
  >,
): Promise<Pick<StructuralKnowledgeCurrency, "createdEntrypoints"> | null> {
  const root = resolve(input.repositoryRoot);
  if (scan.coverage !== "complete") return null;
  if (!(await inventorySurelyOutdated(root, scan.contentSnapshotId))) return null;
  const createdEntrypoints = await absentEntrypoints(root, scan.sources);
  if (createdEntrypoints === null) return null;
  const layout = await loadDocumentLayoutContract(root);
  if (layout.blockers.length > 0) return null;
  const { publication, publicationRoot } = policy;
  const structural = structuralDocuments({
    sources: scan.sources,
    language: publication.language,
    archiveScopes: archiveScopes(layout.taxonomy),
    documentFacts: input.documentFacts,
  });
  if (!structuralConceptsSurelyFit(structural)) return null;
  const pages = structuralCategoryPages({ publicationRoot, publication, ...structural });
  await analyzeRepositoryKnowledgeImpact({ repositoryRoot: root, scan });
  await publicationIgnoreOutput({ root, publicationRoot, outputPaths: [] });
  await legacyKnowledgeProjectionDeleteOperations(root);
  // A registry that was read without holding a file has nothing but files a plan may replace.
  const registryRead = input.preparedConcepts?.concepts.every(({ value }) => value !== null);
  // A page's place is free, or holds a page of Lervo's, which a plan writes again.
  const pagePaths = [posix.join(publicationRoot, "index.md"), ...pages.map(({ path }) => path)];
  const givesWay =
    pathsFreeOrGenerated(
      pagePaths.map((path) => resolve(root, path)),
      structuralPublicationHeader,
    ) &&
    (await holdsOnlyFiles(
      resolve(root, STRUCTURAL_STATE),
      registryRead === true ? resolve(root, structuralConceptDirectory) : null,
    ));
  if (!givesWay) return null;
  // What was just looked at stays out; a plan would read each other file that Lervo once wrote.
  const lookedAt = new Set(pagePaths);
  await staleGeneratedOperations(
    root,
    input.generations ?? (await recordedGenerations(root)),
    (path) =>
      lookedAt.has(path) ||
      (path.startsWith(`${STRUCTURAL_STATE}/`) &&
        STATE_PLACE.test(path.slice(STRUCTURAL_STATE.length))),
  );
  return { createdEntrypoints };
}

/**
 * The entrypoints that are not there at all. A plan leaves one that is the repository's own; null
 * when a place holds anything else.
 */
async function absentEntrypoints(
  root: string,
  sources: readonly RepositorySource[],
): Promise<string[] | null> {
  const own = new Set(sources.map((source) => source.path));
  const missing = GENERATED_ENTRYPOINTS.filter((path) => !own.has(path));
  const found = await Promise.all(missing.map((path) => stats(resolve(root, path))));
  return found.every((entry) => entry === null) ? missing : null;
}

/** The entrypoints that a plan writes where the repository has none. */
const GENERATED_ENTRYPOINTS = ["README.md", "AGENTS.md"];
const STRUCTURAL_STATE = posix.dirname(lervoRelativePaths.knowledgeInventory);
const STATE_FILE = /\.(?:json|yaml)$/u;
/** A place as Lervo names it below that folder, which `holdsOnlyFiles` finds free or readable. */
const STATE_PLACE = /^\/(?:[\w-]{1,64}\/){0,4}[\w-]{1,64}\.(?:json|yaml)$/u;

/**
 * Whether every place below the folder of Lervo's own state holds what a plan may replace: a
 * readable file under a file's name, and a folder that can be entered under any other. The files
 * below `known` are not asked.
 */
async function holdsOnlyFiles(folder: string, known: string | null): Promise<boolean> {
  let entries: Dirent[];
  try {
    entries = await readdir(folder, { withFileTypes: true });
  } catch (error) {
    return absent(error);
  }
  // An empty folder can be listed and yet refuse the look at a file that a plan writes there.
  if (!enterable(folder)) return false;
  const folders = entries.filter((entry) => !STATE_FILE.test(entry.name));
  if (folder === known) return folders.every(({ name }) => enterable(join(folder, name)));
  if (
    !entries.every((entry) =>
      STATE_FILE.test(entry.name)
        ? entry.isFile() && opensForReading(join(folder, entry.name))
        : entry.isDirectory(),
    )
  )
    return false;
  const below = await Promise.all(
    folders.map(({ name }) => holdsOnlyFiles(join(folder, name), known)),
  );
  return below.every(Boolean);
}

function enterable(folder: string): boolean {
  try {
    accessSync(folder, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function stats(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (absent(error)) return null;
    throw error;
  }
}

const absent = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === "ENOENT";
