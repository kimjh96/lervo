import { describe, expect, it } from "vitest";

import { RedactionError, sanitizeEventPayload } from "../src/index.js";

describe("event payload privacy boundary", () => {
  it("keeps knowledge-job outcome coordinates without raw review content", () => {
    const payload = {
      completionEventId: "evt_completion01",
      completionEventHash: `sha256:${"a".repeat(64)}`,
      sourceConversationEventId: `cve_${"b".repeat(64)}`,
      jobId: `kjb_${"c".repeat(24)}`,
      agentId: `agt_${"d".repeat(24)}`,
      sourceManifest: { kind: "legacy_unavailable" },
      terminalState: "attention_required",
      attemptCount: 3,
      failureCode: "legacy_source_unavailable",
      knowledgeSnapshotHash: null,
      resolvedAt: "2026-09-23T00:00:00.000Z",
    };
    const result = sanitizeEventPayload("conversation.repository_knowledge.resolved", {
      ...payload,
      sourceText: "private source",
      prompt: "private prompt",
    });
    expect(result.payload).toEqual(payload);
    expect(result.redactions).toEqual([
      { path: "$.sourceText", reason: "not_allowlisted" },
      { path: "$.prompt", reason: "not_allowlisted" },
    ]);
  });

  it("keeps bounded managed conversation-work evidence without raw provider content", () => {
    const payload = {
      sourceConversationEventId: `cve_${"a".repeat(64)}`,
      workerAgentId: `agt_${"b".repeat(24)}`,
      providerSessionDigest: `sha256:${"c".repeat(64)}`,
      requestedModel: "gpt-6-astra",
      requestedReasoningEffort: "medium",
      executionProfile: "routine",
      allocationReason: "profile_preference",
      requestContentHash: `sha256:${"d".repeat(64)}`,
      resultContentHash: `sha256:${"e".repeat(64)}`,
      resultByteCount: 42,
      repositoryRevisionBefore: `sha256:${"f".repeat(64)}`,
      repositoryRevisionAfter: `sha256:${"1".repeat(64)}`,
      changedPaths: ["src/incomplete.ts"],
      changedPathCount: 1,
      workstreamId: `wks_${"2".repeat(24)}`,
      workstreamRevision: 8,
      workstreamSnapshotHash: `sha256:${"3".repeat(64)}`,
      knowledgeDisposition: "current",
      replicaDisposition: "current",
      verificationStatus: "passed",
      completedAt: "2026-09-10T00:00:00.000Z",
    };
    const result = sanitizeEventPayload("conversation.repository_work.completed", {
      ...payload,
      rawPrompt: "private",
      rawResult: "private",
      providerSessionId: "private",
    });
    expect(result.payload).toEqual(payload);
    expect(JSON.stringify(result.payload)).not.toContain("private");
    expect(() =>
      sanitizeEventPayload("conversation.repository_work.completed", {
        ...payload,
        repositoryRevisionAfter: payload.repositoryRevisionBefore,
      }),
    ).toThrowError(expect.objectContaining<Partial<RedactionError>>({ code: "invalid_payload" }));
    expect(
      sanitizeEventPayload("conversation.repository_work.completed", {
        ...payload,
        repositoryRevisionAfter: payload.repositoryRevisionBefore,
        changedPaths: [],
        changedPathCount: 0,
      }).payload,
    ).toEqual({
      ...payload,
      repositoryRevisionAfter: payload.repositoryRevisionBefore,
      changedPaths: [],
      changedPathCount: 0,
    });
    expect(() =>
      sanitizeEventPayload("conversation.repository_work.completed", {
        ...payload,
        knowledgeDisposition: "pending_background",
        sourceManifestContentHash: payload.resultContentHash,
        sourceManifestByteCount: 256,
        changedPathCount: 2,
      }),
    ).toThrowError(expect.objectContaining<Partial<RedactionError>>({ code: "invalid_payload" }));
  });

  it("keeps organization identity coordinates while removing external identifiers", () => {
    const payload = {
      deploymentId: "adep_lervoagent01",
      organizationId: "org_lervo0001",
      teamId: "team_lervo0001",
      projectId: "prj_organization01",
      membershipId: "amem_lervoagent01",
      agentId: `agt_${"a".repeat(24)}`,
      participantId: "ptc_lervoagent01",
      roleId: "developer",
      roleVersion: "1.0.0",
      roleContractHash: `sha256:${"b".repeat(64)}`,
      roleProfileHash: `sha256:${"c".repeat(64)}`,
      providerPolicyHash: `sha256:${"d".repeat(64)}`,
      platform: "discord",
      integrationId: "itg_discord01",
      externalPrincipalHash: `sha256:${"e".repeat(64)}`,
      deploymentConfigHash: `sha256:${"f".repeat(64)}`,
      boundAt: "2026-09-08T00:00:00.000Z",
    };
    const result = sanitizeEventPayload("organization.external_agent.deployment.bound", {
      ...payload,
      applicationId: "private-discord-id",
      botToken: "private-token",
      displayName: "private-name",
    });
    expect(result.payload).toEqual(payload);
    expect(JSON.stringify(result.payload)).not.toContain("private");
    expect(result.redactions).toEqual(
      expect.arrayContaining([
        { path: "$.applicationId", reason: "not_allowlisted" },
        { path: "$.botToken", reason: "not_allowlisted" },
        { path: "$.displayName", reason: "not_allowlisted" },
      ]),
    );
  });

  it("keeps the reviewed policy-seat and durable-agent deliberation binding coordinates", () => {
    const payload = {
      deliberationId: "dlb_participant01",
      deliberationPolicyHash: `sha256:${"1".repeat(64)}`,
      bindingVersion: 2,
      participationAssignmentId: `dpa_${"2".repeat(40)}`,
      policyId: "deliberation_architecture-review",
      organizationId: "org_lervo0001",
      teamId: "team_lervo0001",
      projectId: "prj_organization01",
      channelMembershipId: "cmem_lervoagent01",
      membershipId: "amem_lervoagent01",
      deploymentId: "adep_lervoagent01",
      agentId: `agt_${"3".repeat(24)}`,
      participantId: "ptc_lervoagent01",
      roleId: "architecture_proposer",
      policyRoleId: "architecture_proposer",
      agentRoleId: "product-owner",
      roleVersion: "1.0.0",
      roleContractHash: `sha256:${"4".repeat(64)}`,
      roleProfileHash: `sha256:${"5".repeat(64)}`,
      providerPolicyHash: `sha256:${"6".repeat(64)}`,
      executionRouteHash: `sha256:${"7".repeat(64)}`,
      executionProvider: "codex",
      acceptedAt: "2026-09-18T00:00:00.000Z",
      boundAt: "2026-09-18T00:00:00.000Z",
    } as const;

    expect(
      sanitizeEventPayload("organization.deliberation.participant.bound", payload).payload,
    ).toEqual(payload);
  });

  it("keeps reviewed agent-context coordinates and rejects mismatched CAS identities", () => {
    const payload = {
      contextEntryId: `actx_${"a".repeat(24)}`,
      agentId: `agt_${"b".repeat(24)}`,
      layer: "expertise",
      memoryKind: "expertise",
      subjectKey: "event-contract",
      audience: "agent",
      sensitivity: "internal",
      confidence: "high",
      retrievalDigests: [`sha256:${"1".repeat(64)}`],
      observedAt: "2026-09-08T00:00:00.000Z",
      expiresAt: null,
      reviewBindingVersion: 2,
      source: {
        kind: "artifact",
        sourceId: `art_${"c".repeat(64)}`,
        contentHash: `sha256:${"c".repeat(64)}`,
      },
      summaryArtifactId: `art_${"d".repeat(64)}`,
      summaryContentHash: `sha256:${"d".repeat(64)}`,
      summaryByteCount: 24,
      reviewEventId: `evt_${"e".repeat(32)}`,
      reviewEventHash: `sha256:${"f".repeat(64)}`,
      supersedesContextEntryId: null,
      promotedAt: "2026-09-09T00:00:00.000Z",
    };
    const sanitized = sanitizeEventPayload("agent.context.promoted", {
      ...payload,
      prompt: "private prompt",
    });
    expect(sanitized.payload).toEqual(payload);
    expect(sanitized.redactions).toEqual([{ path: "$.prompt", reason: "not_allowlisted" }]);
    expect(() =>
      sanitizeEventPayload("agent.context.promoted", {
        ...payload,
        summaryArtifactId: `art_${"0".repeat(64)}`,
      }),
    ).toThrowError(expect.objectContaining<Partial<RedactionError>>({ code: "invalid_payload" }));
  });

  it("retains the bounded replacement coordinate for pattern supersession", () => {
    const payload = {
      transitionId: `dptr_${"a".repeat(24)}`,
      patternId: `pattern_${"b".repeat(24)}`,
      fromState: "reviewed",
      toState: "superseded",
      candidateArtifactId: `art_${"c".repeat(64)}`,
      candidateContentHash: `sha256:${"c".repeat(64)}`,
      reviewArtifactId: `art_${"d".repeat(64)}`,
      reviewContentHash: `sha256:${"d".repeat(64)}`,
      supersededByPatternId: `pattern_${"e".repeat(24)}`,
      targetKind: "portable_skill",
      approvalHash: `sha256:${"f".repeat(64)}`,
      occurredAt: "2026-09-05T00:00:00.000Z",
    };

    expect(sanitizeEventPayload("development.pattern.transitioned", payload)).toEqual({
      payload,
      redactions: [],
    });
  });

  it("keeps bounded effect coordinates while excluding adapter-private evidence", () => {
    const payload = {
      comparisonId: `iecomparison_${"a".repeat(24)}`,
      patternId: `pattern_${"b".repeat(24)}`,
      protocolId: `ieprotocol_${"c".repeat(24)}`,
      comparisonPlanId: `ieplan_${"d".repeat(24)}`,
      comparisonArtifactId: `art_${"e".repeat(64)}`,
      comparisonArtifactHash: `sha256:${"e".repeat(64)}`,
      registrationEventId: `evt_${"f".repeat(32)}`,
      promotionEventId: `evt_${"1".repeat(32)}`,
      targetContentHash: `sha256:${"2".repeat(64)}`,
      adapterId: "iobs_repository_metrics",
      adapterVersion: "1.0.0",
      adapterDescriptorHash: `sha256:${"3".repeat(64)}`,
      treatmentWindowHash: `sha256:${"4".repeat(64)}`,
      treatmentObservationHash: `sha256:${"5".repeat(64)}`,
      overall: "mixed_or_unfavorable_observation",
      attribution: "unestablished",
      rollbackDisposition: "review_required",
      metricCount: 2,
      observedAt: "2026-09-02T00:00:00.000Z",
    };
    expect(
      sanitizeEventPayload("development.pattern.effect.observed", {
        ...payload,
        rawEvidence: "private provider-native evidence",
      }),
    ).toMatchObject({ payload, redactions: [{ path: "$.rawEvidence" }] });
  });

  it("keeps bounded foundation observations and rejects contradictory resource counters", () => {
    const payload = {
      workId: `wrk_${"a".repeat(24)}`,
      resourceObservationId: `ruo_${"b".repeat(24)}`,
      sourceCoordinateDigest: `sha256:${"c".repeat(64)}`,
      scope: "primary_provider",
      source: "provider_reported",
      accountingMode: "turn_cumulative",
      accountingDescriptorHash: `sha256:${"d".repeat(64)}`,
      modelIdentity: {
        provider: "codex",
        requestedModel: "codex-requested",
        answerModel: "codex-observed",
        observedModelIds: ["codex-observed"],
        answerModelEvidence: "thread_start",
        unavailableReason: null,
      },
      status: "observed",
      usage: {
        inputTokens: 100,
        cachedInputTokens: 20,
        outputTokens: 10,
        reasoningOutputTokens: 5,
        totalTokens: 110,
        contextWindow: null,
      },
      reasonCode: null,
    };
    expect(
      sanitizeEventPayload("resource.usage.recorded", {
        ...payload,
        providerResponse: "private native response",
      }),
    ).toMatchObject({ payload, redactions: [{ path: "$.providerResponse" }] });
    expect(() =>
      sanitizeEventPayload("resource.usage.recorded", {
        ...payload,
        usage: { ...payload.usage, totalTokens: 111 },
      }),
    ).toThrowError(expect.objectContaining<Partial<RedactionError>>({ code: "invalid_payload" }));
  });

  it("keeps exact activation evidence while excluding provider configuration and credentials", () => {
    const payload = {
      capabilityId: "research/search",
      capabilityKind: "mcp_server",
      version: "1.0.0",
      contentHash: `sha256:${"a".repeat(64)}`,
      adapterId: "lervo/codex",
      providerSessionId: "thread-1",
      evidence: "mcp_connected",
      activationDigest: `sha256:${"b".repeat(64)}`,
    };
    const result = sanitizeEventPayload("capability.activated", {
      ...payload,
      command: "private command",
      url: "https://private.example/",
      credentialNames: ["PRIVATE_TOKEN"],
      credentialValue: "private secret",
    });
    expect(result.payload).toEqual(payload);
    expect(JSON.stringify(result.payload)).not.toContain("private");
    expect(result.redactions).toEqual(
      expect.arrayContaining([
        { path: "$.command", reason: "not_allowlisted" },
        { path: "$.url", reason: "not_allowlisted" },
        { path: "$.credentialNames", reason: "not_allowlisted" },
        { path: "$.credentialValue", reason: "not_allowlisted" },
      ]),
    );
  });

  it("keeps versioned role bindings while excluding role source and profile content", () => {
    const payload = {
      agentId: `agt_${"a".repeat(24)}`,
      roleId: "legal-researcher",
      roleVersion: "1.0.0",
      roleContractHash: `sha256:${"b".repeat(64)}`,
      roleProfileHash: `sha256:${"c".repeat(64)}`,
      capabilityHash: `sha256:${"d".repeat(64)}`,
      provider: "any",
      parentAgentId: null,
      delegationDepth: 0,
    };
    const result = sanitizeEventPayload("agent.registered", {
      ...payload,
      sourcePath: ".lervo/roles/legal-researcher.json",
      description: "private role prose",
    });
    expect(result.payload).toEqual(payload);
    expect(JSON.stringify(result.payload)).not.toContain("private");
    expect(JSON.stringify(result.payload)).not.toContain(".lervo/roles");
  });

  it("keeps exact agent role-transition coordinates without role or capability bodies", () => {
    const payload = {
      changeKind: "role_binding",
      agentId: `agt_${"a".repeat(24)}`,
      previousDisplayName: "Tarin",
      displayName: "Tarin",
      displayNameSource: "explicit",
      previousRoleId: "developer",
      previousRoleVersion: "1.0.0",
      previousRoleContractHash: `sha256:${"b".repeat(64)}`,
      previousRoleProfileHash: `sha256:${"c".repeat(64)}`,
      roleId: "ceo",
      roleVersion: "1.0.0",
      roleContractHash: `sha256:${"d".repeat(64)}`,
      roleProfileHash: `sha256:${"e".repeat(64)}`,
      capabilityHash: `sha256:${"f".repeat(64)}`,
      revision: 3,
    };
    const result = sanitizeEventPayload("agent.identity.changed", {
      ...payload,
      sourcePath: ".lervo/roles/ceo.json",
      profile: { description: "private role prose" },
    });
    expect(result.payload).toEqual(payload);
    expect(JSON.stringify(result.payload)).not.toContain("private");
    expect(JSON.stringify(result.payload)).not.toContain(".lervo/roles");
  });

  it("keeps an agent image change's hashes and drops the image itself", () => {
    const payload = {
      changeKind: "mark",
      agentId: `agt_${"a".repeat(24)}`,
      previousMarkSha256: null,
      markSha256: "b".repeat(64),
      revision: 2,
    };
    const result = sanitizeEventPayload("agent.identity.changed", {
      ...payload,
      data: "private image bytes",
    });
    expect(result.payload).toEqual(payload);
  });

  it("keeps assignment role-binding migration coordinates without task or role prose", () => {
    const payload = {
      assignmentId: `asn_${"a".repeat(24)}`,
      previousRoleVersion: "1.0.0",
      previousRoleContractHash: `sha256:${"b".repeat(64)}`,
      previousRequiredCapabilityHash: `sha256:${"d".repeat(64)}`,
      roleId: "developer",
      roleVersion: "1.0.0",
      roleContractHash: `sha256:${"c".repeat(64)}`,
      requiredCapabilityHash: `sha256:${"e".repeat(64)}`,
      revision: 4,
    };
    const result = sanitizeEventPayload("assignment.role.binding.changed", {
      ...payload,
      task: "private assignment prose",
      profile: { description: "private role prose" },
    });
    expect(result.payload).toEqual(payload);
    expect(JSON.stringify(result.payload)).not.toContain("private");
  });

  it("keeps managed profile activation coordinates without role or provider bodies", () => {
    const payload = {
      activationId: `rpact_${"a".repeat(24)}`,
      provider: "codex",
      roleId: "evidence-developer",
      roleVersion: "1.0.0",
      roleContractHash: `sha256:${"b".repeat(64)}`,
      roleProfileHash: `sha256:${"c".repeat(64)}`,
      runtimeProfileHash: `sha256:${"d".repeat(64)}`,
      sourceKind: "repository",
      activatedAt: "2026-09-06T00:00:00.000Z",
    };
    const result = sanitizeEventPayload("role.profile.activated", {
      ...payload,
      profile: { description: "private role prose" },
      providerOutput: "private provider output",
      sourcePath: ".lervo/roles/evidence-developer.json",
    });
    expect(result.payload).toEqual(payload);
    expect(JSON.stringify(result.payload)).not.toContain("private");
    expect(JSON.stringify(result.payload)).not.toContain(".lervo/roles");
  });

  it("keeps root-agent liveness coordinates while excluding raw runtime details", () => {
    const payload = {
      agentId: `agt_${"a".repeat(24)}`,
      agentRevision: 3,
      reportingProvider: "codex",
      providerSessionDigest: `sha256:${"b".repeat(64)}`,
      observedAt: "2026-09-05T00:00:00.000Z",
    };
    const result = sanitizeEventPayload("agent.liveness.observed", {
      ...payload,
      providerSessionId: "ses_private_runtime_01",
      processId: 123,
      command: "private command",
    });
    expect(result.payload).toEqual(payload);
    expect(JSON.stringify(result.payload)).not.toContain("private");
    expect(result.redactions).toEqual(
      expect.arrayContaining([
        { path: "$.providerSessionId", reason: "not_allowlisted" },
        { path: "$.processId", reason: "not_allowlisted" },
        { path: "$.command", reason: "not_allowlisted" },
      ]),
    );
  });

  it("keeps provider-process state while excluding native and raw session details", () => {
    const payload = {
      adapterId: "lervo/codex",
      providerSessionDigest: `sha256:${"b".repeat(64)}`,
      phase: "session_started",
      status: "running",
      evidence: "owned_process_state",
      observedAt: "2026-09-05T00:00:00.000Z",
      releasesAgentAuthority: false,
      releasesAssignmentAuthority: false,
      provesWorkProgress: false,
    };
    const result = sanitizeEventPayload("provider.process.observed", {
      ...payload,
      providerSessionId: "private-provider-session",
      processId: 123,
      command: "private command",
      error: "private error",
    });
    expect(result.payload).toEqual(payload);
    expect(JSON.stringify(result.payload)).not.toContain("private");
    expect(result.redactions).toEqual(
      expect.arrayContaining([
        { path: "$.providerSessionId", reason: "not_allowlisted" },
        { path: "$.processId", reason: "not_allowlisted" },
        { path: "$.command", reason: "not_allowlisted" },
        { path: "$.error", reason: "not_allowlisted" },
      ]),
    );
  });

  it("keeps bounded routine provenance while excluding template and trigger bodies", () => {
    const payload = {
      assignmentId: `asn_${"a".repeat(24)}`,
      taskType: "implementation",
      roleId: "developer",
      roleVersion: "1.0.0",
      roleContractHash: `sha256:${"b".repeat(64)}`,
      requiredCapabilityHash: `sha256:${"c".repeat(64)}`,
      routineId: "change.review",
      routineTemplateVersion: "1.0.0",
      routineTemplateHash: `sha256:${"d".repeat(64)}`,
      routineInvocationId: `rin_${"e".repeat(24)}`,
      routineTriggerKind: "manual",
      routineTriggerDigest: `sha256:${"f".repeat(64)}`,
      routineNodeKey: "implement",
      priority: 50,
      dependencyIds: [],
      expectedPathDigest: `sha256:${"1".repeat(64)}`,
      acceptanceDigest: `sha256:${"2".repeat(64)}`,
      verificationDigest: `sha256:${"3".repeat(64)}`,
      approvalDigest: `sha256:${"4".repeat(64)}`,
      workstreamId: `wks_${"5".repeat(24)}`,
    };
    const result = sanitizeEventPayload("assignment.created", {
      ...payload,
      acceptanceCriteria: ["private acceptance"],
      expectedPaths: ["private/path.ts"],
      triggerRequest: "private trigger",
      idempotencyKey: "private key",
    });
    expect(result.payload).toEqual(payload);
    expect(JSON.stringify(result.payload)).not.toContain("private");
  });

  it("keeps complete knowledge-job coordinates but never source paths or bodies", () => {
    const payload = {
      assignmentId: `asn_${"a".repeat(24)}`,
      knowledgeJobContractVersion: 1,
      knowledgeJobId: `kjb_${"b".repeat(24)}`,
      knowledgeCompletionEventId: "evt_knowledge_completion_001",
      knowledgeCompletionEventHash: `sha256:${"c".repeat(64)}`,
      knowledgeSourceConversationEventId: `cve_${"d".repeat(64)}`,
      knowledgeSourceManifestHash: `sha256:${"e".repeat(64)}`,
      knowledgeAgentId: `agt_${"f".repeat(24)}`,
      accessMode: "read_only",
    };
    const result = sanitizeEventPayload("assignment.created", {
      ...payload,
      sourcePath: "private/path.md",
      sourceBody: "private source",
    });
    expect(result.payload).toEqual(payload);
    expect(result.redactions).toEqual(
      expect.arrayContaining([
        { path: "$.sourcePath", reason: "not_allowlisted" },
        { path: "$.sourceBody", reason: "not_allowlisted" },
      ]),
    );
    expect(() =>
      sanitizeEventPayload("assignment.created", {
        ...payload,
        knowledgeCompletionEventHash: "bad",
      }),
    ).toThrow();
    expect(() =>
      sanitizeEventPayload("assignment.created", {
        ...payload,
        knowledgeSourceManifestHash: undefined,
      }),
    ).toThrow();
    expect(() =>
      sanitizeEventPayload("assignment.created", { ...payload, accessMode: "read_write" }),
    ).toThrow();
    expect(() =>
      sanitizeEventPayload("assignment.claimed", {
        assignmentId: payload.assignmentId,
        accessMode: "read_write",
      }),
    ).toThrow();
  });

  it("keeps bounded topology coordinates while excluding reviewed node content", () => {
    const payload = {
      assignmentId: `asn_${"a".repeat(24)}`,
      taskType: "review.left",
      roleId: "developer",
      roleVersion: "1.0.0",
      roleContractHash: `sha256:${"b".repeat(64)}`,
      requiredCapabilityHash: null,
      topologyContractVersion: 2,
      topologyChangeId: `gtc_${"c".repeat(24)}`,
      topologyChangeKey: "parallel_review",
      topologyRequestHash: `sha256:${"d".repeat(64)}`,
      topologyPlanId: `gtp_${"e".repeat(24)}`,
      topologyApprovalHash: `sha256:${"f".repeat(64)}`,
      topologyReviewerIdDigest: `sha256:${"1".repeat(64)}`,
      topologyExpectedNodeCount: 3,
      topologyNodeSetHash: `sha256:${"2".repeat(64)}`,
      topologyNodeKey: "left",
      initialStatus: "blocked",
      priority: 50,
      dependencyIds: [],
      expectedPathDigest: `sha256:${"3".repeat(64)}`,
      acceptanceDigest: `sha256:${"4".repeat(64)}`,
      verificationDigest: `sha256:${"5".repeat(64)}`,
      approvalDigest: `sha256:${"6".repeat(64)}`,
      workstreamId: `wks_${"7".repeat(24)}`,
    };
    const result = sanitizeEventPayload("assignment.created", {
      ...payload,
      reviewerId: "private reviewer",
      acceptanceCriteria: ["private acceptance"],
      expectedPaths: ["private/path.ts"],
    });
    expect(result.payload).toEqual(payload);
    expect(JSON.stringify(result.payload)).not.toContain("private");
  });

  it("separates reviewed-message route provenance from explicit acknowledgement evidence", () => {
    const route = sanitizeEventPayload("assignment.handoff.recorded", {
      assignmentId: `asn_${"a".repeat(24)}`,
      handoffId: `hnd_${"b".repeat(24)}`,
      fromAgentId: `agt_${"c".repeat(24)}`,
      toAgentId: `agt_${"d".repeat(24)}`,
      requestDigest: `sha256:${"e".repeat(64)}`,
      artifactIds: ["art_direct_message_01"],
      artifactHashes: [`sha256:${"f".repeat(64)}`],
      contextEvidenceEventIds: [],
      triggerKind: "reviewed_direct_message",
      triggerAdapterId: "lervo/reviewed-message-file",
      triggerAdapterVersion: "1.0.0",
      triggerDescriptorHash: `sha256:${"1".repeat(64)}`,
      triggerSourceEventId: `cve_${"2".repeat(64)}`,
      triggerSourceEventKeyHash: `sha256:${"3".repeat(64)}`,
      messageBody: "private message",
      nativeConversationId: "private native ID",
    });
    expect(route.payload).toMatchObject({
      triggerKind: "reviewed_direct_message",
      triggerSourceEventId: `cve_${"2".repeat(64)}`,
    });
    expect(JSON.stringify(route.payload)).not.toContain("private");

    const acknowledgement = sanitizeEventPayload("assignment.handoff.acknowledged", {
      assignmentId: `asn_${"a".repeat(24)}`,
      handoffId: `hnd_${"b".repeat(24)}`,
      recipientAgentId: `agt_${"d".repeat(24)}`,
      acknowledgedAt: "2026-09-05T00:03:00.000Z",
      assignmentRevision: 4,
      deliveryReceipt: "not acknowledgement evidence",
      actionResult: "not acknowledgement evidence",
    });
    expect(acknowledgement.payload).toEqual({
      assignmentId: `asn_${"a".repeat(24)}`,
      handoffId: `hnd_${"b".repeat(24)}`,
      recipientAgentId: `agt_${"d".repeat(24)}`,
      acknowledgedAt: "2026-09-05T00:03:00.000Z",
      assignmentRevision: 4,
    });
  });

  it("keeps immutable terminal observations valid across additive coordinate revisions", () => {
    const prepared = {
      observationId: "tobs_context_01234567",
      executionMode: "unmanaged",
      providerSessionDigest: `sha256:${"a".repeat(64)}`,
      providerTurnDigest: null,
      sourceSnapshotId: `ksnap_${"b".repeat(24)}`,
      queryDigest: `sha256:${"c".repeat(64)}`,
      contextHash: `sha256:${"d".repeat(64)}`,
      recommendationCount: 0,
      loadedDocuments: [],
    };
    const observed = {
      observationId: "tobs_turn_0123456789",
      contextEventId: "evt_context_01234567",
      referenceEventIds: [],
      referenceCount: 0,
      referenceTelemetry: "unavailable",
      lifecycleStatus: "current",
      completionResult: "allowed",
      providerSessionDigest: `sha256:${"e".repeat(64)}`,
      providerTurnDigest: null,
    };

    expect(sanitizeEventPayload("terminal.context.prepared", prepared).payload).toEqual(prepared);
    const withDurableInstruction = {
      ...prepared,
      durableInstructionStatus: "ignored",
      durableInstructionRuleId: null,
      durableInstructionTargetPath: null,
      durableInstructionReasonIds: ["semantic_resolution_failed"],
    };
    expect(
      sanitizeEventPayload("terminal.context.prepared", {
        ...withDurableInstruction,
        normalizedRuleText: "private normalized rule",
      }).payload,
    ).toEqual(withDurableInstruction);
    const historicalGrounded = {
      ...prepared,
      requestDigest: `sha256:${"2".repeat(64)}`,
      groundingStatus: "abstain",
      groundingWorkflowId: null,
      groundingSourceClasses: [],
      groundingSubjectIds: [],
      groundingProviderIds: [],
      groundingReasons: ["semantic_resolution_failed"],
      selectionStatus: "not_selected",
      loadingStatus: "not_run",
      hookPreparationStatus: "observed",
      providerInjectionStatus: "unobserved",
      providerUseStatus: "unknown",
    };
    expect(sanitizeEventPayload("terminal.context.prepared", historicalGrounded).payload).toEqual(
      historicalGrounded,
    );
    const currentPrepared = {
      ...withDurableInstruction,
      repositoryRevision: `sha256:${"1".repeat(64)}`,
      requestDigest: `sha256:${"2".repeat(64)}`,
      queryProjectionReceipt: {
        schemaVersion: 1,
        receiptId: `sqproj_${"3".repeat(24)}`,
        stageId: "query_projection",
        projector: {
          id: "provider_query_projection.codex",
          version: 1,
          buildId: `sqbuild_${"4".repeat(24)}`,
        },
        requestDigest: `sha256:${"2".repeat(64)}`,
        contextDigest: `sha256:${"5".repeat(64)}`,
        projectorResultDigest: `sha256:${"6".repeat(64)}`,
        requestedLanguage: "en",
        limits: { maximumQueries: 8, maximumQueryCharacters: 500 },
        projectedQueryCount: 1,
        projectedQueryDigest: `sha256:${"7".repeat(64)}`,
        durationMs: 100,
        status: "completed",
        usage: {
          inputTokens: 100,
          cachedInputTokens: 20,
          outputTokens: 10,
          reasoningOutputTokens: 5,
          totalTokens: 110,
          contextWindow: 258_400,
        },
        privacy: {
          requestText: "excluded",
          contextText: "excluded",
          projectedQueryText: "excluded",
        },
      },
      groundingStatus: "abstain",
      groundingWorkflowId: null,
      groundingSourceClasses: [],
      groundingSubjectIds: [],
      groundingProviderIds: [],
      groundingReasons: ["semantic_resolution_failed"],
      selectionStatus: "selected",
      loadingStatus: "observed",
      hookPreparationStatus: "observed",
      providerInjectionStatus: "unobserved",
      providerUseStatus: "unknown",
      workstreamId: null,
      workstreamRevision: null,
      workstreamSnapshotHash: null,
      workstreamScope: null,
      workstreamDeliveredByteCount: null,
      workspaceExecutionKind: null,
      workspaceId: null,
      workspaceGeneration: null,
      workspaceRevision: null,
      assignmentId: null,
      leaseGeneration: null,
      writerSessionId: null,
    };
    const sanitizedCurrent = sanitizeEventPayload("terminal.context.prepared", {
      ...currentPrepared,
      queryProjectionReceipt: {
        ...currentPrepared.queryProjectionReceipt,
        usage: {
          ...currentPrepared.queryProjectionReceipt.usage,
          accessToken: "private credential",
        },
      },
    });
    expect(sanitizedCurrent.payload).toEqual(currentPrepared);
    expect(sanitizedCurrent.redactions).toContainEqual({
      path: "$.queryProjectionReceipt.usage.accessToken",
      reason: "sensitive_key",
    });
    expect(sanitizeEventPayload("terminal.turn.observed", observed).payload).toEqual(observed);
    expect(() =>
      sanitizeEventPayload("terminal.context.prepared", {
        ...prepared,
        workstreamId: null,
      }),
    ).toThrowError(expect.objectContaining<Partial<RedactionError>>({ code: "invalid_payload" }));
    expect(() =>
      sanitizeEventPayload("terminal.context.prepared", {
        ...prepared,
        durableInstructionStatus: "ignored",
      }),
    ).toThrowError(expect.objectContaining<Partial<RedactionError>>({ code: "invalid_payload" }));
    expect(() =>
      sanitizeEventPayload("terminal.context.prepared", {
        ...prepared,
        queryProjectionReceipt: currentPrepared.queryProjectionReceipt,
      }),
    ).toThrowError(expect.objectContaining<Partial<RedactionError>>({ code: "invalid_payload" }));
    expect(() =>
      sanitizeEventPayload("terminal.turn.observed", {
        ...observed,
        repositoryChanged: false,
      }),
    ).toThrowError(expect.objectContaining<Partial<RedactionError>>({ code: "invalid_payload" }));
  });

  it("keeps bounded unmanaged coordinates while excluding provider text", () => {
    const result = sanitizeEventPayload("terminal.context.prepared", {
      observationId: "tobs_context_01234567",
      executionMode: "unmanaged",
      providerSessionDigest: `sha256:${"a".repeat(64)}`,
      providerTurnDigest: null,
      sourceSnapshotId: `ksnap_${"b".repeat(24)}`,
      repositoryRevision: `sha256:${"9".repeat(64)}`,
      queryDigest: `sha256:${"c".repeat(64)}`,
      contextHash: `sha256:${"d".repeat(64)}`,
      recommendationCount: 1,
      loadedDocuments: [
        {
          conceptId: `concept_${"e".repeat(24)}`,
          path: "docs/knowledge/cache.md",
          contentHash: `sha256:${"f".repeat(64)}`,
          scope: "full",
          deliveredByteCount: 42,
          assurance: "human_reviewed",
          freshness: "current",
        },
      ],
      workstreamId: null,
      workstreamRevision: null,
      workstreamSnapshotHash: null,
      workstreamScope: null,
      workstreamDeliveredByteCount: null,
      prompt: "private prompt text",
      lastAssistantMessage: "private completion text",
      providerSessionId: "private-provider-session",
    });
    expect(result.payload).toMatchObject({ executionMode: "unmanaged", recommendationCount: 1 });
    expect(JSON.stringify(result.payload)).not.toContain("private");
    expect(result.redactions).toEqual(
      expect.arrayContaining([
        { path: "$.prompt", reason: "not_allowlisted" },
        { path: "$.lastAssistantMessage", reason: "not_allowlisted" },
        { path: "$.providerSessionId", reason: "not_allowlisted" },
      ]),
    );
  });

  it("stores only content-addressed workstream coordinates", () => {
    const snapshotHash = `sha256:${"a".repeat(64)}`;
    const sourceHash = `sha256:${"b".repeat(64)}`;
    const payload = {
      workstreamId: `wks_${"c".repeat(24)}`,
      revision: 1,
      status: "active",
      changeKind: "legacy_handoff_migration",
      snapshotArtifactId: `art_${"a".repeat(64)}`,
      snapshotContentHash: snapshotHash,
      previousSnapshotContentHash: null,
      sourceArtifactId: `art_${"b".repeat(64)}`,
      sourceContentHash: sourceHash,
      recordedAt: "2026-08-24T00:00:00.000Z",
    };
    expect(
      sanitizeEventPayload("workstream.snapshot.recorded", {
        ...payload,
        objective: "private objective",
      }).payload,
    ).toEqual(payload);
    expect(() =>
      sanitizeEventPayload("workstream.snapshot.recorded", {
        ...payload,
        snapshotArtifactId: `art_${"d".repeat(64)}`,
      }),
    ).toThrowError(expect.objectContaining<Partial<RedactionError>>({ code: "invalid_payload" }));
  });

  it("keeps only bounded agent-declared terminal disposition coordinates", () => {
    const payload = {
      declarationId: "tdecl_0123456789abcdef",
      contextEventId: "evt_context_01234567",
      repositoryRevision: `sha256:${"a".repeat(64)}`,
      taskMode: "change",
      canonicalizationDisposition: "canonical_sources_updated",
      knowledgeDisposition: "refreshed",
      deliberationDisposition: "not_requested",
      deliberationId: null,
      declaredAt: "2026-08-24T00:00:00.000Z",
    };
    const result = sanitizeEventPayload("terminal.turn.declared", {
      ...payload,
      summary: "private provider prose",
    });
    expect(result.payload).toEqual(payload);
    expect(JSON.stringify(result.payload)).not.toContain("private");
  });

  it("keeps repository reconciliation review coordinates without reviewer identity", () => {
    const hash = `sha256:${"a".repeat(64)}`;
    const payload = {
      compilationId: `kcomp_${"b".repeat(24)}`,
      candidateArtifactHash: `sha256:${"c".repeat(64)}`,
      reconciliationPlanId: `krecon_${"d".repeat(24)}`,
      sourceSnapshotId: `ksnap_${"e".repeat(24)}`,
      registryDigest: `sha256:${"f".repeat(64)}`,
      reviewId: `krvw_${"1".repeat(24)}`,
      reviewArtifactId: `art_${"a".repeat(64)}`,
      reviewArtifactHash: hash,
      decision: "approved",
      policyId: "knowledge_semantic_review.default",
      policyVersion: `sha256:${"2".repeat(64)}`,
      itemApprovalDigest: `sha256:${"5".repeat(64)}`,
      acceptedDispositionIds: [`kdisp_${"3".repeat(24)}`],
      skippedDispositionIds: [`kdisp_${"4".repeat(24)}`],
      dispositionListTruncated: false,
      dispositionCount: 2,
      reviewedAt: "2026-08-22T00:00:00.000Z",
    };
    const result = sanitizeEventPayload("knowledge.reconciliation.reviewed", {
      ...payload,
      reviewerId: "private.human",
      prompt: "private",
    });
    expect(result.payload).toEqual(payload);
    expect(result.payload).not.toHaveProperty("reviewerId");
    expect(() =>
      sanitizeEventPayload("knowledge.reconciliation.reviewed", {
        ...payload,
        reviewArtifactId: `art_${"9".repeat(64)}`,
      }),
    ).toThrowError(expect.objectContaining<Partial<RedactionError>>({ code: "invalid_payload" }));
  });

  it("binds run completion to provider and verification result artifacts", () => {
    const completed = {
      resultDigest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      artifactIds: [
        "art_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "art_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      ],
      verificationStatus: "passed",
    };
    expect(sanitizeEventPayload("run.completed", completed).payload).toEqual(completed);
    expect(() =>
      sanitizeEventPayload("run.completed", {
        ...completed,
        artifactIds: completed.artifactIds.slice(1),
      }),
    ).toThrowError(
      expect.objectContaining<Partial<RedactionError>>({
        code: "invalid_payload",
      }),
    );
    expect(() =>
      sanitizeEventPayload("run.completed", {
        ...completed,
        verificationStatus: "not_run",
      }),
    ).toThrowError(
      expect.objectContaining<Partial<RedactionError>>({
        code: "invalid_payload",
      }),
    );
  });

  it("removes separator, camelCase, and compatibility-form secret keys", () => {
    const result = sanitizeEventPayload("adapter.started", {
      adapterId: "lervo/codex",
      adapterVersion: "1",
      providerSessionId: "session-1",
      executionMode: "read_only",
      capabilities: {
        api_key: "secret-1",
        apiKey: "secret-2",
        rawPrompt: "secret-3",
        accessToken: "secret-4",
        secretToken: "secret-5",
        cookieValue: "secret-6",
        authorizationHeader: "secret-7",
        passwordHash: "secret-8",
        credentialValue: "secret-9",
        ｐａｓｓｗｏｒｄ: "secret-10",
        toolCalls: "supported",
      },
    });

    expect(result.payload).toEqual({
      adapterId: "lervo/codex",
      adapterVersion: "1",
      providerSessionId: "session-1",
      executionMode: "read_only",
      capabilities: { toolCalls: "supported" },
    });
    expect(JSON.stringify(result.payload)).not.toContain("secret-");
    expect(result.redactions.filter((record) => record.reason === "sensitive_key")).toHaveLength(
      10,
    );
  });

  it("rejects cyclic payloads instead of partially storing them", () => {
    const capabilities: Record<string, unknown> = { toolCalls: "supported" };
    capabilities.self = capabilities;

    expect(() =>
      sanitizeEventPayload("adapter.started", {
        adapterId: "lervo/codex",
        adapterVersion: "1",
        providerSessionId: "session-1",
        capabilities,
      }),
    ).toThrowError(expect.objectContaining<Partial<RedactionError>>({ code: "cyclic_payload" }));
  });

  it("rejects non-finite numbers and class instances", () => {
    expect(() =>
      sanitizeEventPayload("tool.called", {
        toolName: "exec",
        durationMs: Number.NaN,
      }),
    ).toThrowError(expect.objectContaining<Partial<RedactionError>>({ code: "non_finite_number" }));

    expect(() =>
      sanitizeEventPayload("adapter.started", {
        adapterId: "lervo/codex",
        adapterVersion: "1",
        providerSessionId: "session-1",
        capabilities: new Date(),
      }),
    ).toThrowError(expect.objectContaining<Partial<RedactionError>>({ code: "unsupported_value" }));
  });

  it("retains the normalized command status without retaining raw command text", () => {
    const result = sanitizeEventPayload("command.executed", {
      commandDigest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      cwdRelative: ".",
      status: "completed",
      exitCode: 0,
      outputDigest: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      durationMs: 15,
      command: "cat .env",
    });

    expect(result.payload).toEqual({
      commandDigest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      cwdRelative: ".",
      status: "completed",
      exitCode: 0,
      outputDigest: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      durationMs: 15,
    });
    expect(JSON.stringify(result.payload)).not.toContain("cat .env");
  });

  it("keeps E2 and E3 evidence receipt coordinates without document content", () => {
    const knowledgeContext = {
      conceptId: `concept_${"1".repeat(24)}`,
      assurance: "human_reviewed",
      freshness: "current",
      sourceSnapshotId: `ksnap_${"2".repeat(24)}`,
      impactReportId: `kimpact_${"3".repeat(24)}`,
    };
    const loaded = sanitizeEventPayload("document.loaded", {
      evidenceReceiptId: "ctx_loaded_00000001",
      documentId: "doc_context_00000001",
      contentHash: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      byteCount: 42,
      scope: { mode: "full" },
      sourceRevision: "fixture-v1",
      knowledgeContext,
      documentBody: "private body",
    });
    const injected = sanitizeEventPayload("context.injected", {
      receiptId: "ctx_adapter_00000001",
      evidenceReceiptIds: ["ctx_injected_000001"],
      envelopeId: "env-context-1",
      documentIds: ["doc_context_00000001"],
      targetTurnId: "turn-context-1",
      contextGeneration: 0,
      rawContent: "private body",
    });

    expect(loaded.payload.evidenceReceiptId).toBe("ctx_loaded_00000001");
    expect(loaded.payload.knowledgeContext).toEqual(knowledgeContext);
    expect(injected.payload.evidenceReceiptIds).toEqual(["ctx_injected_000001"]);
    expect(JSON.stringify([loaded.payload, injected.payload])).not.toContain("private body");
  });

  it("keeps managed E4 bindings without provider result or document bodies", () => {
    const contentHash = `sha256:${"a".repeat(64)}`;
    const result = sanitizeEventPayload("adapter.result.captured", {
      adapterId: "lervo/codex",
      providerSessionId: "provider-session-1",
      targetTurnId: "target-turn-1",
      providerTurnId: "provider-turn-1",
      modelIdentity: {
        provider: "codex",
        requestedModel: "codex-requested",
        answerModel: "codex-observed",
        observedModelIds: ["codex-observed"],
        answerModelEvidence: "thread_start",
        unavailableReason: null,
      },
      resultDigest: `sha256:${"b".repeat(64)}`,
      byteCount: 42,
      mediaType: "text/markdown; charset=utf-8",
      referenceTelemetry: "supported",
      content: "private provider response",
    });
    const reference = sanitizeEventPayload("context.referenced", {
      evidenceReceiptId: "ctx_reference_0000001",
      injectedEvidenceReceiptId: "ctx_injected_00000001",
      adapterReceiptId: "ctx_adapter_00000001",
      sourceEventId: "evt_result_00000001",
      documentId: "doc_context_00000001",
      contentHash,
      scope: { kind: "full" },
      provider: "codex",
      providerSessionId: "provider-session-1",
      targetTurnId: "target-turn-1",
      providerTurnId: "provider-turn-1",
      contextGeneration: 0,
      referenceKind: "output_citation",
      citation: `lervo-e4:doc_context_00000001:${contentHash}`,
      documentBody: "private document body",
    });

    expect(result.payload).not.toHaveProperty("content");
    expect(reference.payload).not.toHaveProperty("documentBody");
    expect(reference.payload).toMatchObject({
      documentId: "doc_context_00000001",
      contentHash,
      referenceKind: "output_citation",
    });
    expect(JSON.stringify([result.payload, reference.payload])).not.toContain("private");
  });

  it("keeps bounded search recommendation evidence without query or source path", () => {
    const recommendation = {
      recommendationId: "srec_aaaaaaaaaaaaaaaaaaaaaaaa",
      batchId: "srb_bbbbbbbbbbbbbbbbbbbbbbbb",
      sourceAttemptId: "sat_cccccccccccccccccccccccc",
      engineId: "lexical",
      engineVersion: 2,
      selectionTransitionId: null,
      productQualificationId: "spqual_aaaaaaaaaaaaaaaaaaaaaaaa",
      indexId: "sidx_dddddddddddddddddddddddd",
      resultSetHash: `sha256:${"e".repeat(64)}`,
      documentId: "doc_context_00000001",
      sourceContentHash: `sha256:${"f".repeat(64)}`,
      rank: 1,
      score: 12,
      selectionPolicyId: "top_ranked",
      selectionPolicyVersion: 1,
      selectionMaximum: 3,
      knowledgeContext: {
        conceptId: `concept_${"1".repeat(24)}`,
        assurance: "unreviewed",
        freshness: "unknown",
        sourceSnapshotId: `ksnap_${"2".repeat(24)}`,
        impactReportId: `kimpact_${"3".repeat(24)}`,
      },
    };
    const result = sanitizeEventPayload("context.recommended", {
      ...recommendation,
      rawQuery: "private query",
      sourcePath: "private/path.md",
    });

    expect(result.payload).toEqual(recommendation);
    expect(JSON.stringify(result.payload)).not.toContain("private");
    const { sourceAttemptId: _missing, ...incomplete } = recommendation;
    expect(() => sanitizeEventPayload("context.recommended", incomplete)).toThrowError(
      expect.objectContaining<Partial<RedactionError>>({ code: "invalid_payload" }),
    );
    const { selectionTransitionId: _legacyMissing, ...legacyRecommendation } = recommendation;
    expect(sanitizeEventPayload("context.recommended", legacyRecommendation).payload).toEqual(
      legacyRecommendation,
    );
  });

  it("keeps migration hashes but removes reviewer and source path details", () => {
    const result = sanitizeEventPayload("document.migration.applied", {
      planId: "migp_aaaaaaaaaaaaaaaa",
      approvalId: "apr_migration_0001",
      approvalDigest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      beforeLayoutHash: "sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      afterLayoutHash: "sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
      sourceHashes: ["sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"],
      candidateArtifactHashes: [
        "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
      ],
      sidecars: [
        {
          documentId: "doc_readme_000001",
          contentHash: "sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
        },
      ],
      appliedAt: "2026-08-19T02:00:00Z",
      approverId: "private-reviewer",
      sourcePaths: ["README.md"],
      documentBody: "private body",
    });

    expect(result.payload).not.toHaveProperty("approverId");
    expect(result.payload).not.toHaveProperty("sourcePaths");
    expect(result.payload).not.toHaveProperty("documentBody");
    expect(result.payload).toHaveProperty("approvalDigest");
  });

  it("keeps structural migration coordinates without archive or source paths", () => {
    const result = sanitizeEventPayload("document.migration.applied", {
      migrationKind: "legacy_registry_structural",
      planId: "migp_aaaaaaaaaaaaaaaa",
      approvalId: "apr_legacy_000001",
      approvalDigest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      sourceRegistryHash: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      entryArtifactHashes: [
        "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
      ],
      archiveContentHash: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      beforeLayoutHash: "sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
      afterLayoutHash: "sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      sidecars: [],
      appliedAt: "2026-08-19T05:00:00Z",
      archivePath: ".lervo/archive/private.yaml",
      sourcePath: ".lervo/documents.yaml",
      approverId: "private-reviewer",
    });

    expect(result.payload).toMatchObject({
      migrationKind: "legacy_registry_structural",
      sourceRegistryHash: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    });
    expect(result.payload).not.toHaveProperty("archivePath");
    expect(result.payload).not.toHaveProperty("sourcePath");
    expect(result.payload).not.toHaveProperty("approverId");
  });

  it("keeps identity migration proof without repository or document details", () => {
    const result = sanitizeEventPayload("project.identity.migrated", {
      planId: "idm_0123456789abcdef0123456789abcdef",
      sourceTreeHash: `sha256:${"a".repeat(64)}`,
      preservedEventCount: 12,
      preservedEventHeadHash: `sha256:${"b".repeat(64)}`,
      verifiedCasObjectCount: 4,
      documentDisposition: "archive_previous_metadata",
      migratedAt: "2026-08-22T05:00:00Z",
      repositoryRoot: "/private/project",
      documentPaths: ["README.md"],
      documentBody: "private body",
    });

    expect(result.payload).toEqual({
      planId: "idm_0123456789abcdef0123456789abcdef",
      sourceTreeHash: `sha256:${"a".repeat(64)}`,
      preservedEventCount: 12,
      preservedEventHeadHash: `sha256:${"b".repeat(64)}`,
      verifiedCasObjectCount: 4,
      documentDisposition: "archive_previous_metadata",
      migratedAt: "2026-08-22T05:00:00Z",
    });
    expect(() =>
      sanitizeEventPayload("project.identity.migrated", {
        ...result.payload,
        preservedEventHeadHash: null,
      }),
    ).toThrowError(expect.objectContaining<Partial<RedactionError>>({ code: "invalid_payload" }));
  });

  it("keeps deliberation coordinates without artifact bodies or provider diagnostics", () => {
    const result = sanitizeEventPayload("deliberation.artifact.recorded", {
      deliberationId: "dlb_architecture_0001",
      deliberationArtifactId: "dla_0123456789abcdef",
      kind: "verification",
      round: 2,
      producerRoleId: "verifier",
      artifactId: "art_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      contentHash: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      writingPermitId: "wpp_0123456789abcdef",
      rawContent: "private deliberation body",
      providerResponse: "private provider response",
      diagnostic: "private diagnostic",
    });

    expect(result.payload).toEqual({
      deliberationId: "dlb_architecture_0001",
      deliberationArtifactId: "dla_0123456789abcdef",
      kind: "verification",
      round: 2,
      producerRoleId: "verifier",
      artifactId: "art_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      contentHash: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      writingPermitId: "wpp_0123456789abcdef",
    });
    expect(JSON.stringify(result.payload)).not.toContain("private");
  });

  it("keeps a source-free structured deliberation artifact and rejects contradictory coordinates", () => {
    const artifact = {
      schemaVersion: 1,
      deliberationArtifactId: "dla_0123456789abcdef",
      deliberationId: "dlb_architecture_0001",
      projectId: "prj_01234567",
      policyId: "deliberation_architecture-review",
      policyHash: `sha256:${"1".repeat(64)}`,
      kind: "proposal",
      round: 1,
      producer: {
        roleId: "architect",
        runId: "run_01234567",
        sessionId: "ses_01234567",
        provider: "codex",
      },
      content: {
        artifactId: `art_${"a".repeat(64)}`,
        uri: `lervo-cas://sha256/${"a".repeat(64)}`,
        mediaType: "text/markdown; charset=utf-8",
        contentHash: `sha256:${"a".repeat(64)}`,
        byteCount: 120,
      },
      inputContext: {
        contextGeneration: 0,
        sharedContextIds: [],
        loadedReceiptIds: ["ctx_01234567"],
        injectedReceiptIds: ["ctx_12345678"],
      },
      previousArtifactIds: [],
      evidenceEventIds: ["evt_01234567"],
      writingPublicationPermit: {
        schemaVersion: 1,
        permitId: "wpp_0123456789abcdef",
        surface: "documentation",
        artifactId: `art_${"a".repeat(64)}`,
        contentHash: `sha256:${"a".repeat(64)}`,
        writingPolicyId: "writing_en-human",
        writingPolicyHash: `sha256:${"2".repeat(64)}`,
        evaluationId: "wre_01234567",
        evaluationHash: `sha256:${"3".repeat(64)}`,
        issuedAt: "2026-08-19T00:00:00Z",
      },
      details: {
        claims: [{ claimId: "clm_01234567", claimDigest: `sha256:${"4".repeat(64)}` }],
      },
      createdAt: "2026-08-19T00:00:01Z",
    } as const;
    const payload = {
      deliberationId: artifact.deliberationId,
      deliberationArtifactId: artifact.deliberationArtifactId,
      kind: artifact.kind,
      round: artifact.round,
      producerRoleId: artifact.producer.roleId,
      artifactId: artifact.content.artifactId,
      contentHash: artifact.content.contentHash,
      writingPermitId: artifact.writingPublicationPermit.permitId,
      artifact,
    };

    expect(sanitizeEventPayload("deliberation.artifact.recorded", payload)).toEqual({
      payload,
      redactions: [],
    });
    expect(() =>
      sanitizeEventPayload("deliberation.artifact.recorded", {
        ...payload,
        round: 2,
      }),
    ).toThrowError(expect.objectContaining<Partial<RedactionError>>({ code: "invalid_payload" }));
  });

  it("rejects incomplete or status-inconsistent deliberation payloads", () => {
    expect(() =>
      sanitizeEventPayload("deliberation.started", {
        deliberationId: "dlb_architecture_0001",
        policyId: "deliberation_architecture-review",
      }),
    ).toThrowError(
      expect.objectContaining<Partial<RedactionError>>({
        code: "invalid_payload",
      }),
    );

    expect(() =>
      sanitizeEventPayload("deliberation.completed", {
        deliberationId: "dlb_architecture_0001",
        outcomeId: "dlo_0123456789abcdef",
        status: "converged",
        lastRound: 2,
        decisionArtifactId: null,
        unresolvedBlockingObjectionIds: [],
        failurePhase: null,
        failureCode: null,
      }),
    ).toThrowError(
      expect.objectContaining<Partial<RedactionError>>({
        code: "invalid_payload",
      }),
    );

    expect(() =>
      sanitizeEventPayload("deliberation.artifact.recorded", {
        deliberationId: "dlb_architecture_0001",
        deliberationArtifactId: "dla_0123456789abcdef",
        kind: "proposal",
        round: 1,
        producerRoleId: "architect",
        artifactId: "art_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        contentHash: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        writingPermitId: "wpp_0123456789abcdef",
      }),
    ).toThrowError(
      expect.objectContaining<Partial<RedactionError>>({
        code: "invalid_payload",
      }),
    );
  });

  it("accepts a complete failed deliberation payload without raw diagnostics", () => {
    const result = sanitizeEventPayload("deliberation.completed", {
      deliberationId: "dlb_architecture_0001",
      outcomeId: "dlo_0123456789abcdef",
      status: "failed",
      lastRound: 2,
      decisionArtifactId: null,
      unresolvedBlockingObjectionIds: ["obj_architecture_0001"],
      failurePhase: "verification",
      failureCode: "result_contract_invalid",
      diagnostic: "private stack",
    });

    expect(result.payload).toEqual({
      deliberationId: "dlb_architecture_0001",
      outcomeId: "dlo_0123456789abcdef",
      status: "failed",
      lastRound: 2,
      decisionArtifactId: null,
      unresolvedBlockingObjectionIds: ["obj_architecture_0001"],
      failurePhase: "verification",
      failureCode: "result_contract_invalid",
    });
  });

  it("keeps knowledge evidence coordinates without claim or decision bodies", () => {
    const result = sanitizeEventPayload("knowledge.candidate.created", {
      candidateId: "knc_0123456789abcdef",
      claimDigest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      paths: ["src/decision.ts"],
      evidenceIds: ["evt_knowledge_0001"],
      sourceOutcomeId: "dlo_0123456789abcdef",
      decisionArtifactId: "dla_0123456789abcdef",
      verificationArtifactIds: ["dla_1111111111111111"],
      verifiedRevision: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      candidateArtifactId: "art_cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
      candidateContentHash:
        "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
      rawContent: "private knowledge body",
      providerResponse: "private provider response",
    });

    expect(result.payload.candidateId).toBe("knc_0123456789abcdef");
    expect(JSON.stringify(result.payload)).not.toContain("private");
    expect(() =>
      sanitizeEventPayload("knowledge.candidate.created", {
        ...result.payload,
        candidateArtifactId: "art_dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
      }),
    ).toThrowError(
      expect.objectContaining<Partial<RedactionError>>({
        code: "invalid_payload",
      }),
    );
  });

  it("keeps review, verified, and stale coordinates without reviewer identity", () => {
    const review = sanitizeEventPayload("knowledge.candidate.reviewed", {
      candidateId: "knc_0123456789abcdef",
      candidateContentHash:
        "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      approvalId: "knr_0123456789abcdef",
      approvalArtifactId: "art_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      approvalContentHash:
        "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      decision: "approved",
      policyId: "knowledge_human-review",
      policyVersion: "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
      repositoryRevision: "sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
      resolvedConflictCandidateIds: [],
      reviewerId: "private@example.com",
    });
    expect(JSON.stringify(review.payload)).not.toContain("private@example.com");

    expect(() =>
      sanitizeEventPayload("knowledge.verified", {
        knowledgeId: "knw_0123456789abcdef",
        candidateId: "knc_0123456789abcdef",
        candidateContentHash:
          "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        approvalId: "knr_0123456789abcdef",
        approvalContentHash:
          "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        claimDigest: "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
        paths: ["src/decision.ts"],
        verifiedRevision: "sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
        knowledgeArtifactId: "art_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
        knowledgeContentHash:
          "sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
      }),
    ).toThrowError(
      expect.objectContaining<Partial<RedactionError>>({
        code: "invalid_payload",
      }),
    );
  });

  it("keeps verification result coordinates without commands or output", () => {
    const started = sanitizeEventPayload("verification.started", {
      suiteId: "project.default",
      suiteHash: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      repositoryRevision: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      command: "private command",
    });
    expect(started.payload).not.toHaveProperty("command");

    const completed = {
      verificationId: "ver_0123456789abcdef",
      suiteId: "project.default",
      suiteHash: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      repositoryRevision: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      status: "passed",
      resultArtifactId: "art_cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
      resultContentHash: "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
      nonPassedCommandIds: [],
      rawOutput: "private output",
    };
    expect(
      JSON.stringify(sanitizeEventPayload("verification.completed", completed).payload),
    ).not.toContain("private output");
    expect(() =>
      sanitizeEventPayload("verification.completed", {
        ...completed,
        resultArtifactId: "art_dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
      }),
    ).toThrowError(
      expect.objectContaining<Partial<RedactionError>>({
        code: "invalid_payload",
      }),
    );
  });

  it("keeps only exact prepared completion coordinates", () => {
    const payload = {
      completionEvidenceId: `acp_${"a".repeat(24)}`,
      workstreamId: `wks_${"b".repeat(24)}`,
      assignmentId: `asn_${"c".repeat(24)}`,
      assignmentRevision: 2,
      agentId: `agt_${"d".repeat(24)}`,
      leaseId: `lse_${"e".repeat(24)}`,
      resultArtifactId: `art_${"f".repeat(64)}`,
      resultContentHash: `sha256:${"f".repeat(64)}`,
      verificationStatus: "passed",
      writingPublicationStatus: "allowed",
      preparedAt: "2026-09-01T00:00:00.000Z",
    };
    expect(
      sanitizeEventPayload("assignment.completion.prepared", {
        ...payload,
        task: "private task",
        providerOutput: "private output",
      }),
    ).toMatchObject({ payload });
    expect(() =>
      sanitizeEventPayload("assignment.completion.prepared", {
        ...payload,
        resultArtifactId: `art_${"1".repeat(64)}`,
      }),
    ).toThrowError(expect.objectContaining<Partial<RedactionError>>({ code: "invalid_payload" }));
    const reconciled = {
      completionEvidenceId: payload.completionEvidenceId,
      reconciliationCommandId: `gcr_${"1".repeat(24)}`,
      sourceRunId: "run_completion_fixture",
      assignmentId: payload.assignmentId,
      agentId: payload.agentId,
      leaseId: payload.leaseId,
      resultArtifactId: payload.resultArtifactId,
      resultContentHash: payload.resultContentHash,
      revision: 3,
      reconciledAt: "2026-09-01T00:01:00.000Z",
    };
    expect(
      sanitizeEventPayload("assignment.completion.reconciled", {
        ...reconciled,
        task: "private task",
      }),
    ).toMatchObject({ payload: reconciled });
  });

  it("checks an array of distinct objects that must be unique", () => {
    // On 2026-12-05 every turn end that named two agents it had just handed work to failed with
    // `TypeError: s.valueOf is not a function` and showed work_turn_unrecorded (pli_32f90710): the
    // sanitized entries had no prototype, and the schema's uniqueItems compares objects through it.
    const payload = {
      agentId: `agt_${"a".repeat(24)}`,
      workspaceId: `wsp_${"b".repeat(24)}`,
      backed: [
        { agentId: `agt_${"c".repeat(24)}`, itemId: `pli_${"d".repeat(24)}` },
        { agentId: `agt_${"e".repeat(24)}`, itemId: `pli_${"f".repeat(24)}` },
      ],
      itemId: null,
      providerSessionDigest: null,
      occurredAt: "2026-12-05T10:20:16.500Z",
    };
    expect(sanitizeEventPayload("plan.work.backed", payload).payload).toEqual(payload);
    expect(() =>
      sanitizeEventPayload("plan.work.backed", {
        ...payload,
        backed: [payload.backed[0], { ...payload.backed[0] }],
      }),
    ).toThrow(RedactionError);
  });

  it("keeps the provider of a usage-limit hold", () => {
    // pli_21d535cb: a normal answer on the provider ends every limited hold on it, so the hold
    // keeps which provider met the limit; a field off the allowlist would be dropped silently.
    const payload = {
      agentId: `agt_${"a".repeat(24)}`,
      workspaceId: `wsp_${"b".repeat(24)}`,
      reason: "limited",
      until: "2026-12-13T01:00:00.000Z",
      provider: "claude",
      occurredAt: "2026-12-07T01:00:00.000Z",
    };
    expect(sanitizeEventPayload("plan.work.held", payload).payload).toEqual(payload);
    expect(() =>
      sanitizeEventPayload("plan.work.held", { ...payload, provider: "Claude Code" }),
    ).toThrow(RedactionError);
  });

  it("refuses with a visible error when the schema check itself throws", () => {
    // A key named valueOf shadows the method the schema's uniqueItems calls, so the check threw a
    // raw TypeError that the store never recorded (Bora on #1228). It is invalid_payload now.
    const entry = (agent: string) => ({
      agentId: `agt_${agent.repeat(24)}`,
      itemId: `pli_${"d".repeat(24)}`,
      valueOf: "not a method",
    });
    const attempt = () =>
      sanitizeEventPayload("plan.work.backed", {
        agentId: `agt_${"a".repeat(24)}`,
        workspaceId: `wsp_${"b".repeat(24)}`,
        backed: [entry("c"), entry("e")],
        itemId: null,
        providerSessionDigest: null,
        occurredAt: "2026-12-06T02:00:00.000Z",
      });
    expect(attempt).toThrow(RedactionError);
    expect(attempt).toThrow(expect.objectContaining({ code: "invalid_payload" }));
  });
});
