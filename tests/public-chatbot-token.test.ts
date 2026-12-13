import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { Request, Response } from "express";
import mongoose, { Types } from "mongoose";
import type { IChatbot } from "../src/interfaces/Chatbot";

process.env.ACCESS_TOKEN_SECRET ??= "test-access-token-secret";
process.env.REFRESH_TOKEN_SECRET ??= "test-refresh-token-secret";

const CHATBOT_ID = "64b000000000000000000001";
const OTHER_CHATBOT_ID = "64b000000000000000000002";
const TOKEN = "0123456789abcdef".repeat(3);
const UNAUTHORIZED_MESSAGE = "Chatbot no encontrado o token inválido";

interface TestModules {
  models: typeof import("../src/models/Chatbot");
  chatService: typeof import("../src/services/chatbot-chat.service");
  errors: typeof import("../src/errors");
  token: typeof import("../src/services/public-chatbot-token");
  mongooseOptions: typeof import("../src/utils/mongooseOptions");
  routes: typeof import("../src/routes/public-chatbot.routes");
}

let cachedModules: TestModules | null = null;

async function load(): Promise<TestModules> {
  if (!cachedModules) {
    const [models, chatService, errors, token, mongooseOptions, routes] = await Promise.all([
      import("../src/models/Chatbot"),
      import("../src/services/chatbot-chat.service"),
      import("../src/errors"),
      import("../src/services/public-chatbot-token"),
      import("../src/utils/mongooseOptions"),
      import("../src/routes/public-chatbot.routes"),
    ]);
    cachedModules = { models, chatService, errors, token, mongooseOptions, routes };
  }
  return cachedModules;
}

interface RecordedResponse {
  statusCode: number;
  body: unknown;
  headers: Record<string, string>;
  chunks: string[];
  ended: boolean;
  res: Response;
}

function createResponse(): RecordedResponse {
  const recorded: RecordedResponse = {
    statusCode: 200,
    body: undefined,
    headers: {},
    chunks: [],
    ended: false,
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
    setHeader(name: string, value: string): void {
      recorded.headers[name] = value;
    },
    write(chunk: string): boolean {
      recorded.chunks.push(chunk);
      return true;
    },
    end(): void {
      recorded.ended = true;
    },
  };
  recorded.res = res as unknown as Response;
  return recorded;
}

interface RequestInput {
  params?: Record<string, string>;
  query?: Record<string, unknown>;
  body?: unknown;
  headers?: Record<string, string>;
  file?: { buffer: Buffer; originalname: string; mimetype: string };
}

function createRequest(input: RequestInput): Request {
  return {
    params: input.params ?? {},
    query: input.query ?? {},
    body: input.body,
    headers: input.headers ?? {},
    file: input.file,
  } as unknown as Request;
}

function chatbotFixture(overrides: Partial<IChatbot> = {}): IChatbot {
  return {
    _id: new Types.ObjectId(CHATBOT_ID),
    authorId: new Types.ObjectId("64b000000000000000000009"),
    name: "Soporte",
    avatarUrl: "https://cdn.test/avatar.png",
    systemPrompt: "Sos un asistente",
    model: "default",
    temperature: 0.5,
    welcomeMessage: "Hola",
    placeholder: "Escribi tu consulta",
    allowFileUpload: true,
    tools: [],
    primaryColor: "#123456",
    position: "bottom-right",
    autoOpen: true,
    showPoweredBy: true,
    publicToken: TOKEN,
    allowedDomains: [],
    files: [],
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  };
}

let findByIdArgs: unknown[][] = [];

function stubFindById(
  model: typeof import("../src/models/Chatbot").Chatbot,
  doc: IChatbot | null
): void {
  findByIdArgs = [];
  const stub = (...args: unknown[]): { lean: () => Promise<IChatbot | null> } => {
    findByIdArgs.push(args);
    return { lean: async () => doc };
  };
  model.findById = stub as unknown as typeof model.findById;
}

function countFindByIdCalls(): number {
  return findByIdArgs.length;
}

let sendMessageCalls = 0;

function stubSendMessage(
  chatService: typeof import("../src/services/chatbot-chat.service"),
  reply: string
): void {
  sendMessageCalls = 0;
  chatService.chatbotChatService.sendMessage = (async (_chatbot, _input, sink) => {
    sendMessageCalls += 1;
    sink.onContentDelta?.(reply);
    return reply;
  }) as typeof chatService.chatbotChatService.sendMessage;
}

function readSource(relativePath: string): string {
  return readFileSync(join(process.cwd(), relativePath), "utf8");
}

function walkSources(relativeDir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(join(process.cwd(), relativeDir), { withFileTypes: true })) {
    const relativePath = join(relativeDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkSources(relativePath));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      files.push(relativePath);
    }
  }
  return files;
}

function readFilter(query: unknown): unknown {
  const castable = query as unknown as {
    _castConditions: () => void;
    getFilter: () => unknown;
  };
  castable._castConditions();
  return castable.getFilter();
}

interface NonStringToken {
  label: string;
  value: unknown;
}

const NON_STRING_TOKENS: NonStringToken[] = [
  { label: "operator $ne", value: { $ne: "x" } },
  { label: "operator $gt", value: { $gt: "" } },
  { label: "operator $regex", value: { $regex: "^" } },
  { label: "operator $ne null", value: { $ne: null } },
  { label: "operator $in empty", value: { $in: [] } },
  { label: "operator $in value", value: { $in: ["x"] } },
  { label: "empty array", value: [] },
  { label: "array with value", value: ["a"] },
  { label: "number 123", value: 123 },
  { label: "number 0", value: 0 },
  { label: "boolean true", value: true },
  { label: "null", value: null },
  { label: "empty object", value: {} },
  { label: "undefined", value: undefined },
  { label: "empty string", value: "" },
  { label: "47 characters", value: "a".repeat(47) },
  { label: "49 characters", value: "a".repeat(49) },
  { label: "48 non-hex characters", value: "z".repeat(48) },
];

const MALFORMED_IDS = ["abc", "{}", "z".repeat(24)];

test("tokenMatches hashes both sides and never throws on different lengths", async () => {
  const { token } = await load();

  assert.equal(token.tokenMatches(TOKEN, TOKEN), true);
  assert.equal(token.tokenMatches(TOKEN.toUpperCase(), TOKEN), false);
  assert.equal(token.tokenMatches("f".repeat(48), TOKEN), false);
  assert.equal(token.tokenMatches("abc", TOKEN), false);
  assert.equal(token.tokenMatches(TOKEN, "abc"), false);
  assert.equal(token.tokenMatches(TOKEN, ""), false);
  assert.equal(token.tokenMatches("", ""), false);
});

test("tokenMatches uses SHA-256 plus timingSafeEqual", () => {
  const source = readSource("src/services/public-chatbot-token.ts");

  assert.match(source, /createHash\("sha256"\)/);
  assert.match(source, /timingSafeEqual\(/);
});

test("readPublicToken accepts only a 48-hex string", async () => {
  const { token, errors } = await load();

  assert.equal(token.readPublicToken(TOKEN), TOKEN);
  for (const payload of NON_STRING_TOKENS) {
    assert.throws(
      () => token.readPublicToken(payload.value),
      (error: unknown) => {
        assert.ok(error instanceof errors.PublicChatbotUnauthorizedError);
        assert.equal(error.message, UNAUTHORIZED_MESSAGE);
        return true;
      },
      payload.label
    );
  }
});

test("readPublicChatbotId accepts only a 24-hex string and casts it", async () => {
  const { token, errors } = await load();

  const id = token.readPublicChatbotId(CHATBOT_ID);
  assert.ok(id instanceof Types.ObjectId);
  assert.equal(id.toString(), CHATBOT_ID);

  for (const value of ["abc", "{}", "z".repeat(24), 123, null, new Types.ObjectId(CHATBOT_ID)]) {
    assert.throws(() => token.readPublicChatbotId(value), errors.PublicChatbotUnauthorizedError);
  }
});

test("a non-string token fails before any query", async () => {
  const { chatService, errors, models } = await load();

  for (const payload of NON_STRING_TOKENS) {
    stubFindById(models.Chatbot, chatbotFixture());

    await assert.rejects(
      chatService.chatbotChatService.validatePublicChatbot(CHATBOT_ID, payload.value, undefined),
      (error: unknown) => {
        assert.ok(error instanceof errors.PublicChatbotUnauthorizedError);
        assert.equal(error.message, UNAUTHORIZED_MESSAGE);
        return true;
      },
      payload.label
    );
    assert.equal(countFindByIdCalls(), 0, payload.label);
  }
});

test("a malformed chatbot id fails before any query", async () => {
  const { chatService, errors, models } = await load();

  for (const chatbotId of MALFORMED_IDS) {
    stubFindById(models.Chatbot, chatbotFixture());

    await assert.rejects(
      chatService.chatbotChatService.validatePublicChatbot(chatbotId, TOKEN, undefined),
      errors.PublicChatbotUnauthorizedError
    );
    assert.equal(countFindByIdCalls(), 0, chatbotId);
  }
});

test("validatePublicChatbot queries once by ObjectId and compares the token", async () => {
  const { chatService, models } = await load();
  const chatbot = chatbotFixture();

  stubFindById(models.Chatbot, chatbot);
  const found = await chatService.chatbotChatService.validatePublicChatbot(
    CHATBOT_ID,
    TOKEN,
    undefined
  );

  assert.equal(found, chatbot);
  assert.equal(countFindByIdCalls(), 1);
  assert.equal(findByIdArgs[0]?.length, 1);

  const queried = findByIdArgs[0]?.[0];
  assert.ok(queried instanceof Types.ObjectId);
  assert.equal((queried as Types.ObjectId).toString(), CHATBOT_ID);
  assert.equal(JSON.stringify(findByIdArgs[0]).includes("publicToken"), false);
});

test("a wrong, uppercase or empty stored token is rejected after one query", async () => {
  const { chatService, errors, models } = await load();

  const cases: Array<{ label: string; provided: string; stored: string; queries: number }> = [
    { label: "uppercase variant", provided: TOKEN.toUpperCase(), stored: TOKEN, queries: 0 },
    { label: "different 48 hex", provided: "f".repeat(48), stored: TOKEN, queries: 1 },
    { label: "empty stored token", provided: TOKEN, stored: "", queries: 1 },
  ];

  for (const item of cases) {
    stubFindById(models.Chatbot, chatbotFixture({ publicToken: item.stored }));

    await assert.rejects(
      chatService.chatbotChatService.validatePublicChatbot(CHATBOT_ID, item.provided, undefined),
      errors.PublicChatbotUnauthorizedError,
      item.label
    );
    assert.equal(countFindByIdCalls(), item.queries, item.label);
  }

  stubFindById(models.Chatbot, null);
  await assert.rejects(
    chatService.chatbotChatService.validatePublicChatbot(OTHER_CHATBOT_ID, TOKEN, undefined),
    errors.PublicChatbotUnauthorizedError
  );
  assert.equal(countFindByIdCalls(), 1);
});

test("a disallowed origin keeps failing with the domain message", async () => {
  const { chatService, models } = await load();
  stubFindById(models.Chatbot, chatbotFixture({ allowedDomains: ["example.com"] }));

  await assert.rejects(
    chatService.chatbotChatService.validatePublicChatbot(CHATBOT_ID, TOKEN, "https://evil.test"),
    { message: "Dominio no permitido" }
  );
});

const ENDPOINTS = ["config", "upload", "messages"] as const;
type Endpoint = (typeof ENDPOINTS)[number];

interface CallOptions {
  chatbotId?: string;
  origin?: string;
  body?: unknown;
}

async function callEndpoint(
  endpoint: Endpoint,
  tokenValue: unknown,
  options: CallOptions = {}
): Promise<RecordedResponse> {
  const { routes } = await load();
  const recorded = createResponse();
  const request = createRequest({
    params: { chatbotId: options.chatbotId ?? CHATBOT_ID },
    query: { token: tokenValue },
    body: options.body ?? { token: tokenValue, content: "hola" },
    headers: options.origin ? { origin: options.origin } : {},
  });

  if (endpoint === "config") {
    await routes.getPublicChatbotConfig(request, recorded.res);
  } else if (endpoint === "upload") {
    await routes.uploadPublicChatbotFile(request, recorded.res);
  } else {
    await routes.sendPublicChatbotMessage(request, recorded.res);
  }

  return recorded;
}

for (const endpoint of ENDPOINTS) {
  for (const payload of NON_STRING_TOKENS) {
    test(`${endpoint} rejects ${payload.label} with 401 and no query`, async () => {
      const { models } = await load();
      stubFindById(models.Chatbot, chatbotFixture());

      const recorded = await callEndpoint(endpoint, payload.value);

      assert.equal(recorded.statusCode, 401);
      assert.deepEqual(recorded.body, { message: UNAUTHORIZED_MESSAGE });
      assert.equal(countFindByIdCalls(), 0);
    });
  }
}

for (const endpoint of ENDPOINTS) {
  for (const chatbotId of MALFORMED_IDS) {
    test(`${endpoint} rejects malformed id ${chatbotId} with 401 and no query`, async () => {
      const { models } = await load();
      stubFindById(models.Chatbot, chatbotFixture());

      const recorded = await callEndpoint(endpoint, TOKEN, { chatbotId });

      assert.equal(recorded.statusCode, 401);
      assert.deepEqual(recorded.body, { message: UNAUTHORIZED_MESSAGE });
      const body = JSON.stringify(recorded.body);
      assert.equal(body.includes(chatbotId), false);
      assert.equal(body.includes(TOKEN), false);
      assert.equal(body.includes("Cast to ObjectId"), false);
      assert.equal(countFindByIdCalls(), 0);
    });
  }
}

for (const endpoint of ENDPOINTS) {
  test(`${endpoint} rejects a 48-hex wrong token after one query`, async () => {
    const { models } = await load();
    stubFindById(models.Chatbot, chatbotFixture());

    const recorded = await callEndpoint(endpoint, "f".repeat(48));

    assert.equal(recorded.statusCode, 401);
    assert.deepEqual(recorded.body, { message: UNAUTHORIZED_MESSAGE });
    assert.equal(countFindByIdCalls(), 1);
  });
}

test("/config returns the nine public fields for a valid token", async () => {
  const { models } = await load();
  const chatbot = chatbotFixture();
  stubFindById(models.Chatbot, chatbot);

  const recorded = await callEndpoint("config", TOKEN);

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
  assert.equal(countFindByIdCalls(), 1);
});

test("/messages streams the SSE sequence for a valid token", async () => {
  const { models, chatService } = await load();
  stubFindById(models.Chatbot, chatbotFixture());
  stubSendMessage(chatService, "respuesta");

  const recorded = await callEndpoint("messages", TOKEN, {
    body: { token: TOKEN, content: " hola ", history: [] },
  });

  assert.equal(recorded.statusCode, 200);
  assert.equal(recorded.headers["Content-Type"], "text/event-stream");
  assert.deepEqual(recorded.chunks, [
    `event: content.delta\ndata: ${JSON.stringify({ delta: "respuesta" })}\n\n`,
    `event: message.completed\ndata: ${JSON.stringify({ content: "respuesta" })}\n\n`,
    `event: done\ndata: {}\n\n`,
  ]);
  assert.equal(recorded.ended, true);
  assert.equal(sendMessageCalls, 1);
});

test("/messages requires a string content once the token is valid", async () => {
  const { models, chatService } = await load();
  stubFindById(models.Chatbot, chatbotFixture());
  stubSendMessage(chatService, "respuesta");

  const bodies: unknown[] = [
    { token: TOKEN },
    { token: TOKEN, content: 42 },
    { token: TOKEN, content: "  " },
  ];

  for (const body of bodies) {
    const recorded = await callEndpoint("messages", TOKEN, { body });

    assert.equal(recorded.statusCode, 400);
    assert.deepEqual(recorded.body, { message: "Token y content son requeridos" });
  }

  assert.equal(sendMessageCalls, 0);
});

test("/upload passes auth and asks for a file when none is attached", async () => {
  const { models } = await load();
  stubFindById(models.Chatbot, chatbotFixture());

  const recorded = await callEndpoint("upload", TOKEN, { body: { token: TOKEN } });

  assert.equal(recorded.statusCode, 400);
  assert.deepEqual(recorded.body, { message: "No file uploaded" });
  assert.equal(countFindByIdCalls(), 1);
});

test("a disallowed origin keeps its status on every endpoint", async () => {
  const { models, chatService } = await load();
  stubFindById(models.Chatbot, chatbotFixture({ allowedDomains: ["example.com"] }));
  stubSendMessage(chatService, "respuesta");

  const config = await callEndpoint("config", TOKEN, { origin: "https://evil.test" });
  const upload = await callEndpoint("upload", TOKEN, { origin: "https://evil.test" });
  const messages = await callEndpoint("messages", TOKEN, { origin: "https://evil.test" });

  assert.equal(config.statusCode, 403);
  assert.deepEqual(config.body, { message: "Dominio no permitido" });
  assert.equal(upload.statusCode, 400);
  assert.deepEqual(upload.body, { message: "Dominio no permitido" });
  assert.equal(messages.statusCode, 400);
  assert.deepEqual(messages.body, { message: "Dominio no permitido" });
});

test("applyMongooseOptions turns on sanitizeFilter and index.ts calls it", async () => {
  const { mongooseOptions, models } = await load();

  mongoose.set("sanitizeFilter", false);
  assert.deepEqual(readFilter(models.Chatbot.find({ publicToken: { $ne: "x" } })), {
    publicToken: { $ne: "x" },
  });

  mongooseOptions.applyMongooseOptions();
  assert.equal(mongoose.get("sanitizeFilter"), true);

  assert.deepEqual(readFilter(models.Chatbot.find({ publicToken: { $ne: "x" } })), {
    publicToken: { $eq: { $ne: "x" } },
  });

  const trusted = readFilter(
    models.Chatbot.find({ publicToken: mongoose.trusted({ $in: ["a"] }) })
  );
  assert.deepEqual(JSON.parse(JSON.stringify(trusted)), { publicToken: { $in: ["a"] } });

  const indexSource = readSource("src/index.ts");
  assert.match(indexSource, /^applyMongooseOptions\(\);$/m);
  assert.ok(indexSource.indexOf("applyMongooseOptions();") < indexSource.lastIndexOf("start();"));
});

test("every query operator object in src is wrapped in mongoose.trusted", () => {
  const operatorPattern =
    /\$(in|nin|ne|gt|gte|lt|lte|exists|regex|or|and|not|elemMatch|all|size|type|mod|where|expr)\s*:/;
  const offenders: string[] = [];

  for (const file of walkSources("src")) {
    const lines = readSource(file).split("\n");
    lines.forEach((line, index) => {
      if (operatorPattern.test(line) && !line.includes("mongoose.trusted(")) {
        offenders.push(`${file}:${index + 1}`);
      }
    });
  }

  assert.deepEqual(offenders, []);
});
