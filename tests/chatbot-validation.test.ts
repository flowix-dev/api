import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";
import { Types } from "mongoose";
import type { IChatbot } from "../src/interfaces/Chatbot";

process.env.ACCESS_TOKEN_SECRET ??= "test-access-token-secret";
process.env.REFRESH_TOKEN_SECRET ??= "test-refresh-token-secret";

const CHATBOT_ID = "64b000000000000000000001";
const USER_ID = "64b000000000000000000009";
const TOKEN = "0123456789abcdef".repeat(3);

interface ValidationModules {
  validation: typeof import("../src/chatbot-validation");
  service: typeof import("../src/services/chatbot.service");
  controllers: typeof import("../src/controllers/chatbot.controller");
  routes: typeof import("../src/routes/public-chatbot.routes");
  models: typeof import("../src/models/Chatbot");
}

let cachedModules: ValidationModules | null = null;

async function load(): Promise<ValidationModules> {
  if (!cachedModules) {
    const [validation, service, controllers, routes, models] = await Promise.all([
      import("../src/chatbot-validation"),
      import("../src/services/chatbot.service"),
      import("../src/controllers/chatbot.controller"),
      import("../src/routes/public-chatbot.routes"),
      import("../src/models/Chatbot"),
    ]);
    cachedModules = { validation, service, controllers, routes, models };
  }
  return cachedModules;
}

function chatbotFixture(overrides: Partial<IChatbot> = {}): IChatbot {
  return {
    _id: new Types.ObjectId(CHATBOT_ID),
    authorId: new Types.ObjectId(USER_ID),
    name: "Soporte",
    systemPrompt: "Sos un asistente",
    model: "default",
    allowFileUpload: false,
    tools: [],
    position: "bottom-right",
    autoOpen: false,
    showPoweredBy: true,
    publicToken: TOKEN,
    allowedDomains: [],
    files: [],
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  };
}

async function assertRejectsWith(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, pattern);
    return true;
  });
}

let createCalls: unknown[][] = [];

function stubCreate(): () => void {
  const model = cachedModules!.models.Chatbot;
  const original = model.create;
  createCalls = [];
  model.create = (async (...args: unknown[]) => {
    createCalls.push(args);
    return args[0];
  }) as unknown as typeof model.create;
  return () => {
    model.create = original;
  };
}

let updateCalls: unknown[][] = [];

function stubFindOneAndUpdate(): () => void {
  const model = cachedModules!.models.Chatbot;
  const original = model.findOneAndUpdate;
  updateCalls = [];
  model.findOneAndUpdate = (async (...args: unknown[]) => {
    updateCalls.push(args);
    const update = args[1] as { $set?: Record<string, unknown> };
    return { ...chatbotFixture(), ...(update.$set ?? {}) };
  }) as unknown as typeof model.findOneAndUpdate;
  return () => {
    model.findOneAndUpdate = original;
  };
}

let findByIdCalls = 0;

function stubFindById(doc: IChatbot | null): () => void {
  const model = cachedModules!.models.Chatbot;
  const original = model.findById;
  findByIdCalls = 0;
  model.findById = ((..._args: unknown[]) => {
    findByIdCalls += 1;
    return { lean: async () => doc };
  }) as unknown as typeof model.findById;
  return () => {
    model.findById = original;
  };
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
  };
  recorded.res = res as unknown as Response;
  return recorded;
}

function createAuthRequest(input: {
  body?: unknown;
  params?: Record<string, string>;
  query?: Record<string, unknown>;
  headers?: Record<string, string>;
}): Request {
  return {
    user: { userId: USER_ID },
    body: input.body,
    params: input.params ?? {},
    query: input.query ?? {},
    headers: input.headers ?? {},
  } as unknown as Request;
}

type CreateInput = Parameters<
  import("../src/services/chatbot.service").ChatbotService["createChatbot"]
>[1];
type UpdateInput = Parameters<
  import("../src/services/chatbot.service").ChatbotService["updateChatbot"]
>[2];

function createInput(overrides: Record<string, unknown> = {}): CreateInput {
  return {
    name: "Bot",
    systemPrompt: "Prompt",
    ...overrides,
  } as unknown as CreateInput;
}

function updateInput(overrides: Record<string, unknown> = {}): UpdateInput {
  return overrides as unknown as UpdateInput;
}

test("validators accept strict hex colors and normalize invalid values", async () => {
  const { validation } = await load();

  for (const color of ["#fff", "#A1b2C3", "#11223344", " #abc "]) {
    assert.equal(validation.isValidPrimaryColor(color.trim()), true, color);
  }
  for (const color of [
    "#fff}body{display:none}",
    "red",
    "#12",
    "#12345",
    "#gggggg",
    "#fff;background:url(javascript:alert(1))",
    "",
    123,
    null,
  ]) {
    assert.equal(validation.isValidPrimaryColor(color), false, String(color));
  }

  assert.equal(validation.normalizePrimaryColor("#123456"), "#123456");
  assert.equal(validation.normalizePrimaryColor("#fff}body{display:none}"), "#010a35");
  assert.equal(validation.normalizePrimaryColor(undefined), "#010a35");
  assert.equal(validation.normalizeChatbotPosition("bottom-left"), "bottom-left");
  assert.equal(validation.normalizeChatbotPosition("top;display:none"), "bottom-right");
  assert.equal(validation.normalizeChatbotPosition(undefined), "bottom-right");
});

test("validators accept matchable domain entries and reject unsafe ones", async () => {
  const { validation } = await load();

  for (const entry of [
    "example.com",
    "localhost:3000",
    "https://example.com",
    "http://Example.com/app",
    " example.com ",
  ]) {
    assert.equal(validation.isValidAllowedDomainEntry(entry), true, entry);
  }
  for (const entry of [
    "javascript:alert(1)",
    "data:text/html,<script>",
    "<img src=x onerror=alert(1)>",
    "*.example.com",
    "https://",
    "user@example.com",
    "ftp://example.com",
    "example.com/path",
    "file:///etc/passwd",
  ]) {
    assert.equal(validation.isValidAllowedDomainEntry(entry), false, entry);
  }

  assert.deepEqual(
    validation.parseAllowedDomains([
      " example.com ",
      "",
      "  ",
      "localhost:3000",
      "https://example.com",
    ]),
    ["example.com", "localhost:3000", "https://example.com"]
  );
  assert.throws(() => validation.parseAllowedDomains("example.com"), /allowedDomains/);
  assert.throws(() => validation.parseAllowedDomains(["example.com", 42]), /allowedDomains/);
  assert.throws(() => validation.parseAllowedDomains(["javascript:alert(1)"]), /allowedDomains/);

  assert.equal(validation.isValidAvatarUrl("https://cdn.example.com/a.png"), true);
  assert.equal(validation.isValidAvatarUrl("http://example.com/a.png"), true);
  for (const value of [
    "",
    "   ",
    "javascript:alert(1)",
    "data:image/svg+xml,<svg/>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "<img src=x onerror=alert(1)>",
    "not a url",
    42,
    null,
  ]) {
    assert.equal(validation.isValidAvatarUrl(value), false, String(value));
  }
  assert.equal(validation.normalizeAvatarUrl("javascript:alert(1)"), undefined);
  assert.equal(validation.normalizeAvatarUrl("<img src=x>"), undefined);
  assert.equal(
    validation.normalizeAvatarUrl(" https://cdn.example.com/a.png "),
    "https://cdn.example.com/a.png"
  );
});

test("createChatbot accepts 3, 6 and 8 digit hex colors and stores them trimmed", async () => {
  await load();
  const restore = stubCreate();
  try {
    const service = new cachedModules!.service.ChatbotService();
    const cases: Array<[string, string]> = [
      ["#fff", "#fff"],
      ["#A1b2C3", "#A1b2C3"],
      ["#11223344", "#11223344"],
      ["  #abc  ", "#abc"],
    ];
    for (const [input, expected] of cases) {
      createCalls = [];
      await service.createChatbot(USER_ID, createInput({ primaryColor: input }));
      assert.equal(createCalls.length, 1, input);
      const document = createCalls[0]?.[0] as Record<string, unknown>;
      assert.equal(document.primaryColor, expected, input);
      assert.equal(document.position, "bottom-right", input);
      assert.deepEqual(document.allowedDomains, [], input);
    }

    createCalls = [];
    await service.createChatbot(USER_ID, createInput());
    assert.equal(createCalls.length, 1);
    const document = createCalls[0]?.[0] as Record<string, unknown>;
    assert.equal(document.primaryColor, undefined);
  } finally {
    restore();
  }
});

test("createChatbot rejects invalid primaryColor before calling the model", async () => {
  await load();
  const restore = stubCreate();
  try {
    const service = new cachedModules!.service.ChatbotService();
    const payloads: unknown[] = [
      "#fff}body{display:none}",
      "red",
      "#12",
      "#12345",
      "#gggggg",
      "#fff;background:url(javascript:alert(1))",
      123,
      null,
      "",
      "   ",
    ];
    for (const payload of payloads) {
      createCalls = [];
      await assertRejectsWith(
        service.createChatbot(USER_ID, createInput({ primaryColor: payload })),
        /primaryColor/
      );
      assert.equal(createCalls.length, 0, String(payload));
    }
  } finally {
    restore();
  }
});

test("createChatbot enforces the position allow-list with a default when omitted", async () => {
  await load();
  const restore = stubCreate();
  try {
    const service = new cachedModules!.service.ChatbotService();
    for (const position of ["bottom-left", "bottom-right"]) {
      createCalls = [];
      await service.createChatbot(USER_ID, createInput({ position }));
      const document = createCalls[0]?.[0] as Record<string, unknown>;
      assert.equal(document.position, position);
    }
    for (const position of ["top;display:none", "top-left", "", null, 42]) {
      createCalls = [];
      await assertRejectsWith(
        service.createChatbot(USER_ID, createInput({ position })),
        /position/
      );
      assert.equal(createCalls.length, 0, String(position));
    }
  } finally {
    restore();
  }
});

test("createChatbot validates and normalizes allowedDomains before any write", async () => {
  await load();
  const restore = stubCreate();
  try {
    const service = new cachedModules!.service.ChatbotService();
    createCalls = [];
    await service.createChatbot(
      USER_ID,
      createInput({
        allowedDomains: [" example.com ", "", "localhost:3000", "https://example.com"],
      })
    );
    const allowedDocument = createCalls[0]?.[0] as Record<string, unknown>;
    assert.deepEqual(allowedDocument.allowedDomains, [
      "example.com",
      "localhost:3000",
      "https://example.com",
    ]);

    for (const allowedDomains of [
      "example.com",
      ["javascript:alert(1)"],
      ["data:text/html,<script>"],
      ["<img src=x onerror=alert(1)>"],
      ["*.example.com"],
      ["https://"],
      ["user@example.com"],
      [42],
      null,
    ]) {
      createCalls = [];
      await assertRejectsWith(
        service.createChatbot(USER_ID, createInput({ allowedDomains })),
        /allowedDomains/
      );
      assert.equal(createCalls.length, 0, String(allowedDomains));
    }
  } finally {
    restore();
  }
});

test("updateChatbot validates primaryColor, position, allowedDomains and avatarUrl before writing", async () => {
  await load();
  const restore = stubFindOneAndUpdate();
  try {
    const service = new cachedModules!.service.ChatbotService();

    updateCalls = [];
    await service.updateChatbot(
      CHATBOT_ID,
      USER_ID,
      updateInput({
        primaryColor: "  #A1b2C3  ",
        position: "bottom-left",
        allowedDomains: [" example.com ", "https://example.com"],
        avatarUrl: " https://cdn.example.com/avatar.png ",
      })
    );
    assert.equal(updateCalls.length, 1);
    const update = updateCalls[0]?.[1] as { $set: Record<string, unknown> };
    assert.equal(update.$set.primaryColor, "#A1b2C3");
    assert.equal(update.$set.position, "bottom-left");
    assert.deepEqual(update.$set.allowedDomains, ["example.com", "https://example.com"]);
    assert.equal(update.$set.avatarUrl, "https://cdn.example.com/avatar.png");

    const invalidCases: Array<{ input: Record<string, unknown>; pattern: RegExp }> = [
      { input: { primaryColor: "#fff}body{display:none}" }, pattern: /primaryColor/ },
      { input: { primaryColor: "red" }, pattern: /primaryColor/ },
      { input: { primaryColor: "" }, pattern: /primaryColor/ },
      { input: { primaryColor: 42 }, pattern: /primaryColor/ },
      { input: { position: "top;display:none" }, pattern: /position/ },
      { input: { position: null }, pattern: /position/ },
      { input: { allowedDomains: ["javascript:alert(1)"] }, pattern: /allowedDomains/ },
      { input: { allowedDomains: ["*.example.com"] }, pattern: /allowedDomains/ },
      { input: { allowedDomains: "example.com" }, pattern: /allowedDomains/ },
      { input: { avatarUrl: "javascript:alert(1)" }, pattern: /avatarUrl/ },
      { input: { avatarUrl: "data:text/html,<script>" }, pattern: /avatarUrl/ },
      { input: { avatarUrl: "vbscript:msgbox(1)" }, pattern: /avatarUrl/ },
      { input: { avatarUrl: "file:///etc/passwd" }, pattern: /avatarUrl/ },
      { input: { avatarUrl: "<img src=x onerror=alert(1)>" }, pattern: /avatarUrl/ },
      { input: { avatarUrl: "" }, pattern: /avatarUrl/ },
      { input: { avatarUrl: 42 }, pattern: /avatarUrl/ },
    ];
    for (const item of invalidCases) {
      updateCalls = [];
      await assertRejectsWith(
        service.updateChatbot(CHATBOT_ID, USER_ID, updateInput({ name: "Nuevo", ...item.input })),
        item.pattern
      );
      assert.equal(updateCalls.length, 0, JSON.stringify(item.input));
    }
  } finally {
    restore();
  }
});

test("create and update controllers return 400 with validation messages without writing", async () => {
  await load();
  const restoreCreate = stubCreate();
  const restoreUpdate = stubFindOneAndUpdate();
  try {
    const controllers = cachedModules!.controllers;

    const createCases: Array<{ body: Record<string, unknown>; pattern: RegExp }> = [
      {
        body: { name: "Bot", systemPrompt: "Prompt", primaryColor: "#fff}body{display:none}" },
        pattern: /primaryColor/,
      },
      {
        body: { name: "Bot", systemPrompt: "Prompt", position: "top;display:none" },
        pattern: /position/,
      },
      {
        body: { name: "Bot", systemPrompt: "Prompt", allowedDomains: ["javascript:alert(1)"] },
        pattern: /allowedDomains/,
      },
    ];
    for (const item of createCases) {
      const recorded = createResponse();
      await controllers.createChatbot(createAuthRequest({ body: item.body }), recorded.res);
      assert.equal(recorded.statusCode, 400);
      const body = recorded.body as { message: string };
      assert.match(body.message, item.pattern);
      assert.equal(createCalls.length, 0);
    }

    const updateCases: Array<{ body: Record<string, unknown>; pattern: RegExp }> = [
      { body: { primaryColor: "red" }, pattern: /primaryColor/ },
      { body: { avatarUrl: "javascript:alert(1)" }, pattern: /avatarUrl/ },
      { body: { allowedDomains: ["user@example.com"] }, pattern: /allowedDomains/ },
      { body: { position: "top-left" }, pattern: /position/ },
    ];
    for (const item of updateCases) {
      const recorded = createResponse();
      await controllers.updateChatbot(
        createAuthRequest({ params: { chatbotId: CHATBOT_ID }, body: item.body }),
        recorded.res
      );
      assert.equal(recorded.statusCode, 400);
      const body = recorded.body as { message: string };
      assert.match(body.message, item.pattern);
      assert.equal(updateCalls.length, 0);
    }
  } finally {
    restoreUpdate();
    restoreCreate();
  }
});

async function callConfigRoute(doc: IChatbot, origin?: string): Promise<RecordedResponse> {
  const { routes } = await load();
  const restore = stubFindById(doc);
  try {
    const recorded = createResponse();
    const req = createAuthRequest({
      params: { chatbotId: CHATBOT_ID },
      query: { token: TOKEN },
      headers: origin ? { origin } : {},
    });
    await routes.getPublicChatbotConfig(req, recorded.res);
    assert.equal(findByIdCalls, 1);
    return recorded;
  } finally {
    restore();
  }
}

test("getPublicChatbotConfig normalizes invalid legacy values to safe defaults", async () => {
  await load();
  const recorded = await callConfigRoute(
    chatbotFixture({
      primaryColor: "#fff}body{display:none}",
      position: "top;display:none" as unknown as IChatbot["position"],
      avatarUrl: "javascript:alert(1)",
    })
  );

  assert.equal(recorded.statusCode, 200);
  const body = recorded.body as { chatbot: Record<string, unknown> };
  assert.equal(body.chatbot.primaryColor, "#010a35");
  assert.equal(body.chatbot.position, "bottom-right");
  assert.equal("avatarUrl" in body.chatbot, false);
  const serialized = JSON.stringify(recorded.body);
  assert.equal(serialized.includes("display:none"), false);
  assert.equal(serialized.includes("javascript:"), false);

  const htmlAvatar = await callConfigRoute(chatbotFixture({ avatarUrl: "<img src=x onerror=1>" }));
  const htmlBody = htmlAvatar.body as { chatbot: Record<string, unknown> };
  assert.equal("avatarUrl" in htmlBody.chatbot, false);
});

test("getPublicChatbotConfig returns a valid config unchanged with nine fields", async () => {
  await load();
  const chatbot = chatbotFixture({
    avatarUrl: "https://cdn.test/avatar.png",
    welcomeMessage: "Hola",
    placeholder: "Escribi tu consulta",
    primaryColor: "#123456",
    position: "bottom-right",
    autoOpen: true,
    showPoweredBy: true,
    allowFileUpload: true,
    allowedDomains: ["example.com"],
  });
  const recorded = await callConfigRoute(chatbot, "https://example.com");

  assert.equal(recorded.statusCode, 200);
  assert.deepEqual(recorded.body, {
    chatbot: {
      name: chatbot.name,
      avatarUrl: chatbot.avatarUrl,
      welcomeMessage: chatbot.welcomeMessage,
      placeholder: chatbot.placeholder,
      primaryColor: chatbot.primaryColor,
      position: chatbot.position,
      autoOpen: chatbot.autoOpen,
      showPoweredBy: chatbot.showPoweredBy,
      allowFileUpload: chatbot.allowFileUpload,
    },
  });
});
