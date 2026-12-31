import type { RepositorySummary, WorkspaceSummary } from "@lervo/session-host-contract";

import type { ListCache } from "../../ports/lists";
import { hasTexts, keptCopy } from "./kept-copy";

const KEY = "lervo.lists";
/** The contract's bound on each list. */
const MAX_ITEMS = 1000;

const WORKSPACE_TEXTS = [
  "workspaceId",
  "projectId",
  "repositoryName",
  "branch",
  "provider",
  "conversationMode",
  "sessionId",
  "preparedAt",
];

const isWorkspace = (value: unknown): value is WorkspaceSummary =>
  hasTexts(value, WORKSPACE_TEXTS) &&
  (value.title === null || typeof value.title === "string") &&
  (value.conversationModes === undefined || Array.isArray(value.conversationModes));

const isRepository = (value: unknown): value is RepositorySummary =>
  hasTexts(value, ["projectId", "name"]);

/**
 * The lists in the webview's local storage, beside the drafts. They hold workspace titles,
 * branches, and repository names, which this host's core already lists, and nothing a session
 * said. One copy is kept.
 */
export const localLists = (storage: Storage = localStorage): ListCache =>
  keptCopy(storage, KEY, ({ workspaces, repositories }) =>
    Array.isArray(workspaces) &&
    Array.isArray(repositories) &&
    workspaces.length <= MAX_ITEMS &&
    repositories.length <= MAX_ITEMS &&
    workspaces.every(isWorkspace) &&
    repositories.every(isRepository)
      ? { workspaces, repositories }
      : null,
  );
