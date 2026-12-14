import assert from "node:assert/strict";
import crypto from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import type { Express } from "express";
import { Types } from "mongoose";

process.env.ACCESS_TOKEN_SECRET ??= "test-access-token-secret";
process.env.REFRESH_TOKEN_SECRET ??= "test-refresh-token-secret";

const USER_ID = "64c000000000000000000101";
const STATE_TTL_MS = 10 * 60 * 1000;

type Loose = Record<string, unknown>;
type CredentialProvider = "gmail" | "google" | "slack" | "discord" | "whatsapp" | "outlook";

function toLoose(value: unknown): Loose {
  return typeof value === "object" && value !== null ? (value as Loose) : {};
}

function sha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function randomState(): string {
  return crypto.randomBytes(32).toString("hex");
}

interface OAuthModules {
  service: typeof import("../src/services/credential.service");
  routes: typeof import("../src/routes/credential.routes");
  jwtUtils: typeof import("../src/utils/jwt");
  OAuthState: typeof import("../src/models/OAuthState").OAuthState;
  Credential: typeof import("../src/models/Credential").Credential;
}

let cachedModules: OAuthModules | null = null;

async function load(): Promise<OAuthModules> {
  if (!cachedModules) {
    const [service, routes, jwtUtils, stateModel, credentialModel] = await Promise.all([
      import("../src/services/credential.service"),
      import("../src/routes/credential.routes"),
      import("../src/utils/jwt"),
      import("../src/models/OAuthState"),
      import("../src/models/Credential"),
    ]);
    cachedModules = {
      service,
      routes,
      jwtUtils,
      OAuthState: stateModel.OAuthState,
      Credential: credentialModel.Credential,
    };
  }
  return cachedModules;
}

interface StateDoc {
  _id: Types.ObjectId;
  stateHash: string;
  userId: Types.ObjectId;
  provider: string;
  codeVerifier: string | null;
  expiresAt: Date;
}

interface StateSeed {
  state?: string;
  stateHash?: string;
  userId?: string;
  provider?: string;
  codeVerifier?: string | null;
  expiresAt?: Date;
}

class FakeOAuthStates {
  docs: StateDoc[] = [];
  createCalls: Loose[] = [];
  findOneAndDeleteCalls: Loose[] = [];

  addState(seed: StateSeed = {}): StateDoc {
    const rawState = seed.state ?? randomState();
    const doc: StateDoc = {
      _id: new Types.ObjectId(),
      stateHash: seed.stateHash ?? sha256(rawState),
      userId: new Types.ObjectId(seed.userId ?? USER_ID),
      provider: seed.provider ?? "gmail",
      codeVerifier: seed.codeVerifier ?? null,
      expiresAt: seed.expiresAt ?? new Date(Date.now() + 60_000),
    };
    this.docs.push(doc);
    return doc;
  }

  install(): () => void {
    const { OAuthState } = cachedModules!;
    const originalCreate = OAuthState.create;
    const originalFindOneAndDelete = OAuthState.findOneAndDelete;
    OAuthState.create = (async (doc: unknown) => {
      const input = toLoose(doc);
      this.createCalls.push(input);
      const stored: StateDoc = {
        _id: new Types.ObjectId(),
        stateHash: String(input.stateHash),
        userId:
          input.userId instanceof Types.ObjectId
            ? input.userId
            : new Types.ObjectId(String(input.userId)),
        provider: String(input.provider),
        codeVerifier: typeof input.codeVerifier === "string" ? input.codeVerifier : null,
        expiresAt: input.expiresAt instanceof Date ? input.expiresAt : new Date(0),
      };
      this.docs.push(stored);
      return stored;
    }) as unknown as typeof OAuthState.create;
    OAuthState.findOneAndDelete = (async (filter: unknown) => {
      const f = toLoose(filter);
      this.findOneAndDeleteCalls.push(f);
      const index = this.docs.findIndex(
        (doc) => doc.stateHash === f.stateHash && doc.provider === f.provider
      );
      if (index < 0) {
        return null;
      }
      return this.docs.splice(index, 1)[0];
    }) as unknown as typeof OAuthState.findOneAndDelete;
    return () => {
      OAuthState.create = originalCreate;
      OAuthState.findOneAndDelete = originalFindOneAndDelete;
    };
  }
}

const ENV_VALUES: Record<string, string> = {
  GOOGLE_CLIENT_ID: "google-client-id",
  GOOGLE_CLIENT_SECRET: "google-client-secret",
  GOOGLE_REDIRECT_URI: "http://localhost:8000/api/credentials/gmail/callback",
  GOOGLE_REDIRECT_URI_GOOGLE: "http://localhost:8000/api/credentials/google/callback",
  SLACK_CLIENT_ID: "slack-client-id",
  SLACK_CLIENT_SECRET: "slack-client-secret",
  SLACK_REDIRECT_URI: "http://localhost:8000/api/credentials/slack/callback",
  DISCORD_CLIENT_ID: "discord-client-id",
  DISCORD_CLIENT_SECRET: "discord-client-secret",
  DISCORD_REDIRECT_URI: "http://localhost:8000/api/credentials/discord/callback",
  WHATSAPP_APP_ID: "whatsapp-app-id",
  WHATSAPP_APP_SECRET: "whatsapp-app-secret",
  WHATSAPP_REDIRECT_URI: "http://localhost:8000/api/credentials/whatsapp/callback",
  MICROSOFT_CLIENT_ID: "microsoft-client-id",
  MICROSOFT_CLIENT_SECRET: "microsoft-client-secret",
  MICROSOFT_REDIRECT_URI: "http://localhost:8000/api/credentials/outlook/callback",
  CORS_ORIGIN: "https://app.flowix.test",
};

function setProviderEnv(): () => void {
  const original = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(ENV_VALUES)) {
    original.set(key, process.env[key]);
    process.env[key] = value;
  }
  return () => {
    for (const [key, value] of original.entries()) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };
}

interface FetchCall {
  url: string;
  method: string;
  body: string | null;
}

type FetchResponder = (call: FetchCall) => globalThis.Response;
type RealFetch = (input: unknown, init?: unknown) => Promise<globalThis.Response>;

function readFetchUrl(input: unknown): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  if (typeof input === "object" && input !== null) {
    const record = input as Loose;
    if (typeof record.url === "string") return record.url;
  }
  return String(input);
}

function installFetch(responder: FetchResponder): {
  calls: FetchCall[];
  restore: () => void;
} {
  const originalFetch = globalThis.fetch;
  const calls: FetchCall[] = [];
  globalThis.fetch = (async (input: unknown, init?: unknown) => {
    const url = readFetchUrl(input);
    if (url.startsWith("http://127.0.0.1")) {
      return (originalFetch as unknown as RealFetch)(input, init);
    }
    const initRecord = toLoose(init);
    const method = typeof initRecord.method === "string" ? initRecord.method : "GET";
    const body = typeof initRecord.body === "string" ? initRecord.body : null;
    const call: FetchCall = { url, method, body };
    calls.push(call);
    return responder(call);
  }) as unknown as typeof fetch;
  return {
    calls,
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

function successResponder(call: FetchCall): globalThis.Response {
  if (call.method === "POST") {
    return new globalThis.Response(
      JSON.stringify({
        access_token: "provider-access-token",
        refresh_token: "provider-refresh-token",
        expires_in: 3600,
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }
  return new globalThis.Response(
    JSON.stringify({
      emailAddress: "user@example.com",
      mail: "user@example.com",
      userPrincipalName: "user@example.com",
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
}

function callbackUrl(
  baseUrl: string,
  provider: string,
  params: Record<string, string | undefined>
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      search.append(key, value);
    }
  }
  const query = search.toString();
  return `${baseUrl}/api/credentials/${provider}/callback${query ? `?${query}` : ""}`;
}

interface CallbackContext {
  modules: OAuthModules;
  baseUrl: string;
  states: FakeOAuthStates;
  credentialCalls: unknown[][];
  fetchStub: { calls: FetchCall[]; restore: () => void };
}

async function withCallbackEnv(
  responder: FetchResponder,
  run: (context: CallbackContext) => Promise<void>
): Promise<void> {
  const modules = await load();
  const states = new FakeOAuthStates();
  const restoreStates = states.install();
  const credentialCalls: unknown[][] = [];
  const originalFindOneAndUpdate = modules.Credential.findOneAndUpdate;
  modules.Credential.findOneAndUpdate = (async (...args: unknown[]) => {
    credentialCalls.push(args);
    return {};
  }) as unknown as typeof modules.Credential.findOneAndUpdate;
  const restoreEnv = setProviderEnv();
  const fetchStub = installFetch(responder);

  const app: Express = express();
  app.use("/api/credentials", modules.routes.default);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    await run({ modules, baseUrl, states, credentialCalls, fetchStub });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    fetchStub.restore();
    restoreEnv();
    modules.Credential.findOneAndUpdate = originalFindOneAndUpdate;
    restoreStates();
  }
}

async function withFakeStates(
  run: (context: {
    modules: OAuthModules;
    states: FakeOAuthStates;
    restoreEnv: () => void;
  }) => Promise<void>
): Promise<void> {
  const modules = await load();
  const states = new FakeOAuthStates();
  const restoreStates = states.install();
  const restoreEnv = setProviderEnv();
  try {
    await run({ modules, states, restoreEnv });
  } finally {
    restoreEnv();
    restoreStates();
  }
}

test("supportsPkce covers only the PKCE-capable providers", async () => {
  const { service } = await load();
  for (const provider of ["gmail", "google", "outlook", "discord"] as CredentialProvider[]) {
    assert.equal(service.supportsPkce(provider), true, provider);
  }
  for (const provider of ["slack", "whatsapp"] as CredentialProvider[]) {
    assert.equal(service.supportsPkce(provider), false, provider);
  }
});

test("buildAuthUrl stores random single-use state with PKCE for capable providers", async () => {
  await withFakeStates(async ({ modules, states }) => {
    const { service } = modules;
    for (const provider of ["gmail", "google", "outlook", "discord"] as CredentialProvider[]) {
      const before = states.createCalls.length;
      const url = await service.buildAuthUrl(provider, USER_ID);
      const parsed = new URL(url);
      const rawState = parsed.searchParams.get("state");
      assert.ok(rawState !== null, provider);
      assert.match(rawState, /^[0-9a-f]{64}$/);
      assert.doesNotMatch(rawState, /\./);
      assert.equal(parsed.searchParams.get("response_type"), "code");
      assert.equal(parsed.searchParams.get("access_type"), "offline");
      assert.equal(parsed.searchParams.get("prompt"), "consent");
      assert.ok(parsed.searchParams.get("client_id"));
      assert.ok(parsed.searchParams.get("redirect_uri"));
      assert.ok(parsed.searchParams.get("scope"));

      const challenge = parsed.searchParams.get("code_challenge");
      assert.ok(challenge !== null, provider);
      assert.equal(parsed.searchParams.get("code_challenge_method"), "S256");

      assert.equal(states.createCalls.length, before + 1);
      const stored = states.createCalls[states.createCalls.length - 1];
      assert.equal(stored.stateHash, sha256(rawState));
      assert.equal(stored.userId, USER_ID);
      assert.equal(stored.provider, provider);
      assert.equal(stored.codeVerifier instanceof String, false);
      const verifier = stored.codeVerifier;
      assert.equal(typeof verifier, "string");
      assert.match(String(verifier), /^[A-Za-z0-9_-]{43}$/);
      assert.equal(
        crypto.createHash("sha256").update(String(verifier)).digest("base64url"),
        challenge
      );
      assert.ok(stored.expiresAt instanceof Date);
      const remaining = stored.expiresAt.getTime() - Date.now();
      assert.ok(remaining > STATE_TTL_MS - 5_000);
      assert.ok(remaining <= STATE_TTL_MS + 5_000);
    }

    const docsBefore = states.docs.length;
    const firstUrl = await modules.service.buildAuthUrl("google", USER_ID);
    const secondUrl = await modules.service.buildAuthUrl("google", USER_ID);
    const firstState = new URL(firstUrl).searchParams.get("state");
    const secondState = new URL(secondUrl).searchParams.get("state");
    assert.ok(firstState !== null && secondState !== null);
    assert.notEqual(firstState, secondState);
    assert.equal(states.docs.length, docsBefore + 2);
    assert.equal(states.docs[docsBefore].stateHash, sha256(firstState));
    assert.equal(states.docs[docsBefore + 1].stateHash, sha256(secondState));
    assert.equal(states.docs[docsBefore].provider, "google");
    assert.equal(states.docs[docsBefore + 1].provider, "google");
  });
});

test("buildAuthUrl omits PKCE for slack and whatsapp and never stores the raw state", async () => {
  await withFakeStates(async ({ modules, states }) => {
    for (const provider of ["slack", "whatsapp"] as CredentialProvider[]) {
      const url = await modules.service.buildAuthUrl(provider, USER_ID);
      const parsed = new URL(url);
      const rawState = parsed.searchParams.get("state");
      assert.ok(rawState !== null);
      assert.match(rawState, /^[0-9a-f]{64}$/);
      assert.equal(parsed.searchParams.has("code_challenge"), false);
      assert.equal(parsed.searchParams.has("code_challenge_method"), false);
      const stored = states.createCalls[states.createCalls.length - 1];
      assert.equal(stored.codeVerifier, null);
      assert.equal(stored.stateHash, sha256(rawState));
      assert.notEqual(stored.stateHash, rawState);
    }
  });
});

test("buildAuthUrl throws for unconfigured providers before writing state", async () => {
  await withFakeStates(async ({ modules, states }) => {
    process.env.GOOGLE_CLIENT_ID = "";
    await assert.rejects(modules.service.buildAuthUrl("gmail", USER_ID), {
      message: /no está configurado/,
    });
    assert.equal(states.createCalls.length, 0);
    assert.equal(states.docs.length, 0);
  });
});

test("oauth callback consumes state, forwards codeVerifier and redirects to profile", async () => {
  await withCallbackEnv(successResponder, async (context) => {
    const rawState = randomState();
    context.states.addState({
      state: rawState,
      userId: USER_ID,
      provider: "gmail",
      codeVerifier: "verifier-value",
      expiresAt: new Date(Date.now() + 60_000),
    });

    const response = await fetch(
      callbackUrl(context.baseUrl, "gmail", { code: "auth-code", state: rawState }),
      { redirect: "manual" }
    );

    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), "https://app.flowix.test/profile");
    assert.equal(context.states.findOneAndDeleteCalls.length, 1);
    assert.deepEqual(context.states.findOneAndDeleteCalls[0], {
      stateHash: sha256(rawState),
      provider: "gmail",
    });
    assert.equal(context.states.docs.length, 0);
    assert.equal(context.credentialCalls.length, 1);

    const filter = toLoose(context.credentialCalls[0][0]);
    assert.equal(filter.authorId, USER_ID);
    assert.equal(filter.provider, "gmail");
    const update = toLoose(context.credentialCalls[0][1]);
    const set = toLoose(update.$set);
    assert.equal(set.accessToken, "provider-access-token");
    assert.equal(set.refreshToken, "provider-refresh-token");
    assert.equal(set.email, "user@example.com");

    const tokenCall = context.fetchStub.calls.find((call) => call.method === "POST");
    assert.ok(tokenCall?.body);
    const body = new URLSearchParams(tokenCall.body);
    assert.equal(body.get("code"), "auth-code");
    assert.equal(body.get("code_verifier"), "verifier-value");
    assert.equal(body.get("grant_type"), "authorization_code");
    assert.ok(context.fetchStub.calls.some((call) => call.method === "GET"));
  });
});

test("oauth callback without a stored codeVerifier omits code_verifier from the exchange", async () => {
  await withCallbackEnv(successResponder, async (context) => {
    const rawState = randomState();
    context.states.addState({
      state: rawState,
      userId: USER_ID,
      provider: "slack",
      codeVerifier: null,
      expiresAt: new Date(Date.now() + 60_000),
    });

    const response = await fetch(
      callbackUrl(context.baseUrl, "slack", { code: "slack-code", state: rawState }),
      { redirect: "manual" }
    );

    assert.equal(response.status, 302);
    const tokenCall = context.fetchStub.calls.find((call) => call.method === "POST");
    assert.ok(tokenCall?.body);
    const body = new URLSearchParams(tokenCall.body);
    assert.equal(body.get("code"), "slack-code");
    assert.equal(body.has("code_verifier"), false);
    const filter = toLoose(context.credentialCalls[0][0]);
    assert.equal(filter.provider, "slack");
    assert.equal(filter.authorId, USER_ID);
  });
});

test("missing provider or code returns 400 before touching state; invalid states return 401", async () => {
  await withCallbackEnv(successResponder, async (context) => {
    const rawState = randomState();
    context.states.addState({
      state: rawState,
      userId: USER_ID,
      provider: "gmail",
      codeVerifier: "verifier-value",
      expiresAt: new Date(Date.now() + 60_000),
    });

    const missingBoth = await fetch(callbackUrl(context.baseUrl, "gmail", {}), {
      redirect: "manual",
    });
    assert.equal(missingBoth.status, 400);
    assert.equal(await missingBoth.text(), "Missing provider or code");

    const missingCode = await fetch(callbackUrl(context.baseUrl, "gmail", { state: rawState }), {
      redirect: "manual",
    });
    assert.equal(missingCode.status, 400);
    assert.equal(await missingCode.text(), "Missing provider or code");

    const badProvider = await fetch(
      callbackUrl(context.baseUrl, "invalid", { code: "x", state: rawState }),
      { redirect: "manual" }
    );
    assert.equal(badProvider.status, 400);
    assert.equal(await badProvider.text(), "Missing provider or code");
    assert.equal(context.states.findOneAndDeleteCalls.length, 0);
    assert.equal(context.states.docs.length, 1);

    const legacyJwt = context.modules.jwtUtils.signAccessToken(USER_ID, 0);
    const invalidRequests = [
      callbackUrl(context.baseUrl, "gmail", { code: "x" }),
      callbackUrl(context.baseUrl, "gmail", { code: "x", state: "abc" }),
      callbackUrl(context.baseUrl, "gmail", { code: "x", state: legacyJwt }),
      `${context.baseUrl}/api/credentials/gmail/callback?code=x&state=${rawState}&state=${rawState}`,
    ];
    for (const url of invalidRequests) {
      const response = await fetch(url, { redirect: "manual" });
      assert.equal(response.status, 401, url);
      assert.equal(await response.text(), "Invalid or expired state");
    }
    assert.equal(context.states.findOneAndDeleteCalls.length, 0);
    assert.equal(context.states.docs.length, 1);

    const unknownState = "f".repeat(64);
    const unknown = await fetch(
      callbackUrl(context.baseUrl, "gmail", { code: "x", state: unknownState }),
      { redirect: "manual" }
    );
    assert.equal(unknown.status, 401);
    assert.equal(await unknown.text(), "Invalid or expired state");
    assert.equal(context.states.findOneAndDeleteCalls.length, 1);
    assert.equal(context.states.docs.length, 1);

    const wrongProvider = await fetch(
      callbackUrl(context.baseUrl, "slack", { code: "x", state: rawState }),
      { redirect: "manual" }
    );
    assert.equal(wrongProvider.status, 401);
    assert.equal(await wrongProvider.text(), "Invalid or expired state");
    assert.equal(context.states.docs.length, 1);
    assert.equal(context.credentialCalls.length, 0);
    assert.equal(context.fetchStub.calls.length, 0);

    const success = await fetch(
      callbackUrl(context.baseUrl, "gmail", { code: "auth-code", state: rawState }),
      { redirect: "manual" }
    );
    assert.equal(success.status, 302);
    assert.equal(context.states.docs.length, 0);
    assert.equal(context.credentialCalls.length, 1);
  });
});

test("expired state is deleted by the consume and rejected with 401", async () => {
  await withCallbackEnv(successResponder, async (context) => {
    const rawState = randomState();
    context.states.addState({
      state: rawState,
      userId: USER_ID,
      provider: "gmail",
      expiresAt: new Date(Date.now() - 1_000),
    });

    const response = await fetch(
      callbackUrl(context.baseUrl, "gmail", { code: "x", state: rawState }),
      { redirect: "manual" }
    );
    assert.equal(response.status, 401);
    assert.equal(await response.text(), "Invalid or expired state");
    assert.equal(context.states.findOneAndDeleteCalls.length, 1);
    assert.equal(context.states.docs.length, 0);
    assert.equal(context.credentialCalls.length, 0);
    assert.equal(context.fetchStub.calls.length, 0);
  });
});

test("a mismatched stored provider is rejected without touching credentials", async () => {
  await withCallbackEnv(successResponder, async (context) => {
    const original = context.modules.OAuthState.findOneAndDelete;
    context.modules.OAuthState.findOneAndDelete = (async () => ({
      provider: "slack",
      userId: new Types.ObjectId(USER_ID),
      expiresAt: new Date(Date.now() + 60_000),
      codeVerifier: null,
    })) as unknown as typeof context.modules.OAuthState.findOneAndDelete;
    try {
      const response = await fetch(
        callbackUrl(context.baseUrl, "gmail", { code: "x", state: randomState() }),
        { redirect: "manual" }
      );
      assert.equal(response.status, 401);
      assert.equal(await response.text(), "Invalid or expired state");
      assert.equal(context.credentialCalls.length, 0);
      assert.equal(context.fetchStub.calls.length, 0);
    } finally {
      context.modules.OAuthState.findOneAndDelete = original;
    }
  });
});

test("reused and concurrent callbacks consume state once", async () => {
  await withCallbackEnv(successResponder, async (context) => {
    const rawState = randomState();
    context.states.addState({
      state: rawState,
      userId: USER_ID,
      provider: "gmail",
      codeVerifier: "verifier-value",
      expiresAt: new Date(Date.now() + 60_000),
    });
    const url = callbackUrl(context.baseUrl, "gmail", {
      code: "auth-code",
      state: rawState,
    });

    const first = await fetch(url, { redirect: "manual" });
    assert.equal(first.status, 302);
    const second = await fetch(url, { redirect: "manual" });
    assert.equal(second.status, 401);
    assert.equal(await second.text(), "Invalid or expired state");
    assert.equal(context.credentialCalls.length, 1);
    assert.equal(context.fetchStub.calls.length, 2);
  });

  await withCallbackEnv(successResponder, async (context) => {
    const rawState = randomState();
    context.states.addState({
      state: rawState,
      userId: USER_ID,
      provider: "gmail",
      codeVerifier: "verifier-value",
      expiresAt: new Date(Date.now() + 60_000),
    });
    const url = callbackUrl(context.baseUrl, "gmail", {
      code: "auth-code",
      state: rawState,
    });

    const responses = await Promise.all([
      fetch(url, { redirect: "manual" }),
      fetch(url, { redirect: "manual" }),
    ]);
    const statuses = responses.map((response) => response.status).sort();
    assert.deepEqual(statuses, [302, 401]);
    assert.equal(context.states.docs.length, 0);
    assert.equal(context.credentialCalls.length, 1);
    assert.equal(context.fetchStub.calls.length, 2);
  });
});

test("a failed exchange consumes the state and cannot be retried", async () => {
  let failExchange = true;
  await withCallbackEnv(
    (call) => {
      if (call.method === "POST" && failExchange) {
        return new globalThis.Response(
          JSON.stringify({ error: "invalid_grant", error_description: "Bad code" }),
          { status: 400, headers: { "content-type": "application/json" } }
        );
      }
      return successResponder(call);
    },
    async (context) => {
      const rawState = randomState();
      context.states.addState({
        state: rawState,
        userId: USER_ID,
        provider: "gmail",
        codeVerifier: "verifier-value",
        expiresAt: new Date(Date.now() + 60_000),
      });
      const url = callbackUrl(context.baseUrl, "gmail", {
        code: "auth-code",
        state: rawState,
      });

      const failed = await fetch(url, { redirect: "manual" });
      assert.equal(failed.status, 400);
      assert.equal(await failed.text(), "Failed to connect account");
      assert.equal(context.states.docs.length, 0);
      assert.equal(context.credentialCalls.length, 0);
      assert.equal(context.fetchStub.calls.length, 1);

      failExchange = false;
      const retry = await fetch(url, { redirect: "manual" });
      assert.equal(retry.status, 401);
      assert.equal(await retry.text(), "Invalid or expired state");
      assert.equal(context.credentialCalls.length, 0);
      assert.equal(context.fetchStub.calls.length, 1);
    }
  );
});

test("oauth callback hides unexpected database errors behind a generic message", async () => {
  await withCallbackEnv(successResponder, async (context) => {
    const original = context.modules.OAuthState.findOneAndDelete;
    context.modules.OAuthState.findOneAndDelete = (async () => {
      throw new Error("MongoServerError: secret state detail");
    }) as unknown as typeof context.modules.OAuthState.findOneAndDelete;
    try {
      const response = await fetch(
        callbackUrl(context.baseUrl, "gmail", { code: "auth-code", state: randomState() }),
        { redirect: "manual" }
      );
      assert.equal(response.status, 400);
      const text = await response.text();
      assert.equal(text, "Failed to connect account");
      assert.doesNotMatch(text, /MongoServerError|secret/);
      assert.equal(context.credentialCalls.length, 0);
      assert.equal(context.fetchStub.calls.length, 0);
    } finally {
      context.modules.OAuthState.findOneAndDelete = original;
    }
  });

  await withCallbackEnv(successResponder, async (context) => {
    const rawState = randomState();
    context.states.addState({
      state: rawState,
      userId: USER_ID,
      provider: "gmail",
      codeVerifier: "verifier-value",
      expiresAt: new Date(Date.now() + 60_000),
    });
    context.modules.Credential.findOneAndUpdate = (async () => {
      throw new Error("MongoServerError: secret credential detail");
    }) as unknown as typeof context.modules.Credential.findOneAndUpdate;

    const response = await fetch(
      callbackUrl(context.baseUrl, "gmail", { code: "auth-code", state: rawState }),
      { redirect: "manual" }
    );
    assert.equal(response.status, 400);
    const text = await response.text();
    assert.equal(text, "Failed to connect account");
    assert.doesNotMatch(text, /MongoServerError|secret/);
    assert.equal(context.states.docs.length, 0);
    assert.equal(context.fetchStub.calls.length, 2);
  });
});
