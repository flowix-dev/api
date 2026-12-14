import assert from "node:assert/strict";
import crypto from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { NextFunction, Request, Response, Router } from "express";
import express from "express";
import { Types } from "mongoose";

const LEGACY_SECRET = "test-legacy-webhook-secret";

process.env.ACCESS_TOKEN_SECRET ??= "test-access-token-secret";
process.env.REFRESH_TOKEN_SECRET ??= "test-refresh-token-secret";
process.env.WEBHOOK_SECRET = LEGACY_SECRET;

const APP_SECRET = "test-whatsapp-app-secret";
const OTHER_SECRET = "another-whatsapp-app-secret";
const VERIFY_TOKEN = "test-verify-token";
const DEFINITION_ID = "64b000000000000000000101";
const WORKFLOW_ID = "64b000000000000000000102";
const OTHER_WORKFLOW_ID = "64b000000000000000000103";
const EXECUTION_ID = "64b000000000000000000104";
const LEGACY_WORKFLOW_ID = "64b000000000000000000105";
const MISSING_MESSAGE = "Missing WhatsApp signature";
const INVALID_MESSAGE = "Invalid WhatsApp signature";
const NOT_FOUND_MESSAGE = "Not Found";

const RAW_PAYLOAD = `{
  "object" : "whatsapp_business_account",
  "entry":[
    {
      "id":"waba-1",
      "changes":[
        {
          "field":"messages",
          "value":{
            "metadata":{ "phone_number_id" : "123456" },
            "contacts":[{"profile":{"name":"María José"},"wa_id":"5491100000000"}],
            "messages":[{"from":"5491100000000","id":"wamid.1","timestamp":"1700000000","text":{"body":"Hola, ¿cómo estás?"}}]
          }
        }
      ]
    }
  ]
}`;

const LEGACY_BODY = JSON.stringify({ type: "custom", payload: { value: 1 } });

interface TestModules {
  routes: typeof import("../src/routes/webhook.routes");
  signature: typeof import("../src/middleware/whatsapp-signature");
  workflowService: typeof import("../src/services/workflow.service").workflowService;
  Workflow: typeof import("../src/models/Workflow").Workflow;
  NodeDefinition: typeof import("../src/models/NodeDefinition").NodeDefinition;
}

let cachedModules: TestModules | null = null;

async function load(): Promise<TestModules> {
  if (!cachedModules) {
    const [routes, signature, workflowServiceModule, workflowModel, nodeDefinitionModel] =
      await Promise.all([
        import("../src/routes/webhook.routes"),
        import("../src/middleware/whatsapp-signature"),
        import("../src/services/workflow.service"),
        import("../src/models/Workflow"),
        import("../src/models/NodeDefinition"),
      ]);
    cachedModules = {
      routes,
      signature,
      workflowService: workflowServiceModule.workflowService,
      Workflow: workflowModel.Workflow,
      NodeDefinition: nodeDefinitionModel.NodeDefinition,
    };
  }
  return cachedModules;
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
    send(payload: unknown): unknown {
      recorded.body = payload;
      return res;
    },
    sendStatus(code: number): unknown {
      recorded.statusCode = code;
      return res;
    },
  };
  recorded.res = res as unknown as Response;
  return recorded;
}

interface WorkflowFixture {
  _id: Types.ObjectId;
  nodes: Array<{ nodeDefinitionId: Types.ObjectId; inputs: Record<string, unknown> }>;
}

interface StubOptions {
  definitions?: Array<{ _id: Types.ObjectId }>;
  workflows?: WorkflowFixture[];
}

interface RunCall {
  workflowId: string;
  triggerData: unknown;
}

let nodeDefinitionFindCalls = 0;
let workflowFindCalls = 0;
let runCalls: RunCall[] = [];

function defaultDefinitions(): Array<{ _id: Types.ObjectId }> {
  return [{ _id: new Types.ObjectId(DEFINITION_ID) }];
}

function workflowFixture(workflowId: string, phoneNumberId: string): WorkflowFixture {
  return {
    _id: new Types.ObjectId(workflowId),
    nodes: [{ nodeDefinitionId: new Types.ObjectId(DEFINITION_ID), inputs: { phoneNumberId } }],
  };
}

async function stubQueries(options: StubOptions = {}): Promise<void> {
  const { NodeDefinition, Workflow, workflowService } = await load();
  const definitions = options.definitions ?? [];
  const workflows = options.workflows ?? [];

  nodeDefinitionFindCalls = 0;
  workflowFindCalls = 0;
  runCalls = [];

  NodeDefinition.find = (() => {
    nodeDefinitionFindCalls += 1;
    return { lean: async () => definitions };
  }) as unknown as typeof NodeDefinition.find;

  Workflow.find = (() => {
    workflowFindCalls += 1;
    return { lean: async () => workflows };
  }) as unknown as typeof Workflow.find;

  const run = async (workflowId: string, triggerData: unknown) => {
    runCalls.push({ workflowId, triggerData });
    return { _id: new Types.ObjectId(EXECUTION_ID), status: "running" };
  };

  workflowService.runWebhookWorkflow = run as unknown as typeof workflowService.runWebhookWorkflow;
}

function readSource(relativePath: string): string {
  return readFileSync(join(process.cwd(), relativePath), "utf8");
}

function setAppSecret(value: string | undefined): void {
  if (value === undefined) {
    delete process.env.WHATSAPP_APP_SECRET;
    return;
  }
  process.env.WHATSAPP_APP_SECRET = value;
}

function rawPayload(): Buffer {
  return Buffer.from(RAW_PAYLOAD, "utf8");
}

function signPayload(payload: Buffer | string, secret = APP_SECRET): string {
  return `sha256=${crypto.createHmac("sha256", secret).update(payload).digest("hex")}`;
}

async function invokeWhatsAppPost(
  body: unknown,
  header?: unknown
): Promise<{ recorded: RecordedResponse; nextCalled: boolean }> {
  const { routes, signature } = await load();
  const recorded = createResponse();
  let nextCalled = false;
  const headers: Record<string, unknown> =
    header === undefined ? {} : { "x-hub-signature-256": header };
  const req = { body, headers } as unknown as Request;
  const next: NextFunction = () => {
    nextCalled = true;
  };

  signature.verifyWhatsAppSignature(req, recorded.res, next);

  if (nextCalled) {
    await routes.handleWhatsAppWebhook(req, recorded.res);
  }

  return { recorded, nextCalled };
}

interface BadHeaderCase {
  label: string;
  header: unknown;
  message: string;
}

function badHeaderCases(): BadHeaderCase[] {
  const raw = rawPayload();
  const hex = crypto.createHmac("sha256", APP_SECRET).update(raw).digest("hex");
  const otherSecretHeader = signPayload(raw, OTHER_SECRET);

  return [
    { label: "absent", header: undefined, message: MISSING_MESSAGE },
    { label: "empty string", header: "", message: MISSING_MESSAGE },
    { label: "single array item", header: [`sha256=${hex}`], message: MISSING_MESSAGE },
    { label: "duplicated header", header: ["a", "b"], message: MISSING_MESSAGE },
    { label: "empty hex", header: "sha256=", message: INVALID_MESSAGE },
    { label: "8 hex chars", header: `sha256=${"a".repeat(8)}`, message: INVALID_MESSAGE },
    { label: "63 hex chars", header: `sha256=${"a".repeat(63)}`, message: INVALID_MESSAGE },
    { label: "65 hex chars", header: `sha256=${"a".repeat(65)}`, message: INVALID_MESSAGE },
    { label: "64 non-hex chars", header: `sha256=${"z".repeat(64)}`, message: INVALID_MESSAGE },
    { label: "64 hex without prefix", header: hex, message: INVALID_MESSAGE },
    { label: "uppercase prefix", header: `SHA256=${hex}`, message: INVALID_MESSAGE },
    { label: "sha1 prefix", header: `sha1=${hex}`, message: INVALID_MESSAGE },
    { label: "signature from another secret", header: otherSecretHeader, message: INVALID_MESSAGE },
  ];
}

test("whatsappSignatureMatches accepts only a sha256 header over the exact bytes", async () => {
  const { signature } = await load();
  const raw = rawPayload();
  const header = signPayload(raw);

  assert.equal(signature.whatsappSignatureMatches(raw, header, APP_SECRET), true);
  assert.equal(signature.whatsappSignatureMatches(raw, header, OTHER_SECRET), false);
  assert.equal(
    signature.whatsappSignatureMatches(Buffer.from(`${RAW_PAYLOAD} `), header, APP_SECRET),
    false
  );
  assert.equal(
    signature.whatsappSignatureMatches(Buffer.from("other body"), header, APP_SECRET),
    false
  );
  assert.equal(signature.whatsappSignatureMatches(raw, header.toUpperCase(), APP_SECRET), false);
});

test("whatsappSignatureMatches never throws on malformed bodies or headers", async () => {
  const { signature } = await load();
  const raw = rawPayload();

  for (const item of badHeaderCases()) {
    assert.doesNotThrow(
      () => signature.whatsappSignatureMatches(raw, item.header, APP_SECRET),
      item.label
    );
    assert.equal(
      signature.whatsappSignatureMatches(raw, item.header, APP_SECRET),
      false,
      item.label
    );
  }

  assert.equal(
    signature.whatsappSignatureMatches(
      "not-a-buffer" as unknown as Buffer,
      signPayload(raw),
      APP_SECRET
    ),
    false
  );
});

test("a valid signature parses the exact raw bytes and runs the workflow once", async () => {
  setAppSecret(APP_SECRET);
  await stubQueries({
    definitions: defaultDefinitions(),
    workflows: [workflowFixture(WORKFLOW_ID, "123456")],
  });
  const raw = rawPayload();

  const { recorded, nextCalled } = await invokeWhatsAppPost(raw, signPayload(raw));

  assert.equal(nextCalled, true);
  assert.equal(recorded.statusCode, 200);
  assert.equal(nodeDefinitionFindCalls, 1);
  assert.equal(workflowFindCalls, 1);
  assert.equal(runCalls.length, 1);
  assert.equal(runCalls[0].workflowId, WORKFLOW_ID);
  assert.deepEqual(runCalls[0].triggerData, JSON.parse(RAW_PAYLOAD));
});

test("the phone_number_id filter still skips non-matching workflows", async () => {
  setAppSecret(APP_SECRET);
  await stubQueries({
    definitions: defaultDefinitions(),
    workflows: [
      workflowFixture(WORKFLOW_ID, "999999"),
      workflowFixture(OTHER_WORKFLOW_ID, "123456"),
    ],
  });
  const raw = rawPayload();

  const { recorded } = await invokeWhatsAppPost(raw, signPayload(raw));

  assert.equal(recorded.statusCode, 200);
  assert.deepEqual(
    runCalls.map((call) => call.workflowId),
    [OTHER_WORKFLOW_ID]
  );
});

test("every missing or invalid signature is a 401 before any query or run", async () => {
  setAppSecret(APP_SECRET);

  for (const item of badHeaderCases()) {
    await stubQueries({
      definitions: defaultDefinitions(),
      workflows: [workflowFixture(WORKFLOW_ID, "123456")],
    });

    const { recorded, nextCalled } = await invokeWhatsAppPost(rawPayload(), item.header);

    assert.equal(nextCalled, false, item.label);
    assert.equal(recorded.statusCode, 401, item.label);
    assert.deepEqual(recorded.body, { message: item.message }, item.label);
    assert.equal(nodeDefinitionFindCalls, 0, item.label);
    assert.equal(workflowFindCalls, 0, item.label);
    assert.equal(runCalls.length, 0, item.label);

    const serialized = JSON.stringify(recorded.body);
    assert.equal(serialized.includes(RAW_PAYLOAD), false, item.label);
    if (typeof item.header === "string" && item.header.length > 0) {
      assert.equal(serialized.includes(item.header), false, item.label);
    }
  }
});

test("a signature replayed against a tampered body is a 401 with no query", async () => {
  setAppSecret(APP_SECRET);
  await stubQueries({
    definitions: defaultDefinitions(),
    workflows: [workflowFixture(WORKFLOW_ID, "123456")],
  });
  const signed = rawPayload();
  const tampered = Buffer.from(RAW_PAYLOAD.replace('"123456"', '"654321"'), "utf8");

  const { recorded, nextCalled } = await invokeWhatsAppPost(tampered, signPayload(signed));

  assert.equal(nextCalled, false);
  assert.equal(recorded.statusCode, 401);
  assert.deepEqual(recorded.body, { message: INVALID_MESSAGE });
  assert.equal(nodeDefinitionFindCalls, 0);
  assert.equal(workflowFindCalls, 0);
  assert.equal(runCalls.length, 0);
});

test("a parsed non-Buffer body is invalid even with a matching signature", async () => {
  setAppSecret(APP_SECRET);
  await stubQueries({
    definitions: defaultDefinitions(),
    workflows: [workflowFixture(WORKFLOW_ID, "123456")],
  });

  const { recorded, nextCalled } = await invokeWhatsAppPost(
    JSON.parse(RAW_PAYLOAD),
    signPayload(rawPayload())
  );

  assert.equal(nextCalled, false);
  assert.equal(recorded.statusCode, 401);
  assert.deepEqual(recorded.body, { message: INVALID_MESSAGE });
  assert.equal(runCalls.length, 0);
});

test("an unset, empty or whitespace secret fails closed with 404", async () => {
  const raw = rawPayload();
  const header = signPayload(raw);

  for (const secret of [undefined, "", "   "]) {
    setAppSecret(secret);
    await stubQueries({
      definitions: defaultDefinitions(),
      workflows: [workflowFixture(WORKFLOW_ID, "123456")],
    });

    const { recorded, nextCalled } = await invokeWhatsAppPost(raw, header);

    assert.equal(nextCalled, false);
    assert.equal(recorded.statusCode, 404);
    assert.deepEqual(recorded.body, { message: NOT_FOUND_MESSAGE });
    assert.equal(nodeDefinitionFindCalls, 0);
    assert.equal(workflowFindCalls, 0);
    assert.equal(runCalls.length, 0);
  }

  setAppSecret(undefined);
});

test("invalid JSON and non-WhatsApp bodies with a valid signature stay a no-op 200", async () => {
  setAppSecret(APP_SECRET);

  for (const candidate of ["{", JSON.stringify({ object: "other" })]) {
    await stubQueries({
      definitions: defaultDefinitions(),
      workflows: [workflowFixture(WORKFLOW_ID, "123456")],
    });
    const raw = Buffer.from(candidate, "utf8");

    const { recorded, nextCalled } = await invokeWhatsAppPost(raw, signPayload(raw));

    assert.equal(nextCalled, true);
    assert.equal(recorded.statusCode, 200);
    assert.equal(nodeDefinitionFindCalls, 0);
    assert.equal(workflowFindCalls, 0);
    assert.equal(runCalls.length, 0);
  }
});

test("the GET verification challenge keeps its behavior", async () => {
  const { routes } = await load();
  process.env.WHATSAPP_VERIFY_TOKEN = VERIFY_TOKEN;

  const accepted = createResponse();
  await routes.handleWhatsAppVerification(
    {
      query: {
        "hub.mode": "subscribe",
        "hub.verify_token": VERIFY_TOKEN,
        "hub.challenge": "challenge-123",
      },
    } as unknown as Request,
    accepted.res
  );
  assert.equal(accepted.statusCode, 200);
  assert.equal(accepted.body, "challenge-123");

  const wrongToken = createResponse();
  await routes.handleWhatsAppVerification(
    {
      query: {
        "hub.mode": "subscribe",
        "hub.verify_token": "wrong-token",
        "hub.challenge": "challenge-123",
      },
    } as unknown as Request,
    wrongToken.res
  );
  assert.equal(wrongToken.statusCode, 403);

  const missingMode = createResponse();
  await routes.handleWhatsAppVerification(
    { query: { "hub.verify_token": VERIFY_TOKEN } } as unknown as Request,
    missingMode.res
  );
  assert.equal(missingMode.statusCode, 403);

  delete process.env.WHATSAPP_VERIFY_TOKEN;

  const unconfigured = createResponse();
  await routes.handleWhatsAppVerification(
    {
      query: { "hub.mode": "subscribe", "hub.verify_token": VERIFY_TOKEN, "hub.challenge": "x" },
    } as unknown as Request,
    unconfigured.res
  );
  assert.equal(unconfigured.statusCode, 403);
});

test("index.ts scopes the raw parser to the WhatsApp webhook before express.json", () => {
  const source = readSource("src/index.ts");
  const rawIndex = source.indexOf("express.raw(");
  const jsonIndex = source.indexOf("app.use(express.json())");

  assert.ok(rawIndex >= 0);
  assert.ok(jsonIndex >= 0);
  assert.ok(rawIndex < jsonIndex);
  assert.doesNotMatch(source, /app\.use\(express\.raw\(/);
  assert.match(source, /express\.raw\(\{ type: "\*\/\*" \}\)/);

  const rawLine = source.slice(
    source.lastIndexOf("\n", rawIndex) + 1,
    source.indexOf("\n", rawIndex)
  );
  assert.match(rawLine, /webhooks\/whatsapp/);
  assert.match(rawLine, /API_PREFIX/);
});

test("the legacy webhook signature middleware keeps its own header and body handling", () => {
  const source = readSource("src/middleware/webhook-auth.ts");

  assert.match(source, /x-webhook-signature/);
  assert.match(source, /x-webhook-timestamp/);
  assert.doesNotMatch(source, /whatsapp-signature/);
  assert.doesNotMatch(source, /x-hub-signature-256/);
});

function buildMirroredApp(router: Router): express.Express {
  const app = express();
  const apiPrefix = "";
  app.use(`${apiPrefix}/webhooks/whatsapp`, express.raw({ type: "*/*" }));
  app.use(express.json());
  app.use("/webhooks", router);
  app.post("/other", (req, res) => {
    res.json({ isBuffer: Buffer.isBuffer(req.body), body: req.body });
  });
  return app;
}

async function withServer(
  app: express.Express,
  run: (baseUrl: string) => Promise<void>
): Promise<void> {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && typeof address !== "string");

  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

test("the mirrored registration keeps JSON routes parsed and signs raw WhatsApp bytes", async () => {
  const { routes } = await load();
  setAppSecret(APP_SECRET);
  await stubQueries({
    definitions: defaultDefinitions(),
    workflows: [workflowFixture(WORKFLOW_ID, "123456")],
  });
  const app = buildMirroredApp(routes.default);

  await withServer(app, async (baseUrl) => {
    const other = await fetch(`${baseUrl}/other`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ hello: "mundo" }),
    });
    assert.equal(other.status, 200);
    assert.deepEqual(await other.json(), { isBuffer: false, body: { hello: "mundo" } });

    const raw = rawPayload();
    const signed = await fetch(`${baseUrl}/webhooks/whatsapp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": signPayload(raw),
      },
      body: raw,
    });
    assert.equal(signed.status, 200);
    assert.equal(runCalls.length, 1);
    assert.equal(runCalls[0].workflowId, WORKFLOW_ID);

    const unsigned = await fetch(`${baseUrl}/webhooks/whatsapp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: rawPayload(),
    });
    assert.equal(unsigned.status, 401);
    assert.equal(runCalls.length, 1);
  });
});

test("the legacy signed webhook route still answers 202 and runs the workflow", async () => {
  const { routes } = await load();
  await stubQueries();
  const app = buildMirroredApp(routes.default);
  const timestamp = Date.now().toString();
  const signature = crypto
    .createHmac("sha256", LEGACY_SECRET)
    .update(`${timestamp}.${LEGACY_BODY}`)
    .digest("hex");

  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/webhooks/${LEGACY_WORKFLOW_ID}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-webhook-timestamp": timestamp,
        "x-webhook-signature": signature,
      },
      body: LEGACY_BODY,
    });

    assert.equal(response.status, 202);
    const payload = (await response.json()) as {
      message?: unknown;
      execution?: { _id?: unknown; status?: unknown };
    };
    assert.equal(payload.message, "Workflow execution started");
    assert.equal(payload.execution?._id, EXECUTION_ID);
    assert.equal(payload.execution?.status, "running");
    assert.deepEqual(
      runCalls.map((call) => call.workflowId),
      [LEGACY_WORKFLOW_ID]
    );
  });
});
