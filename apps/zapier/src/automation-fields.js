// Fields shared by the operations that return an automation run.
const runOutputFields = [
  { key: "id", label: "Run ID" },
  { key: "automationId", label: "Automation ID" },
  { key: "status", label: "Status" },
  { key: "skipped", label: "Skipped", type: "boolean" },
  { key: "skipReason", label: "Skip Reason" },
  { key: "trigger", label: "Trigger" },
  { key: "revision", label: "Automation Revision", type: "integer" },
  { key: "answers", label: "Reserved Responses", type: "integer" },
  { key: "studyRunId", label: "Study Run ID" },
  { key: "item__kind", label: "Item Type" },
  { key: "item__label", label: "Item Label" },
  { key: "error", label: "Error" },
  { key: "createdAt", label: "Created At", type: "datetime" },
  { key: "startedAt", label: "Started At", type: "datetime" },
  { key: "finishedAt", label: "Finished At", type: "datetime" },
];

const runSample = {
  id: "5b0a1c55-8d0e-4f3c-9b8e-7c1f0f6a2d11",
  automationId: "77777777-7777-4777-8777-777777777777",
  status: "queued",
  skipped: false,
  skipReason: null,
  trigger: "external",
  revision: 2,
  answers: 100,
  studyRunId: null,
  item: { kind: "url", label: "Ad 7" },
  evaluation: null,
  error: null,
  plannedFor: null,
  createdAt: "2026-12-11T12:00:00.000Z",
  startedAt: null,
  finishedAt: null,
};

const automationIdField = (overrides = {}) => ({
  key: "automationId",
  label: "Automation",
  type: "string",
  required: true,
  dynamic: "automation_list.id.name",
  helpText:
    "Choose an automation whose trigger is **External (Zapier, Make, n8n)**, or map its ID. Only automations you can view in Minds are listed.",
  ...overrides,
});

/** A run as Zapier shows it: flat status flags plus the automation it belongs to. */
const toRunRecord = (run, automationId, extra = {}) => ({
  ...run,
  id: String(run.id),
  automationId,
  skipped: run.status === "skipped",
  ...extra,
});

module.exports = { automationIdField, runOutputFields, runSample, toRunRecord };
