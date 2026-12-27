export const searchUsage = `  lervo search <query> [--root <path>] [--limit <1-50>] [--json]
  lervo search plan activate <bundle-id> --operator <operator-id> [--root <path>] [--json]
  lervo search plan rollback --operator <operator-id> [--root <path>] [--json]
  lervo search plan status [--root <path>] [--json]`;

/** The code of a search failure that carries none of its own. */
export const SEARCH_FAILED = "search_failed";
