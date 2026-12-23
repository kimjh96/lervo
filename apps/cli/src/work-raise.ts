// Repositories whose event history has no work records yet, when the core starts (ADR-0700). The core
// raises each by the same local activation the host resident uses, which makes a backup first and
// bypasses no blocker. One that cannot be raised calls nobody, and the owner's list names it.
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";

import {
  activateLocalEventWriter,
  type LocalEventWriterActivation,
} from "./event-writer-activation-stage.js";

export interface RepositoryNotRaised {
  readonly root: string;
  readonly code: string;
}

/** Raises the repositories one after another; one that fails stops no other. */
export async function raiseRepositories(
  roots: readonly string[],
  raise: (root: string) => Promise<LocalEventWriterActivation>,
): Promise<RepositoryNotRaised[]> {
  const left: RepositoryNotRaised[] = [];
  for (const root of roots)
    try {
      const raised = await raise(root);
      if (raised.status === "held") left.push({ root, code: raised.code });
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      left.push({ root, code: typeof code === "string" ? code : "raise_failed" });
    }
  return left;
}

/** Raises what this host has registered; it never stops the core from starting. */
export async function raiseRepositoriesAtStart(
  report: (message: string) => void,
): Promise<RepositoryNotRaised[]> {
  const registered = await listRegisteredRepositories(defaultRepositoryRegistryPath()).catch(
    () => [],
  );
  const roots = registered.map(({ repositoryRoot }) => repositoryRoot);
  const began = performance.now();
  const left = await raiseRepositories(roots, (root) => activateLocalEventWriter(root));
  const took = Math.round(performance.now() - began);
  report(`work_records_raised took_ms=${took} repositories=${roots.length}`);
  for (const { code } of left) report(`work_records_not_raised ${code}`);
  return left;
}
