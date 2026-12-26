import {
  acceptedHandoffSourcesOfSnapshot,
  acceptsHandoffFrom,
  canonicalJson,
  caseTitleOf,
  checkHandoffTargets,
  contributionOutcomeOfSession,
  contributionSlotsOfSnapshot,
  describeReferenceIssues,
  domainError,
  err,
  HANDOFF_AUDIT_ACTIONS,
  handoffTargetsOf,
  isAnotherOrganisation,
  latestDecisionOf,
  ok,
  selectCarriedUploads,
  triggerInputsOfSnapshot,
  validateHandoffNodeConfig,
  validateTriggerPayload,
  waitSlotKey,
  type ContributionResult,
  type ContributionSlot,
  type DomainError,
  type Flow,
  type FlowNode,
  type HandoffTarget,
  type HandoffTargetMeta,
  type IApprovalRepository,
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
import { replaceStartingInputs } from "./replace-starting-inputs";
import type { SettleWaitingHandoffs } from "./settle-waiting-handoffs";
import type { StartUnattendedRun } from "./start-unattended-run";

export interface RunHandoffNodeDependencies {
  flows: Pick<IFlowRepository, "findById">;
  flowVersions: Pick<IFlowVersionRepository, "latestPublished">;
  users: Pick<IUserRepository, "findById">;
  reportingLine: Pick<IReportingLineResolver, "suggest" | "findPositionHolder">;
  sessions: Pick<ISessionRepository, "update" | "findById">;
  approvals: Pick<IApprovalRepository, "listBySession">;
  cases: Pick<ICaseRepository, "create" | "withLock">;
  handoffs: Pick<ISessionHandoffRepository, "create" | "update" | "listBySourceNode" | "listByCase">;
  settleWaiting: Pick<SettleWaitingHandoffs, "execute">;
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
  // The target sessions this run started, or joined. The caller drives each
  // one, whether or not the step then failed; this use case only creates them.
  delivered: Session[];
  // The step waits on flows that have not reported yet (ADR-076 §2).
  awaiting: boolean;
  // Why the step failed after some of its targets were delivered. An error
  // result means none was, so there is nothing to drive.
  failure: DomainError | null;
}

interface PreparedHandoff {
  target: HandoffTarget;
  targetFlow: Flow;
  versionId: string;
  assigneeId: string;
  assigneeName: string;
  declared: TriggerInput[];
  inputs: Record<string, unknown>;
  carried: SessionUpload[];
  // The slot of the target flow this handoff fills; absent for no join.
  slot: ContributionSlot | null;
}

interface UndeliveredHandoff {
  handoff: PreparedHandoff;
  error: DomainError;
}

interface Endpoint {
  session: Session;
  // The slot whose contribution started the session, and so supplied its inputs.
  startedBySlot: string | null;
}

const HANDOFFS_FIELD_KEY = "handoffs";

const undeliveredSummary = (undelivered: UndeliveredHandoff[]): string =>
  undelivered.map(({ handoff, error }) => `Could not hand off to ${handoff.targetFlow.name}: ${error.message}`).join(" ");

const newestOutputOf = (outputs: SessionStepOutput[], nodeId: string): SessionStepOutput | undefined =>
  outputs
    .filter((output) => output.nodeId === nodeId)
    .sort((first, second) => second.createdAt.getTime() - first.createdAt.getTime())[0];

const toField = (input: TriggerInput): TemplateField =>
  ({ key: input.key, label: input.label, type: "text" }) as TemplateField;

const buildTranscript = (messages: SessionMessage[]): string =>
  messages
    .filter((message) => message.role === "user" || message.role === "assistant")
    .map((message) => `${message.role === "user" ? "User" : "Assistant"}: ${message.content}`)
    .join("\n\n");

// Starts the flows a handoff step names (ADR-075). Every target is checked
// before anything is written, so a refusal leaves no case, no row and no
// session behind. After that each target stands alone: one that fails does not
// hold back the others, and a re-run sends only what is outstanding. Access is
// not granted here: the target session is owned by its assignee and
// `ResolveSessionAccess` is unchanged (ADR-075 §5).
export class RunHandoffNode {
  constructor(private readonly dependencies: RunHandoffNodeDependencies) {}

  async execute(input: RunHandoffNodeInput): Promise<Result<RunHandoffNodeOutput>> {
    const problems = validateHandoffNodeConfig(input.node.config);
    if (problems.length > 0) return err(domainError("VALIDATION_FAILED", problems.join(" ")));

    const existing = await this.dependencies.handoffs.listBySourceNode(input.session.id, input.node.id);
    if (existing.error) return existing;
    // A superseded handoff was sent back for changes, so it is owed again
    // (ADR-076 §6). One step may fill several slots of a flow, each its own handoff.
    const active = existing.data.filter((handoff) => handoff.status !== "failed" && handoff.status !== "superseded");
    const pending = handoffTargetsOf(input.node.config).filter(
      (target) =>
        !active.some((handoff) => handoff.toFlowId === target.flowId && handoff.slot === this.slotKeyOf(input, target)),
    );
    if (pending.length === 0) {
      const settled = await this.settle(input);
      if (settled.error) return settled;
      return ok({ delivered: [], awaiting: settled.data.awaiting, failure: null });
    }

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
    const sent: PreparedHandoff[] = [];
    const undelivered: UndeliveredHandoff[] = [];
    for (const handoff of prepared) {
      const started = await this.deliver(input, caseId.data, handoff);
      if (started.error) {
        undelivered.push({ handoff, error: started.error });
        continue;
      }
      delivered.push(started.data);
      sent.push(handoff);
    }

    const failure = undelivered[0]
      ? domainError(undelivered[0].error.code, undeliveredSummary(undelivered), undelivered[0].error)
      : null;
    if (failure && delivered.length === 0) return err(failure);

    // The delivered sessions exist from here on, so nothing below may lose them.
    const recorded = await this.recordOnSource(input, sent, undelivered);
    const stopped = failure ?? recorded.error;
    if (stopped) return ok({ delivered, awaiting: false, failure: stopped });
    const settled = await this.settle(input);
    return ok({ delivered, awaiting: settled.data?.awaiting ?? false, failure: settled.error ?? null });
  }

  // A step that waits is released once every flow it waits on has reported
  // (ADR-076 §2); one that only continues is done as soon as it has handed off.
  private async settle(input: RunHandoffNodeInput): Promise<Result<{ awaiting: boolean }>> {
    const waits = handoffTargetsOf(input.node.config).some((target) => target.mode === "wait");
    if (!waits) return ok({ awaiting: false });
    const settled = await this.dependencies.settleWaiting.execute({
      session: input.session,
      node: input.node,
      priorStepOutputs: input.priorStepOutputs,
    });
    if (settled.error) return settled;
    return ok({ awaiting: !settled.data.released });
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
          ? {
              name: targetFlow.data!.name,
              triggerInputs: triggerInputsOfSnapshot(version.data.snapshot),
              contributionSlots: contributionSlotsOfSnapshot(version.data.snapshot),
            }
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
    const organisations = await this.organisationsOf(input.flow, targetFlow.data!);
    if (organisations.error) return organisations;
    const refuse = (reason: string) => this.refuse(input, targetFlow.data!, organisations.data.crossOrganisation, reason);

    const accepted = acceptedHandoffSourcesOfSnapshot(version.data!.snapshot);
    if (!acceptsHandoffFrom(accepted, input.flow.id)) {
      return refuse(`${targetName} does not accept handoffs from ${input.flow.name}.`);
    }

    const slot = (contributionSlotsOfSnapshot(version.data!.snapshot).find((candidate) => candidate.key === target.slot)) ?? null;
    if (slot && slot.sourceFlowIds.length > 0 && !slot.sourceFlowIds.includes(input.flow.id)) {
      return err(
        domainError("FORBIDDEN", `The ${slot.label} slot of ${targetName} does not accept contributions from ${input.flow.name}.`),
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
    if (organisations.data.crossOrganisation && assignee.data.organisationId !== organisations.data.target) {
      return refuse(`${assignee.data.name} is in another organisation, so cannot own the session ${targetName} starts.`);
    }
    const carried = await this.selectDocuments(input, target);
    if (carried.error) return carried;
    return ok({
      target,
      targetFlow: targetFlow.data!,
      versionId: version.data!.id,
      assigneeId: assignee.data.id,
      assigneeName: assignee.data.name,
      declared,
      inputs: validated.data,
      carried: carried.data,
      slot,
    });
  }

  // A flow belongs to its owner's organisation (ADR-038); a handoff between two
  // is a cross-organisation one (ADR-075 §6).
  private async organisationsOf(
    source: Flow,
    target: Flow,
  ): Promise<Result<{ crossOrganisation: boolean; target: string | null }>> {
    const [sourceOwner, targetOwner] = await Promise.all([
      this.dependencies.users.findById(source.ownerUserId),
      this.dependencies.users.findById(target.ownerUserId),
    ]);
    if (sourceOwner.error) return sourceOwner;
    if (targetOwner.error) return targetOwner;
    const sourceOrganisation = sourceOwner.data?.organisationId ?? null;
    const targetOrganisation = targetOwner.data?.organisationId ?? null;
    return ok({
      crossOrganisation: isAnotherOrganisation(sourceOrganisation, targetOrganisation),
      target: targetOrganisation,
    });
  }

  // Across organisations a turned-away handoff is also written to the audit log,
  // since the data would have crossed a boundary on purpose (ADR-075 §6).
  private async refuse(
    input: RunHandoffNodeInput,
    target: Flow,
    crossOrganisation: boolean,
    reason: string,
  ): Promise<Result<never>> {
    if (crossOrganisation) {
      await this.dependencies.auditLogger.log({
        actorId: input.session.userId,
        action: HANDOFF_AUDIT_ACTIONS.refused,
        resourceType: "flow",
        resourceId: target.id,
        metadata: { fromFlowId: input.flow.id, fromSessionId: input.session.id, toFlowId: target.id, reason },
      });
    }
    return err(domainError("FORBIDDEN", reason));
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
  ): Promise<Result<{ id: string; name: string; organisationId: string | null }>> {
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
    return ok({ id: user.data.id, name: user.data.name ?? user.data.email, organisationId: user.data.organisationId ?? null });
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

  // A handoff to a slot is one of several that may arrive together, so it runs
  // under the case's lock: the second arrival then finds the endpoint session the
  // first one created (ADR-076 §2).
  private async deliver(
    input: RunHandoffNodeInput,
    caseId: string,
    prepared: PreparedHandoff,
  ): Promise<Result<Session>> {
    if (!prepared.slot) return this.deliverWithin(input, caseId, prepared);
    return this.dependencies.cases.withLock(caseId, () => this.deliverWithin(input, caseId, prepared));
  }

  private async deliverWithin(
    input: RunHandoffNodeInput,
    caseId: string,
    prepared: PreparedHandoff,
  ): Promise<Result<Session>> {
    const handoffId = this.dependencies.newId();
    const endpoint = prepared.slot ? await this.findEndpoint(caseId, prepared.targetFlow.id) : ok(null);
    if (endpoint.error) return endpoint;

    const created = await this.dependencies.handoffs.create({
      id: handoffId,
      caseId,
      fromSessionId: input.session.id,
      fromNodeId: input.node.id,
      toFlowId: prepared.targetFlow.id,
      toFlowVersionId: prepared.versionId,
      slot: this.slotKeyOf(input, prepared.target),
      mode: prepared.target.mode,
      inputs: prepared.inputs,
      inputsSha256: this.dependencies.sha256Hex(canonicalJson(prepared.inputs)),
    });
    if (created.error) {
      if (created.error.code !== "CONFLICT" || !prepared.slot) return created;
      return err(
        domainError(
          "CONFLICT",
          `The ${prepared.slot.label} slot of ${prepared.targetFlow.name} already holds a contribution.`,
          created.error,
        ),
      );
    }
    await this.audit(HANDOFF_AUDIT_ACTIONS.created, input, caseId, created.data, {
      assigneeId: prepared.assigneeId,
    });

    const target: Result<Session> = endpoint.data
      ? ok(endpoint.data.session)
      : await this.start(input, caseId, prepared, handoffId);
    if (target.error) return this.fail(input, caseId, created.data, target.error);

    const filled = await this.fill(input, caseId, prepared, handoffId, target.data, endpoint.data);
    if (!filled.error) return ok(target.data);
    // Left open, a session this handoff started would run without what it was
    // meant to receive, beside the one a retry starts.
    if (!endpoint.data) await this.dependencies.sessions.update(target.data.id, { status: "abandoned" });
    return this.fail(input, caseId, created.data, filled.error);
  }

  // Gives the target session what the handoff brings, then marks it delivered.
  private async fill(
    input: RunHandoffNodeInput,
    caseId: string,
    prepared: PreparedHandoff,
    handoffId: string,
    target: Session,
    endpoint: Endpoint | null,
  ): Promise<Result<true>> {
    const carried = await this.dependencies.documentCarrier.execute({
      toSessionId: target.id,
      uploads: prepared.carried,
    });
    if (carried.error) return carried;

    if (endpoint && prepared.slot && endpoint.startedBySlot === prepared.slot.key) {
      const replaced = await replaceStartingInputs(this.dependencies, {
        session: target,
        sourceName: input.flow.name,
        declared: prepared.declared,
        inputs: prepared.inputs,
      });
      if (replaced.error) return replaced;
    }

    const contribution = prepared.slot ? await this.contributionOf(input.session) : null;
    if (contribution?.error) return contribution;
    const delivered = await this.dependencies.handoffs.update(handoffId, {
      toSessionId: target.id,
      status: contribution ? "completed" : "delivered",
      carriedDocuments: carried.data,
      ...(contribution ? this.reported(contribution.data) : {}),
    });
    if (delivered.error) return delivered;
    await this.audit(HANDOFF_AUDIT_ACTIONS.delivered, input, caseId, delivered.data, {
      toSessionId: target.id,
      assigneeId: prepared.assigneeId,
      carriedDocuments: carried.data.map((document) => ({ toUploadId: document.toUploadId, sha256: document.sha256 })),
    });
    if (contribution) {
      await this.audit("contribution.received", input, caseId, delivered.data, {
        slot: prepared.slot!.key,
        status: contribution.data.status,
      });
    }
    return ok(true);
  }

  // A waiting step's handoffs share an implicit slot named for the step; a
  // declared slot is named by its key; anything else has none.
  private slotKeyOf(input: RunHandoffNodeInput, target: HandoffTarget): string | null {
    if (target.mode === "wait") return waitSlotKey(input.session.id, input.node.id);
    return target.slot || null;
  }

  // The session a slot's other contributions already went to, if any: one
  // endpoint per case and flow (ADR-076 §2). A superseded contribution still
  // names it: the session that asked for the changes is waiting for them.
  private async findEndpoint(caseId: string, flowId: string): Promise<Result<Endpoint | null>> {
    const rows = await this.dependencies.handoffs.listByCase(caseId);
    if (rows.error) return rows;
    const existing = rows.data.find((row) => row.toFlowId === flowId && row.toSessionId && row.status !== "failed");
    if (!existing?.toSessionId) return ok(null);
    const session = await this.dependencies.sessions.findById(existing.toSessionId);
    if (session.error) return session;
    if (!session.data) return ok(null);
    const starter = rows.data.find((row) => row.id === session.data?.triggerSourceId);
    return ok({ session: session.data, startedBySlot: starter?.slot ?? null });
  }

  private async start(
    input: RunHandoffNodeInput,
    caseId: string,
    prepared: PreparedHandoff,
    handoffId: string,
  ): Promise<Result<Session>> {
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
    if (started.error) return started;
    if (!started.data.started) return err(domainError("VALIDATION_FAILED", started.data.message));
    return ok(started.data.session);
  }

  // How the source's own part ended: approved unless its newest decision said
  // otherwise. The contribution arrives with that outcome and who decided it.
  private async contributionOf(source: Session): Promise<Result<ContributionResult>> {
    const approvals = await this.dependencies.approvals.listBySession(source.id);
    if (approvals.error) return approvals;
    const outcome = contributionOutcomeOfSession({
      status: "complete",
      hasRunError: false,
      latestDecision: latestDecisionOf(approvals.data),
    });
    return ok(outcome as ContributionResult);
  }

  private reported(result: ContributionResult): { result: Record<string, unknown>; resultSha256: string } {
    const stored: Record<string, unknown> = { ...result };
    return { result: stored, resultSha256: this.dependencies.sha256Hex(canonicalJson(stored)) };
  }

  private async fail(
    input: RunHandoffNodeInput,
    caseId: string,
    handoff: SessionHandoff,
    cause: DomainError,
  ): Promise<Result<never>> {
    const failed = await this.dependencies.handoffs.update(handoff.id, { status: "failed" });
    await this.audit(HANDOFF_AUDIT_ACTIONS.failed, input, caseId, failed.error ? handoff : failed.data, {
      reason: cause.message,
    });
    return err(domainError("VALIDATION_FAILED", cause.message, cause));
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
    return ok({ delivered: [], awaiting: false, failure: null });
  }

  private async recordOnSource(
    input: RunHandoffNodeInput,
    sent: PreparedHandoff[],
    undelivered: UndeliveredHandoff[],
  ): Promise<Result<true>> {
    const summary = sent
      .map((handoff) => `${handoff.targetFlow.name}, assigned to ${handoff.assigneeName}`)
      .join("; ");
    const message = await this.dependencies.sessionMessages.create({
      sessionId: input.session.id,
      role: "assistant",
      content: [`Handed off to ${summary}.`, undeliveredSummary(undelivered)].filter(Boolean).join(" "),
      stepNodeId: input.node.id,
    });
    if (message.error) return message;

    // Later reads see only a step's newest output, so this one keeps what an
    // earlier attempt at the step recorded.
    const earlier = newestOutputOf(input.priorStepOutputs, input.node.id)?.fields ?? [];
    const earlierLines = earlier.find((field) => field.key === HANDOFFS_FIELD_KEY)?.value.split("\n") ?? [];
    const lines = sent.map((handoff) => `${handoff.targetFlow.name} → ${handoff.assigneeName}`);
    const output = await this.dependencies.sessionStepOutputs.create({
      sessionId: input.session.id,
      flowId: input.flow.id,
      nodeId: input.node.id,
      messageId: message.data.id,
      fields: [
        {
          key: HANDOFFS_FIELD_KEY,
          label: "Handoffs",
          type: "narrative",
          value: [...earlierLines.filter((line) => !lines.includes(line)), ...lines].join("\n"),
        },
        ...earlier.filter((field) => field.key !== HANDOFFS_FIELD_KEY),
      ],
    });
    if (output.error) return output;
    return ok(true);
  }
}
