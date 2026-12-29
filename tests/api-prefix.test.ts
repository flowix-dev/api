import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import type { Express, Router } from "express";
import { Types } from "mongoose";

process.env.ACCESS_TOKEN_SECRET ??= "test-access-token-secret";
process.env.REFRESH_TOKEN_SECRET ??= "test-refresh-token-secret";

const APP_SECRET = "test-whatsapp-app-secret";
const DEFINITION_ID = "64c000000000000000000201";
const WORKFLOW_ID = "64c000000000000000000202";
const EXECUTION_ID = "64c000000000000000000203";
const PHONE_NUMBER_ID = "123456";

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

const ROUTE_MOUNTS = [
  "/auth",
  "/users",
  "/workflows",
  "/node-definitions",
  "/executions",
  "/chats",
  "/models",
  "/assistants",
  "/credentials",
  "/webhooks",
  "/workflow-chat",
  "/chatbots",
  "/chatbots",
];

const REDIRECT_URIS: Array<readonly [string, string]> = [
  ["GOOGLE_REDIRECT_URI", "gmail"],
  ["GOOGLE_REDIRECT_URI_GOOGLE", "google"],
  ["MICROSOFT_REDIRECT_URI", "outlook"],
  ["SLACK_REDIRECT_URI", "slack"],
  ["DISCORD_REDIRECT_URI", "discord"],
  ["WHATSAPP_REDIRECT_URI", "whatsapp"],
];

const PROTECTED_PATHS = ["/auth/me", "/workflows", "/credentials/gmail", "/chatbots"];

const FRESH_PREFIX_SCRIPT =
  'import("./src/api-prefix.ts").then((module) => process.stdout.write(module.API_PREFIX));';

const FRESH_EMBED_SCRIPT = `
(async () => {
  const express = (await import("express")).default;
  const routeModule = await import("./src/routes/public-chatbot.routes.ts");
  const routes = typeof routeModule.default === "function" ? routeModule.default : routeModule.default.default;
  const { Chatbot } = await import("./src/models/Chatbot.ts");
  const { Types } = await import("mongoose");
  const chatbotId = "64c000000000000000000301";
  Chatbot.findById = () => ({
    select: () => ({ lean: async () => ({ _id: new Types.ObjectId(chatbotId) }) }),
  });
  const app = express();
  app.use("/chatbots", routes);
  const server = app.listen(0, "127.0.0.1", async () => {
    const address = server.address();
    const response = await fetch("http://127.0.0.1:" + address.port + "/chatbots/" + chatbotId + "/embed.js");
    process.stdout.write(await response.text());
    server.close();
  });
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
`;

interface ApiModules {
  prefix: typeof import("../src/api-prefix");
  router: typeof import("../src/api-router");
  workflowService: typeof import("../src/services/workflow.service").workflowService;
  Workflow: typeof import("../src/models/Workflow").Workflow;
  NodeDefinition: typeof import("../src/models/NodeDefinition").NodeDefinition;
  Chatbot: typeof import("../src/models/Chatbot").Chatbot;
}

let cachedModules: ApiModules | null = null;

async function load(): Promise<ApiModules> {
  if (!cachedModules) {
    const [
      prefix,
      router,
      workflowServiceModule,
      workflowModel,
      nodeDefinitionModel,
      chatbotModel,
    ] = await Promise.all([
      import("../src/api-prefix"),
      import("../src/api-router"),
      import("../src/services/workflow.service"),
      import("../src/models/Workflow"),
      import("../src/models/NodeDefinition"),
      import("../src/models/Chatbot"),
    ]);
    cachedModules = {
      prefix,
      router,
      workflowService: workflowServiceModule.workflowService,
      Workflow: workflowModel.Workflow,
      NodeDefinition: nodeDefinitionModel.NodeDefinition,
      Chatbot: chatbotModel.Chatbot,
    };
  }
  return cachedModules;
}

interface WorkflowFixture {
  _id: Types.ObjectId;
  nodes: Array<{ nodeDefinitionId: Types.ObjectId; inputs: Record<string, unknown> }>;
}

interface RunCall {
  workflowId: string;
  triggerData: unknown;
}

interface StubOptions {
  definitions?: Array<{ _id: Types.ObjectId }>;
  workflows?: WorkflowFixture[];
}

let nodeDefinitionFindCalls = 0;
let workflowFindCalls = 0;
let runCalls: RunCall[] = [];

function workflowFixture(workflowId: string, phoneNumberId: string): WorkflowFixture {
  return {
    _id: new Types.ObjectId(workflowId),
    nodes: [{ nodeDefinitionId: new Types.ObjectId(DEFINITION_ID), inputs: { phoneNumberId } }],
  };
}

async function stubQueries(options: StubOptions = {}): Promise<void> {
  const { NodeDefinition, Workflow, workflowService } = await load();
  const definitions = options.definitions ?? [{ _id: new Types.ObjectId(DEFINITION_ID) }];
  const workflows = options.workflows ?? [workflowFixture(WORKFLOW_ID, PHONE_NUMBER_ID)];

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

function signPayload(payload: Buffer): string {
  return `sha256=${crypto.createHmac("sha256", APP_SECRET).update(payload).digest("hex")}`;
}

function whatsAppHeaders(payload: Buffer): Record<string, string> {
  return { "content-type": "application/json", "x-hub-signature-256": signPayload(payload) };
}

function createConfiguredApp(prefix: string, createRouter: () => Router): Express {
  const app = express();
  app.use(cors({ origin: "http://localhost:3000", credentials: true }));
  app.use(`${prefix}/webhooks/whatsapp`, express.raw({ type: "*/*" }));
  app.use(express.json());
  app.use(cookieParser());
  app.use(prefix, createRouter());
  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });
  return app;
}

function withEnv(name: string, value: string | undefined, run: () => Promise<void>): Promise<void> {
  const original = process.env[name];
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
  return run().finally(() => {
    if (original === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = original;
    }
  });
}

async function withServer(app: Express, run: (baseUrl: string) => Promise<void>): Promise<void> {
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

function prefixInFreshProcess(nodeEnv: string | undefined): string {
  const env: NodeJS.ProcessEnv = { ...process.env };

  if (nodeEnv === undefined) {
    delete env.NODE_ENV;
  } else {
    env.NODE_ENV = nodeEnv;
  }

  return execFileSync(process.execPath, ["--import", "tsx", "-e", FRESH_PREFIX_SCRIPT], {
    cwd: process.cwd(),
    env,
    encoding: "utf8",
  }).trim();
}

function embedScriptInFreshProductionProcess(apiBaseUrl: string): string {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "production",
    API_BASE_URL: apiBaseUrl,
  };
  return execFileSync(process.execPath, ["--import", "tsx", "-e", FRESH_EMBED_SCRIPT], {
    cwd: process.cwd(),
    env,
    encoding: "utf8",
  });
}

function whatsAppRawParserLine(source: string): string {
  const rawIndex = source.indexOf("express.raw(");
  assert.ok(rawIndex >= 0);
  return source.slice(source.lastIndexOf("\n", rawIndex) + 1, source.indexOf("\n", rawIndex));
}

test("the api prefix is empty in production and /api for development, test and unset NODE_ENV", async () => {
  const { prefix } = await load();
  const expectedCurrent = process.env.NODE_ENV === "production" ? "" : "/api";
  assert.equal(prefix.API_PREFIX, expectedCurrent, String(process.env.NODE_ENV));

  const expectedByEnv: Array<[string | undefined, string]> = [
    ["production", ""],
    ["development", "/api"],
    ["test", "/api"],
    [undefined, "/api"],
  ];
  for (const [nodeEnv, expected] of expectedByEnv) {
    assert.equal(prefixInFreshProcess(nodeEnv), expected, String(nodeEnv));
  }
});

test("src/api-prefix derives the prefix from NODE_ENV and index.ts mounts through API_PREFIX", () => {
  const indexSource = readSource("src/index.ts");
  const prefixSource = readSource("src/api-prefix.ts");

  assert.match(prefixSource, /process\.env\.NODE_ENV/);
  assert.match(prefixSource, /production/);
  assert.match(prefixSource, /"\/api"/);
  assert.match(prefixSource, /""/);
  assert.match(indexSource, /app\.use\(API_PREFIX, createApiRouter\(\)\);/);
  assert.match(indexSource, /app\.get\("\/health"/);

  const rawLine = whatsAppRawParserLine(indexSource);
  assert.match(rawLine, /webhooks\/whatsapp/);
  assert.match(rawLine, /API_PREFIX/);
  assert.ok(indexSource.indexOf("express.raw(") < indexSource.indexOf("app.use(express.json())"));
  assert.ok(
    indexSource.indexOf("`${API_PREFIX}/webhooks/whatsapp`") <
      indexSource.indexOf("createApiRouter()")
  );
});

test("the extracted router keeps the thirteen mounts in order", async () => {
  const { router } = await load();
  const source = readSource("src/api-router.ts");
  const mounts = [...source.matchAll(/router\.use\("([^"]+)"/g)].map((match) => match[1]);

  assert.deepEqual(mounts, ROUTE_MOUNTS);

  const chatbotMounts = source
    .split("\n")
    .filter((line) => line.includes('router.use("/chatbots"'));

  assert.equal(chatbotMounts.length, 2);
  assert.match(chatbotMounts[0], /publicChatbotRoutes/);
  assert.match(chatbotMounts[1], /chatbotRoutes/);
  assert.equal(typeof router.createApiRouter, "function");
});

test("every protected route answers under the active prefix and 404s without it", async () => {
  const { prefix, router } = await load();
  const app = createConfiguredApp(prefix.API_PREFIX, router.createApiRouter);

  await withServer(app, async (baseUrl) => {
    for (const path of PROTECTED_PATHS) {
      const prefixed = await fetch(`${baseUrl}${prefix.API_PREFIX}${path}`);
      assert.equal(prefixed.status, 401, path);

      const unprefixed = await fetch(`${baseUrl}${path}`);
      assert.equal(unprefixed.status, 404, path);
    }

    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
    const prefixedHealth = await fetch(`${baseUrl}${prefix.API_PREFIX}/health`);
    assert.equal(prefixedHealth.status, 404);
  });
});

test("the production root mount serves protected routes, oauth callback and health without /api", async () => {
  const { router } = await load();
  const app = createConfiguredApp("", router.createApiRouter);

  await withServer(app, async (baseUrl) => {
    for (const path of PROTECTED_PATHS) {
      const root = await fetch(`${baseUrl}${path}`);
      assert.equal(root.status, 401, path);

      const prefixed = await fetch(`${baseUrl}/api${path}`);
      assert.equal(prefixed.status, 404, path);
    }

    const callback = await fetch(`${baseUrl}/credentials/gmail/callback`);
    assert.equal(callback.status, 400);
    assert.match(await callback.text(), /Missing provider or code/);
    const prefixedCallback = await fetch(`${baseUrl}/api/credentials/gmail/callback`);
    assert.equal(prefixedCallback.status, 404);

    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
    const prefixedHealth = await fetch(`${baseUrl}/api/health`);
    assert.equal(prefixedHealth.status, 404);

    const chatbotId = "64c000000000000000000301";
    const widgetConfig = await fetch(`${baseUrl}/chatbots/${chatbotId}/config`);
    assert.equal(widgetConfig.status, 401);
    const prefixedWidgetConfig = await fetch(`${baseUrl}/api/chatbots/${chatbotId}/config`);
    assert.equal(prefixedWidgetConfig.status, 404);
  });
});

test("the oauth callback is only reachable under the api prefix", async () => {
  const { prefix, router } = await load();
  const app = createConfiguredApp(prefix.API_PREFIX, router.createApiRouter);

  await withServer(app, async (baseUrl) => {
    const prefixed = await fetch(`${baseUrl}${prefix.API_PREFIX}/credentials/gmail/callback`);
    assert.equal(prefixed.status, 400);
    assert.match(await prefixed.text(), /Missing provider or code/);

    const unprefixed = await fetch(`${baseUrl}/credentials/gmail/callback`);
    assert.equal(unprefixed.status, 404);
  });
});

test("the whatsapp webhook keeps the raw parser aligned with the api prefix", async () => {
  const { prefix, router } = await load();
  process.env.WHATSAPP_APP_SECRET = APP_SECRET;
  await stubQueries();
  const app = createConfiguredApp(prefix.API_PREFIX, router.createApiRouter);

  try {
    await withServer(app, async (baseUrl) => {
      const raw = Buffer.from(RAW_PAYLOAD, "utf8");

      const signed = await fetch(`${baseUrl}${prefix.API_PREFIX}/webhooks/whatsapp`, {
        method: "POST",
        headers: whatsAppHeaders(raw),
        body: raw,
      });
      assert.equal(signed.status, 200);
      assert.equal(nodeDefinitionFindCalls, 1);
      assert.equal(workflowFindCalls, 1);
      assert.equal(runCalls.length, 1);
      assert.equal(runCalls[0].workflowId, WORKFLOW_ID);
      assert.deepEqual(runCalls[0].triggerData, JSON.parse(RAW_PAYLOAD));

      const unsigned = await fetch(`${baseUrl}${prefix.API_PREFIX}/webhooks/whatsapp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: raw,
      });
      assert.equal(unsigned.status, 401);
      assert.deepEqual(await unsigned.json(), { message: "Missing WhatsApp signature" });
      assert.equal(runCalls.length, 1);

      const unprefixed = await fetch(`${baseUrl}/webhooks/whatsapp`, {
        method: "POST",
        headers: whatsAppHeaders(raw),
        body: raw,
      });
      assert.equal(unprefixed.status, 404);
      assert.equal(runCalls.length, 1);
    });
  } finally {
    delete process.env.WHATSAPP_APP_SECRET;
  }
});

test("the production root mount parses the signed whatsapp webhook and 404s the /api twin", async () => {
  const { router } = await load();
  await withEnv("WHATSAPP_APP_SECRET", APP_SECRET, async () => {
    await stubQueries();
    const app = createConfiguredApp("", router.createApiRouter);

    await withServer(app, async (baseUrl) => {
      const raw = Buffer.from(RAW_PAYLOAD, "utf8");

      const signed = await fetch(`${baseUrl}/webhooks/whatsapp`, {
        method: "POST",
        headers: whatsAppHeaders(raw),
        body: raw,
      });
      assert.equal(signed.status, 200);
      assert.equal(runCalls.length, 1);
      assert.equal(runCalls[0].workflowId, WORKFLOW_ID);
      assert.deepEqual(runCalls[0].triggerData, JSON.parse(RAW_PAYLOAD));

      const prefixed = await fetch(`${baseUrl}/api/webhooks/whatsapp`, {
        method: "POST",
        headers: whatsAppHeaders(raw),
        body: raw,
      });
      assert.equal(prefixed.status, 404);
      assert.equal(runCalls.length, 1);
    });
  });
});

test("the served embed script uses the api base url plus the active prefix", async () => {
  const { prefix, router, Chatbot } = await load();
  const chatbotId = "64c000000000000000000301";
  const originalFindById = Chatbot.findById;
  Chatbot.findById = (() => ({
    select: () => ({
      lean: async () => ({ _id: new Types.ObjectId(chatbotId) }),
    }),
  })) as unknown as typeof Chatbot.findById;

  try {
    await withEnv("API_BASE_URL", undefined, async () => {
      const app = createConfiguredApp(prefix.API_PREFIX, router.createApiRouter);
      await withServer(app, async (baseUrl) => {
        const response = await fetch(
          `${baseUrl}${prefix.API_PREFIX}/chatbots/${chatbotId}/embed.js`
        );
        assert.equal(response.status, 200);
        const script = await response.text();
        assert.ok(script.includes(`apiUrl: "http://localhost:8000${prefix.API_PREFIX}"`));
        assert.ok(script.includes("/chatbots/"));
        assert.equal(script.includes("localhost:3000"), false);

        const widgetRoute = await fetch(
          `${baseUrl}${prefix.API_PREFIX}/chatbots/${chatbotId}/config`
        );
        assert.equal(widgetRoute.status, 401);
      });
    });

    const productionScript = embedScriptInFreshProductionProcess("https://api.flowix.lat");
    assert.ok(productionScript.includes('apiUrl: "https://api.flowix.lat"'));
    assert.ok(productionScript.includes("/chatbots/"));
    assert.equal(productionScript.includes("localhost:3000"), false);
  } finally {
    Chatbot.findById = originalFindById;
  }
});

test("the embed widget source and the oauth redirects agree with the api prefix", async () => {
  const { prefix } = await load();
  const embedSource = readSource("src/routes/public-chatbot.routes.ts");
  const apiUrlLine = embedSource.split("\n").find((line) => line.includes("apiUrl:"));

  assert.ok(apiUrlLine);
  assert.match(apiUrlLine, /getApiBaseUrl\(\)\s*\+\s*API_PREFIX/);
  assert.doesNotMatch(apiUrlLine, /FRONTEND_URL/);
  assert.doesNotMatch(apiUrlLine, /["'`]\/api["'`]/);

  const envLines = readSource(".env.example").split(/\r?\n/);
  for (const [key, provider] of REDIRECT_URIS) {
    const line = envLines.find((candidate) => candidate.startsWith(`${key}=`));
    assert.ok(line, key);
    assert.ok(line.endsWith(`${prefix.API_PREFIX}/credentials/${provider}/callback`), key);
  }
});
