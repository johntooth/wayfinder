import {
  handoffTargetsOf,
  validateHandoffNodeConfig,
  type FieldValueSource,
  type HandoffAssignee,
  type HandoffNodeConfig,
  type HandoffTarget,
  type TriggerInput,
} from "@wayfinder/domain";

// The handoff step editor's form (ADR-075 §2): one row per target flow. Kept
// apart from the dialog so the rules for building and reading a config are
// plain functions.
export interface HandoffTargetForm {
  flowId: string;
  inputMapping: Record<string, FieldValueSource>;
  assignee: HandoffAssignee;
  carryDocuments: CarryDocumentsChoice;
  carryFromSteps: string[];
  join: JoinChoice;
}

// What the step does after handing off: carry on, wait for the target's result,
// or fill one of the target's contribution slots (ADR-076).
export type JoinChoice = "continue" | "wait" | `slot:${string}`;

export type CarryDocumentsChoice = NonNullable<HandoffTarget["carryDocuments"]>;

export interface HandoffForm {
  targets: HandoffTargetForm[];
}

export const emptyTargetForm = (): HandoffTargetForm => ({
  flowId: "",
  inputMapping: {},
  assignee: { mode: "source_owner" },
  carryDocuments: "none",
  carryFromSteps: [],
  join: "continue",
});

export const joinOptions = (
  slots: readonly { key: string; label: string }[],
  current: JoinChoice = "continue",
): { value: JoinChoice; label: string }[] => {
  const options: { value: JoinChoice; label: string }[] = [
    { value: "continue", label: "Carry on straight away" },
    { value: "wait", label: "Wait for its result" },
    ...slots.map((slot) => ({ value: `slot:${slot.key}` as JoinChoice, label: `Fill the "${slot.label}" slot` })),
  ];
  if (current.startsWith("slot:") && !options.some((option) => option.value === current)) {
    options.push({ value: current, label: `Fill the "${current.slice("slot:".length)}" slot (no longer declared)` });
  }
  return options;
};

export const CARRY_OPTIONS: { value: CarryDocumentsChoice; label: string }[] = [
  { value: "none", label: "No documents" },
  { value: "selected", label: "Uploads from chosen steps" },
  { value: "all", label: "Every upload in the session" },
];

// Chosen steps only mean something while the choice is `selected`.
export const setCarryChoice = (target: HandoffTargetForm, choice: CarryDocumentsChoice): HandoffTargetForm => ({
  ...target,
  carryDocuments: choice,
  carryFromSteps: choice === "selected" ? target.carryFromSteps : [],
});

export const toggleCarryStep = (target: HandoffTargetForm, stepNodeId: string): HandoffTargetForm => ({
  ...target,
  carryFromSteps: target.carryFromSteps.includes(stepNodeId)
    ? target.carryFromSteps.filter((candidate) => candidate !== stepNodeId)
    : [...target.carryFromSteps, stepNodeId],
});

export const handoffSubtitle = (config: Record<string, unknown>): string => {
  const count = handoffTargetsOf(config).length;
  if (count === 0) return "No flows chosen yet";
  return count === 1 ? "Hands off to 1 flow" : `Hands off to ${count} flows`;
};

const joinChoiceOf = (target: HandoffTarget): JoinChoice => {
  if (target.mode === "wait") return "wait";
  return target.slot ? `slot:${target.slot}` : "continue";
};

export const handoffFormFromConfig = (config: Record<string, unknown>): HandoffForm => {
  const targets = handoffTargetsOf(config).map((target) => ({
    flowId: target.flowId,
    inputMapping: target.inputMapping ?? {},
    assignee: target.assignee ?? { mode: "source_owner" as const },
    carryDocuments: target.carryDocuments ?? "none",
    carryFromSteps: target.carryFromSteps ?? [],
    join: joinChoiceOf(target),
  }));
  return { targets: targets.length > 0 ? targets : [emptyTargetForm()] };
};

// Choosing a flow lists every input it declares, so none can be forgotten.
// Sources already chosen for an input the new flow also declares are kept.
export const setTargetFlow = (
  target: HandoffTargetForm,
  flowId: string,
  declaredInputs: readonly TriggerInput[],
): HandoffTargetForm => ({
  ...target,
  flowId,
  inputMapping: Object.fromEntries(
    declaredInputs.map((input) => [input.key, target.inputMapping[input.key] ?? { kind: "none" as const }]),
  ),
});

export const ASSIGNEE_OPTIONS: { value: HandoffAssignee["mode"]; label: string }[] = [
  { value: "source_owner", label: "Whoever owns this session" },
  { value: "first_level_supervisor", label: "Their supervisor" },
  { value: "second_level_supervisor", label: "Their supervisor's supervisor" },
  { value: "dynamic", label: "Whoever holds a position" },
  { value: "named_user", label: "A named person" },
];

export const assigneeFromChoice = (mode: HandoffAssignee["mode"], previous: HandoffAssignee): HandoffAssignee => {
  if (mode === "dynamic") return { mode, roleHint: previous.mode === "dynamic" ? (previous.roleHint ?? "") : "" };
  if (mode === "named_user") return { mode, userId: previous.mode === "named_user" ? previous.userId : "" };
  return { mode };
};

export const handoffConfigFromForm = (
  form: HandoffForm,
): { config: HandoffNodeConfig; problems: string[] } => {
  const config: HandoffNodeConfig = {
    targets: form.targets.map((target) => ({
      flowId: target.flowId,
      inputMapping: target.inputMapping,
      mode: target.join === "wait" ? "wait" : "continue",
      ...(target.join.startsWith("slot:") ? { slot: target.join.slice("slot:".length) } : {}),
      assignee: target.assignee,
      ...(target.carryDocuments === "none"
        ? {}
        : {
            carryDocuments: target.carryDocuments,
            ...(target.carryDocuments === "selected" ? { carryFromSteps: target.carryFromSteps } : {}),
          }),
    })),
  };
  return { config, problems: validateHandoffNodeConfig(config as unknown as Record<string, unknown>) };
};

export interface TargetCandidate {
  id: string;
  name: string;
  acceptsThisFlow: boolean;
  otherOrganisation: boolean;
}

export const candidateLabel = (candidate: Pick<TargetCandidate, "name" | "otherOrganisation">): string =>
  candidate.otherOrganisation ? `${candidate.name} (another organisation)` : candidate.name;

// Across organisations the session is owned by someone in the target's, so an
// assignee found through the source's own people cannot be used (ADR-075 §6).
export const crossOrganisationWarning = (
  candidate: Pick<TargetCandidate, "name" | "otherOrganisation"> | undefined,
  assignee: HandoffAssignee,
): string | null => {
  if (!candidate?.otherOrganisation) return null;
  if (assignee.mode === "named_user" || assignee.mode === "dynamic") return null;
  return `${candidate.name} is in another organisation, so its session must be assigned to a named person or position there. The handoff will be refused otherwise.`;
};
