import { workspaceCommitScopes } from "./scripts/quality/lib/workspace-commit-scopes.mjs";

export default {
  extends: ["@commitlint/config-conventional"],
  rules: {
    "header-max-length": [2, "always", 100],
    // A scope is an exact package name, which scope-enum enforces; this rule only keeps it lowercase,
    // because kebab-case refuses a digit that a package name may hold.
    "scope-case": [2, "always", "lower-case"],
    "scope-enum": [2, "always", workspaceCommitScopes()],
  },
};
