import {
  contentId,
  createSearchRetrievalPlan,
  type ProductDefaultSearchEngine,
  type ProductDefaultSearchRetrievalPlan,
} from "@lervo/search";
import {
  LEXICAL_V2_ADAPTER_BUILD_ID,
  LEXICAL_V2_SEARCH_ENGINE,
} from "@lervo/search-adapter-lexical-v2";

import { productionSearchQueryProjectorIdentity } from "./query-projector-contract.js";

const qualifiedProjectors = (["codex", "claude"] as const).map((provider) => ({
  provider,
  projector: productionSearchQueryProjectorIdentity(provider),
}));
// srplan_317d… bound the scoring-v3 build that ADR-0861 replaced; a repository that selected it
// resolves to this default, as one that selected srplan_db81… did after ADR-0353.
const supersededPlanIds = [
  "srplan_db810188acfc08abd0b5bd4a",
  "srplan_317d592259ccbf6029f534f5",
] as const;

/**
 * The sha256 of the Find evidence's labelled turns (`test/fixtures/find-labelled-turns.json`), the
 * gate the scoring-v4 build passed to become the default (ADR-0861): a test fails when the
 * fixture changes without this qualification changing with it.
 */
export const PRODUCT_DEFAULT_FIND_EVIDENCE_HASH =
  "sha256:f9dae582fced3591dd6cc82b80667ba684f3e2d3f04f5e4373471da2102b42d8";

const qualification = {
  decisionIds: [
    "adr-0328-product-default-lexical-v2",
    "adr-0353-direct-query-projection",
    "adr-0861-scoring-v4-product-default",
  ],
  engineEvidenceHash: "sha256:e9408bc445900f9cc09677d9684e610e31a1e987765eec2d58371fe41d1a0b30",
  findEvidenceHash: PRODUCT_DEFAULT_FIND_EVIDENCE_HASH,
  projectorEvidenceHash: "sha256:ddaed652bcdffaa24dbe5e86733c4d744b6c3b84fe6f5bdef4c11664627e48a9",
  candidateId: "lexical-v2",
  engine: LEXICAL_V2_SEARCH_ENGINE,
  adapterBuildId: LEXICAL_V2_ADAPTER_BUILD_ID,
  projectors: qualifiedProjectors.map(({ projector }) => projector),
  supersededPlanIds,
} as const;

export const PRODUCT_DEFAULT_SEARCH_QUALIFICATION_ID = contentId("spqual", qualification);

export const productDefaultSearchEngine: ProductDefaultSearchEngine = {
  qualificationId: PRODUCT_DEFAULT_SEARCH_QUALIFICATION_ID,
  candidateId: qualification.candidateId,
  engine: qualification.engine,
  adapterBuildId: qualification.adapterBuildId,
};

const plan = createSearchRetrievalPlan({
  projection: {
    required: true,
    populations: qualifiedProjectors.map(({ provider, projector }) => ({
      populationId: "provider." + provider,
      projector,
    })),
    maximumQueries: 8,
    maximumQueryCharacters: 500,
  },
  retrieval: {
    stageId: "primary_retrieval",
    candidateId: qualification.candidateId,
    engine: qualification.engine,
    adapterBuildId: qualification.adapterBuildId,
    perQueryLimit: 50,
  },
  fusion: { algorithm: "query_coverage_interleave", version: 1 },
  finalLimit: 10,
  failurePolicy: "fail_closed",
  privacy: {
    requestText: "excluded",
    contextText: "excluded",
    projectedQueryText: "excluded",
    credentials: "excluded",
  },
});

export const productDefaultSearchRetrievalPlan: ProductDefaultSearchRetrievalPlan = {
  qualificationId: PRODUCT_DEFAULT_SEARCH_QUALIFICATION_ID,
  plan,
  supersededPlanIds: [...supersededPlanIds],
};
