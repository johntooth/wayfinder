"use client";

import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  findingChoices,
  type AnalyseForm,
  type FindingsForm,
  type RelationshipRow,
  type TrendRow,
} from "./analyse-step-model";

interface AnalyseFindingsSettingsProps {
  form: AnalyseForm;
  onChange: (findings: FindingsForm) => void;
}

const SELECT_CLASS = "h-9 flex-1 rounded-[9px] border border-[#e7e3db] bg-white px-2 text-[13px]";

// The settings for what a step looks for across its documents (ADR-074). Every
// choice is a field or rule the step already has, so a row cannot name
// something that does not exist.
export function AnalyseFindingsSettings({ form, onChange }: AnalyseFindingsSettingsProps) {
  const findings = form.findings;
  const choices = findingChoices(form);
  const set = (patch: Partial<FindingsForm>) => onChange({ ...findings, ...patch });

  const updateTrend = (index: number, patch: Partial<TrendRow>) =>
    set({
      trends: findings.trends.map((trend, position) =>
        position === index ? { ...trend, ...patch } : trend,
      ),
    });
  const updateRelationship = (index: number, patch: Partial<RelationshipRow>) =>
    set({
      relationships: findings.relationships.map((pair, position) =>
        position === index ? { ...pair, ...patch } : pair,
      ),
    });
  const toggleOutlier = (key: string) =>
    set({
      outlierFieldKeys: findings.outlierFieldKeys.includes(key)
        ? findings.outlierFieldKeys.filter((existing) => existing !== key)
        : [...findings.outlierFieldKeys, key],
    });

  return (
    <fieldset className="space-y-3">
      <legend className="text-[13px] font-medium text-[#1c1b19]">Findings across documents</legend>
      <label className="flex items-center gap-2 text-[13px] text-[#1c1b19]">
        <input
          type="checkbox"
          checked={findings.enabled}
          onChange={(event) => set({ enabled: event.target.checked })}
        />
        Look for patterns across the documents
      </label>
      <p className="text-[12px] text-[#666055]">
        Findings are computed from the verdicts and fields, never judged by the AI; it only words
        them.
      </p>

      {findings.enabled && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-4">
            <div className="space-y-1">
              <Label htmlFor="analyse-findings-threshold">
                Report when at least this share of documents agree (%)
              </Label>
              <Input
                id="analyse-findings-threshold"
                inputMode="numeric"
                value={findings.thresholdPercent}
                onChange={(event) => set({ thresholdPercent: event.target.value })}
                className="w-24"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="analyse-findings-minimum">
                Fewest documents a finding may rest on
              </Label>
              <Input
                id="analyse-findings-minimum"
                inputMode="numeric"
                value={findings.minimumDocuments}
                onChange={(event) => set({ minimumDocuments: event.target.value })}
                className="w-24"
              />
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-[13px] font-medium text-[#1c1b19]">Trends</p>
            <p className="text-[12px] text-[#666055]">
              A field that rises or falls when documents are ordered by another field.
            </p>
            {findings.trends.map((trend, index) => (
              <div key={index} className="flex items-center gap-2">
                <select
                  aria-label={`Trend ${index + 1} field`}
                  value={trend.fieldKey}
                  onChange={(event) => updateTrend(index, { fieldKey: event.target.value })}
                  className={SELECT_CLASS}
                >
                  <option value="">Field…</option>
                  {choices.fields.map((field) => (
                    <option key={field.key} value={field.key}>
                      {field.label}
                    </option>
                  ))}
                </select>
                <span className="text-[12px] text-[#666055]">ordered by</span>
                <select
                  aria-label={`Trend ${index + 1} ordered by`}
                  value={trend.orderByKey}
                  onChange={(event) => updateTrend(index, { orderByKey: event.target.value })}
                  className={SELECT_CLASS}
                >
                  <option value="">Field…</option>
                  {choices.fields.map((field) => (
                    <option key={field.key} value={field.key}>
                      {field.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  aria-label={`Remove trend ${index + 1}`}
                  onClick={() =>
                    set({ trends: findings.trends.filter((_, position) => position !== index) })
                  }
                  className="rounded-md p-1 text-[#666055] hover:bg-[#f1efe9]"
                >
                  <X size={14} />
                </button>
              </div>
            ))}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() =>
                set({ trends: [...findings.trends, { fieldKey: "", orderByKey: "" }] })
              }
            >
              <Plus size={14} /> Add a trend
            </Button>
          </div>

          <div className="space-y-2">
            <p className="text-[13px] font-medium text-[#1c1b19]">Rules that fail together</p>
            {findings.relationships.map((pair, index) => (
              <div key={index} className="flex items-center gap-2">
                <select
                  aria-label={`Relationship ${index + 1} first rule`}
                  value={pair.firstRuleId}
                  onChange={(event) =>
                    updateRelationship(index, { firstRuleId: event.target.value })
                  }
                  className={SELECT_CLASS}
                >
                  <option value="">Rule…</option>
                  {choices.rules.map((rule) => (
                    <option key={rule.id} value={rule.id}>
                      {rule.description}
                    </option>
                  ))}
                </select>
                <span className="text-[12px] text-[#666055]">and</span>
                <select
                  aria-label={`Relationship ${index + 1} second rule`}
                  value={pair.secondRuleId}
                  onChange={(event) =>
                    updateRelationship(index, { secondRuleId: event.target.value })
                  }
                  className={SELECT_CLASS}
                >
                  <option value="">Rule…</option>
                  {choices.rules.map((rule) => (
                    <option key={rule.id} value={rule.id}>
                      {rule.description}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  aria-label={`Remove relationship ${index + 1}`}
                  onClick={() =>
                    set({
                      relationships: findings.relationships.filter(
                        (_, position) => position !== index,
                      ),
                    })
                  }
                  className="rounded-md p-1 text-[#666055] hover:bg-[#f1efe9]"
                >
                  <X size={14} />
                </button>
              </div>
            ))}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() =>
                set({
                  relationships: [...findings.relationships, { firstRuleId: "", secondRuleId: "" }],
                })
              }
            >
              <Plus size={14} /> Add a pair of rules
            </Button>
          </div>

          <fieldset className="space-y-1">
            <legend className="text-[13px] font-medium text-[#1c1b19]">
              Report documents far from the rest in
            </legend>
            {choices.fields.length === 0 && (
              <p className="text-[12px] text-[#666055]">Add a field to choose from.</p>
            )}
            {choices.fields.map((field) => (
              <label key={field.key} className="flex items-center gap-2 text-[13px] text-[#1c1b19]">
                <input
                  type="checkbox"
                  checked={findings.outlierFieldKeys.includes(field.key)}
                  onChange={() => toggleOutlier(field.key)}
                />
                {field.label}
              </label>
            ))}
          </fieldset>
        </div>
      )}
    </fieldset>
  );
}
