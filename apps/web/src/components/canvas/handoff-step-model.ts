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
}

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
});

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

export const handoffFormFromConfig = (config: Record<string, unknown>): HandoffForm => {
  const targets = handoffTargetsOf(config).map((target) => ({
    flowId: target.flowId,
    inputMapping: target.inputMapping ?? {},
    assignee: target.assignee ?? { mode: "source_owner" as const },
    carryDocuments: target.carryDocuments ?? "none",
    carryFromSteps: target.carryFromSteps ?? [],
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
      mode: "continue",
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
