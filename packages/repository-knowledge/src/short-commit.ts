/** How much of a commit hash the texts of work records and agent memory show. */
const SHORT_COMMIT_LENGTH = 9;

export const shortCommit = (commit: string): string => commit.slice(0, SHORT_COMMIT_LENGTH);
