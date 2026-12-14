import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import type { Request, Response } from "express";
import { Types } from "mongoose";
import type { IWorkflowNode } from "../src/interfaces/WorkflowNode";

process.env.ACCESS_TOKEN_SECRET ??= "test-access-token-secret";
process.env.REFRESH_TOKEN_SECRET ??= "test-refresh-token-secret";

const WORKFLOW_ID = "64b000000000000000000020";
const OTHER_WORKFLOW_ID = "64b000000000000000000021";
const EXECUTION_ID = "64b000000000000000000010";
const USER_ID = "64b000000000000000000001";
const NODE_ID = 3;
const TOKEN_REGEX = /^[0-9a-f]{64}\.[0-9a-f]{64}$/;

interface WaitModules {
  wait: typeof import("../src/workflow/executors/webhook-wait.executor");
  routes: typeof import("../src/routes/webhook.routes");
  executionModel: typeof import("../src/models/WorkflowExecution");
  context: typeof import("../src/workflow/execution/ExecutionContext");
  controller: typeof import("../src/controllers/workflow.controller");
}

let cachedModules: WaitModules | null = null;

async function load(): Promise<WaitModules> {
  if (!cachedModules) {
    const [wait, routes, executionModel, context, controller] = await Promise.all([
      import("../src/workflow/executors/webhook-wait.executor"),
      import("../src/routes/webhook.routes"),
      import("../src/models/WorkflowExecution"),
      import("../src/workflow/execution/ExecutionContext"),
      import("../src/controllers/workflow.controller"),
    ]);
    cachedModules = { wait, routes, executionModel, context, controller };
  }
  return cachedModules;
}

const originalSecret = process.env.WEBHOOK_WAIT_SECRET;
const originalApiBaseUrl = process.env.API_BASE_URL;

afterEach(() => {
  if (originalSecret === undefined) {
    delete process.env.WEBHOOK_WAIT_SECRET;
  } else {
    process.env.WEBHOOK_WAIT_SECRET = originalSecret;
  }
  if (originalApiBaseUrl === undefined) {
    delete process.env.API_BASE_URL;
  } else {
    process.env.API_BASE_URL = originalApiBaseUrl;
  }
});

interface UpdateCall {
  filter: unknown;
  update: Record<string, unknown>;
}

interface UpdateStub {
  calls: UpdateCall[];
  restore: () => void;
}

function installUpdateOne(
  impl?: (filter: unknown, update: unknown) => Promise<unknown>
): UpdateStub {
  const model = cachedModules!.executionModel.WorkflowExecution;
  const original = model.updateOne;
  const calls: UpdateCall[] = [];
  const stub = async (filter: unknown, update: unknown): Promise<unknown> => {
    calls.push({ filter, update: update as Record<string, unknown> });
    return impl ? impl(filter, update) : { acknowledged: true };
  };
  model.updateOne = stub as unknown as typeof model.updateOne;
  return {
    calls,
    restore: () => {
      model.updateOne = original;
    },
  };
}

interface PersistedWebhookWait {
  nodeId: number;
  url: string;
  expiresAt: Date;
}

function findSetWait(calls: UpdateCall[]): PersistedWebhookWait | null {
  for (const call of calls) {
    const set = call.update.$set as { webhookWait?: PersistedWebhookWait } | undefined;
    if (set?.webhookWait) {
      return set.webhookWait;
    }
  }
  return null;
}

function unsetWaitCalls(calls: UpdateCall[]): unknown[] {
  return calls
    .filter((call) => {
      const unset = call.update.$unset as { webhookWait?: unknown } | undefined;
      return unset?.webhookWait !== undefined;
    })
    .map((call) => call.filter);
}

function tokenFromUrl(url: string): string {
  const token = new URL(url).searchParams.get("token");
  assert.ok(token, "expected a token query parameter");
  return token;
}

function makeNode(id: number): IWorkflowNode {
  return {
    id,
    nodeDefinitionId: new Types.ObjectId("64b000000000000000000030"),
    disabled: false,
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    inputs: {},
  };
}

function makeContext(workflowId = WORKFLOW_ID, executionId = EXECUTION_ID) {
  const { context } = cachedModules!;
  const instance = new context.ExecutionContext();
  instance.workflowId = workflowId;
  instance.executionId = executionId;
  instance.userId = USER_ID;
  return instance;
}

interface RecordedResponse {
  statusCode: number;
  body: unknown;
  res: Response;
}

function createResponse(): RecordedResponse {
  const recorded: RecordedResponse = {
    statusCode: 200,
    body: undefined,
    res: undefined as unknown as Response,
  };
  const res = {
    status(code: number): unknown {
      recorded.statusCode = code;
      return res;
    },
    json(payload: unknown): unknown {
      recorded.body = payload;
      return res;
    },
    setHeader(_name: string, _value: string): unknown {
      return res;
    },
    send(payload: unknown): unknown {
      recorded.body = payload;
      return res;
    },
  };
  recorded.res = res as unknown as Response;
  return recorded;
}

interface PostWaitOptions {
  workflowId?: string;
  nodeId?: string;
  query?: Record<string, unknown>;
  body?: unknown;
}

async function postWait(options: PostWaitOptions = {}): Promise<RecordedResponse> {
  const { routes } = cachedModules!;
  const recorded = createResponse();
  const req = {
    params: {
      workflowId: options.workflowId ?? WORKFLOW_ID,
      nodeId: options.nodeId ?? String(NODE_ID),
    },
    query: options.query ?? {},
    body: options.body,
  } as unknown as Request;
  await routes.handleWebhookWait(req, recorded.res);
  return recorded;
}

interface StartedWait {
  promise: Promise<{ outputs: Record<string, unknown> }>;
  context: ReturnType<typeof makeContext>;
}

function startWait(
  options: {
    workflowId?: string;
    executionId?: string;
    nodeId?: number;
    timeout?: number;
  } = {}
): StartedWait {
  const { wait } = cachedModules!;
  const context = makeContext(options.workflowId, options.executionId);
  const node = makeNode(options.nodeId ?? NODE_ID);
  const inputs = options.timeout === undefined ? {} : { timeout: options.timeout };
  const promise = new wait.WebhookWaitExecutor().execute(node, inputs, context);
  return { promise, context };
}

function setSecret(value: string): void {
  process.env.WEBHOOK_WAIT_SECRET = value;
}

test("tokens are nonce.signature and the callback URL carries the api prefix", async () => {
  const { wait } = await load();
  setSecret("secret-a");
  process.env.API_BASE_URL = "https://api.example.test/";

  const token = wait.createWebhookWaitToken(WORKFLOW_ID, NODE_ID);
  assert.match(token, TOKEN_REGEX);
  assert.notEqual(token, wait.createWebhookWaitToken(WORKFLOW_ID, NODE_ID));
  assert.equal(
    wait.getPendingWebhookUrl(WORKFLOW_ID, NODE_ID, token),
    `https://api.example.test/api/webhooks/${WORKFLOW_ID}/${NODE_ID}/wait?token=${token}`
  );

  delete process.env.API_BASE_URL;
  assert.equal(
    wait.getPendingWebhookUrl(WORKFLOW_ID, NODE_ID, token),
    `http://localhost:8000/api/webhooks/${WORKFLOW_ID}/${NODE_ID}/wait?token=${token}`
  );
});

test("resolveWebhookWait rejects malformed, foreign and forged tokens", async () => {
  const { wait } = await load();
  setSecret("secret-a");
  const token = wait.createWebhookWaitToken(WORKFLOW_ID, NODE_ID);
  const [nonce, signature] = token.split(".");

  const badTokens: unknown[] = [
    "abc",
    nonce,
    `${nonce}.${signature.slice(0, 62)}`,
    `${nonce}.${signature}ab`,
    token.toUpperCase(),
    `${nonce}.${"0".repeat(64)}`,
    null,
    123,
    [token],
    "",
  ];
  for (const candidate of badTokens) {
    assert.equal(
      wait.resolveWebhookWait(WORKFLOW_ID, String(NODE_ID), candidate, {}),
      "invalid-token"
    );
  }

  const pairs: Array<[unknown, unknown]> = [
    ["abc", String(NODE_ID)],
    [WORKFLOW_ID, "01"],
    [WORKFLOW_ID, "-1"],
    [WORKFLOW_ID, "1e3"],
    [WORKFLOW_ID, "abc"],
    [WORKFLOW_ID, ` ${NODE_ID}`],
    [WORKFLOW_ID, NODE_ID],
    [WORKFLOW_ID, String(NODE_ID + 1)],
    [OTHER_WORKFLOW_ID, String(NODE_ID)],
  ];
  for (const [workflowId, nodeId] of pairs) {
    assert.equal(wait.resolveWebhookWait(workflowId, nodeId, token, {}), "invalid-token");
  }

  setSecret("secret-b");
  const otherSecretToken = wait.createWebhookWaitToken(WORKFLOW_ID, NODE_ID);
  setSecret("secret-a");
  assert.equal(
    wait.resolveWebhookWait(WORKFLOW_ID, String(NODE_ID), otherSecretToken, {}),
    "invalid-token"
  );

  assert.equal(wait.resolveWebhookWait(WORKFLOW_ID, String(NODE_ID), token, {}), "not-waiting");
});

test("a valid token resolves a matching pending wait once and parses results", async () => {
  const { wait } = await load();
  setSecret("secret-a");

  const cases: Array<{ body: unknown; expected: unknown }> = [
    { body: { hello: "world" }, expected: { hello: "world" } },
    { body: '{"a":1}', expected: { a: 1 } },
    { body: "plain", expected: "plain" },
    { body: [1, 2], expected: [1, 2] },
  ];

  for (const item of cases) {
    const stub = installUpdateOne();
    try {
      const started = startWait({ timeout: 5 });
      const persisted = findSetWait(stub.calls);
      assert.ok(persisted, "expected $set webhookWait");
      assert.equal(persisted.nodeId, NODE_ID);
      const token = tokenFromUrl(persisted.url);
      assert.match(token, TOKEN_REGEX);
      assert.equal(persisted.url, wait.getPendingWebhookUrl(WORKFLOW_ID, NODE_ID, token));

      const first = await postWait({ query: { token }, body: item.body });
      assert.equal(first.statusCode, 200);
      assert.deepEqual(first.body, { message: "Event received" });

      const result = await started.promise;
      assert.deepEqual(result.outputs.data, item.expected);
      assert.equal(typeof result.outputs.receivedAt, "string");
      assert.equal(unsetWaitCalls(stub.calls).length, 1);

      const second = await postWait({ query: { token }, body: item.body });
      assert.equal(second.statusCode, 404);
      assert.deepEqual(second.body, { message: "No pending webhook wait found" });
      assert.equal(unsetWaitCalls(stub.calls).length, 1);
    } finally {
      stub.restore();
    }
  }
});

test("every rejected callback leaves the pending wait untouched", async () => {
  const { wait } = await load();
  setSecret("secret-a");
  const stub = installUpdateOne();
  try {
    const started = startWait({ timeout: 5 });
    const persisted = findSetWait(stub.calls);
    assert.ok(persisted);
    const token = tokenFromUrl(persisted.url);
    const [nonce, signature] = token.split(".");

    const missingCases: PostWaitOptions[] = [
      { query: {} },
      { query: { token: "" } },
      { query: { token: "   " } },
      { query: { token: [token, token] } },
    ];
    for (const options of missingCases) {
      const response = await postWait(options);
      assert.equal(response.statusCode, 401);
      assert.deepEqual(response.body, { message: "Missing webhook wait token" });
    }

    setSecret("secret-b");
    const foreignSecretToken = wait.createWebhookWaitToken(WORKFLOW_ID, NODE_ID);
    setSecret("secret-a");

    const invalidTokenValues: unknown[] = [
      "abc",
      nonce,
      `${nonce}.${signature.slice(0, 62)}`,
      `${nonce}.${signature}ab`,
      token.toUpperCase(),
      `${nonce}.${"0".repeat(64)}`,
      foreignSecretToken,
      wait.createWebhookWaitToken(WORKFLOW_ID, NODE_ID + 1),
      wait.createWebhookWaitToken(OTHER_WORKFLOW_ID, NODE_ID),
    ];
    for (const candidate of invalidTokenValues) {
      const response = await postWait({ query: { token: candidate } });
      assert.equal(response.statusCode, 401);
      assert.deepEqual(response.body, { message: "Invalid webhook wait token" });
    }

    const invalidRoutes: PostWaitOptions[] = [
      { workflowId: "abc", query: { token } },
      { nodeId: "01", query: { token } },
      { nodeId: "-1", query: { token } },
      { nodeId: "1e3", query: { token } },
      { nodeId: "abc", query: { token } },
    ];
    for (const options of invalidRoutes) {
      const response = await postWait(options);
      assert.equal(response.statusCode, 401);
      assert.deepEqual(response.body, { message: "Invalid webhook wait token" });
      const serialized = JSON.stringify(response.body);
      assert.equal(serialized.includes(token), false);
      assert.equal(serialized.includes(WORKFLOW_ID), false);
    }

    assert.equal(unsetWaitCalls(stub.calls).length, 0);
    const accepted = await postWait({ query: { token }, body: { ok: "yes" } });
    assert.equal(accepted.statusCode, 200);
    assert.deepEqual(accepted.body, { message: "Event received" });
    const result = await started.promise;
    assert.deepEqual(result.outputs.data, { ok: "yes" });
    assert.equal(unsetWaitCalls(stub.calls).length, 1);
  } finally {
    stub.restore();
  }
});

test("rotating WEBHOOK_WAIT_SECRET invalidates old tokens and restoring revives them", async () => {
  await load();
  setSecret("secret-a");
  const stub = installUpdateOne();
  try {
    const started = startWait({ timeout: 5 });
    const persisted = findSetWait(stub.calls);
    assert.ok(persisted);
    const token = tokenFromUrl(persisted.url);

    setSecret("secret-b");
    const rejected = await postWait({ query: { token } });
    assert.equal(rejected.statusCode, 401);
    assert.deepEqual(rejected.body, { message: "Invalid webhook wait token" });

    setSecret("secret-a");
    const accepted = await postWait({ query: { token }, body: { ok: true } });
    assert.equal(accepted.statusCode, 200);
    assert.deepEqual(accepted.body, { message: "Event received" });
    const result = await started.promise;
    assert.deepEqual(result.outputs.data, { ok: true });
    assert.equal(unsetWaitCalls(stub.calls).length, 1);
  } finally {
    stub.restore();
  }
});

test("concurrent callbacks with the same token resolve exactly once", async () => {
  const { wait } = await load();
  setSecret("secret-a");
  const stub = installUpdateOne();
  try {
    const started = startWait({ timeout: 5 });
    const persisted = findSetWait(stub.calls);
    assert.ok(persisted);
    const token = tokenFromUrl(persisted.url);

    const [first, second] = await Promise.all([
      postWait({ query: { token }, body: { n: 1 } }),
      postWait({ query: { token }, body: { n: 2 } }),
    ]);
    const statuses = [first.statusCode, second.statusCode].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 404]);
    const notFound = first.statusCode === 404 ? first : second;
    assert.deepEqual(notFound.body, { message: "No pending webhook wait found" });

    const result = await started.promise;
    assert.deepEqual(result.outputs.data, first.statusCode === 200 ? { n: 1 } : { n: 2 });
    assert.equal(unsetWaitCalls(stub.calls).length, 1);
    assert.equal(wait.resolveWebhookWait(WORKFLOW_ID, String(NODE_ID), token, {}), "not-waiting");
  } finally {
    stub.restore();
  }
});

test("a valid token with nothing waiting answers 404", async () => {
  const { wait } = await load();
  setSecret("secret-a");
  const token = wait.createWebhookWaitToken(WORKFLOW_ID, NODE_ID);

  const response = await postWait({ query: { token }, body: {} });
  assert.equal(response.statusCode, 404);
  assert.deepEqual(response.body, { message: "No pending webhook wait found" });
});

test("timeout rejects, removes the entry and clears persistence", async () => {
  const { wait } = await load();
  setSecret("secret-a");
  const stub = installUpdateOne();
  try {
    const started = startWait({ timeout: 0.02 });
    const persisted = findSetWait(stub.calls);
    assert.ok(persisted);
    const token = tokenFromUrl(persisted.url);
    const url = persisted.url;

    await assert.rejects(started.promise, {
      message: "Webhook Wait timeout after 0.02s",
    });
    assert.deepEqual(unsetWaitCalls(stub.calls), [{ _id: EXECUTION_ID }]);
    assert.equal(wait.resolveWebhookWait(WORKFLOW_ID, String(NODE_ID), token, {}), "not-waiting");

    const late = await postWait({ query: { token }, body: {} });
    assert.equal(late.statusCode, 404);
    assert.deepEqual(late.body, { message: "No pending webhook wait found" });
    assert.equal(JSON.stringify(late.body).includes(token), false);
    assert.equal(JSON.stringify(late.body).includes(url), false);
  } finally {
    stub.restore();
  }
});

test("a wait with an empty executionId performs no persistence and still times out", async () => {
  await load();
  setSecret("secret-a");
  const stub = installUpdateOne();
  try {
    const started = startWait({ executionId: "", timeout: 0.02 });
    assert.equal(stub.calls.length, 0);
    await assert.rejects(started.promise, {
      message: "Webhook Wait timeout after 0.02s",
    });
    assert.equal(stub.calls.length, 0);
  } finally {
    stub.restore();
  }
});

test("a failed persistence write is logged without the token or url and does not abort the wait", async () => {
  await load();
  setSecret("secret-a");
  const stub = installUpdateOne(async () => {
    throw new Error("write failed");
  });
  const originalError = console.error;
  const logs: string[] = [];
  console.error = (...data: unknown[]): void => {
    logs.push(data.map((item) => String(item)).join(" "));
  };
  try {
    const started = startWait({ timeout: 5 });
    const persisted = findSetWait(stub.calls);
    assert.ok(persisted);
    const token = tokenFromUrl(persisted.url);

    const response = await postWait({ query: { token }, body: { ok: 1 } });
    assert.equal(response.statusCode, 200);
    const result = await started.promise;
    assert.deepEqual(result.outputs.data, { ok: 1 });
    await Promise.resolve();
    assert.ok(logs.length > 0);
    const joined = logs.join("\n");
    assert.equal(joined.includes(token), false);
    assert.equal(joined.includes(persisted.url), false);
  } finally {
    console.error = originalError;
    stub.restore();
  }
});

test("the owner reads webhookWait.url from GET /executions/:id", async () => {
  const { executionModel, controller } = await load();
  const model = executionModel.WorkflowExecution;
  const originalFindById = model.findById;
  const url = `http://localhost:8000/api/webhooks/${WORKFLOW_ID}/${NODE_ID}/wait?token=abc`;
  const execution = {
    _id: new Types.ObjectId(EXECUTION_ID),
    workflowId: new Types.ObjectId(WORKFLOW_ID),
    triggeredBy: new Types.ObjectId(USER_ID),
    webhookWait: { nodeId: NODE_ID, url, expiresAt: new Date(Date.now() + 1000) },
    populateCalls: [] as unknown[],
    async populate(paths: unknown) {
      execution.populateCalls.push(paths);
      return execution;
    },
  };
  model.findById = (async () => execution) as unknown as typeof model.findById;
  try {
    const recorded = createResponse();
    const req = {
      params: { executionId: EXECUTION_ID },
      user: { userId: USER_ID },
    } as unknown as Request;
    await controller.getExecution(req, recorded.res);

    assert.equal(recorded.statusCode, 200);
    const body = recorded.body as { execution: { webhookWait?: { url?: string } } };
    assert.equal(body.execution.webhookWait?.url, url);
    assert.ok(model.schema.path("webhookWait"), "model must define webhookWait");
  } finally {
    model.findById = originalFindById;
  }
});

test("invalid workflow id or node id is rejected before any write", async () => {
  const { wait, context } = await load();
  setSecret("secret-a");
  const stub = installUpdateOne();
  try {
    const badWorkflow = new context.ExecutionContext();
    badWorkflow.workflowId = "abc";
    badWorkflow.executionId = EXECUTION_ID;
    await assert.rejects(
      new wait.WebhookWaitExecutor().execute(makeNode(NODE_ID), {}, badWorkflow),
      { message: "Webhook Wait requiere un workflowId válido en el contexto" }
    );

    const badNode = new context.ExecutionContext();
    badNode.workflowId = WORKFLOW_ID;
    badNode.executionId = EXECUTION_ID;
    await assert.rejects(new wait.WebhookWaitExecutor().execute(makeNode(-1), {}, badNode), {
      message: "Webhook Wait requiere un workflowId válido en el contexto",
    });

    await assert.rejects(new wait.WebhookWaitExecutor().execute(makeNode(NODE_ID), {}, undefined), {
      message: "ExecutionContext requerido para Webhook Wait",
    });
    assert.equal(stub.calls.length, 0);
  } finally {
    stub.restore();
  }
});
