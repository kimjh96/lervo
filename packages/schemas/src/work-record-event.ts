import { sha256Schema, timestampSchema } from "./common.js";

/**
 * ADR-0700: the events of work records. A change carries the whole record after it, so the fold
 * never depends on a missing one. No event carries message text.
 */
export const workRecordEventTypes = [
  "plan.work.changed",
  "plan.work.called",
  "plan.work.undelivered",
  "plan.work.held",
  "plan.work.adopted",
  "plan.work.unbacked",
  "plan.work.backed",
  "plan.work.next",
  "plan.work.waiting",
  "plan.work.shown",
  "plan.work.pushed",
] as const;

const itemId = { type: "string", pattern: "^pli_[a-f0-9]{24}$" } as const;
const agentId = { type: "string", pattern: "^agt_[a-z0-9]{1,64}$" } as const;
const workspaceId = { type: "string", pattern: "^wsp_[a-z0-9]{1,64}$" } as const;
const revision = { type: "integer", minimum: 1 } as const;
const line = { type: "string", minLength: 1, maxLength: 240 } as const;
const commit = { anyOf: [{ type: "string", pattern: "^[a-f0-9]{40,64}$" }, { type: "null" }] };

const agentProperties = { kind: { const: "agent" }, agentId, workspaceId } as const;
const agent = {
  type: "object",
  additionalProperties: false,
  properties: agentProperties,
  required: ["kind", "agentId", "workspaceId"],
} as const;
const party = {
  anyOf: [
    agent,
    {
      type: "object",
      additionalProperties: false,
      properties: { kind: { const: "owner" } },
      required: ["kind"],
    },
    // Lervo itself, for work one of its checks opens (ADR-0726 decision 4).
    {
      type: "object",
      additionalProperties: false,
      properties: { kind: { const: "lervo" } },
      required: ["kind"],
    },
  ],
} as const;

/** A chain of requests is short; a longer list could only be a mistake. */
const parties = { type: "array", maxItems: 64, items: party } as const;

const result = {
  anyOf: [
    {
      type: "object",
      additionalProperties: false,
      properties: {
        commit,
        /** The branch the commit was on when it was given. */
        branch: {
          anyOf: [
            { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$" },
            { type: "null" },
          ],
        },
        verdict: { enum: ["approve", "problem", null] },
        /** Finds the final message in its transcript. */
        messageDigest: { anyOf: [sha256Schema, { type: "null" }] },
      },
      required: ["commit", "branch", "verdict", "messageDigest"],
    },
    { type: "null" },
  ],
} as const;

const recordProperties = {
  itemId,
  revision,
  title: line,
  doneWhen: line,
  requester: party,
  worker: agent,
  with: party,
  parentId: { anyOf: [itemId, { type: "null" }] },
  after: { type: "array", maxItems: 64, uniqueItems: true, items: itemId },
  state: { enum: ["open", "done", "cancelled", "aside"] },
  result,
  again: { type: "boolean" },
  askedOf: parties,
  handedBy: parties,
  sentBack: {
    anyOf: [
      {
        type: "object",
        additionalProperties: false,
        properties: { commit, by: parties },
        required: ["commit", "by"],
      },
      { type: "null" },
    ],
  },
  question: { type: "boolean" },
  urgent: { type: "boolean" },
  stopped: { anyOf: [agent, { type: "null" }] },
  reviews: { anyOf: [itemId, { type: "null" }] },
  verdicts: {
    type: "array",
    maxItems: 256,
    items: {
      type: "object",
      additionalProperties: false,
      properties: {
        by: agent,
        verdict: { enum: ["approve", "problem"] },
        commit,
        at: timestampSchema,
      },
      required: ["by", "verdict", "commit", "at"],
    },
  },
  callRevision: { type: "integer", minimum: 0 },
  createdAt: timestampSchema,
} as const;

export const planWorkChangedEventPayloadSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    record: {
      type: "object",
      additionalProperties: false,
      // ADR-0882: the owner's message the work comes from, by its item ID; absent where none is.
      properties: { ...recordProperties, origin: itemId },
      required: Object.keys(recordProperties),
    },
    cause: {
      enum: [
        "assigned",
        "added",
        "done",
        "asked",
        "answered",
        "returned",
        "again",
        "up",
        "unread",
        "ready",
        "problem",
        "stopped",
        "limited",
        "dropped",
        "handed",
        "gone",
        "closed",
        "waits_for",
        "landed",
      ],
    },
    by: party,
    occurredAt: timestampSchema,
    /** The owner's message that made the change, by its ID. */
    message: {
      type: "object",
      additionalProperties: false,
      properties: { id: itemId },
      required: ["id"],
    },
  },
  required: ["record", "cause", "by", "occurredAt"],
} as const;

export const planWorkCalledEventPayloadSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    itemId,
    revision,
    /** sha256 of the provider session id, or null when the session is not known. */
    providerSessionDigest: { anyOf: [sha256Schema, { type: "null" }] },
    /**
     * The agent whose words the delivered turn carried, as the core named it when it made the
     * turn; absent for Lervo's own word and when the core no longer knew it (pli_79b5ffe8).
     */
    fromAgentId: agentId,
    /** With `fromAgentId`: the digest of the delivered turn's text, white space folded. */
    textDigest: sha256Schema,
    /**
     * When a running turn of the called agent was told the call at a tool call instead of a turn of
     * its own; absent for a call that started a turn (ADR-0700).
     */
    toldAt: timestampSchema,
    occurredAt: timestampSchema,
  },
  required: ["itemId", "revision", "providerSessionDigest", "occurredAt"],
} as const;

export const planWorkUndeliveredEventPayloadSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    itemId,
    revision,
    code: { type: "string", pattern: "^[a-z][a-z0-9_]{0,63}$" },
    /** pli_4754061d: the stage of the agent's start that failed, when the core refused it. */
    stage: { type: "string", pattern: "^[a-z][a-z0-9_]{0,63}$" },
    /** The code of that stage's cause. */
    cause: { type: "string", pattern: "^[a-z][a-z0-9_]{0,63}$" },
    occurredAt: timestampSchema,
  },
  required: ["itemId", "revision", "code", "occurredAt"],
} as const;

export const planWorkHeldEventPayloadSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    agentId,
    workspaceId,
    /** Null when the owner wrote and the hold ended. */
    reason: { enum: ["stopped", "limited", "gone", null] },
    until: { anyOf: [timestampSchema, { type: "null" }] },
    /** Which of the owner's messages came before this stop could not be kept. */
    unordered: { const: true },
    /** The provider whose account met the limit: a normal answer on it ends every limited hold. */
    provider: { type: "string", pattern: "^[a-z][a-z0-9_-]{0,63}$" },
    occurredAt: timestampSchema,
  },
  required: ["agentId", "workspaceId", "reason", "until", "occurredAt"],
  /** Only a limit has a time; a stop ends when the owner writes and not before. */
  if: { properties: { until: { type: "string" } } },
  then: { properties: { reason: { const: "limited" } } },
} as const;

const count = { type: "integer", minimum: 0 } as const;
const counts = {
  type: "object",
  additionalProperties: false,
  properties: { commitments: count, guesses: count, owedAnswers: count, unreadable: count },
  required: ["commitments", "guesses", "owedAnswers", "unreadable"],
} as const;

export const planWorkAdoptedEventPayloadSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    read: counts,
    written: counts,
    /** One digest for each old source, as it was when it was read for the last time. */
    sources: { type: "array", minItems: 1, maxItems: 8, uniqueItems: true, items: sha256Schema },
    occurredAt: timestampSchema,
  },
  required: ["read", "written", "sources", "occurredAt"],
} as const;

/**
 * ADR-0700, decided 2026-12-02: the agents a turn's last words named that no open record backed,
 * kept for the sender's next turn. Agent IDs and a turn reference only, never the words.
 */
export const planWorkUnbackedEventPayloadSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    agentId,
    workspaceId,
    /** Empty when the sender's next turn ended and named nobody that way. */
    named: { type: "array", maxItems: 16, uniqueItems: true, items: agentId },
    /** The record the turn was for, when it is known. */
    itemId: { anyOf: [itemId, { type: "null" }] },
    /** sha256 of the provider session id, or null when the session is not known. */
    providerSessionDigest: { anyOf: [sha256Schema, { type: "null" }] },
    occurredAt: timestampSchema,
  },
  required: ["agentId", "workspaceId", "named", "itemId", "providerSessionDigest", "occurredAt"],
} as const;

/**
 * rule_5a63f674: the agents a turn's last words named that an open record linked to the sender, each
 * with that record, so a surface shows the name as the hand-over it goes with. IDs only, never the
 * words.
 */
export const planWorkBackedEventPayloadSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    agentId,
    workspaceId,
    backed: {
      type: "array",
      minItems: 1,
      maxItems: 16,
      uniqueItems: true,
      items: {
        type: "object",
        additionalProperties: false,
        properties: { agentId, itemId },
        required: ["agentId", "itemId"],
      },
    },
    /** The record the turn was for, when it is known. */
    itemId: { anyOf: [itemId, { type: "null" }] },
    /** sha256 of the provider session id, or null when the session is not known. */
    providerSessionDigest: { anyOf: [sha256Schema, { type: "null" }] },
    occurredAt: timestampSchema,
  },
  required: ["agentId", "workspaceId", "backed", "itemId", "providerSessionDigest", "occurredAt"],
} as const;

/**
 * pli_a0cabb24: the records an agent named as its next steps, at a move or at a turn's end, each
 * open and bringing it back; empty when it named none. Item IDs only, never the words.
 */
export const planWorkNextEventPayloadSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    agentId,
    workspaceId,
    next: { type: "array", maxItems: 16, uniqueItems: true, items: itemId },
    /** The record the turn was for, when it is known. */
    itemId: { anyOf: [itemId, { type: "null" }] },
    /** sha256 of the provider session id, or null when the session is not known. */
    providerSessionDigest: { anyOf: [sha256Schema, { type: "null" }] },
    occurredAt: timestampSchema,
  },
  required: ["agentId", "workspaceId", "next", "itemId", "providerSessionDigest", "occurredAt"],
} as const;

/**
 * ADR-0737: the state of a record its holder was last shown: the record's revision and what it
 * waited for. Written only when either differs from the last one, so it is bounded by the record's
 * changes. IDs, a revision, and a wait name only: no text and no commit.
 */
export const planWorkShownEventPayloadSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    itemId,
    revision,
    agentId,
    workspaceId,
    wait: {
      anyOf: [
        { enum: ["owner", "record", "review", "handed", "approval", "landing"] },
        { type: "null" },
      ],
    },
    occurredAt: timestampSchema,
  },
  required: ["itemId", "revision", "agentId", "workspaceId", "wait"],
} as const;

/**
 * pli_cd30d7e1: a worker's turn ended while commands or subagents it started still run, so rule 2
 * does not read that end as stopped work until they end or the deadline passes. The core writes it;
 * no agent does. The same payload with `ended` set says why the wait ended. IDs, times, and for a
 * `landed` wait the commit only: no command, output, or text.
 */
export const planWorkWaitingEventPayloadSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    itemId,
    agentId,
    workspaceId,
    since: timestampSchema,
    /** The deadline; the writer keeps it within the longest wait after `since`. */
    until: timestampSchema,
    /**
     * Null when the wait began; otherwise what ended it. `met` and `lost` end only a wait the agent
     * handed Lervo (ADR-0730).
     */
    ended: { enum: ["watch", "timeout", "turn", "met", "lost", null] },
    /**
     * When the wait began, the record's revision; when it ended, the revision its own change left,
     * or null when the end changed nothing.
     */
    revision: { anyOf: [revision, { type: "null" }] },
    /** What a wait the agent handed Lervo waits for; absent for the core's own wait (ADR-0730). */
    on: { enum: ["run", "time", "landed"] },
    /** With a `landed` wait only: the commit it waits for the default branch to hold. */
    commit: { type: "string", pattern: "^[a-f0-9]{40,64}$" },
    /** With a `met` or `timeout` end of a `run` wait: the program's exit code, or null. */
    exitCode: { anyOf: [{ type: "integer", minimum: 0, maximum: 255 }, { type: "null" }] },
    /** With a `met` or `timeout` end of a `run` wait: the signal that ended it, or null. */
    signal: { anyOf: [{ type: "string", pattern: "^SIG[A-Z0-9]{1,12}$" }, { type: "null" }] },
    occurredAt: timestampSchema,
  },
  required: [
    "itemId",
    "agentId",
    "workspaceId",
    "since",
    "until",
    "ended",
    "revision",
    "occurredAt",
  ],
} as const;

/**
 * ADR-0789: a head an agent's checkout pushed while the record its turn was for had no result
 * commit, with `landedRevision` null; or that head on the default branch, with `landedRevision` the
 * revision whose call tells the record's holder so. Lervo's pre-push hook names the head and the
 * remote ref; the work room writes both events. A commit and a ref name only: no text.
 */
export const planWorkPushedEventPayloadSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    itemId,
    commit: { type: "string", pattern: "^[a-f0-9]{40,64}$" },
    ref: { type: "string", pattern: "^refs/[!-~]{1,250}$" },
    landedRevision: { anyOf: [revision, { type: "null" }] },
    occurredAt: timestampSchema,
  },
  required: ["itemId", "commit", "ref", "landedRevision", "occurredAt"],
} as const;
