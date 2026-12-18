import {
  acceptedHandoffSourcesOfSnapshot,
  acceptsHandoffFrom,
  canonicalJson,
  caseTitleOf,
  checkHandoffTargets,
  describeReferenceIssues,
  domainError,
  err,
  HANDOFF_AUDIT_ACTIONS,
  handoffTargetsOf,
  ok,
  selectCarriedUploads,
  triggerInputsOfSnapshot,
  validateHandoffNodeConfig,
  validateTriggerPayload,
  type Flow,
  type FlowNode,
  type HandoffTarget,
  type HandoffTargetMeta,
  type IAuditLogger,
  type ICaseRepository,
  type IFlowRepository,
  type IFlowVersionRepository,
  type ILanguageModel,
  type IReportingLineResolver,
  type ISessionHandoffRepository,
  type ISessionMessageRepository,
  type ISessionRepository,
  type ISessionStepOutputRepository,
  type ISessionUploadRepository,
  type IUserRepository,
  type Result,
  type Session,
  type SessionHandoff,
  type SessionMessage,
  type SessionStepOutput,
  type SessionUpload,
  type Sha256Hex,
  type TemplateField,
  type TriggerInput,
} from "@wayfinder/domain";
import { accumulateInsights } from "../../services/accumulate-insights";
import { resolveFieldValues } from "../../services/resolve-field-values";
import type { CarryHandoffDocuments } from "./carry-handoff-documents";
import type { StartUnattendedRun } from "./start-unattended-run";

export interface RunHandoffNodeDependencies {
  flows: Pick<IFlowRepository, "findById">;
  flowVersions: Pick<IFlowVersionRepository, "latestPublished">;
  users: Pick<IUserRepository, "findById">;
  reportingLine: Pick<IReportingLineResolver, "suggest" | "findPositionHolder">;
  sessions: Pick<ISessionRepository, "update">;
  cases: Pick<ICaseRepository, "create">;
  handoffs: Pick<ISessionHandoffRepository, "create" | "update" | "listBySourceNode">;
  startRun: Pick<StartUnattendedRun, "execute">;
  sessionUploads: Pick<ISessionUploadRepository, "listBySession">;
  documentCarrier: Pick<CarryHandoffDocuments, "execute">;
  languageModel: ILanguageModel;
  sessionMessages: Pick<ISessionMessageRepository, "create">;
  sessionStepOutputs: Pick<ISessionStepOutputRepository, "create">;
  auditLogger: IAuditLogger;
  sha256Hex: Sha256Hex;
  newId: () => string;
}

export interface RunHandoffNodeInput {
  session: Session;
  flow: Flow;
  nodes: FlowNode[];
  node: FlowNode;
  messages: SessionMessage[];
  priorStepOutputs: SessionStepOutput[];
}

export interface RunHandoffNodeOutput {
  // The target sessions this run started. The caller drives each one; this use
  // case only creates them.
  delivered: Session[];
}

interface PreparedHandoff {
  target: HandoffTarget;
  targetFlow: Flow;
  versionId: string;
  assigneeId: string;
  assigneeName: string;
  inputs: Record<string, unknown>;
  carried: SessionUpload[];
}

const toField = (input: TriggerInput): TemplateField =>
  ({ key: input.key, label: input.label, type: "text" }) as TemplateField;

const buildTranscript = (messages: SessionMessage[]): string =>
  messages
    .filter((message) => message.role === "user" || message.role === "assistant")
    .map((message) => `${message.role === "user" ? "User" : "Assistant"}: ${message.content}`)
    .join("\n\n");

// Starts the flows a handoff step names (ADR-075). Every target is checked
// before anything is written, so a refusal leaves no case, no row and no
// session behind. Access is not granted here: the target session is owned by
// its assignee and `ResolveSessionAccess` is unchanged (ADR-075 §5).
export class RunHandoffNode {
  constructor(private readonly dependencies: RunHandoffNodeDependencies) {}

  async execute(input: RunHandoffNodeInput): Promise<Result<RunHandoffNodeOutput>> {
    const problems = validateHandoffNodeConfig(input.node.config);
    if (problems.length > 0) return err(domainError("VALIDATION_FAILED", problems.join(" ")));

    const existing = await this.dependencies.handoffs.listBySourceNode(input.session.id, input.node.id);
    if (existing.error) return existing;
    const alreadyHandedOff = new Set(
      existing.data.filter((handoff) => handoff.status !== "failed").map((handoff) => handoff.toFlowId),
    );
    const pending = handoffTargetsOf(input.node.config).filter((target) => !alreadyHandedOff.has(target.flowId));
    if (pending.length === 0) return ok({ delivered: [] });

    const prepared: PreparedHandoff[] = [];
    for (const target of pending) {
      const result = await this.prepare(input, target);
      if (result.error) return result;
      prepared.push(result.data);
    }

    if (input.session.mode === "test") return this.reportTestRun(input, prepared);

    const caseId = await this.ensureCase(input);
    if (caseId.error) return caseId;

    const delivered: Session[] = [];
    for (const handoff of prepared) {
      const started = await this.deliver(input, caseId.data, handoff);
      if (started.error) return started;
      delivered.push(started.data);
    }

    const recorded = await this.recordOnSource(input, prepared);
    if (recorded.error) return recorded;
    return ok({ delivered });
  }

  private async prepare(input: RunHandoffNodeInput, target: HandoffTarget): Promise<Result<PreparedHandoff>> {
    if (target.flowId === input.flow.id) {
      return err(domainError("VALIDATION_FAILED", `${input.flow.name} cannot hand off to its own flow.`));
    }

    const targetFlow = await this.dependencies.flows.findById(target.flowId);
    if (targetFlow.error) return targetFlow;
    const version = await this.dependencies.flowVersions.latestPublished(target.flowId);
    if (version.error) return version;
    const isAvailable =
      targetFlow.data && !targetFlow.data.deletedAt && targetFlow.data.status === "published" && version.data;
    const targets: Record<string, HandoffTargetMeta | null> = {
      [target.flowId]:
        isAvailable && version.data
          ? { name: targetFlow.data!.name, triggerInputs: triggerInputsOfSnapshot(version.data.snapshot) }
          : null,
    };

    // The mapping was checked when the flow was published, but the target may
    // have been republished since (ADR-071 §2).
    const issues = checkHandoffTargets(
      { id: input.node.id, name: input.node.name, type: input.node.type, config: { targets: [target] } },
      targets,
    );
    if (issues.length > 0) {
      return err(
        domainError("VALIDATION_FAILED", `The handoff was refused: ${describeReferenceIssues(issues).join("; ")}.`),
      );
    }

    const targetName = targetFlow.data!.name;
    const accepted = acceptedHandoffSourcesOfSnapshot(version.data!.snapshot);
    if (!acceptsHandoffFrom(accepted, input.flow.id)) {
      return err(
        domainError("FORBIDDEN", `${targetName} does not accept handoffs from ${input.flow.name}.`),
      );
    }

    const declared = triggerInputsOfSnapshot(version.data!.snapshot);
    const resolved = await this.resolveInputs(input, target, declared);
    if (resolved.error) return resolved;
    const validated = validateTriggerPayload(declared, resolved.data);
    if (validated.error) {
      return err(domainError("VALIDATION_FAILED", `${targetName} was not started: ${validated.error.message}`));
    }

    const assignee = await this.resolveAssignee(input.session, target, targetName);
    if (assignee.error) return assignee;
    const carried = await this.selectDocuments(input, target);
    if (carried.error) return carried;
    return ok({
      target,
      targetFlow: targetFlow.data!,
      versionId: version.data!.id,
      assigneeId: assignee.data.id,
      assigneeName: assignee.data.name,
      inputs: validated.data,
      carried: carried.data,
    });
  }

  private async selectDocuments(input: RunHandoffNodeInput, target: HandoffTarget): Promise<Result<SessionUpload[]>> {
    if (!target.carryDocuments || target.carryDocuments === "none") return ok([]);
    const uploads = await this.dependencies.sessionUploads.listBySession(input.session.id);
    if (uploads.error) return uploads;
    return ok(selectCarriedUploads(target, uploads.data, input.messages));
  }

  private async resolveInputs(
    input: RunHandoffNodeInput,
    target: HandoffTarget,
    declared: TriggerInput[],
  ): Promise<Result<Record<string, string>>> {
    return resolveFieldValues(this.dependencies.languageModel, {
      fields: declared.map(toField),
      valueSources: target.inputMapping ?? {},
      priorStepOutputs: input.priorStepOutputs,
      insights: accumulateInsights(input.messages),
      transcript: buildTranscript(input.messages),
      contextDocs: input.flow.contextDocs,
      instruction: input.node.name,
      purpose: "handoff",
      userId: input.session.userId,
      flowId: input.flow.id,
      sessionId: input.session.id,
      triggerInputs: input.session.triggerPayload?.inputs,
    });
  }

  private async resolveAssignee(
    session: Session,
    target: HandoffTarget,
    targetName: string,
  ): Promise<Result<{ id: string; name: string }>> {
    const unresolved = (reason: string) =>
      err(domainError("VALIDATION_FAILED", `The owner of ${targetName} could not be resolved: ${reason}.`));
    const assignee = target.assignee;
    let userId: string | null = null;

    if (assignee.mode === "source_owner") userId = session.userId;
    if (assignee.mode === "named_user") userId = assignee.userId;
    if (assignee.mode === "first_level_supervisor" || assignee.mode === "second_level_supervisor") {
      const suggestion = await this.dependencies.reportingLine.suggest({
        level: assignee.mode === "first_level_supervisor" ? 1 : 2,
        userId: session.userId,
      });
      if (suggestion.error) return suggestion;
      if ("unresolved" in suggestion.data) return unresolved("no supervisor was found");
      userId = suggestion.data.suggestedApproverUserId;
    }
    if (assignee.mode === "dynamic") {
      const holders = await this.dependencies.reportingLine.findPositionHolder({ role: assignee.roleHint });
      if (holders.error) return holders;
      const withAccount = holders.data.filter((holder) => holder.userId);
      if (withAccount.length !== 1) return unresolved("the position is not held by exactly one person");
      userId = withAccount[0]!.userId;
    }
    if (!userId) return unresolved("no one is named");

    const user = await this.dependencies.users.findById(userId);
    if (user.error) return user;
    if (!user.data) return unresolved("that person no longer exists");
    return ok({ id: user.data.id, name: user.data.name ?? user.data.email });
  }

  // The first handoff in a chain creates the case; every later one inherits it
  // (ADR-075 §1).
  private async ensureCase(input: RunHandoffNodeInput): Promise<Result<string>> {
    if (input.session.caseId) return ok(input.session.caseId);
    const created = await this.dependencies.cases.create({
      rootSessionId: input.session.id,
      title: caseTitleOf(input.flow.name, input.session.title),
    });
    if (created.error) return created;
    const linked = await this.dependencies.sessions.update(input.session.id, { caseId: created.data.id });
    if (linked.error) return linked;
    return ok(created.data.id);
  }

  private async deliver(
    input: RunHandoffNodeInput,
    caseId: string,
    prepared: PreparedHandoff,
  ): Promise<Result<Session>> {
    const handoffId = this.dependencies.newId();
    const created = await this.dependencies.handoffs.create({
      id: handoffId,
      caseId,
      fromSessionId: input.session.id,
      fromNodeId: input.node.id,
      toFlowId: prepared.targetFlow.id,
      toFlowVersionId: prepared.versionId,
      mode: prepared.target.mode,
      inputs: prepared.inputs,
      inputsSha256: this.dependencies.sha256Hex(canonicalJson(prepared.inputs)),
    });
    if (created.error) return created;
    await this.audit(HANDOFF_AUDIT_ACTIONS.created, input, caseId, created.data, {
      assigneeId: prepared.assigneeId,
    });

    const started = await this.dependencies.startRun.execute({
      flowId: prepared.targetFlow.id,
      runAsUserId: prepared.assigneeId,
      origin: "handoff",
      triggerSourceId: handoffId,
      sourceName: input.flow.name,
      inputs: prepared.inputs,
      raw: prepared.inputs,
      caseId,
    });
    if (started.error) return this.fail(input, caseId, created.data, started.error.message, started.error);
    if (!started.data.started) {
      return this.fail(input, caseId, created.data, started.data.message, domainError("VALIDATION_FAILED", started.data.message));
    }

    const carried = await this.dependencies.documentCarrier.execute({
      toSessionId: started.data.session.id,
      uploads: prepared.carried,
    });
    if (carried.error) return this.fail(input, caseId, created.data, carried.error.message, carried.error);

    const delivered = await this.dependencies.handoffs.update(handoffId, {
      toSessionId: started.data.session.id,
      status: "delivered",
      carriedDocuments: carried.data,
    });
    if (delivered.error) return delivered;
    await this.audit(HANDOFF_AUDIT_ACTIONS.delivered, input, caseId, delivered.data, {
      toSessionId: started.data.session.id,
      assigneeId: prepared.assigneeId,
      carriedDocuments: carried.data.map((document) => ({ toUploadId: document.toUploadId, sha256: document.sha256 })),
    });
    return ok(started.data.session);
  }

  private async fail(
    input: RunHandoffNodeInput,
    caseId: string,
    handoff: SessionHandoff,
    reason: string,
    cause: { code: string },
  ): Promise<Result<Session>> {
    const failed = await this.dependencies.handoffs.update(handoff.id, { status: "failed" });
    await this.audit(HANDOFF_AUDIT_ACTIONS.failed, input, caseId, failed.error ? handoff : failed.data, { reason });
    return err(domainError("VALIDATION_FAILED", `The handoff to a flow could not start: ${reason}`, cause));
  }

  private async audit(
    action: string,
    input: RunHandoffNodeInput,
    caseId: string,
    handoff: SessionHandoff,
    extra: Record<string, unknown>,
  ): Promise<void> {
    await this.dependencies.auditLogger.log({
      actorId: input.session.userId,
      action,
      resourceType: "handoff",
      resourceId: handoff.id,
      metadata: {
        caseId,
        handoffId: handoff.id,
        fromSessionId: input.session.id,
        fromNodeId: input.node.id,
        toFlowId: handoff.toFlowId,
        ...extra,
      },
    });
  }

  private async reportTestRun(
    input: RunHandoffNodeInput,
    prepared: PreparedHandoff[],
  ): Promise<Result<RunHandoffNodeOutput>> {
    const names = prepared.map((handoff) => handoff.targetFlow.name).join(", ");
    const message = await this.dependencies.sessionMessages.create({
      sessionId: input.session.id,
      role: "assistant",
      content: `Test run: no flows were started. This step would hand off to ${names}.`,
      stepNodeId: input.node.id,
    });
    if (message.error) return message;
    return ok({ delivered: [] });
  }

  private async recordOnSource(
    input: RunHandoffNodeInput,
    prepared: PreparedHandoff[],
  ): Promise<Result<true>> {
    const summary = prepared
      .map((handoff) => `${handoff.targetFlow.name}, assigned to ${handoff.assigneeName}`)
      .join("; ");
    const message = await this.dependencies.sessionMessages.create({
      sessionId: input.session.id,
      role: "assistant",
      content: `Handed off to ${summary}.`,
      stepNodeId: input.node.id,
    });
    if (message.error) return message;

    const output = await this.dependencies.sessionStepOutputs.create({
      sessionId: input.session.id,
      flowId: input.flow.id,
      nodeId: input.node.id,
      messageId: message.data.id,
      fields: [
        {
          key: "handoffs",
          label: "Handoffs",
          type: "narrative",
          value: prepared.map((handoff) => `${handoff.targetFlow.name} → ${handoff.assigneeName}`).join("\n"),
        },
      ],
    });
    if (output.error) return output;
    return ok(true);
  }
}
