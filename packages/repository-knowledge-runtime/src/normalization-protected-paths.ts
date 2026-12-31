/**
 * ADR-0594: normalization never rewrites skill files (`@lervo/repository-knowledge` owns the
 * protected roots).
 */
export {
  NORMALIZATION_PROTECTED_ROOTS,
  normalizationMayRewrite,
} from "@lervo/repository-knowledge";
