import assert from "node:assert/strict";
import crypto from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import cookieParser from "cookie-parser";
import express from "express";
import type { Express, Request, Response } from "express";
import { Types } from "mongoose";

process.env.ACCESS_TOKEN_SECRET ??= "test-access-token-secret";
process.env.REFRESH_TOKEN_SECRET ??= "test-refresh-token-secret";

const CHATBOT_ID = "64b000000000000000000001";
const TOKEN = "0123456789abcdef".repeat(3);
const RATE_LIMIT_BODY = '{"message":"Too many requests. Please try again later."}';

interface RateLimitModules {
  store: typeof import("../src/utils/rateLimitStore");
  middleware: typeof import("../src/middleware/rateLimit");
  authRoutes: typeof import("../src/routes/auth.routes");
  publicRoutes: typeof import("../src/routes/public-chatbot.routes");
  User: typeof import("../src/models/User").User;
  Chatbot: typeof import("../src/models/Chatbot").Chatbot;
  chatService: typeof import("../src/services/chatbot-chat.service").chatbotChatService;
}

let cachedModules: RateLimitModules | null = null;

async function load(): Promise<RateLimitModules> {
  if (!cachedModules) {
    const [store, middleware, authRoutes, publicRoutes, userModel, chatbotModel, chatService] =
      await Promise.all([
        import("../src/utils/rateLimitStore"),
        import("../src/middleware/rateLimit"),
        import("../src/routes/auth.routes"),
        import("../src/routes/public-chatbot.routes"),
        import("../src/models/User"),
        import("../src/models/Chatbot"),
        import("../src/services/chatbot-chat.service"),
      ]);
    cachedModules = {
      store,
      middleware,
      authRoutes,
      publicRoutes,
      User: userModel.User,
      Chatbot: chatbotModel.Chatbot,
      chatService: chatService.chatbotChatService,
    };
  }
  return cachedModules;
}

function sha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

type Loose = Record<string, unknown>;

function toLoose(value: unknown): Loose {
  return typeof value === "object" && value !== null ? (value as Loose) : {};
}

interface FakeResponse {
  statusCode: number;
  body: unknown;
  headers: Record<string, string>;
  res: Response;
}

function createFakeResponse(): FakeResponse {
  const recorded: FakeResponse = {
    statusCode: 200,
    body: undefined,
    headers: {},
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
    setHeader(name: string, value: string): void {
      recorded.headers[name] = String(value);
    },
  };
  recorded.res = res as unknown as Response;
  return recorded;
}

interface FakeRequestOptions {
  ip?: string;
  body?: unknown;
  params?: Record<string, unknown>;
  socketRemoteAddress?: string;
}

function createFakeRequest(options: FakeRequestOptions = {}): Request {
  const ip = options.ip ?? "203.0.113.7";
  return {
    ip,
    body: options.body ?? {},
    params: options.params ?? {},
    socket: { remoteAddress: options.socketRemoteAddress ?? ip },
  } as unknown as Request;
}

function createNextRecorder(): { called: boolean; next: () => void } {
  const state = {
    called: false,
    next(): void {
      state.called = true;
    },
  };
  return state;
}

async function assertRateLimitedResponse(response: globalThis.Response): Promise<void> {
  assert.equal(response.status, 429);
  const retryAfter = response.headers.get("retry-after");
  assert.ok(retryAfter !== null);
  assert.match(retryAfter, /^\d+$/);
  const seconds = Number(retryAfter);
  assert.ok(seconds >= 1);
  const text = await response.text();
  assert.equal(text, RATE_LIMIT_BODY);
}

function createAuthApp(modules: RateLimitModules): Express {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use((req, _res, next) => {
    const simulatedIp = req.headers["x-simulated-ip"];
    if (typeof simulatedIp === "string" && simulatedIp.length > 0) {
      Object.defineProperty(req, "ip", { value: simulatedIp, configurable: true });
    }
    next();
  });
  app.use("/api/auth", modules.authRoutes.default);
  return app;
}

interface AuthRouteContext {
  modules: RateLimitModules;
  store: InstanceType<RateLimitModules["store"]["MemoryRateLimitStore"]>;
  baseUrl: string;
  findOneCalls: unknown[];
}

async function withAuthRoutes(run: (context: AuthRouteContext) => Promise<void>): Promise<void> {
  const modules = await load();
  const store = new modules.store.MemoryRateLimitStore({ cleanupIntervalMs: 0 });
  modules.middleware.setDefaultRateLimitStore(store);
  const findOneCalls: unknown[] = [];
  const originalFindOne = modules.User.findOne;
  modules.User.findOne = (async (filter: unknown) => {
    findOneCalls.push(filter);
    return null;
  }) as unknown as typeof modules.User.findOne;
  const app = createAuthApp(modules);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && typeof address !== "string");
  try {
    await run({ modules, store, baseUrl: `http://127.0.0.1:${address.port}`, findOneCalls });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    modules.User.findOne = originalFindOne;
    modules.middleware.setDefaultRateLimitStore(null);
    store.dispose();
  }
}

function postJson(
  baseUrl: string,
  path: string,
  body: unknown,
  headers: Record<string, string> = {}
): Promise<globalThis.Response> {
  return fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

test("MemoryRateLimitStore counts fixed windows, prunes and resets at the boundary", async () => {
  const { MemoryRateLimitStore } = (await load()).store;
  const store = new MemoryRateLimitStore({ cleanupIntervalMs: 0 });
  const now = 1_000_000;

  assert.deepEqual(await store.hit("k", 60_000, now), { count: 1, resetAt: now + 60_000 });
  assert.deepEqual(await store.hit("k", 60_000, now + 1_000), {
    count: 2,
    resetAt: now + 60_000,
  });
  assert.deepEqual(await store.hit("k", 60_000, now + 2_000), {
    count: 3,
    resetAt: now + 60_000,
  });

  assert.equal(store.prune(now + 3_000), 0);
  assert.equal(store.size, 1);

  assert.equal(store.prune(now + 60_000), 1);
  assert.equal(store.size, 0);
  assert.deepEqual(await store.hit("k", 60_000, now + 60_000), {
    count: 1,
    resetAt: now + 120_000,
  });
  assert.equal(store.prune(now + 120_000), 1);
  assert.equal(store.size, 0);

  const boundaryNow = 5_000_000;
  await store.hit("boundary", 60_000, boundaryNow);
  assert.deepEqual(await store.hit("boundary", 60_000, boundaryNow + 60_000), {
    count: 1,
    resetAt: boundaryNow + 120_000,
  });

  store.clear();
  assert.equal(store.size, 0);
});

test("MemoryRateLimitStore timer is unref'd, can be disabled and is cleared on dispose", async () => {
  const { MemoryRateLimitStore } = (await load()).store;
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  let intervalCalls = 0;
  let unrefCalls = 0;
  const cleared: unknown[] = [];
  const fakeTimer = {
    unref(): unknown {
      unrefCalls += 1;
      return fakeTimer;
    },
  } as unknown as NodeJS.Timeout;

  globalThis.setInterval = (() => {
    intervalCalls += 1;
    return fakeTimer;
  }) as unknown as typeof setInterval;
  globalThis.clearInterval = ((timer: unknown) => {
    cleared.push(timer);
  }) as unknown as typeof clearInterval;

  try {
    const disabled = new MemoryRateLimitStore({ cleanupIntervalMs: 0 });
    assert.equal(intervalCalls, 0);
    disabled.dispose();
    assert.equal(cleared.length, 0);

    const defaulted = new MemoryRateLimitStore();
    assert.equal(intervalCalls, 1);
    assert.equal(unrefCalls, 1);
    defaulted.dispose();
    assert.equal(cleared.length, 1);
    assert.equal(cleared[0], fakeTimer);
  } finally {
    globalThis.setInterval = originalSetInterval;
    globalThis.clearInterval = originalClearInterval;
  }
});

test("RedisRateLimitStore prefixes keys, sets expiry on first hit and reports remaining ttl", async () => {
  const { RedisRateLimitStore } = (await load()).store;
  const calls: Array<{ op: string; args: unknown[] }> = [];
  let count = 0;
  let ttl = -1;
  const client = {
    async incr(key: string): Promise<number> {
      calls.push({ op: "incr", args: [key] });
      count += 1;
      return count;
    },
    async pexpire(key: string, milliseconds: number): Promise<number> {
      calls.push({ op: "pexpire", args: [key, milliseconds] });
      ttl = milliseconds;
      return 1;
    },
    async pttl(key: string): Promise<number> {
      calls.push({ op: "pttl", args: [key] });
      return ttl;
    },
  };
  const store = new RedisRateLimitStore(client);

  assert.deepEqual(await store.hit("login:ip:abc", 60_000, 1_000), {
    count: 1,
    resetAt: 61_000,
  });
  assert.ok(calls.some((call) => call.op === "incr" && call.args[0] === "rl:login:ip:abc"));
  assert.ok(
    calls.some(
      (call) =>
        call.op === "pexpire" && call.args[0] === "rl:login:ip:abc" && call.args[1] === 60_000
    )
  );

  ttl = 5_000;
  assert.deepEqual(await store.hit("login:ip:abc", 60_000, 2_000), {
    count: 2,
    resetAt: 7_000,
  });

  ttl = -1;
  assert.deepEqual(await store.hit("login:ip:abc", 60_000, 3_000), {
    count: 3,
    resetAt: 63_000,
  });
  assert.equal(
    calls.filter((call) => call.op === "pexpire" && call.args[0] === "rl:login:ip:abc").length,
    2
  );
});

test("middleware returns 429 with Retry-After and hashes login ip+email keys without raw identifiers", async () => {
  const modules = await load();
  const { MemoryRateLimitStore } = modules.store;
  const inner = new MemoryRateLimitStore({ cleanupIntervalMs: 0 });
  const keys: string[] = [];
  const capturingStore = {
    async hit(key: string, windowMs: number, now: number) {
      keys.push(key);
      return inner.hit(key, windowMs, now);
    },
  };
  const now = 10_000_000;
  const handler = modules.middleware.createRateLimitMiddleware(
    [
      {
        name: "login:email-ip",
        limit: 5,
        windowMs: 60_000,
        identifier: modules.middleware.getLoginEmailIpIdentifier,
      },
    ],
    { store: capturingStore, now: () => now }
  );

  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const recorded = createFakeResponse();
    const next = createNextRecorder();
    const req = createFakeRequest({
      ip: "203.0.113.7",
      body: { email: " A@Example.com " },
    });
    await handler(req, recorded.res, next.next);
    assert.equal(next.called, true, `attempt ${attempt}`);
    assert.equal(recorded.statusCode, 200);
  }

  const otherIp = createFakeResponse();
  const otherIpNext = createNextRecorder();
  await handler(
    createFakeRequest({ ip: "203.0.113.8", body: { email: "a@example.com" } }),
    otherIp.res,
    otherIpNext.next
  );
  assert.equal(otherIpNext.called, true);
  assert.equal(otherIp.statusCode, 200);

  const limited = createFakeResponse();
  const next = createNextRecorder();
  await handler(
    createFakeRequest({
      ip: "203.0.113.7",
      body: { email: "a@example.com" },
    }),
    limited.res,
    next.next
  );
  assert.equal(limited.statusCode, 429);
  assert.deepEqual(limited.body, { message: modules.middleware.RATE_LIMIT_MESSAGE });
  assert.equal(next.called, false);
  const retryAfter = Number(limited.headers["Retry-After"]);
  assert.ok(Number.isInteger(retryAfter));
  assert.ok(retryAfter >= 1 && retryAfter <= 60);

  const expectedKey = `rl:login:email-ip:${sha256("203.0.113.7:a@example.com")}`;
  const otherIpKey = `rl:login:email-ip:${sha256("203.0.113.8:a@example.com")}`;
  assert.deepEqual(keys, [...Array(5).fill(expectedKey), otherIpKey, expectedKey]);
  for (const key of keys) {
    assert.doesNotMatch(key, /a@example\.com/i);
    assert.doesNotMatch(key, /203\.0\.113\./);
  }
});

test("middleware skips malformed identifiers and still applies the IP rule", async () => {
  const modules = await load();
  const { MemoryRateLimitStore } = modules.store;
  const inner = new MemoryRateLimitStore({ cleanupIntervalMs: 0 });
  const keys: string[] = [];
  const capturingStore = {
    async hit(key: string, windowMs: number, now: number) {
      keys.push(key);
      return inner.hit(key, windowMs, now);
    },
  };
  const handler = modules.middleware.createRateLimitMiddleware(
    [
      {
        name: "ip-rule",
        limit: 10,
        windowMs: 60_000,
        identifier: modules.middleware.getClientIp,
      },
      {
        name: "email-rule",
        limit: 1,
        windowMs: 60_000,
        identifier: modules.middleware.getEmailIdentifier,
      },
      {
        name: "token-rule",
        limit: 1,
        windowMs: 60_000,
        identifier: modules.middleware.getResetTokenIdentifier,
      },
    ],
    { store: capturingStore, now: () => 20_000 }
  );

  const bodies: unknown[] = [
    {},
    { email: 42 },
    { email: ["a@example.com"], token: ["reset-token"] },
    { email: null, token: 7 },
  ];
  for (const body of bodies) {
    const recorded = createFakeResponse();
    const next = createNextRecorder();
    await handler(createFakeRequest({ body }), recorded.res, next.next);
    assert.equal(next.called, true);
    assert.equal(recorded.statusCode, 200);
  }

  const expectedIpKey = `rl:ip-rule:${sha256("203.0.113.7")}`;
  assert.deepEqual(keys, Array(bodies.length).fill(expectedIpKey));
});

test("chatbot identifiers normalize hex casing so variants share the per-chatbot bucket", async () => {
  const modules = await load();
  const { MemoryRateLimitStore } = modules.store;
  const inner = new MemoryRateLimitStore({ cleanupIntervalMs: 0 });
  const keys: string[] = [];
  const capturingStore = {
    async hit(key: string, windowMs: number, now: number) {
      keys.push(key);
      return inner.hit(key, windowMs, now);
    },
  };
  const handler = modules.middleware.createRateLimitMiddleware(
    [
      {
        name: "chatbot-messages:chatbot",
        limit: 1,
        windowMs: 60_000,
        identifier: modules.middleware.getChatbotIdIdentifier,
      },
    ],
    { store: capturingStore, now: () => 25_000 }
  );
  const lower = "507f1f77bcf86cd799439011";
  const upper = "507F1F77BCF86CD799439011";

  const first = createFakeResponse();
  const firstNext = createNextRecorder();
  await handler(createFakeRequest({ params: { chatbotId: lower } }), first.res, firstNext.next);
  assert.equal(firstNext.called, true);
  assert.equal(first.statusCode, 200);

  const second = createFakeResponse();
  const secondNext = createNextRecorder();
  await handler(createFakeRequest({ params: { chatbotId: upper } }), second.res, secondNext.next);
  assert.equal(secondNext.called, false);
  assert.equal(second.statusCode, 429);
  assert.deepEqual(second.body, { message: modules.middleware.RATE_LIMIT_MESSAGE });

  const expectedKey = `rl:chatbot-messages:chatbot:${sha256(lower)}`;
  assert.deepEqual(keys, [expectedKey, expectedKey]);
});

test("middleware falls back to memory when the injected store throws", async () => {
  const modules = await load();
  const errors: unknown[][] = [];
  const originalConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args);
  };
  const throwingStore = {
    async hit(): Promise<never> {
      throw new Error("redis down");
    },
  };
  const handler = modules.middleware.createRateLimitMiddleware(
    [
      {
        name: "fallback-test",
        limit: 2,
        windowMs: 60_000,
        identifier: modules.middleware.getClientIp,
      },
    ],
    { store: throwingStore, now: () => 30_000 }
  );

  try {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const recorded = createFakeResponse();
      const next = createNextRecorder();
      await handler(createFakeRequest({ ip: "198.51.100.9" }), recorded.res, next.next);
      assert.equal(next.called, true);
      assert.equal(recorded.statusCode, 200);
    }

    const limited = createFakeResponse();
    const next = createNextRecorder();
    await handler(createFakeRequest({ ip: "198.51.100.9" }), limited.res, next.next);
    assert.equal(limited.statusCode, 429);
    assert.deepEqual(limited.body, { message: modules.middleware.RATE_LIMIT_MESSAGE });
    assert.equal(next.called, false);
    assert.ok(errors.length >= 1);
  } finally {
    console.error = originalConsoleError;
  }
});

test("login limits 5 attempts per email+ip across case and whitespace, then allows other emails", async () => {
  await withAuthRoutes(async ({ baseUrl, findOneCalls }) => {
    const variants = ["A@x.com", " a@X.com ", "A@X.COM", "a@x.com ", "  A@x.com"];
    for (const email of variants) {
      const response = await postJson(baseUrl, "/api/auth/login", {
        email,
        password: "password123",
      });
      assert.equal(response.status, 401);
    }
    assert.equal(findOneCalls.length, 5);

    const limited = await postJson(baseUrl, "/api/auth/login", {
      email: "a@x.com",
      password: "password123",
    });
    await assertRateLimitedResponse(limited);
    assert.equal(findOneCalls.length, 5);

    const otherEmail = await postJson(baseUrl, "/api/auth/login", {
      email: "other@x.com",
      password: "password123",
    });
    assert.equal(otherEmail.status, 401);
    assert.equal(findOneCalls.length, 6);
  });
});

test("login limits 20 requests per IP and ignores X-Forwarded-For", async () => {
  await withAuthRoutes(async ({ baseUrl }) => {
    for (let index = 0; index < 20; index += 1) {
      const response = await postJson(
        baseUrl,
        "/api/auth/login",
        { email: `user${index}@x.com`, password: "password123" },
        { "x-forwarded-for": `10.0.0.${index + 1}` }
      );
      assert.equal(response.status, 401, `request ${index + 1}`);
    }

    const limited = await postJson(
      baseUrl,
      "/api/auth/login",
      { email: "user20@x.com", password: "password123" },
      { "x-forwarded-for": "10.0.0.99" }
    );
    await assertRateLimitedResponse(limited);
  });
});

test("login keeps 5 attempts per email+IP on separate IPs while each IP consumes its own login:ip bucket", async () => {
  await withAuthRoutes(async ({ baseUrl }) => {
    const email = "shared@x.com";
    for (const ip of ["198.51.100.11", "198.51.100.12"]) {
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const response = await postJson(
          baseUrl,
          "/api/auth/login",
          { email, password: "password123" },
          { "x-simulated-ip": ip }
        );
        assert.equal(response.status, 401, `${ip} attempt ${attempt}`);
      }
      const limited = await postJson(
        baseUrl,
        "/api/auth/login",
        { email, password: "password123" },
        { "x-simulated-ip": ip }
      );
      await assertRateLimitedResponse(limited);
    }

    for (const ip of ["198.51.100.11", "198.51.100.12"]) {
      for (let index = 0; index < 14; index += 1) {
        const response = await postJson(
          baseUrl,
          "/api/auth/login",
          { email: `distinct-${ip}-${index}@x.com`, password: "password123" },
          { "x-simulated-ip": ip }
        );
        assert.equal(response.status, 401, `${ip} distinct ${index + 1}`);
      }
      const limitedIp = await postJson(
        baseUrl,
        "/api/auth/login",
        { email: `distinct-${ip}-15@x.com`, password: "password123" },
        { "x-simulated-ip": ip }
      );
      await assertRateLimitedResponse(limitedIp);
    }
  });
});

test("forgot-password limits 3 per email per hour for unknown and existing emails", async () => {
  await withAuthRoutes(async ({ modules, baseUrl }) => {
    const originalFindOne = modules.User.findOne;
    const lookups: unknown[] = [];
    const existing = {
      email: "existing@x.com",
      firstName: "Ana",
      passwordResetToken: null as string | null,
      passwordResetExpires: null as Date | null,
      async save(): Promise<void> {
        throw new Error("stop before email delivery");
      },
    };
    modules.User.findOne = (async (filter: unknown) => {
      lookups.push(filter);
      const email = toLoose(filter).email;
      if (typeof email === "string" && email.trim().toLowerCase() === "existing@x.com") {
        return existing;
      }
      return null;
    }) as unknown as typeof modules.User.findOne;

    try {
      for (const email of ["existing@x.com", " EXISTING@X.com ", "Existing@x.com"]) {
        const response = await postJson(baseUrl, "/api/auth/forgot-password", { email });
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
          message: "If the email exists, a reset link has been sent",
        });
      }
      assert.equal(lookups.length, 3);

      const limitedExisting = await postJson(baseUrl, "/api/auth/forgot-password", {
        email: "existing@x.com",
      });
      await assertRateLimitedResponse(limitedExisting);
      assert.equal(lookups.length, 3);

      for (const email of ["unknown@x.com", " UNKNOWN@x.com ", "Unknown@x.com"]) {
        const response = await postJson(baseUrl, "/api/auth/forgot-password", { email });
        assert.equal(response.status, 200);
      }
      assert.equal(lookups.length, 6);

      const limitedUnknown = await postJson(baseUrl, "/api/auth/forgot-password", {
        email: "unknown@x.com",
      });
      await assertRateLimitedResponse(limitedUnknown);
      assert.equal(lookups.length, 6);
    } finally {
      modules.User.findOne = originalFindOne;
    }
  });
});

test("register limits 5 per email and 10 per IP per hour", async () => {
  await withAuthRoutes(async ({ modules, store, baseUrl, findOneCalls }) => {
    const originalFindOne = modules.User.findOne;
    const existingUser = { _id: new Types.ObjectId() };
    modules.User.findOne = (async (filter: unknown) => {
      findOneCalls.push(filter);
      return existingUser;
    }) as unknown as typeof modules.User.findOne;
    try {
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const response = await postJson(baseUrl, "/api/auth/register", {
          firstName: "Ana",
          lastName: "Diaz",
          email: "Ana@Example.com",
          password: "password123",
        });
        assert.equal(response.status, 409);
      }
      const limitedEmail = await postJson(baseUrl, "/api/auth/register", {
        firstName: "Ana",
        lastName: "Diaz",
        email: " ana@example.com ",
        password: "password123",
      });
      await assertRateLimitedResponse(limitedEmail);
      assert.equal(findOneCalls.length, 5);

      store.clear();
      for (let index = 0; index < 10; index += 1) {
        const response = await postJson(baseUrl, "/api/auth/register", {
          firstName: "Ana",
          lastName: "Diaz",
          email: `user${index}@example.com`,
          password: "password123",
        });
        assert.equal(response.status, 409, `request ${index + 1}`);
      }
      const limitedIp = await postJson(baseUrl, "/api/auth/register", {
        firstName: "Ana",
        lastName: "Diaz",
        email: "user10@example.com",
        password: "password123",
      });
      await assertRateLimitedResponse(limitedIp);
    } finally {
      modules.User.findOne = originalFindOne;
    }
  });
});

test("reset-password limits 5 per token and 10 per IP per 15 minutes", async () => {
  await withAuthRoutes(async ({ store, baseUrl, findOneCalls }) => {
    for (const token of ["reset-token", " reset-token ", "reset-token", " reset-token "]) {
      const response = await postJson(baseUrl, "/api/auth/reset-password", {
        token,
        newPassword: "newpassword123",
      });
      assert.equal(response.status, 400);
    }
    const fifth = await postJson(baseUrl, "/api/auth/reset-password", {
      token: "reset-token",
      newPassword: "newpassword123",
    });
    assert.equal(fifth.status, 400);
    assert.equal(findOneCalls.length, 5);

    const limitedToken = await postJson(baseUrl, "/api/auth/reset-password", {
      token: "reset-token",
      newPassword: "newpassword123",
    });
    await assertRateLimitedResponse(limitedToken);
    assert.equal(findOneCalls.length, 5);

    store.clear();
    for (let index = 0; index < 10; index += 1) {
      const response = await postJson(baseUrl, "/api/auth/reset-password", {
        token: `token-${index}`,
        newPassword: "newpassword123",
      });
      assert.equal(response.status, 400, `request ${index + 1}`);
    }
    const limitedIp = await postJson(baseUrl, "/api/auth/reset-password", {
      token: "token-10",
      newPassword: "newpassword123",
    });
    await assertRateLimitedResponse(limitedIp);
  });
});

test("refresh limits 60 requests per IP per 15 minutes with the generic 429", async () => {
  await withAuthRoutes(async ({ baseUrl }) => {
    for (let index = 0; index < 60; index += 1) {
      const response = await fetch(`${baseUrl}/api/auth/refresh`, { method: "POST" });
      assert.equal(response.status, 401, `request ${index + 1}`);
      assert.deepEqual(await response.json(), { message: "Refresh token not provided" });
    }

    const limited = await fetch(`${baseUrl}/api/auth/refresh`, { method: "POST" });
    await assertRateLimitedResponse(limited);
  });
});

interface ChatbotFixture {
  _id: Types.ObjectId;
  authorId: Types.ObjectId;
  name: string;
  welcomeMessage: string;
  placeholder: string;
  primaryColor: string;
  position: string;
  autoOpen: boolean;
  showPoweredBy: boolean;
  allowFileUpload: boolean;
  publicToken: string;
  allowedDomains: string[];
  files: string[];
  avatarUrl?: string;
}

function chatbotFixture(): ChatbotFixture {
  return {
    _id: new Types.ObjectId(CHATBOT_ID),
    authorId: new Types.ObjectId("64b000000000000000000009"),
    name: "Soporte",
    welcomeMessage: "Hola",
    placeholder: "Escribi",
    primaryColor: "#2563eb",
    position: "bottom-right",
    autoOpen: false,
    showPoweredBy: true,
    allowFileUpload: true,
    publicToken: TOKEN,
    allowedDomains: [],
    files: [],
  };
}

interface PublicChatContext {
  modules: RateLimitModules;
  store: InstanceType<RateLimitModules["store"]["MemoryRateLimitStore"]>;
  baseUrl: string;
  counters: { validateCalls: number; sendCalls: number };
}

async function withPublicChatbotRoutes(
  run: (context: PublicChatContext) => Promise<void>
): Promise<void> {
  const modules = await load();
  const store = new modules.store.MemoryRateLimitStore({ cleanupIntervalMs: 0 });
  modules.middleware.setDefaultRateLimitStore(store);
  const counters = { validateCalls: 0, sendCalls: 0 };
  const fixture = chatbotFixture();
  const service = modules.chatService;
  const originalValidate = service.validatePublicChatbot;
  const originalSend = service.sendMessage;
  const originalFindById = modules.Chatbot.findById;

  service.validatePublicChatbot = (async () => {
    counters.validateCalls += 1;
    return { ...fixture, systemPrompt: "Sos un asistente", model: "default", tools: [] };
  }) as unknown as typeof service.validatePublicChatbot;
  service.sendMessage = (async (_chatbot, _input, sink) => {
    counters.sendCalls += 1;
    sink.onContentDelta?.("hola");
    return "hola";
  }) as typeof service.sendMessage;
  modules.Chatbot.findById = (() => ({
    select: () => ({
      lean: async () => ({ _id: new Types.ObjectId(CHATBOT_ID) }),
    }),
  })) as unknown as typeof modules.Chatbot.findById;

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const simulatedIp = req.headers["x-simulated-ip"];
    if (typeof simulatedIp === "string" && simulatedIp.length > 0) {
      Object.defineProperty(req, "ip", { value: simulatedIp, configurable: true });
    }
    next();
  });
  app.use("/api/chatbots", modules.publicRoutes.default);

  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && typeof address !== "string");
  try {
    await run({
      modules,
      store,
      baseUrl: `http://127.0.0.1:${address.port}`,
      counters,
    });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    service.validatePublicChatbot = originalValidate;
    service.sendMessage = originalSend;
    modules.Chatbot.findById = originalFindById;
    modules.middleware.setDefaultRateLimitStore(null);
    store.dispose();
  }
}

test("public chatbot config allows 60 per minute per IP, then 429, and embed.js is never limited", async () => {
  await withPublicChatbotRoutes(async ({ baseUrl, counters }) => {
    for (let index = 0; index < 60; index += 1) {
      const response = await fetch(`${baseUrl}/api/chatbots/${CHATBOT_ID}/config?token=${TOKEN}`);
      assert.equal(response.status, 200, `request ${index + 1}`);
    }
    assert.equal(counters.validateCalls, 60);

    const limited = await fetch(`${baseUrl}/api/chatbots/${CHATBOT_ID}/config?token=${TOKEN}`);
    await assertRateLimitedResponse(limited);
    assert.equal(counters.validateCalls, 60);

    const embed = await fetch(`${baseUrl}/api/chatbots/${CHATBOT_ID}/embed.js`);
    assert.equal(embed.status, 200);
    assert.match(embed.headers.get("content-type") ?? "", /application\/javascript/);
  });
});

test("public chatbot messages allows 20 per minute per IP before JSON 429 without SSE", async () => {
  await withPublicChatbotRoutes(async ({ baseUrl, counters }) => {
    for (let index = 0; index < 20; index += 1) {
      const response = await postJson(baseUrl, `/api/chatbots/${CHATBOT_ID}/messages`, {
        token: TOKEN,
        content: "hola",
      });
      assert.equal(response.status, 200, `request ${index + 1}`);
      assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
      await response.text();
    }
    assert.equal(counters.validateCalls, 20);
    assert.equal(counters.sendCalls, 20);

    const limited = await postJson(baseUrl, `/api/chatbots/${CHATBOT_ID}/messages`, {
      token: TOKEN,
      content: "hola",
    });
    await assertRateLimitedResponse(limited);
    assert.match(limited.headers.get("content-type") ?? "", /application\/json/);
    assert.equal(counters.validateCalls, 20);
    assert.equal(counters.sendCalls, 20);
  });
});

test("public chatbot messages limits 60 per minute per chatbot across IPs", async () => {
  await withPublicChatbotRoutes(async ({ baseUrl, counters }) => {
    let sent = 0;
    for (let ipIndex = 1; ipIndex <= 3; ipIndex += 1) {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const response = await postJson(
          baseUrl,
          `/api/chatbots/${CHATBOT_ID}/messages`,
          { token: TOKEN, content: "hola" },
          { "x-simulated-ip": `198.51.100.${ipIndex}` }
        );
        assert.equal(response.status, 200, `message ${sent + 1}`);
        await response.text();
        sent += 1;
      }
    }
    assert.equal(sent, 60);
    assert.equal(counters.validateCalls, 60);

    const limited = await postJson(
      baseUrl,
      `/api/chatbots/${CHATBOT_ID.toUpperCase()}/messages`,
      { token: TOKEN, content: "hola" },
      { "x-simulated-ip": "198.51.100.4" }
    );
    await assertRateLimitedResponse(limited);
    assert.equal(counters.validateCalls, 60);
  });
});

test("public chatbot upload allows 10 per 15 min per IP and 30 per chatbot, rejecting before multer", async () => {
  await withPublicChatbotRoutes(async ({ store, baseUrl, counters }) => {
    for (let index = 0; index < 10; index += 1) {
      const response = await postJson(baseUrl, `/api/chatbots/${CHATBOT_ID}/upload`, {
        token: TOKEN,
      });
      assert.equal(response.status, 400, `request ${index + 1}`);
      assert.deepEqual(await response.json(), { message: "No file uploaded" });
    }
    assert.equal(counters.validateCalls, 10);

    const form = new FormData();
    form.set("token", TOKEN);
    form.set("file", new Blob(["hola"]), "hola.txt");
    const limited = await fetch(`${baseUrl}/api/chatbots/${CHATBOT_ID}/upload`, {
      method: "POST",
      body: form,
    });
    await assertRateLimitedResponse(limited);
    assert.match(limited.headers.get("content-type") ?? "", /application\/json/);
    assert.equal(counters.validateCalls, 10);

    store.clear();
    let uploaded = 0;
    for (let ipIndex = 1; ipIndex <= 3; ipIndex += 1) {
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const response = await postJson(
          baseUrl,
          `/api/chatbots/${CHATBOT_ID}/upload`,
          { token: TOKEN },
          { "x-simulated-ip": `198.51.100.${ipIndex}` }
        );
        assert.equal(response.status, 400, `upload ${uploaded + 1}`);
        uploaded += 1;
      }
    }
    assert.equal(uploaded, 30);
    assert.equal(counters.validateCalls, 40);

    const limitedChatbot = await postJson(
      baseUrl,
      `/api/chatbots/${CHATBOT_ID.toUpperCase()}/upload`,
      { token: TOKEN },
      { "x-simulated-ip": "198.51.100.4" }
    );
    await assertRateLimitedResponse(limitedChatbot);
    assert.equal(counters.validateCalls, 40);
  });
});
