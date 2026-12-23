import type { CreateProcessProviderOptions } from "@lervo/repository-knowledge-compiler";
import { noCapabilityJsonInvocationStrategy } from "./no-capability-json-strategy.js";
import { providerCliAnswerHash, providerCliIdentityCurrent } from "./provider-cli-identity.js";
import { recordWorkerProviderSelection } from "./provider-cli-selection.js";
import {
  admittedBackgroundContext,
  type BackgroundProviderContext,
} from "./background-provider-resolution.js";
import { KnowledgeConvergenceRuntimeError } from "./failure.js";

/** Each adapter checks the admitted file immediately before spawning a model call. */
export function backgroundProviderOptions(
  context: BackgroundProviderContext,
): Pick<
  CreateProcessProviderOptions,
  | "strategy"
  | "executable"
  | "environment"
  | "answerHash"
  | "beforeCall"
  | "onCall"
  | "model"
  | "reasoningEffort"
> {
  const identity = context.providerCliIdentity;
  if (identity === undefined) throw new KnowledgeConvergenceRuntimeError("provider_not_admitted");
  // ADR-0612: the `background` route's model and effort; absent ones keep the provider defaults.
  const route = context.modelRoute;
  return {
    ...(route?.model == null ? {} : { model: route.model }),
    ...(route?.reasoningEffort == null ? {} : { reasoningEffort: route.reasoningEffort }),
    strategy: noCapabilityJsonInvocationStrategy(identity.provider),
    executable: identity.executable,
    environment: identity.environment,
    answerHash: providerCliAnswerHash(identity),
    beforeCall: async () => {
      if (!(await providerCliIdentityCurrent(identity))) {
        // Abandon the batch even if readmission succeeds. The next turn builds a new descriptor.
        await admittedBackgroundContext({ ...context, executable: identity.executable });
        throw new KnowledgeConvergenceRuntimeError("provider_not_admitted");
      }
    },
    onCall: () => recordWorkerProviderSelection(context.storage.paths.repositoryRoot, identity),
  };
}
