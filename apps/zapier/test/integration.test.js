const test = require("node:test");
const assert = require("node:assert/strict");
const App = require("..");
const { handleErrors } = require("../src/client");

const response = (data, status = 200) => ({
  status,
  data,
  throwForStatus() {
    if (status >= 400) throw new Error(`HTTP ${status}`);
  },
});

const fakeZ = (reply) => {
  const calls = [];
  return {
    calls,
    errors: {
      Error: class extends Error {
        constructor(message, code, status) {
          super(message);
          this.code = code;
          this.status = status;
        }
      },
      ThrottledError: class extends Error {},
    },
    request: async (options) => {
      calls.push(options);
      return reply(options);
    },
  };
};

test("defines the bounded Study surface on the canonical API", () => {
  assert.deepEqual(Object.keys(App.triggers).sort(), ["audience_list", "automation_list", "new_study"]);
  assert.equal(App.triggers.audience_list.display.hidden, true);
  assert.deepEqual(Object.keys(App.searches).sort(), ["find_automation_run", "find_study", "get_research_results", "get_study_summary"]);
  assert.deepEqual(Object.keys(App.creates).sort(), ["create_study", "preview_research_plan", "run_automation"]);
  assert.equal(App.authentication.fields[0].type, "password");
  for (const operation of [
    ...Object.values(App.triggers),
    ...Object.values(App.searches),
    ...Object.values(App.creates),
  ]) {
    assert.ok(operation.operation.sample, `${operation.key} has sample data`);
    assert.ok(operation.operation.outputFields.length, `${operation.key} has output fields`);
  }
  assert.equal(App.creates.run_study, undefined);
});

test("adds the bearer credential without changing the production host", () => {
  const request = App.beforeRequest[0](
    { url: "https://getminds.ai/api/v1/studies", headers: {} },
    {},
    { authData: { apiKey: "secret" } },
  );
  assert.equal(request.headers.Authorization, "Bearer secret");
  assert.equal(request.headers.Accept, "application/json");
  assert.equal(request.url, "https://getminds.ai/api/v1/studies");
});

test("tests the connection against /auth/me and labels it", async () => {
  const z = fakeZ(() => response({ id: "eaac5ce7-6951-4e0e-a0ec-4940e8f9b7b9" }));
  const me = await App.authentication.test(z, { authData: {} });
  assert.equal(z.calls[0].url, "https://getminds.ai/api/v1/auth/me");
  assert.equal(App.authentication.connectionLabel(z, { authData: {}, inputData: me }), "Minds user eaac5ce7");
  assert.equal(App.authentication.fields.length, 1);
});

test("turns API errors into actionable messages", () => {
  const z = fakeZ(() => null);
  assert.throws(() => handleErrors({ status: 401, data: {} }, z), /rejected the API key/);
  assert.throws(
    () => handleErrors({ status: 404, data: { message: "Study not found" } }, z),
    /Minds API error: Study not found/,
  );
  const skipped = { status: 404, data: {}, skipThrowForStatus: true };
  assert.equal(handleErrors(skipped, z), skipped);
});

test("polls Studies page by page in the summary view", async () => {
  const z = fakeZ(() => response({ data: [{ id: "study-1", name: "One" }] }));
  const result = await App.triggers.new_study.operation.perform(z, { meta: { page: 2 } });
  assert.equal(z.calls[0].url, "https://getminds.ai/api/v1/studies");
  assert.deepEqual(z.calls[0].params, { view: "summary", limit: 100, offset: 200 });
  assert.equal(result[0].id, "study-1");
});

test("creates a Study with de-duplicated Audience IDs", async () => {
  const z = fakeZ((options) => response({ data: { id: "study-1", name: options.body.name } }, 201));
  const result = await App.creates.create_study.operation.perform(z, {
    inputData: {
      name: "Positioning check",
      audienceIds: ["audience-1", " audience-2", "audience-1"],
      isLinkSharingEnabled: false,
    },
  });
  assert.equal(z.calls[0].url, "https://getminds.ai/api/v1/studies");
  assert.deepEqual(z.calls[0].body, {
    name: "Positioning check",
    audienceIds: ["audience-1", "audience-2"],
    isLinkSharingEnabled: false,
  });
  assert.equal(result.id, "study-1");
});

test("finds a Study by ID and treats 404 as no result", async () => {
  const found = fakeZ(() => response({ data: { id: "study-1", name: "One" } }));
  assert.deepEqual(
    (await App.searches.find_study.operation.perform(found, { inputData: { studyId: "study-1" } })).map((s) => s.id),
    ["study-1"],
  );
  assert.equal(found.calls[0].url, "https://getminds.ai/api/v1/studies/study-1");
  const missing = fakeZ(() => response({ message: "Study not found" }, 404));
  assert.deepEqual(await App.searches.find_study.operation.perform(missing, { inputData: { studyId: "x" } }), []);
});

test("finds a Study by exact name through the server-side name search", async () => {
  const z = fakeZ((options) =>
    response({
      data:
        options.params.offset === 0
          ? Array.from({ length: 100 }, (_, index) => ({ id: `s-${index}`, name: `Homepage Review ${index}` }))
          : [{ id: "target", name: "Homepage Review" }],
    }),
  );
  const result = await App.searches.find_study.operation.perform(z, { inputData: { name: " homepage review " } });
  assert.deepEqual(result.map((s) => s.id), ["target"]);
  assert.deepEqual(
    z.calls.map((call) => call.params),
    [
      { view: "summary", search: "homepage review", limit: 100, offset: 0 },
      { view: "summary", search: "homepage review", limit: 100, offset: 100 },
    ],
  );
});

test("a name that only matches as a substring is no result, in one request", async () => {
  const z = fakeZ(() => response({ data: [{ id: "s-1", name: "Homepage Review Q4" }] }));
  assert.deepEqual(await App.searches.find_study.operation.perform(z, { inputData: { name: "Homepage Review" } }), []);
  assert.equal(z.calls.length, 1);
});

test("searches with a term the API matches literally and accepts", async () => {
  const termFor = async (name) => {
    const z = fakeZ(() => response({ data: [{ id: "s-1", name }] }));
    const result = await App.searches.find_study.operation.perform(z, { inputData: { name } });
    assert.deepEqual(result.map((s) => s.id), ["s-1"]);
    return z.calls[0].params.search;
  };
  // A backslash is an escape character in the API's name filter.
  assert.equal(await termFor("Q4\\Homepage review"), "Homepage review");
  assert.equal(await termFor("Q4\\"), "Q4");
  assert.equal(await termFor("\\"), undefined);
  // The API rejects a term over 200 characters.
  const long = `${"x".repeat(199)} ${"y".repeat(50)}`;
  assert.equal(await termFor(long), "x".repeat(199));
});

test("returns no summary until one is persisted", async () => {
  const empty = fakeZ(() => response({ data: { summary: null, revision: 0 } }));
  assert.deepEqual(
    await App.searches.get_study_summary.operation.perform(empty, { inputData: { studyId: "study-1" } }),
    [],
  );
  const ready = fakeZ(() => response({ data: { summary: { headline: "Clear" }, revision: 3 } }));
  const summaries = await App.searches.get_study_summary.operation.perform(ready, {
    inputData: { studyId: "study-1" },
  });
  assert.deepEqual(summaries, [{
    id: "study-1-summary-3",
    studyId: "study-1",
    summary: { headline: "Clear" },
    revision: 3,
  }]);
  const [summary] = summaries;
  assert.equal(ready.calls[0].url, "https://getminds.ai/api/v1/studies/study-1/summary");
  assert.equal(summary.id, "study-1-summary-3");
  assert.equal(summary.studyId, "study-1");
});

test("returns an empty summary search result when Minds reports the Study is missing", async () => {
  const z = fakeZ((options) => handleErrors({
    ...response({ message: "Study not found" }, 404),
    skipThrowForStatus: options.skipThrowForStatus,
  }, z));
  assert.deepEqual(
    await App.searches.get_study_summary.operation.perform(z, { inputData: { studyId: "missing-study" } }),
    [],
  );
  assert.equal(z.calls[0].url, "https://getminds.ai/api/v1/studies/missing-study/summary");
});

test("does not treat other summary request errors as an empty search result", async () => {
  for (const status of [401, 403, 429, 500]) {
    const z = fakeZ(() => response({ message: "Request failed" }, status));
    await assert.rejects(
      App.searches.get_study_summary.operation.perform(z, { inputData: { studyId: "study-1" } }),
      new RegExp(`HTTP ${status}`),
    );
  }
});

test("previews a research plan without exposing a run action", async () => {
  const z = fakeZ(() => response({ data: { draftPlanId: "draft-1", status: "needs_confirmation" } }));
  const result = await App.creates.preview_research_plan.operation.perform(z, {
    inputData: {
      studyId: "study-1",
      idempotencyKey: "event-1",
      request: "Evaluate the positioning",
      studyLocale: "de",
      sourceLabel: "Landing page copy",
      sourceContent: "Research without waiting weeks.",
    },
  });
  assert.equal(z.calls[0].url, "https://getminds.ai/api/v1/studies/study-1/research-plans/preview");
  assert.equal(z.calls[0].body.source.kind, "prompt");
  assert.equal(z.calls[0].body.studyLocale, "de");
  assert.equal(result.id, "draft-1");
  assert.equal(result.studyId, "study-1");
});

test("returns an exact draft review link and finds only its completed run", async () => {
  const draftPlanId = 'draft-new';
  const draft = { draftPlanId, draftStatus: 'confirmed', runId: 'run-new' };
  const preview = fakeZ(() => response({ data: draft }));
  const result = await App.creates.preview_research_plan.operation.perform(preview, { inputData: { studyId: 'study-a', request: 'Review clarity', idempotencyKey: 'event-1' } });
  assert.equal(result.reviewUrl, 'https://getminds.ai/?studyId=study-a&draftPlanId=draft-new');
  for (const status of ['running', 'partial', 'failed', 'completed']) {
    const z = fakeZ(options => response({ data: options.url.endsWith('/preview') ? draft : { runId: 'run-new', status, artifacts: [{ id: 'new-artifact' }], calculations: [] } }));
    const found = await App.searches.get_research_results.operation.perform(z, { inputData: { studyId: 'study-a', draftPlanId } });
    assert.equal(found.length, status === 'completed' ? 1 : 0);
    assert.equal(z.calls[1].url, 'https://getminds.ai/api/v1/studies/study-a/research-runs/run-new');
    assert.ok(!z.calls.some(call => call.url.endsWith('/summary')));
  }
  const notStarted = fakeZ(() => response({ data: { ...draft, draftStatus: 'draft' } }));
  assert.deepEqual(await App.searches.get_research_results.operation.perform(notStarted, { inputData: { studyId: 'study-a', draftPlanId } }), []);
  assert.equal(notStarted.calls.length, 1);
  const mismatch = fakeZ(options => response({ data: options.url.endsWith('/preview') ? draft : { runId: 'older-run', status: 'completed' } }));
  await assert.rejects(() => App.searches.get_research_results.operation.perform(mismatch, { inputData: { studyId: 'study-a', draftPlanId } }), /different research run/);
});

test("attaches creative URLs and preserves retry identity without running research", async () => {
  const z = fakeZ(() => response({ data: { draftPlanId: "draft-image", status: "needs_confirmation" } }));
  await App.creates.preview_research_plan.operation.perform(z, { inputData: {
    studyId: "study-1", request: "Review this creative", sourceUrl: "https://assets.example/frame.png", sourceKind: "image", idempotencyKey: "event-1",
  } });
  assert.deepEqual(z.calls[0].body.source, { kind: "image", label: "Zapier creative", url: "https://assets.example/frame.png" });
  assert.equal(z.calls[0].headers["Idempotency-Key"], "event-1");
  assert.equal(z.calls[0].body.run, undefined);
});

test("rejects ambiguous material and non-HTTPS URLs before making an API call", async () => {
  for (const input of [
    { sourceUrl: "http://assets.example/a.png" },
    { sourceUrl: "https://user:password@assets.example/a.png" },
    { sourceUrl: "https://assets.example/a.png", sourceContent: "copy" },
    { sourceUrl: "https://assets.example/a.png", sourceKind: "invalid" },
    { idempotencyKey: "bad key" },
  ]) {
    const z = fakeZ(() => { throw new Error("must not call"); });
    await assert.rejects(App.creates.preview_research_plan.operation.perform(z, { inputData: { studyId: "study-1", request: "Review", idempotencyKey: "event-1", ...input } }));
    assert.equal(z.calls.length, 0);
  }
});

test('observes accepted pending preparation using the same body, request and operation', async () => {
  let calls = 0;
  const operationId = '29a54cb5-4c9b-4883-b4f8-4e23be9a4744';
  const z = fakeZ(() => ++calls === 1
    ? response({ data: { status: 'pending', accepted: true, operationId, requestId: 'source-1' } }, 202)
    : response({ data: { draftPlanId: 'draft-ready', draftStatus: 'draft' } }));
  const draft = await App.creates.preview_research_plan.operation.perform(z, { inputData: { studyId: 'study-a', request: 'Review clarity', idempotencyKey: 'source-1' } });
  assert.equal(draft.draftPlanId, 'draft-ready');
  assert.deepEqual(z.calls[0].body, z.calls[1].body);
  assert.equal(z.calls[1].headers['Idempotency-Key'], 'source-1');
  assert.equal(z.calls[1].headers['X-Minds-Study-Plan-Protocol'], '1');
  assert.equal(z.calls[1].headers['X-Minds-Study-Plan-Operation-Id'], operationId);
  assert.equal(z.calls[0].headers['X-Minds-Study-Plan-Operation-Id'], undefined);
  assert.ok(z.calls.every(call => call.timeout === 4500));
});

test('bounds pending preparation and asks Zapier to retry without returning a fake draft', async () => {
  const z = fakeZ(() => response({ data: { status: 'capability-wait', accepted: false } }, 202));
  await assert.rejects(() => App.creates.preview_research_plan.operation.perform(z, { inputData: { studyId: 'study-a', request: 'Review', idempotencyKey: 'source-1' } }), z.errors.ThrottledError);
  assert.equal(z.calls.length, 4);
  assert.ok(z.calls.every(call => call.headers['Idempotency-Key'] === 'source-1'));
});

test('rejects a changed preparation identity and requires an event identifier before requests', async () => {
  const z = fakeZ(() => response({ data: { status: 'pending', accepted: true, operationId: '29a54cb5-4c9b-4883-b4f8-4e23be9a4744', requestId: 'different-event' } }, 202));
  await assert.rejects(() => App.creates.preview_research_plan.operation.perform(z, { inputData: { studyId: 'study-a', request: 'Review', idempotencyKey: 'source-1' } }), /invalid planning receipt/);
  assert.equal(z.calls.length, 1);
  const empty = fakeZ(() => { throw new Error('must not request'); });
  await assert.rejects(() => App.creates.preview_research_plan.operation.perform(empty, { inputData: { studyId: 'study-a', request: 'Review' } }), /stable source event/);
  assert.equal(empty.calls.length, 0);
});

test('a timed out plan request uses Zapier retry rather than creating a new identity', async () => {
  const z = fakeZ(() => { const error = new Error('timed out'); error.type = 'request-timeout'; throw error; });
  await assert.rejects(() => App.creates.preview_research_plan.operation.perform(z, { inputData: { studyId: 'study-a', request: 'Review', idempotencyKey: 'source-1' } }), z.errors.ThrottledError);
  assert.equal(z.calls.length, 1);
  assert.equal(z.calls[0].headers['Idempotency-Key'], 'source-1');
});
