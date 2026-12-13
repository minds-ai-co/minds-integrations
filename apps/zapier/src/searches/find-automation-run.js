const { PAGE_SIZE, request, unwrapData } = require("../client");
const { automationIdField, runOutputFields, runSample, toRunRecord } = require("../automation-fields");

const MAX_PAGES = 10;

// There is no single-run endpoint; the run history is read newest first.
const perform = async (z, bundle) => {
  const automationId = String(bundle.inputData.automationId || "").trim();
  const runId = String(bundle.inputData.runId || "").trim();
  if (!automationId || !runId) throw new z.errors.Error("Choose an automation and enter a run ID.", "InvalidInput", 400);
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const response = await request(z, {
      method: "GET",
      path: `/automations/${encodeURIComponent(automationId)}/runs`,
      params: { limit: PAGE_SIZE, offset: page * PAGE_SIZE },
      skipThrowForStatus: true,
    });
    if (response.status === 404) return [];
    response.throwForStatus();
    const data = unwrapData(response.data);
    const runs = data && Array.isArray(data.runs) ? data.runs : null;
    if (!runs) throw new Error("Minds returned an invalid run list.");
    const match = runs.find((run) => run && String(run.id) === runId);
    if (match) return [toRunRecord(match, automationId)];
    if (runs.length < PAGE_SIZE) return [];
  }
  return [];
};

module.exports = {
  key: "find_automation_run",
  noun: "Automation Run",
  display: {
    label: "Find Automation Run",
    description: "Finds a run of a Minds automation by its ID, with its status, skip reason and errors.",
  },
  operation: {
    perform,
    inputFields: [
      automationIdField({ dynamic: "automation_list.id.name" }),
      { key: "runId", label: "Run ID", type: "string", required: true, helpText: "Map the Run ID from Run Automation." },
    ],
    sample: runSample,
    outputFields: runOutputFields,
  },
};
