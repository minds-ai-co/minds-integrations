const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const App = require("..");
const { handleErrors } = require("../src/client");
const { signTriggerRequest } = require("../src/automations");

// Shared vector from the webapp's tests/unit/server/domain/automations/external-trigger.test.ts
// (secret, 2026-12-11T12:00:00Z, key "zap-123", the url item body); the
// expected value is what server/domain/automations/external-trigger.ts computes.
const VECTOR = {
  secret: "mwh_test_secret_value_for_signing_only",
  timestamp: 1796990400,
  idempotencyKey: "zap-123",
  body: '{"item":{"kind":"url","url":"https://example.com/ad.png","label":"Ad 7"}}',
  signature: "v1=ec7b4da78250c68f404694e259f8d90e4ed8ddb04404696349582bbeb7199bc2",
};
const ID = "77777777-7777-4777-8777-777777777777";
const NOW_MS = VECTOR.timestamp * 1000;

const runView = (overrides = {}) => ({
  id: "run-1", trigger: "external", revision: 2, status: "queued", skipReason: null, item: { kind: "url", label: "Ad 7" },
  answers: 100, studyRunId: null, evaluation: null, scope: null, error: null, plannedFor: null, startedAt: null, finishedAt: null,
  createdAt: "2026-12-11T12:00:00.000Z", ...overrides,
});

const fakeZ = (reply) => {
  const calls = [];
  class ZError extends Error {
    constructor(message, code, status) {
      super(message);
      this.code = code;
      this.status = status;
    }
  }
  return {
    calls,
    errors: { Error: ZError, ThrottledError: class extends Error {} },
    request: async (options) => {
      calls.push(options);
      return reply(options);
    },
  };
};
const response = (status, data) => ({ status, data, throwForStatus() { if (status >= 400) throw new Error(`HTTP ${status}`); } });

const runAction = async (inputData, reply, meta = { zap: { id: "zap-1" } }) => {
  const z = fakeZ(reply);
  const originalNow = Date.now;
  Date.now = () => NOW_MS;
  try {
    const result = await App.creates.run_automation.operation.perform(z, { inputData, meta, authData: { apiKey: "minds_key" } });
    return { result, z };
  } finally {
    Date.now = originalNow;
  }
};

test("signs exactly as the Minds server verifies (shared webapp vector)", () => {
  assert.equal(signTriggerRequest(VECTOR.secret, VECTOR.timestamp, VECTOR.idempotencyKey, VECTOR.body), VECTOR.signature);
  // Any change to the timestamp, key or body changes the signature.
  assert.notEqual(signTriggerRequest(VECTOR.secret, VECTOR.timestamp + 1, VECTOR.idempotencyKey, VECTOR.body), VECTOR.signature);
  assert.notEqual(signTriggerRequest(VECTOR.secret, VECTOR.timestamp, "zap-124", VECTOR.body), VECTOR.signature);
});

test("posts the vector's exact request and returns the run", async () => {
  const { result, z } = await runAction(
    { automationId: ID, signingSecret: VECTOR.secret, itemKind: "url", itemUrl: "https://example.com/ad.png", itemLabel: "Ad 7", idempotencyKey: "zap-123" },
    () => response(202, { data: { run: runView() } }),
  );
  const [call] = z.calls;
  assert.equal(call.method, "POST");
  assert.equal(call.url, `https://getminds.ai/api/webhooks/automations/${ID}`);
  assert.equal(call.body, VECTOR.body);
  assert.equal(call.headers["Idempotency-Key"], "zap-123");
  assert.equal(call.headers["X-Minds-Timestamp"], String(VECTOR.timestamp));
  assert.equal(call.headers["X-Minds-Signature"], VECTOR.signature);
  assert.equal(call.headers["Content-Type"], "application/json");
  assert.equal(call.skipThrowForStatus, true);
  assert.equal(call.merge, false, "the body is sent byte for byte, without the {{curly}} scan");
  // The secret itself is never sent.
  assert.equal(JSON.stringify(call).includes(VECTOR.secret), false);
  assert.deepEqual(
    { id: result.id, status: result.status, skipped: result.skipped, automationId: result.automationId, idempotencyKey: result.idempotencyKey },
    { id: "run-1", status: "queued", skipped: false, automationId: ID, idempotencyKey: "zap-123" },
  );
});

test("does not send the API key to the trigger, and leaves its errors to the action", () => {
  const trigger = App.beforeRequest[0]({ url: `https://getminds.ai/api/webhooks/automations/${ID}`, headers: {} }, {}, { authData: { apiKey: "minds_key" } });
  assert.equal(trigger.headers.Authorization, undefined);
  const api = App.beforeRequest[0]({ url: "https://getminds.ai/api/v1/automations", headers: {} }, {}, { authData: { apiKey: "minds_key" } });
  assert.equal(api.headers.Authorization, "Bearer minds_key");
  const refused = { status: 401, data: {}, request: { url: `https://getminds.ai/api/webhooks/automations/${ID}` } };
  assert.equal(handleErrors(refused, fakeZ(() => null)), refused);
});

test("builds each item kind and sends only its fields", async () => {
  const cases = [
    [{ itemKind: "none" }, {}],
    [{}, {}],
    [{ itemKind: "text", itemText: "  New headline  ", itemUrl: "https://ignored.example" }, { item: { kind: "text", text: "New headline" } }],
    [{ itemKind: "url", itemUrl: "http://example.com/page", itemName: "ignored" }, { item: { kind: "url", url: "http://example.com/page" } }],
    [
      { itemKind: "file", itemUrl: "https://cdn.example.com/ad.png", itemName: "ad.png", itemMimeType: "image/png", itemLabel: "Ad" },
      { item: { kind: "file", url: "https://cdn.example.com/ad.png", name: "ad.png", mimeType: "image/png", label: "Ad" } },
    ],
  ];
  for (const [fields, expected] of cases) {
    const { z } = await runAction({ automationId: ID, signingSecret: VECTOR.secret, ...fields }, () => response(202, { data: { run: runView() } }));
    assert.deepEqual(JSON.parse(z.calls[0].body), expected);
  }
  for (const [fields, pattern] of [
    [{ itemKind: "text" }, /item text/],
    [{ itemKind: "url", itemUrl: "javascript:alert(1)" }, /http/],
    [{ itemKind: "file", itemUrl: "http://example.com/a.png" }, /https/],
    [{ itemKind: "video" }, /Item type/],
  ]) {
    await assert.rejects(runAction({ automationId: ID, signingSecret: VECTOR.secret, ...fields }, () => assert.fail("no request")), pattern);
  }
  await assert.rejects(runAction({ automationId: "not-a-uuid", signingSecret: VECTOR.secret }, () => assert.fail("no request")), /UUID/);
  await assert.rejects(runAction({ automationId: ID, signingSecret: " " }, () => assert.fail("no request")), /signing secret/);
});

test("uses a mapped key, hashes unsafe ones, and starts a fresh run when none is mapped", async () => {
  const input = { automationId: ID, signingSecret: VECTOR.secret };
  const ok = () => response(202, { data: { run: runView() } });
  // Two executions without a key, even with no item, are two runs.
  const first = (await runAction(input, ok)).z.calls[0].headers["Idempotency-Key"];
  const second = (await runAction(input, ok)).z.calls[0].headers["Idempotency-Key"];
  assert.match(first, /^zapier-[0-9a-f-]{36}$/);
  assert.notEqual(first, second);
  // A mapped key is trimmed and reused as is, so retries converge.
  assert.equal((await runAction({ ...input, idempotencyKey: "  row-42 " }, ok)).z.calls[0].headers["Idempotency-Key"], "row-42");
  // Non-ASCII or over-long keys are hashed: header values are read as latin1, so the signature would not match.
  const hashed = (value) => `zapier-${crypto.createHash("sha256").update(value).digest("hex")}`;
  for (const value of ["Zeile-Müller", "x".repeat(201)]) {
    const { z } = await runAction({ ...input, idempotencyKey: value }, ok);
    const key = z.calls[0].headers["Idempotency-Key"];
    assert.equal(key, hashed(value));
    assert.equal(z.calls[0].headers["X-Minds-Signature"], signTriggerRequest(VECTOR.secret, VECTOR.timestamp, key, z.calls[0].body));
  }
});

test("reports limit skips as skipped runs, not errors", async () => {
  const { result } = await runAction({ automationId: ID, signingSecret: VECTOR.secret }, () =>
    response(202, { data: { run: runView({ status: "skipped", skipReason: "monthly_limit", answers: null }) } }),
  );
  assert.equal(result.skipped, true);
  assert.equal(result.skipReason, "monthly_limit");
});

test("maps the trigger's refusals by status and data.code, without the secret", async () => {
  const input = { automationId: ID, signingSecret: VECTOR.secret };
  const cases = [
    [401, { error: true, statusCode: 401, message: "Invalid trigger signature", data: { code: "TRIGGER_SIGNATURE_INVALID" } }, "TriggerSignatureInvalid", /signature/],
    [409, { error: true, status: 409, message: "This automation is paused (budget)", data: { code: "AUTOMATION_NOT_ACTIVE", status: "paused", pausedReason: "budget" } }, "AutomationNotActive", /paused \(budget\)/],
    [409, { message: "This automation is not confirmed yet", data: { code: "CONFIRMATION_REQUIRED" } }, "ConfirmationRequired", /not confirmed/],
    [409, { message: "An automation cannot trigger itself", data: { code: "TRIGGER_LOOP" } }, "TriggerLoop", /itself/],
    [400, { statusMessage: "This automation evaluates the ad: send it as the run's item.", data: { code: "ITEM_REQUIRED" } }, "ItemRequired", /the ad/],
    [400, { message: "The body must be JSON", data: { code: "TRIGGER_BODY_INVALID" } }, "InvalidItem", /body must be JSON/],
    [413, { message: "Trigger payload is too large" }, "PayloadTooLarge", /64 KiB/],
    [500, null, "MindsTriggerError", /HTTP 500/],
    [502, undefined, "MindsTriggerError", /HTTP 502/],
    [409, "not json", "MindsTriggerError", /HTTP 409/],
  ];
  for (const [status, body, code, pattern] of cases) {
    await assert.rejects(runAction(input, () => response(status, body)), (error) => {
      assert.equal(error.code, code);
      assert.match(error.message, pattern);
      assert.equal(error.message.includes(VECTOR.secret), false);
      return true;
    });
  }
  await assert.rejects(runAction(input, () => response(202, { data: {} })), /unexpected response/);
});

test("lists only external-trigger automations for the dropdown", async () => {
  const z = fakeZ(() => response(200, { data: { total: 3, automations: [
    { id: "a1", name: "Ads", status: "active", trigger: { kind: "external" }, questionnaire: { itemSlot: null } },
    { id: "a2", name: "Weekly", status: "active", trigger: { kind: "schedule", cadence: "weekly" } },
    { id: "a3", name: "Pages", status: "paused", pausedReason: "budget", trigger: { kind: "external" } },
  ] } }));
  const records = await App.triggers.automation_list.operation.perform(z, { meta: { page: 1 } });
  assert.equal(z.calls[0].url, "https://getminds.ai/api/v1/automations");
  assert.deepEqual(z.calls[0].params, { limit: 100, offset: 100 });
  assert.deepEqual(records.map(({ id, name }) => [id, name]), [["a1", "Ads"], ["a3", "Pages (paused: budget)"]]);
  assert.equal(App.triggers.automation_list.display.hidden, true);
  const fields = App.creates.run_automation.operation.inputFields;
  assert.equal(fields.find((field) => field.key === "signingSecret").type, "password");
  assert.equal(fields.find((field) => field.key === "automationId").dynamic, "automation_list.id.name");
});

test("Find Automation Run pages the run history and finds nothing for unknown runs", async () => {
  const page = (offset) => Array.from({ length: offset === 0 ? 100 : 5 }, (_unused, index) => runView({ id: `run-${offset + index}` }));
  const z = fakeZ((options) => response(200, { data: { runs: page(options.params.offset), total: 105 } }));
  const found = await App.searches.find_automation_run.operation.perform(z, { inputData: { automationId: ID, runId: "run-103" } });
  assert.equal(found[0].id, "run-103");
  assert.equal(found[0].automationId, ID);
  assert.deepEqual(z.calls.map(({ url, params }) => [url, params.offset]), [
    [`https://getminds.ai/api/v1/automations/${ID}/runs`, 0],
    [`https://getminds.ai/api/v1/automations/${ID}/runs`, 100],
  ]);
  const none = fakeZ((options) => response(200, { data: { runs: page(options.params.offset), total: 105 } }));
  assert.deepEqual(await App.searches.find_automation_run.operation.perform(none, { inputData: { automationId: ID, runId: "run-x" } }), []);
  const missing = fakeZ(() => response(404, { message: "Automation not found" }));
  assert.deepEqual(await App.searches.find_automation_run.operation.perform(missing, { inputData: { automationId: ID, runId: "run-1" } }), []);
});
