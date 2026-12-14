import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import type { Request, Response } from "express";
import { Types } from "mongoose";
import type { IChatbot } from "../src/interfaces/Chatbot";
import type {
  ConverseMessage,
  ConverseStreamParams,
  StreamedToolUse,
  StreamResult,
} from "../src/chat/types";

process.env.ACCESS_TOKEN_SECRET ??= "test-access-token-secret";
process.env.REFRESH_TOKEN_SECRET ??= "test-refresh-token-secret";

const CHATBOT_ID = "64b0000000000000000000aa";
const OTHER_CHATBOT_ID = "64b0000000000000000000bb";
const OWNER_ID = "64b000000000000000000001";
const PUTER_TOKEN = "puter-owner-token";

interface AbuseModules {
  service: typeof import("../src/services/chatbot-chat.service");
  store: typeof import("../src/utils/rateLimitStore");
  routes: typeof import("../src/routes/public-chatbot.routes");
  User: typeof import("../src/models/User").User;
}

let cached: AbuseModules | null = null;

async function load(): Promise<AbuseModules> {
  if (!cached) {
    const [service, store, routes, userModel] = await Promise.all([
      import("../src/services/chatbot-chat.service"),
      import("../src/utils/rateLimitStore"),
      import("../src/routes/public-chatbot.routes"),
      import("../src/models/User"),
    ]);
    cached = { service, store, routes, User: userModel.User };
  }
  return cached;
}

function chatbotFixture(overrides: Partial<IChatbot> = {}): IChatbot {
  return {
    _id: new Types.ObjectId(CHATBOT_ID),
    authorId: new Types.ObjectId(OWNER_ID),
    name: "Soporte",
    systemPrompt: "Sos un asistente",
    model: "default",
    temperature: 0.5,
    allowFileUpload: false,
    tools: [],
    position: "bottom-right",
    autoOpen: false,
    showPoweredBy: true,
    publicToken: "0123456789abcdef".repeat(3),
    allowedDomains: [],
    files: [],
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  };
}

function stubUserLookup(token: string | null): () => void {
  const userModel = cached!.User;
  const target = userModel as unknown as Record<string, unknown>;
  const hadOwn = Object.prototype.hasOwnProperty.call(target, "findById");
  const original = target.findById;
  target.findById = (): {
    select: () => { lean: () => Promise<{ puterToken: string | null } | null> };
  } => ({
    select: () => ({ lean: async () => (token === null ? null : { puterToken: token }) }),
  });
  return () => {
    if (hadOwn) {
      target.findById = original;
    } else {
      Reflect.deleteProperty(target, "findById");
    }
  };
}

function stubModel<T>(holder: T, key: string, replacement: unknown): () => void {
  const target = holder as unknown as Record<string, unknown>;
  const hadOwn = Object.prototype.hasOwnProperty.call(target, key);
  const original = target[key];
  target[key] = replacement;
  return () => {
    if (hadOwn) {
      target[key] = original;
    } else {
      Reflect.deleteProperty(target, key);
    }
  };
}

interface StreamStub {
  calls: Array<{ token: string; params: ConverseStreamParams }>;
  stream: (
    token: string,
    params: ConverseStreamParams,
    onDelta?: (delta: string) => void
  ) => Promise<StreamResult>;
}

function createStreamStub(
  handler?: (params: ConverseStreamParams, callIndex: number) => StreamResult
): StreamStub {
  const calls: StreamStub["calls"] = [];
  return {
    calls,
    stream: async (token, params, onDelta) => {
      calls.push({ token, params });
      const result = handler ? handler(params, calls.length - 1) : { text: "ok", toolUses: [] };
      if (result.text) {
        onDelta?.(result.text);
      }
      return result;
    },
  };
}

function firstUserText(messages: ConverseMessage[], index: number): string {
  const block = messages[index]?.content[0];
  return block?.text ?? "";
}

function textMessages(messages: ConverseMessage[]): Array<{ role: string; text: string }> {
  return messages.map((message) => ({
    role: message.role,
    text: message.content[0]?.text ?? "",
  }));
}

function sha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function captureConsoleError(): { messages: string[]; restore: () => void } {
  const original = console.error;
  const messages: string[] = [];
  console.error = (...args: unknown[]): void => {
    messages.push(
      args.map((item) => (item instanceof Error ? item.stack : String(item))).join(" ")
    );
  };
  return {
    messages,
    restore: () => {
      console.error = original;
    },
  };
}

interface RecordedResponse {
  statusCode: number;
  body: unknown;
  chunks: string[];
  ended: boolean;
  res: Response;
}

function createResponse(): RecordedResponse {
  const recorded: RecordedResponse = {
    statusCode: 200,
    body: undefined,
    chunks: [],
    ended: false,
    res: undefined as unknown as Response,
  };
  const res = {
    status(status: number): unknown {
      recorded.statusCode = status;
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
    setHeader(): void {},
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

interface MessageRequestInput {
  content?: string;
  history?: unknown;
}

function createMessageRequest(input: MessageRequestInput): Request {
  return {
    params: { chatbotId: CHATBOT_ID },
    query: {},
    body: { token: chatbotFixture().publicToken, ...input },
    headers: {},
  } as unknown as Request;
}

test("history keeps only the last ten valid messages in chronological order", async () => {
  const { service, store } = await load();
  const restoreUser = stubUserLookup(PUTER_TOKEN);
  try {
    const stream = createStreamStub();
    const chat = new service.ChatbotChatService({
      streamConverse: stream.stream,
      budgetStore: new store.MemoryRateLimitStore({ cleanupIntervalMs: 0 }),
    });
    const history = Array.from({ length: 15 }, (_, index) => ({
      role: index % 2 === 0 ? "user" : "assistant",
      content: `msg-${index}`,
    }));

    await chat.sendMessage(
      chatbotFixture(),
      { content: "current", history },
      { onContentDelta: () => {} }
    );

    assert.equal(service.MAX_HISTORY_MESSAGES, 10);
    assert.equal(stream.calls.length, 1);
    const sent = textMessages(stream.calls[0].params.messages);
    assert.equal(sent.length, 11);
    assert.deepEqual(
      sent.slice(0, 10),
      history.slice(-10).map((entry) => ({ role: entry.role, text: entry.content }))
    );
    assert.deepEqual(sent[10], { role: "user", text: "current" });
  } finally {
    restoreUser();
  }
});

test("short, empty and undefined histories are unchanged", async () => {
  const { service, store } = await load();
  const restoreUser = stubUserLookup(PUTER_TOKEN);
  try {
    const stream = createStreamStub();
    const chat = new service.ChatbotChatService({
      streamConverse: stream.stream,
      budgetStore: new store.MemoryRateLimitStore({ cleanupIntervalMs: 0 }),
    });

    await chat.sendMessage(chatbotFixture(), { content: "current" }, {});
    await chat.sendMessage(chatbotFixture(), { content: "current", history: [] }, {});
    await chat.sendMessage(
      chatbotFixture(),
      {
        content: "current",
        history: [
          { role: "user", content: "hi" },
          { role: "assistant", content: "hello" },
        ],
      },
      {}
    );

    assert.equal(stream.calls[0].params.messages.length, 1);
    assert.equal(stream.calls[1].params.messages.length, 1);
    const third = textMessages(stream.calls[2].params.messages);
    assert.deepEqual(third, [
      { role: "user", text: "hi" },
      { role: "assistant", text: "hello" },
      { role: "user", text: "current" },
    ]);
    assert.equal(firstUserText(stream.calls[2].params.messages, 0), "hi");
  } finally {
    restoreUser();
  }
});

test("malformed history entries are ignored without throwing and caps still apply", async () => {
  const { service, store } = await load();
  const restoreUser = stubUserLookup(PUTER_TOKEN);
  try {
    const stream = createStreamStub();
    const chat = new service.ChatbotChatService({
      streamConverse: stream.stream,
      budgetStore: new store.MemoryRateLimitStore({ cleanupIntervalMs: 0 }),
    });
    const valid = Array.from({ length: 12 }, (_, index) => ({
      role: index % 2 === 0 ? "user" : "assistant",
      content: `valid-${index}`,
    }));
    const malformed: unknown[] = [
      null,
      42,
      "text",
      [],
      { role: "system", content: "nope" },
      { role: "user", content: 123 },
      { role: "user", content: "" },
      { role: "user", content: "   " },
      { role: "assistant" },
      { content: "missing role" },
    ];
    const history = [
      valid[0],
      malformed[0],
      valid[1],
      malformed[1],
      ...malformed.slice(2),
      ...valid.slice(2),
    ];

    await chat.sendMessage(chatbotFixture(), { content: "current", history }, {});

    const sent = textMessages(stream.calls[0].params.messages);
    assert.equal(sent.length, 11);
    assert.deepEqual(
      sent.map((entry) => entry.text),
      [...valid.slice(-10).map((entry) => entry.content), "current"]
    );

    for (const badHistory of [null, "not-an-array", 5, {}]) {
      await chat.sendMessage(chatbotFixture(), { content: "current", history: badHistory }, {});
    }
    assert.equal(stream.calls.length, 5);
    for (const call of stream.calls.slice(1)) {
      assert.equal(call.params.messages.length, 1);
    }
  } finally {
    restoreUser();
  }
});

test("history drops oldest messages until the total fits 8192 bytes", async () => {
  const { service, store } = await load();
  const restoreUser = stubUserLookup(PUTER_TOKEN);
  try {
    const stream = createStreamStub();
    const chat = new service.ChatbotChatService({
      streamConverse: stream.stream,
      budgetStore: new store.MemoryRateLimitStore({ cleanupIntervalMs: 0 }),
    });
    const history = Array.from({ length: 10 }, (_, index) => ({
      role: "user",
      content: `${index}-${"a".repeat(996)}`,
    }));

    await chat.sendMessage(chatbotFixture(), { content: "current", history }, {});

    assert.equal(service.MAX_HISTORY_BYTES, 8192);
    const sent = textMessages(stream.calls[0].params.messages);
    const historyTexts = sent.slice(0, -1).map((entry) => entry.text);
    assert.equal(historyTexts.length, 8);
    assert.deepEqual(
      historyTexts,
      history.slice(2).map((entry) => entry.content)
    );
    const totalBytes = historyTexts.reduce((sum, text) => sum + Buffer.byteLength(text, "utf8"), 0);
    assert.ok(totalBytes <= service.MAX_HISTORY_BYTES);
    assert.equal(sent[sent.length - 1].text, "current");
  } finally {
    restoreUser();
  }
});

test("an oversized newest history message is truncated without splitting code points", async () => {
  const { service, store } = await load();
  const restoreUser = stubUserLookup(PUTER_TOKEN);
  try {
    const stream = createStreamStub();
    const chat = new service.ChatbotChatService({
      streamConverse: stream.stream,
      budgetStore: new store.MemoryRateLimitStore({ cleanupIntervalMs: 0 }),
    });
    const emojiContent = `a${"😀".repeat(3000)}`;
    const history = [
      { role: "user", content: "older" },
      { role: "assistant", content: emojiContent },
    ];

    await chat.sendMessage(chatbotFixture(), { content: "current", history }, {});

    const sent = textMessages(stream.calls[0].params.messages);
    assert.equal(sent.length, 2);
    const truncated = sent[0].text;
    assert.ok(Buffer.byteLength(truncated, "utf8") <= service.MAX_HISTORY_BYTES);
    assert.ok(emojiContent.startsWith(truncated));
    assert.equal(truncated.includes("\uFFFD"), false);
    assert.equal(truncated, `a${"😀".repeat(2047)}`);
    assert.equal(truncated.length > 0, true);

    await chat.sendMessage(
      chatbotFixture(),
      {
        content: "x".repeat(9000),
        history: [{ role: "user", content: "a".repeat(8192) }],
      },
      {}
    );
    const secondSent = textMessages(stream.calls[1].params.messages);
    assert.equal(secondSent[0].text, "a".repeat(8192));
    assert.equal(secondSent[1].text, "x".repeat(9000));
  } finally {
    restoreUser();
  }
});

test("every model call uses maxTokens 1024 including the non-streaming fallback", async () => {
  const { service, store } = await load();
  const restoreUser = stubUserLookup(PUTER_TOKEN);
  try {
    const stream = createStreamStub();
    const converseCalls: Array<{ token: string; params: ConverseStreamParams }> = [];
    const chat = new service.ChatbotChatService({
      streamConverse: stream.stream,
      converse: async (token, params) => {
        converseCalls.push({ token, params });
        return { text: "fallback", toolUses: [] };
      },
      budgetStore: new store.MemoryRateLimitStore({ cleanupIntervalMs: 0 }),
    });

    await chat.sendMessage(chatbotFixture(), { content: "hola" }, {});
    assert.equal(service.MAX_TOKENS, 1024);
    assert.equal(stream.calls[0].params.maxTokens, 1024);

    const failingStream = new service.ChatbotChatService({
      streamConverse: async () => {
        throw new Error("Streaming does not support tool use");
      },
      converse: async (token, params) => {
        converseCalls.push({ token, params });
        return { text: "fallback", toolUses: [] };
      },
      budgetStore: new store.MemoryRateLimitStore({ cleanupIntervalMs: 0 }),
    });
    const result = await failingStream.sendMessage(chatbotFixture(), { content: "hola" }, {});
    assert.equal(result, "fallback");
    assert.equal(converseCalls.length, 1);
    assert.equal(converseCalls[0].params.maxTokens, 1024);
  } finally {
    restoreUser();
  }
});

test("tool loops make at most three model calls", async () => {
  const { service, store } = await load();
  const restoreUser = stubUserLookup(PUTER_TOKEN);
  try {
    const toolUse: StreamedToolUse = { id: "t1", name: "unknown_tool", input: {} };
    const stream = createStreamStub(() => ({ text: "chunk", toolUses: [toolUse] }));
    const chat = new service.ChatbotChatService({
      streamConverse: stream.stream,
      budgetStore: new store.MemoryRateLimitStore({ cleanupIntervalMs: 0 }),
    });

    const text = await chat.sendMessage(chatbotFixture(), { content: "hola" }, {});

    assert.equal(service.MAX_TOOL_ITERATIONS, 3);
    assert.equal(stream.calls.length, 3);
    assert.equal(text, "chunkchunkchunk");
  } finally {
    restoreUser();
  }
});

test("budget allows 100 calls per chatbot window and rejects the 101st before the model", async () => {
  const { service, store } = await load();
  const restoreUser = stubUserLookup(PUTER_TOKEN);
  try {
    const calls: Array<{ key: string; windowMs: number; now: number }> = [];
    const memory = new store.MemoryRateLimitStore({ cleanupIntervalMs: 0 });
    const nowValue = 1_700_000_000_000;
    const budgetStore = {
      hit: async (key: string, windowMs: number, now: number) => {
        calls.push({ key, windowMs, now });
        return memory.hit(key, windowMs, now);
      },
    };
    const stream = createStreamStub();
    const chat = new service.ChatbotChatService({
      streamConverse: stream.stream,
      budgetStore,
      now: () => nowValue,
    });

    for (let attempt = 0; attempt < 100; attempt++) {
      const result = await chat.sendMessage(chatbotFixture(), { content: `m-${attempt}` }, {});
      assert.equal(result, "ok");
    }
    assert.equal(stream.calls.length, 100);
    await assert.rejects(chat.sendMessage(chatbotFixture(), { content: "m-101" }, {}), {
      message: service.PUBLIC_CHAT_UNAVAILABLE_MESSAGE,
    });
    assert.equal(stream.calls.length, 100);
    assert.equal(service.DAILY_MODEL_CALL_LIMIT, 100);
    assert.equal(service.BUDGET_WINDOW_MS, 86_400_000);
    assert.equal(
      service.PUBLIC_CHAT_UNAVAILABLE_MESSAGE,
      "El asistente no está disponible en este momento. Intentá de nuevo más tarde."
    );
    assert.equal(calls.length, 101);
    assert.equal(calls[0].key, `public-chat-budget:${sha256(CHATBOT_ID)}`);
    assert.equal(calls[0].windowMs, 86_400_000);
    assert.equal(calls[0].now, nowValue);
  } finally {
    restoreUser();
  }
});

test("budget exhaustion mid-loop stops further model calls", async () => {
  const { service, store } = await load();
  const restoreUser = stubUserLookup(PUTER_TOKEN);
  try {
    const memory = new store.MemoryRateLimitStore({ cleanupIntervalMs: 0 });
    const key = `public-chat-budget:${sha256(CHATBOT_ID)}`;
    for (let index = 0; index < 98; index++) {
      await memory.hit(key, service.BUDGET_WINDOW_MS, 1000);
    }
    const toolUse: StreamedToolUse = { id: "t1", name: "unknown_tool", input: {} };
    const stream = createStreamStub(() => ({ text: "x", toolUses: [toolUse] }));
    const chat = new service.ChatbotChatService({
      streamConverse: stream.stream,
      budgetStore: memory,
      now: () => 1000,
    });

    await assert.rejects(chat.sendMessage(chatbotFixture(), { content: "hola" }, {}), {
      message: service.PUBLIC_CHAT_UNAVAILABLE_MESSAGE,
    });
    assert.equal(stream.calls.length, 2);
  } finally {
    restoreUser();
  }
});

test("budget resets after the window and is independent per chatbot", async () => {
  const { service, store } = await load();
  const restoreUser = stubUserLookup(PUTER_TOKEN);
  try {
    const memory = new store.MemoryRateLimitStore({ cleanupIntervalMs: 0 });
    let now = 10_000;
    const keyA = `public-chat-budget:${sha256(CHATBOT_ID)}`;
    for (let index = 0; index < service.DAILY_MODEL_CALL_LIMIT; index++) {
      await memory.hit(keyA, service.BUDGET_WINDOW_MS, now);
    }
    const stream = createStreamStub();
    const chat = new service.ChatbotChatService({
      streamConverse: stream.stream,
      budgetStore: memory,
      now: () => now,
    });

    await assert.rejects(chat.sendMessage(chatbotFixture(), { content: "blocked" }, {}), {
      message: service.PUBLIC_CHAT_UNAVAILABLE_MESSAGE,
    });
    const other = chatbotFixture({ _id: new Types.ObjectId(OTHER_CHATBOT_ID) });
    assert.equal(await chat.sendMessage(other, { content: "other" }, {}), "ok");

    now += service.BUDGET_WINDOW_MS;
    assert.equal(await chat.sendMessage(chatbotFixture(), { content: "reset" }, {}), "ok");
    assert.equal(stream.calls.length, 2);
  } finally {
    restoreUser();
  }
});

test("a failing budget store fails closed without calling the model", async () => {
  const { service } = await load();
  const restoreUser = stubUserLookup(PUTER_TOKEN);
  const capture = captureConsoleError();
  try {
    const stream = createStreamStub();
    const chat = new service.ChatbotChatService({
      streamConverse: stream.stream,
      budgetStore: {
        hit: async () => {
          throw new Error("redis unavailable secret detail");
        },
      },
      now: () => 1234,
    });

    await assert.rejects(chat.sendMessage(chatbotFixture(), { content: "hola" }, {}), {
      message: service.PUBLIC_CHAT_UNAVAILABLE_MESSAGE,
    });
    assert.equal(stream.calls.length, 0);
    assert.match(capture.messages.join("\n"), /redis unavailable secret detail/);
  } finally {
    capture.restore();
    restoreUser();
  }
});

test("default service fallback budget store works without Redis", async () => {
  const { service } = await load();
  const restoreUser = stubUserLookup(PUTER_TOKEN);
  try {
    const stream = createStreamStub();
    const chat = new service.ChatbotChatService({ streamConverse: stream.stream });
    assert.equal(await chat.sendMessage(chatbotFixture(), { content: "hola" }, {}), "ok");
    assert.equal(stream.calls.length, 1);
  } finally {
    restoreUser();
  }
});

test("/messages maps every sendMessage failure to a generic SSE error and logs details", async () => {
  const { service, routes } = await load();
  const discordantErrors = [
    new Error("El dueño del chatbot no tiene Puter conectado"),
    new Error("insufficient_funds: billing internal detail"),
    new Error("invalid_grant Bad code"),
    new Error('Cast to ObjectId failed for value "secret-id"'),
  ];
  const restoreValidate = stubModel(service.chatbotChatService, "validatePublicChatbot", async () =>
    chatbotFixture()
  );
  try {
    for (const failure of discordantErrors) {
      const capture = captureConsoleError();
      const restoreSend = stubModel(service.chatbotChatService, "sendMessage", async () => {
        throw failure;
      });
      try {
        const recorded = createResponse();
        await routes.sendPublicChatbotMessage(
          createMessageRequest({ content: "hola" }),
          recorded.res
        );

        assert.deepEqual(recorded.chunks, [
          `event: error\ndata: ${JSON.stringify({
            message: service.PUBLIC_CHAT_UNAVAILABLE_MESSAGE,
          })}\n\n`,
        ]);
        assert.equal(recorded.ended, true);
        assert.equal(recorded.body, undefined);
        const serialized = recorded.chunks.join("");
        assert.doesNotMatch(serialized, /content\.delta|message\.completed|event: done/);
        for (const forbidden of [
          "Puter",
          "billing",
          "invalid_grant",
          "Bad code",
          "Cast to ObjectId",
          "secret-id",
        ]) {
          assert.equal(serialized.includes(forbidden), false, forbidden);
        }
        assert.match(
          capture.messages.join("\n"),
          new RegExp(failure.message.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        );
      } finally {
        restoreSend();
        capture.restore();
      }
    }
  } finally {
    restoreValidate();
  }
});

test("/messages keeps existing validation and domain responses unchanged", async () => {
  const { service, routes } = await load();
  const restoreValidate = stubModel(
    service.chatbotChatService,
    "validatePublicChatbot",
    async () => {
      throw new Error("Dominio no permitido");
    }
  );
  try {
    const recorded = createResponse();
    await routes.sendPublicChatbotMessage(createMessageRequest({ content: "hola" }), recorded.res);
    assert.equal(recorded.statusCode, 400);
    assert.deepEqual(recorded.body, { message: "Dominio no permitido" });

    const restoreOk = stubModel(service.chatbotChatService, "validatePublicChatbot", async () =>
      chatbotFixture()
    );
    try {
      const missing = createResponse();
      await routes.sendPublicChatbotMessage(createMessageRequest({ content: "   " }), missing.res);
      assert.equal(missing.statusCode, 400);
      assert.deepEqual(missing.body, { message: "Token y content son requeridos" });
    } finally {
      restoreOk();
    }
  } finally {
    restoreValidate();
  }
});
