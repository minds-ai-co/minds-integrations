const {
  MAX_IDEMPOTENCY_KEY_LENGTH,
  TRIGGER_BASE_URL,
  UUID,
  buildItem,
  errorCode,
  errorText,
  idempotencyKeyFor,
  signTriggerRequest,
} = require("../automations");
const { automationIdField, runOutputFields, runSample, toRunRecord } = require("../automation-fields");

const SECRET_HELP =
  "The automation's signing secret (it starts with `mwh_`). Minds shows it once, when the automation with an external trigger is activated or its secret is rotated. It never leaves Zapier: only a signature made with it is sent.";

const invalid = (z) => (message) => new z.errors.Error(message, "InvalidInput", 400);

// Turns the trigger's refusals into messages a Zap owner can act on. The
// signing secret is never part of a message.
const refusal = (z, status, body) => {
  const code = errorCode(body);
  const detail = errorText(body);
  if (status === 401) {
    return new z.errors.Error(
      "Minds rejected the trigger signature. Check the signing secret (rotate it in Minds if it was lost), that the automation uses the external trigger and was not deleted.",
      "TriggerSignatureInvalid",
      401,
    );
  }
  if (status === 409 && code === "AUTOMATION_NOT_ACTIVE") {
    const data = (body && body.data) || {};
    const why = data.pausedReason ? ` (${data.pausedReason})` : "";
    return new z.errors.Error(
      `The automation is ${data.status || "not active"}${why}. Resume it in Minds; a budget pause clears when the monthly limit resets or is raised.`,
      "AutomationNotActive",
      409,
    );
  }
  if (status === 409 && code === "CONFIRMATION_REQUIRED") {
    return new z.errors.Error("The automation is not confirmed yet. Confirm it in Minds first.", "ConfirmationRequired", 409);
  }
  if (status === 409 && code === "TRIGGER_LOOP") {
    return new z.errors.Error("An automation cannot trigger itself.", "TriggerLoop", 409);
  }
  if (status === 400) {
    return new z.errors.Error(
      `Minds refused the item: ${detail || "invalid request"}`,
      code === "ITEM_REQUIRED" ? "ItemRequired" : "InvalidItem",
      400,
    );
  }
  if (status === 413) return new z.errors.Error("The item is too large for the trigger (64 KiB).", "PayloadTooLarge", 413);
  if (status === 429) return new z.errors.ThrottledError("Minds rate limit reached. Zapier will retry.", 60);
  return new z.errors.Error(`Minds trigger error: ${detail || `HTTP ${status}`}`, code || "MindsTriggerError", status);
};

const perform = async (z, bundle) => {
  const input = bundle.inputData || {};
  const automationId = String(input.automationId || "").trim();
  const secret = String(input.signingSecret || "").trim();
  if (!UUID.test(automationId)) throw invalid(z)("Choose an automation or map its ID (a UUID).");
  if (!secret) throw invalid(z)("Enter the automation's signing secret.");
  const item = buildItem(input, invalid(z));
  const rawBody = JSON.stringify(item ? { item } : {});
  const idempotencyKey = idempotencyKeyFor({
    mapped: input.idempotencyKey,
    zapId: bundle.meta && bundle.meta.zap && bundle.meta.zap.id,
    automationId,
    rawBody,
  });
  if (idempotencyKey.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    throw invalid(z)(`The Idempotency Key can have at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters.`);
  }
  const timestamp = Math.floor(Date.now() / 1000);
  const response = await z.request({
    method: "POST",
    url: `${TRIGGER_BASE_URL}/${automationId}`,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "Idempotency-Key": idempotencyKey,
      "X-Minds-Timestamp": String(timestamp),
      "X-Minds-Signature": signTriggerRequest(secret, timestamp, idempotencyKey, rawBody),
    },
    body: rawBody,
    skipThrowForStatus: true,
  });
  const body = response.data || response.json;
  if (response.status < 200 || response.status >= 300) throw refusal(z, response.status, body);
  const run = body && body.data && body.data.run;
  if (!run || !run.id) throw new Error("Minds returned an unexpected response.");
  return toRunRecord(run, automationId, { idempotencyKey });
};

const itemFields = (_z, bundle) => {
  const kind = (bundle.inputData && bundle.inputData.itemKind) || "none";
  const label = {
    key: "itemLabel",
    label: "Item Label",
    type: "string",
    required: false,
    helpText: "Optional short name shown with the run in Minds, such as \"Ad 7\".",
  };
  if (kind === "text") {
    return [
      { key: "itemText", label: "Item Text", type: "text", required: true, helpText: "The text the Minds react to (up to 20,000 characters)." },
      label,
    ];
  }
  if (kind === "url") {
    return [{ key: "itemUrl", label: "Item URL", type: "string", required: true, helpText: "A public http(s) URL, such as a landing page." }, label];
  }
  if (kind === "file") {
    return [
      { key: "itemUrl", label: "File URL", type: "string", required: true, helpText: "A public https URL of the file, such as an ad image or PDF." },
      { key: "itemName", label: "File Name", type: "string", required: false },
      { key: "itemMimeType", label: "MIME Type", type: "string", required: false, helpText: "For example image/png." },
      label,
    ];
  }
  return [];
};

module.exports = {
  key: "run_automation",
  noun: "Automation Run",
  display: {
    label: "Run Automation",
    description:
      "Starts one run of a confirmed Minds automation with an external trigger, on an optional item. Runs stay within the limits confirmed in Minds.",
  },
  operation: {
    perform,
    inputFields: [
      automationIdField(),
      { key: "signingSecret", label: "Signing Secret", type: "password", required: true, helpText: SECRET_HELP },
      {
        key: "itemKind",
        label: "Item Type",
        type: "string",
        required: false,
        default: "none",
        choices: [
          { value: "none", sample: "none", label: "No item" },
          { value: "url", sample: "url", label: "Webpage URL" },
          { value: "text", sample: "text", label: "Text" },
          { value: "file", sample: "file", label: "File URL" },
        ],
        altersDynamicFields: true,
        helpText:
          "What this run evaluates. Use the type the automation accepts; an automation that needs an item refuses a run without one.",
      },
      itemFields,
      {
        key: "idempotencyKey",
        label: "Idempotency Key",
        type: "string",
        required: false,
        helpText:
          "Optional stable ID of the source event, such as a row or record ID (up to 200 characters). The same key always returns the same run. Leave empty to derive one from this Zap, the automation and the item: the same item then starts only one run, so map an ID when the same item should run again.",
      },
    ],
    sample: { ...runSample, idempotencyKey: "row-42" },
    outputFields: [...runOutputFields, { key: "idempotencyKey", label: "Idempotency Key" }],
  },
};
