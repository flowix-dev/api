import assert from "node:assert/strict";
import test from "node:test";
import type { IWorkflowNode } from "../src/interfaces/WorkflowNode";
import { ExecutionContext } from "../src/workflow/execution/ExecutionContext";

interface TokenResult {
  accessToken: string;
  email: string;
}

interface ExecutorLike {
  execute(
    node: IWorkflowNode,
    inputs: Record<string, unknown>,
    context?: ExecutionContext
  ): Promise<{ outputs: Record<string, unknown> }>;
}

const CREDENTIAL_MODULE = "../src/services/credential.service";
const EXECUTOR_MODULES = [
  "../src/workflow/executors/discord-trigger.executor",
  "../src/workflow/executors/slack-trigger.executor",
  "../src/workflow/executors/whatsapp-send.executor",
];

function loadCredentialExports(): Record<string, unknown> {
  const loaded: unknown = require(CREDENTIAL_MODULE);
  return loaded as Record<string, unknown>;
}

function createExecutor(modulePath: string, className: string): ExecutorLike {
  const loaded = require(modulePath) as Record<string, unknown>;
  const Constructor = loaded[className] as new () => ExecutorLike;
  return new Constructor();
}

interface ConsoleCapture {
  messages: string[];
  restore(): void;
}

function captureConsoleError(): ConsoleCapture {
  const messages: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]): void => {
    messages.push(args.map((arg) => String(arg)).join(" "));
  };
  return {
    messages,
    restore: () => {
      console.error = original;
    },
  };
}

function stubAuth(impl: (userId: string, provider: string) => Promise<TokenResult>): () => void {
  loadCredentialExports();
  const credentialPath = require.resolve(CREDENTIAL_MODULE);
  const credentialModule = require.cache[credentialPath];
  if (!credentialModule) {
    throw new Error("credential service module cache missing");
  }
  const originalExports = credentialModule.exports;
  const stubExports = { ...loadCredentialExports(), getValidAccessToken: impl };
  credentialModule.exports = stubExports;
  const executorPaths = EXECUTOR_MODULES.map((modulePath) => require.resolve(modulePath));
  for (const executorPath of executorPaths) {
    delete require.cache[executorPath];
  }
  return () => {
    credentialModule.exports = originalExports;
    for (const executorPath of executorPaths) {
      delete require.cache[executorPath];
    }
  };
}

function stubFetch(impl: (url: string) => Promise<Response>): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request): Promise<Response> => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return impl(url);
  }) as unknown as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

function fastTimers(): () => void {
  const original = globalThis.setTimeout;
  globalThis.setTimeout = ((
    handler: (...args: unknown[]) => void,
    _timeout?: number,
    ...args: unknown[]
  ): ReturnType<typeof setTimeout> => {
    return original(handler, 0, ...args);
  }) as unknown as typeof setTimeout;
  return () => {
    globalThis.setTimeout = original;
  };
}

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async (): Promise<unknown> => body,
  } as unknown as Response;
}

function makeContext(): ExecutionContext {
  const context = new ExecutionContext();
  context.userId = "user-1";
  context.executionId = "exec-1";
  context.workflowId = "workflow-1";
  return context;
}

const node = {} as IWorkflowNode;

function discordMessage(id: string, timestamp: string, content: string): Record<string, unknown> {
  return {
    id,
    channel_id: "chan-1",
    content,
    timestamp,
    guild_id: "guild-1",
    author: { username: "tester", id: "author-1" },
  };
}

test("discord seed auth failure rejects with contextual error and does not poll", async () => {
  const restoreAuth = stubAuth(async () => {
    throw new Error("Credenciales no conectadas");
  });
  let fetchCalls = 0;
  const restoreFetch = stubFetch(async () => {
    fetchCalls += 1;
    return jsonResponse([]);
  });
  const capture = captureConsoleError();
  try {
    const executor = createExecutor(
      "../src/workflow/executors/discord-trigger.executor",
      "DiscordTriggerExecutor"
    );
    const context = makeContext();
    await assert.rejects(
      executor.execute(node, { credentials: "cred-1", timeout: 5 }, context),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(error.message, "Discord Trigger auth failed: Credenciales no conectadas");
        return true;
      }
    );
    assert.equal(fetchCalls, 0);
    assert.ok(
      capture.messages.some((message) => message.startsWith("[discord-trigger] seed auth failed"))
    );
    assert.ok(capture.messages.some((message) => message.includes("executionId=exec-1")));
  } finally {
    restoreAuth();
    restoreFetch();
    capture.restore();
  }
});

test("discord polling failure logs without token and ends in timeout error", async () => {
  const secretToken = "discord-secret-token-123";
  const restoreAuth = stubAuth(async () => ({ accessToken: secretToken, email: "" }));
  let calls = 0;
  const restoreFetch = stubFetch(async () => {
    calls += 1;
    if (calls === 1) return jsonResponse([]);
    throw new Error("network down");
  });
  const restoreTimers = fastTimers();
  const capture = captureConsoleError();
  try {
    const executor = createExecutor(
      "../src/workflow/executors/discord-trigger.executor",
      "DiscordTriggerExecutor"
    );
    const context = makeContext();
    await assert.rejects(
      executor.execute(
        node,
        { credentials: "cred-1", channelId: "chan-1", timeout: 0.02 },
        context
      ),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(
          error.message,
          "Discord Trigger timeout after 0.02s - no se recibió ningún mensaje nuevo"
        );
        return true;
      }
    );
    const pollLogs = capture.messages.filter((message) =>
      message.startsWith("[discord-trigger] poll failed")
    );
    assert.ok(pollLogs.length > 0);
    assert.ok(capture.messages.every((message) => !message.includes(secretToken)));
  } finally {
    restoreAuth();
    restoreFetch();
    restoreTimers();
    capture.restore();
  }
});

test("whatsapp credential failure logs without token and preserves validation error", async () => {
  const literalToken = "wa-literal-secret-token";
  const restoreAuth = stubAuth(async () => {
    throw new Error("Credenciales no conectadas");
  });
  let fetchCalls = 0;
  const restoreFetch = stubFetch(async () => {
    fetchCalls += 1;
    return jsonResponse({});
  });
  const capture = captureConsoleError();
  try {
    const executor = createExecutor(
      "../src/workflow/executors/whatsapp-send.executor",
      "WhatsAppSendExecutor"
    );
    const context = makeContext();
    await assert.rejects(
      executor.execute(
        node,
        {
          credentials: "cred-1",
          accessToken: literalToken,
          phoneNumberId: "123",
          text: "hello",
        },
        context
      ),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(
          error.message,
          "phoneNumberId, to, text y accessToken (o credentials) son requeridos — si usás credentials, el Phone Number ID se auto-detecta si lo dejás vacío"
        );
        return true;
      }
    );
    assert.equal(fetchCalls, 0);
    assert.ok(
      capture.messages.some((message) => message.startsWith("[whatsapp-send] credentials failed"))
    );
    assert.ok(capture.messages.every((message) => !message.includes(literalToken)));
  } finally {
    restoreAuth();
    restoreFetch();
    capture.restore();
  }
});

test("slack seed auth failure rejects with contextual error and does not poll", async () => {
  const restoreAuth = stubAuth(async () => {
    throw new Error("Credenciales no conectadas");
  });
  let fetchCalls = 0;
  const restoreFetch = stubFetch(async () => {
    fetchCalls += 1;
    return jsonResponse({ ok: true, messages: [] });
  });
  const capture = captureConsoleError();
  try {
    const executor = createExecutor(
      "../src/workflow/executors/slack-trigger.executor",
      "SlackTriggerExecutor"
    );
    const context = makeContext();
    await assert.rejects(
      executor.execute(node, { credentials: "cred-1", timeout: 5 }, context),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(error.message, "Slack Trigger auth failed: Credenciales no conectadas");
        return true;
      }
    );
    assert.equal(fetchCalls, 0);
    assert.ok(
      capture.messages.some((message) => message.startsWith("[slack-trigger] seed auth failed"))
    );
  } finally {
    restoreAuth();
    restoreFetch();
    capture.restore();
  }
});

test("discord seed startTime triggers on newer message with different id", async () => {
  const seedTimestamp = "2026-01-01T00:00:00.000Z";
  const newerTimestamp = "2026-01-01T00:00:01.000Z";
  const restoreAuth = stubAuth(async () => ({ accessToken: "discord-token", email: "" }));
  let calls = 0;
  const restoreFetch = stubFetch(async () => {
    calls += 1;
    if (calls === 1) return jsonResponse([discordMessage("m1", seedTimestamp, "old")]);
    return jsonResponse([discordMessage("m2", newerTimestamp, "new")]);
  });
  const restoreTimers = fastTimers();
  const capture = captureConsoleError();
  try {
    const executor = createExecutor(
      "../src/workflow/executors/discord-trigger.executor",
      "DiscordTriggerExecutor"
    );
    const context = makeContext();
    const result = await executor.execute(
      node,
      { credentials: "cred-1", channelId: "chan-1", timeout: 5 },
      context
    );
    assert.equal(result.outputs.content, "new");
    assert.equal(result.outputs.channelId, "chan-1");
    assert.equal(result.outputs.messageType, "channel");
  } finally {
    restoreAuth();
    restoreFetch();
    restoreTimers();
    capture.restore();
  }
});

test("discord seed startTime ignores message with equal timestamp", async () => {
  const seedTimestamp = "2026-01-01T00:00:00.000Z";
  const restoreAuth = stubAuth(async () => ({ accessToken: "discord-token", email: "" }));
  let calls = 0;
  const restoreFetch = stubFetch(async () => {
    calls += 1;
    if (calls === 1) return jsonResponse([discordMessage("m1", seedTimestamp, "old")]);
    return jsonResponse([discordMessage("m2", seedTimestamp, "same-time")]);
  });
  const restoreTimers = fastTimers();
  const capture = captureConsoleError();
  try {
    const executor = createExecutor(
      "../src/workflow/executors/discord-trigger.executor",
      "DiscordTriggerExecutor"
    );
    const context = makeContext();
    await assert.rejects(
      executor.execute(
        node,
        { credentials: "cred-1", channelId: "chan-1", timeout: 0.02 },
        context
      ),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(
          error.message,
          "Discord Trigger timeout after 0.02s - no se recibió ningún mensaje nuevo"
        );
        return true;
      }
    );
  } finally {
    restoreAuth();
    restoreFetch();
    restoreTimers();
    capture.restore();
  }
});
