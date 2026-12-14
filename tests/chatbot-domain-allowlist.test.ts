import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";
import { Types } from "mongoose";
import type { IChatbot } from "../src/interfaces/Chatbot";

process.env.ACCESS_TOKEN_SECRET ??= "test-access-token-secret";
process.env.REFRESH_TOKEN_SECRET ??= "test-refresh-token-secret";

const CHATBOT_ID = "64b000000000000000000001";
const TOKEN = "0123456789abcdef".repeat(3);

interface DomainModules {
  domains: typeof import("../src/services/chatbot-domains");
  chatService: typeof import("../src/services/chatbot-chat.service");
  routes: typeof import("../src/routes/public-chatbot.routes");
  Chatbot: typeof import("../src/models/Chatbot").Chatbot;
}

let cachedModules: DomainModules | null = null;

async function load(): Promise<DomainModules> {
  if (!cachedModules) {
    const [domains, chatService, routes, models] = await Promise.all([
      import("../src/services/chatbot-domains"),
      import("../src/services/chatbot-chat.service"),
      import("../src/routes/public-chatbot.routes"),
      import("../src/models/Chatbot"),
    ]);
    cachedModules = { domains, chatService, routes, Chatbot: models.Chatbot };
  }
  return cachedModules;
}

function chatbotFixture(overrides: Partial<IChatbot> = {}): IChatbot {
  return {
    _id: new Types.ObjectId(CHATBOT_ID),
    authorId: new Types.ObjectId("64b000000000000000000009"),
    name: "Soporte",
    systemPrompt: "Sos un asistente",
    model: "default",
    allowFileUpload: true,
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

let findByIdCalls: unknown[][] = [];

function stubFindById(doc: IChatbot | null): () => void {
  const model = cachedModules!.Chatbot;
  const original = model.findById;
  findByIdCalls = [];
  const stub = (...args: unknown[]): { lean: () => Promise<IChatbot | null> } => {
    findByIdCalls.push(args);
    return { lean: async () => doc };
  };
  model.findById = stub as unknown as typeof model.findById;
  return () => {
    model.findById = original;
  };
}

let sendMessageCalls = 0;

function stubSendMessage(reply: string): () => void {
  const service = cachedModules!.chatService.chatbotChatService;
  const original = service.sendMessage;
  sendMessageCalls = 0;
  service.sendMessage = (async (_chatbot, _input, sink) => {
    sendMessageCalls += 1;
    sink.onContentDelta?.(reply);
    return reply;
  }) as typeof service.sendMessage;
  return () => {
    service.sendMessage = original;
  };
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

type Endpoint = "config" | "upload" | "messages";

interface CallOptions {
  origin?: unknown;
  referer?: unknown;
  body?: unknown;
  file?: { buffer: Buffer; originalname: string; mimetype: string };
}

async function callEndpoint(
  endpoint: Endpoint,
  options: CallOptions = {}
): Promise<RecordedResponse> {
  const { routes } = await load();
  const recorded = createResponse();
  const headers: Record<string, unknown> = {};
  if (options.origin !== undefined) {
    headers.origin = options.origin;
  }
  if (options.referer !== undefined) {
    headers.referer = options.referer;
  }
  const req = {
    params: { chatbotId: CHATBOT_ID },
    query: { token: TOKEN },
    body: options.body ?? { token: TOKEN, content: "hola" },
    headers,
    file: options.file,
  } as unknown as Request;

  if (endpoint === "config") {
    await routes.getPublicChatbotConfig(req, recorded.res);
  } else if (endpoint === "upload") {
    await routes.uploadPublicChatbotFile(req, recorded.res);
  } else {
    await routes.sendPublicChatbotMessage(req, recorded.res);
  }
  return recorded;
}

const DOMAIN_ERROR = "Dominio no permitido";

test("parseOrigin normalizes http(s) origins and rejects everything else", async () => {
  const { domains } = await load();

  assert.equal(domains.parseOrigin("https://Example.com:443/path?x=1"), "https://example.com");
  assert.equal(domains.parseOrigin("http://example.com:80"), "http://example.com");
  assert.equal(domains.parseOrigin("https://example.com:8443/a"), "https://example.com:8443");
  assert.equal(domains.parseOrigin("http://localhost:3000/a"), "http://localhost:3000");
  assert.equal(domains.parseOrigin(" https://example.com/ "), "https://example.com");
  assert.equal(domains.parseOrigin("https://example.com@evil.test"), "https://evil.test");

  const invalid: unknown[] = [
    "",
    "   ",
    null,
    undefined,
    42,
    [],
    {},
    "null",
    "not a url",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "data:text/html,<script>",
    "chrome-extension://abcdef/popup.html",
    "ftp://example.com",
  ];
  for (const value of invalid) {
    assert.equal(domains.parseOrigin(value), null, String(value));
  }
});

test("an empty allowlist allows any headers", async () => {
  const { domains } = await load();

  const headerCases: Array<[unknown, unknown]> = [
    [undefined, undefined],
    ["", ""],
    ["https://evil.test", "https://evil.test/x"],
    ["not a url", "not a url"],
    [null, null],
    [["https://example.com"], ["x"]],
    ["javascript:alert(1)", "data:text/html,x"],
  ];
  for (const [origin, referer] of headerCases) {
    assert.equal(domains.evaluateDomainAllowlist(origin, referer, []), true);
  }
});

test("bare allowlist entries match parsed host exactly", async () => {
  const { domains } = await load();
  const allowlist = ["example.com"];

  const allowed: Array<[unknown, unknown]> = [
    ["https://EXAMPLE.com:443", undefined],
    ["http://example.com", undefined],
    ["http://example.com:80", undefined],
    ["https://example.com/some/path?x=1", undefined],
    [undefined, "https://example.com/page?x=1"],
    ["", "https://example.com/page?x=1"],
  ];
  for (const [origin, referer] of allowed) {
    assert.equal(domains.evaluateDomainAllowlist(origin, referer, allowlist), true);
  }

  const denied: Array<[unknown, unknown]> = [
    [undefined, undefined],
    ["", undefined],
    ["   ", "https://example.com/page"],
    [null, "https://example.com/page"],
    ["null", undefined],
    ["https://evil.test", undefined],
    ["https://example.com.evil.test", undefined],
    ["https://evil-example.com", undefined],
    ["https://sub.example.com", undefined],
    ["javascript:alert(1)", undefined],
    ["https://example.com@evil.test", undefined],
    ["not a url", "https://example.com/page"],
    ["https://evil.test", "https://example.com/page"],
    [["https://example.com"], "https://example.com/page"],
    [undefined, ""],
    ["", "not a url"],
    [undefined, ["https://example.com"]],
    ["file:///etc/passwd", undefined],
    ["data:text/html,x", undefined],
    ["chrome-extension://abcdef/x", undefined],
  ];
  for (const [origin, referer] of denied) {
    assert.equal(domains.evaluateDomainAllowlist(origin, referer, allowlist), false);
  }
});

test("scheme-pinned entries pin scheme and non-default ports", async () => {
  const { domains } = await load();
  const allowlist = ["https://example.com"];

  assert.equal(domains.evaluateDomainAllowlist("https://example.com", undefined, allowlist), true);
  assert.equal(
    domains.evaluateDomainAllowlist("https://EXAMPLE.com:443", undefined, allowlist),
    true
  );
  assert.equal(
    domains.evaluateDomainAllowlist("https://example.com/app", undefined, allowlist),
    true
  );
  assert.equal(domains.evaluateDomainAllowlist("http://example.com", undefined, allowlist), false);
  assert.equal(
    domains.evaluateDomainAllowlist("http://example.com:80", undefined, allowlist),
    false
  );
  assert.equal(
    domains.evaluateDomainAllowlist("https://example.com:8443", undefined, allowlist),
    false
  );
  assert.equal(
    domains.evaluateDomainAllowlist("https://sub.example.com", undefined, allowlist),
    false
  );
  assert.equal(
    domains.evaluateDomainAllowlist("https://example.com", undefined, ["https://example.com/app"]),
    true
  );
});

test("bare entries with ports match by host for both schemes", async () => {
  const { domains } = await load();
  const allowlist = ["localhost:3000"];

  assert.equal(
    domains.evaluateDomainAllowlist("http://localhost:3000", undefined, allowlist),
    true
  );
  assert.equal(
    domains.evaluateDomainAllowlist("https://localhost:3000", undefined, allowlist),
    true
  );
  assert.equal(
    domains.evaluateDomainAllowlist("http://localhost:3000/path", undefined, allowlist),
    true
  );
  assert.equal(
    domains.evaluateDomainAllowlist("http://localhost:3001", undefined, allowlist),
    false
  );
  assert.equal(domains.evaluateDomainAllowlist("https://localhost", undefined, allowlist), false);
  assert.equal(
    domains.evaluateDomainAllowlist("http://localhost:3000@evil.test", undefined, allowlist),
    false
  );
  assert.equal(
    domains.evaluateDomainAllowlist("https://localhost:3000.evil.test", undefined, allowlist),
    false
  );
});

test("wildcards and invalid entries never match", async () => {
  const { domains } = await load();
  const invalidLists: string[][] = [
    ["https://"],
    ["*"],
    ["*.example.com"],
    ["  "],
    ["example.com/path"],
    ["user@example.com"],
    ["example.com?x=1"],
    ["example.com#frag"],
    ["javascript://example.com"],
  ];
  for (const list of invalidLists) {
    assert.equal(
      domains.evaluateDomainAllowlist("https://example.com", undefined, list),
      false,
      JSON.stringify(list)
    );
    assert.equal(
      domains.evaluateDomainAllowlist("https://sub.example.com", undefined, list),
      false,
      JSON.stringify(list)
    );
  }

  assert.equal(
    domains.evaluateDomainAllowlist("https://sub.example.com", undefined, ["*.example.com"]),
    false
  );
  assert.equal(
    domains.evaluateDomainAllowlist("https://example.com", undefined, ["*", "example.com"]),
    true
  );
  assert.equal(
    domains.evaluateDomainAllowlist("http://example.com", undefined, [
      "https://",
      "https://example.com",
    ]),
    false
  );
  assert.equal(
    domains.evaluateDomainAllowlist("https://example.com", undefined, [
      "https://",
      "https://example.com",
    ]),
    true
  );
});

test("validatePublicChatbot keeps token checks first and fails closed on domain", async () => {
  await load();
  const { chatService } = cachedModules!;

  const restore = stubFindById(chatbotFixture({ allowedDomains: ["example.com"] }));
  try {
    const denied: Array<[unknown, unknown]> = [
      [undefined, undefined],
      ["", undefined],
      ["null", undefined],
      ["https://evil.test", undefined],
      ["https://example.com.evil.test", undefined],
      ["https://evil-example.com", undefined],
      ["https://sub.example.com", undefined],
      ["javascript:alert(1)", undefined],
      ["https://example.com@evil.test", undefined],
      ["not a url", "https://example.com/page"],
      ["https://evil.test", "https://example.com/page"],
      [["https://example.com"], "https://example.com/page"],
      [" ", "https://example.com/page"],
    ];
    for (const [origin, referer] of denied) {
      await assert.rejects(
        chatService.chatbotChatService.validatePublicChatbot(CHATBOT_ID, TOKEN, origin, referer),
        { message: DOMAIN_ERROR }
      );
    }

    const allowed: Array<[unknown, unknown]> = [
      ["https://EXAMPLE.com:443", undefined],
      ["http://example.com", undefined],
      ["http://example.com:80", undefined],
      [undefined, "https://example.com/page?x=1"],
    ];
    for (const [origin, referer] of allowed) {
      const found = await chatService.chatbotChatService.validatePublicChatbot(
        CHATBOT_ID,
        TOKEN,
        origin,
        referer
      );
      assert.equal(found.publicToken, TOKEN);
    }

    await assert.rejects(
      chatService.chatbotChatService.validatePublicChatbot(
        CHATBOT_ID,
        "f".repeat(48),
        undefined,
        undefined
      ),
      { message: "Chatbot no encontrado o token inválido" }
    );
  } finally {
    restore();
  }

  const restoreOpen = stubFindById(chatbotFixture({ allowedDomains: [] }));
  try {
    const openCases: Array<[unknown, unknown]> = [
      [undefined, undefined],
      [null, null],
      ["not a url", "not a url"],
      ["https://evil.test", undefined],
      ["javascript:alert(1)", "data:text/html,x"],
      [["https://example.com"], ["x"]],
    ];
    for (const [origin, referer] of openCases) {
      const found = await chatService.chatbotChatService.validatePublicChatbot(
        CHATBOT_ID,
        TOKEN,
        origin,
        referer
      );
      assert.equal(found.publicToken, TOKEN);
    }
  } finally {
    restoreOpen();
  }
});

test("public chatbot endpoints deny disallowed and missing domains with current statuses", async () => {
  await load();
  const restoreModel = stubFindById(chatbotFixture({ allowedDomains: ["example.com"] }));
  const restoreSend = stubSendMessage("respuesta");
  try {
    const cases: Array<{ label: string; options: CallOptions }> = [
      { label: "no headers", options: {} },
      { label: "empty origin", options: { origin: "" } },
      { label: "null origin", options: { origin: "null" } },
      { label: "evil origin", options: { origin: "https://evil.test" } },
      { label: "suffix trick", options: { origin: "https://example.com.evil.test" } },
      { label: "prefix trick", options: { origin: "https://evil-example.com" } },
      { label: "subdomain", options: { origin: "https://sub.example.com" } },
      { label: "javascript origin", options: { origin: "javascript:alert(1)" } },
      { label: "userinfo trick", options: { origin: "https://example.com@evil.test" } },
      {
        label: "malformed origin with allowed referer",
        options: { origin: "not a url", referer: "https://example.com/page" },
      },
      {
        label: "disallowed origin with allowed referer",
        options: { origin: "https://evil.test", referer: "https://example.com/page" },
      },
    ];

    for (const item of cases) {
      const config = await callEndpoint("config", item.options);
      assert.equal(config.statusCode, 403, `${item.label}: config`);
      assert.deepEqual(config.body, { message: DOMAIN_ERROR }, `${item.label}: config`);

      const upload = await callEndpoint("upload", {
        ...item.options,
        body: { token: TOKEN },
        file: {
          buffer: Buffer.from("x"),
          originalname: "x.bin",
          mimetype: "application/octet-stream",
        },
      });
      assert.equal(upload.statusCode, 400, `${item.label}: upload`);
      assert.deepEqual(upload.body, { message: DOMAIN_ERROR }, `${item.label}: upload`);

      const messages = await callEndpoint("messages", item.options);
      assert.equal(messages.statusCode, 400, `${item.label}: messages`);
      assert.deepEqual(messages.body, { message: DOMAIN_ERROR }, `${item.label}: messages`);
    }
    assert.equal(sendMessageCalls, 0);
  } finally {
    restoreSend();
    restoreModel();
  }
});

test("public chatbot endpoints allow allowed origins and allowed referers", async () => {
  await load();
  const restoreModel = stubFindById(chatbotFixture({ allowedDomains: ["example.com"] }));
  const restoreSend = stubSendMessage("respuesta");
  try {
    const allowedHeaders: CallOptions[] = [
      { origin: "https://EXAMPLE.com:443" },
      { origin: "http://example.com:80" },
      { referer: "https://example.com/page?x=1" },
    ];

    for (const options of allowedHeaders) {
      const config = await callEndpoint("config", options);
      assert.equal(config.statusCode, 200);
      const body = config.body as { chatbot: { name: string } };
      assert.equal(body.chatbot.name, "Soporte");

      const upload = await callEndpoint("upload", { ...options, body: { token: TOKEN } });
      assert.equal(upload.statusCode, 400);
      assert.deepEqual(upload.body, { message: "No file uploaded" });

      const messages = await callEndpoint("messages", options);
      assert.equal(messages.statusCode, 200);
      assert.equal(messages.headers["Content-Type"], "text/event-stream");
      assert.equal(messages.ended, true);
    }
    assert.equal(sendMessageCalls, allowedHeaders.length);
  } finally {
    restoreSend();
    restoreModel();
  }
});
