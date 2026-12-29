import assert from "node:assert/strict";
import crypto from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import cookieParser from "cookie-parser";
import express from "express";
import type { Request, Response } from "express";
import jwt from "jsonwebtoken";
import { Types } from "mongoose";

process.env.ACCESS_TOKEN_SECRET ??= "test-access-token-secret";
process.env.REFRESH_TOKEN_SECRET ??= "test-refresh-token-secret";

const ACCESS_SECRET = process.env.ACCESS_TOKEN_SECRET;
const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;

type Loose = Record<string, unknown>;

function toLoose(value: unknown): Loose {
  return typeof value === "object" && value !== null ? (value as Loose) : {};
}

function sha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function randomToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

function toObjectId(value: unknown): Types.ObjectId {
  if (value instanceof Types.ObjectId) return value;
  return new Types.ObjectId(String(value));
}

interface SessionModules {
  session: typeof import("../src/services/session.service");
  jwtUtils: typeof import("../src/utils/jwt");
  middleware: typeof import("../src/middleware/rateLimit");
  store: typeof import("../src/utils/rateLimitStore");
  authRoutes: typeof import("../src/routes/auth.routes");
  authController: typeof import("../src/controllers/auth.controller");
  socket: typeof import("../src/socket");
  User: typeof import("../src/models/User").User;
  RefreshSession: typeof import("../src/models/RefreshSession").RefreshSession;
}

let cachedModules: SessionModules | null = null;

async function load(): Promise<SessionModules> {
  if (!cachedModules) {
    const [
      session,
      jwtUtils,
      middleware,
      store,
      authRoutes,
      authController,
      socket,
      userModel,
      refreshModel,
    ] = await Promise.all([
      import("../src/services/session.service"),
      import("../src/utils/jwt"),
      import("../src/middleware/rateLimit"),
      import("../src/utils/rateLimitStore"),
      import("../src/routes/auth.routes"),
      import("../src/controllers/auth.controller"),
      import("../src/socket"),
      import("../src/models/User"),
      import("../src/models/RefreshSession"),
    ]);
    cachedModules = {
      session,
      jwtUtils,
      middleware,
      store,
      authRoutes,
      authController,
      socket,
      User: userModel.User,
      RefreshSession: refreshModel.RefreshSession,
    };
  }
  return cachedModules;
}

interface UserDoc {
  _id: Types.ObjectId;
  firstName: string;
  lastName: string;
  email: string;
  password: string;
  role: string;
  tokenVersion: number;
  puterToken: string | null;
  passwordResetToken: string | null;
  passwordResetExpires: Date | null;
  comparePassword(candidate: string): Promise<boolean>;
  save(): Promise<UserDoc>;
}

interface UserSeed {
  firstName?: string;
  lastName?: string;
  email?: string;
  password?: string;
  role?: string;
  tokenVersion?: number;
  passwordResetToken?: string | null;
  passwordResetExpires?: Date | null;
}

class FakeUsers {
  users: UserDoc[] = [];
  findOneCalls = 0;
  findByIdCalls = 0;
  createCalls = 0;
  saves = 0;
  findByIdError: Error | null = null;

  addUser(seed: UserSeed = {}): UserDoc {
    const id = new Types.ObjectId();
    const user: UserDoc = {
      _id: id,
      firstName: seed.firstName ?? "Ana",
      lastName: seed.lastName ?? "Diaz",
      email: seed.email ?? `user-${id.toString()}@example.com`,
      password: seed.password ?? "password123",
      role: seed.role ?? "user",
      tokenVersion: seed.tokenVersion ?? 0,
      puterToken: null,
      passwordResetToken: seed.passwordResetToken ?? null,
      passwordResetExpires: seed.passwordResetExpires ?? null,
      comparePassword: async (candidate: string) => candidate === user.password,
      save: async () => {
        this.saves += 1;
        return user;
      },
    };
    this.users.push(user);
    return user;
  }

  findOne(filter: unknown): Promise<UserDoc | null> {
    this.findOneCalls += 1;
    const f = toLoose(filter);
    if (typeof f.email === "string") {
      const email = f.email.trim().toLowerCase();
      return Promise.resolve(this.users.find((user) => user.email === email) ?? null);
    }
    if (typeof f.passwordResetToken === "string") {
      const expires = toLoose(f.passwordResetExpires);
      const gt = expires.$gt;
      const threshold = gt instanceof Date ? gt.getTime() : 0;
      return Promise.resolve(
        this.users.find(
          (user) =>
            user.passwordResetToken === f.passwordResetToken &&
            user.passwordResetExpires instanceof Date &&
            user.passwordResetExpires.getTime() > threshold
        ) ?? null
      );
    }
    return Promise.resolve(null);
  }

  create(input: unknown): Promise<UserDoc> {
    this.createCalls += 1;
    const data = toLoose(input);
    return Promise.resolve(
      this.addUser({
        firstName: typeof data.firstName === "string" ? data.firstName : undefined,
        lastName: typeof data.lastName === "string" ? data.lastName : undefined,
        email: typeof data.email === "string" ? data.email.trim().toLowerCase() : undefined,
        password: typeof data.password === "string" ? data.password : undefined,
      })
    );
  }

  findById(id: unknown): unknown {
    this.findByIdCalls += 1;
    if (this.findByIdError) {
      throw this.findByIdError;
    }
    const doc = this.users.find((user) => user._id.toString() === String(id)) ?? null;
    const lean = async () => (doc ? { _id: doc._id, tokenVersion: doc.tokenVersion } : null);
    const resolveDoc = (
      onFulfilled: (value: UserDoc | null) => unknown,
      onRejected: (reason: unknown) => unknown
    ): Promise<unknown> => Promise.resolve(doc).then(onFulfilled, onRejected);
    return {
      lean,
      then: resolveDoc,
      select(_fields: string) {
        return {
          lean,
          then: resolveDoc,
        };
      },
    };
  }

  install(): () => void {
    const { User } = cachedModules!;
    const originalFindOne = User.findOne;
    const originalFindById = User.findById;
    const originalCreate = User.create;
    User.findOne = ((filter: unknown) => this.findOne(filter)) as unknown as typeof User.findOne;
    User.findById = ((id: unknown) => this.findById(id)) as unknown as typeof User.findById;
    User.create = ((input: unknown) => this.create(input)) as unknown as typeof User.create;
    return () => {
      User.findOne = originalFindOne;
      User.findById = originalFindById;
      User.create = originalCreate;
    };
  }
}

interface SessionDoc {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  tokenHash: string;
  usedTokenHashes: string[];
  expiresAt: Date;
  revokedAt: Date | null;
}

class FakeRefreshSessions {
  docs: SessionDoc[] = [];
  createCalls = 0;
  findOneAndUpdateCalls = 0;
  findOneCalls = 0;
  updateOneCalls = 0;
  updateManyCalls = 0;

  totalCalls(): number {
    return (
      this.createCalls +
      this.findOneAndUpdateCalls +
      this.findOneCalls +
      this.updateOneCalls +
      this.updateManyCalls
    );
  }

  create(doc: unknown): Promise<SessionDoc> {
    this.createCalls += 1;
    const input = toLoose(doc);
    const used = Array.isArray(input.usedTokenHashes)
      ? input.usedTokenHashes.filter((value): value is string => typeof value === "string")
      : [];
    const expiresAt = input.expiresAt instanceof Date ? input.expiresAt : new Date(0);
    const stored: SessionDoc = {
      _id: new Types.ObjectId(),
      userId: toObjectId(input.userId),
      tokenHash: String(input.tokenHash),
      usedTokenHashes: used,
      expiresAt,
      revokedAt: input.revokedAt instanceof Date ? input.revokedAt : null,
    };
    this.docs.push(stored);
    return Promise.resolve(stored);
  }

  findOneAndUpdate(filter: unknown, update: unknown): Promise<SessionDoc | null> {
    this.findOneAndUpdateCalls += 1;
    const f = toLoose(filter);
    const expires = toLoose(f.expiresAt).$gt;
    const threshold = expires instanceof Date ? expires.getTime() : Number(expires);
    const doc =
      this.docs.find((candidate) => {
        if (typeof f.tokenHash === "string" && candidate.tokenHash !== f.tokenHash) {
          return false;
        }
        if (f.revokedAt === null && candidate.revokedAt !== null) {
          return false;
        }
        return candidate.expiresAt.getTime() > threshold;
      }) ?? null;
    if (!doc) {
      return Promise.resolve(null);
    }

    const updateDoc = toLoose(update);
    const set = toLoose(updateDoc.$set);
    if (typeof set.tokenHash === "string") {
      doc.tokenHash = set.tokenHash;
    }
    if (set.expiresAt instanceof Date) {
      doc.expiresAt = set.expiresAt;
    }
    const push = toLoose(updateDoc.$push);
    if (typeof push.usedTokenHashes === "string") {
      doc.usedTokenHashes.push(push.usedTokenHashes);
    }
    return Promise.resolve(doc);
  }

  findOne(filter: unknown): Promise<SessionDoc | null> {
    this.findOneCalls += 1;
    const f = toLoose(filter);
    const hash = typeof f.usedTokenHashes === "string" ? f.usedTokenHashes : null;
    if (hash === null) {
      return Promise.resolve(null);
    }
    const doc =
      this.docs.find(
        (candidate) =>
          candidate.usedTokenHashes.includes(hash) &&
          (f.revokedAt !== null || candidate.revokedAt === null)
      ) ?? null;
    return Promise.resolve(doc);
  }

  updateOne(filter: unknown, update: unknown): Promise<{ modifiedCount: number }> {
    this.updateOneCalls += 1;
    const f = toLoose(filter);
    const doc =
      this.docs.find(
        (candidate) =>
          candidate._id.toString() === String(f._id) &&
          (f.revokedAt !== null || candidate.revokedAt === null)
      ) ?? null;
    if (!doc) {
      return Promise.resolve({ modifiedCount: 0 });
    }
    const set = toLoose(toLoose(update).$set);
    if (set.revokedAt instanceof Date) {
      doc.revokedAt = set.revokedAt;
    }
    return Promise.resolve({ modifiedCount: 1 });
  }

  updateMany(filter: unknown, update: unknown): Promise<{ modifiedCount: number }> {
    this.updateManyCalls += 1;
    const f = toLoose(filter);
    const set = toLoose(toLoose(update).$set);
    const revokedAt = set.revokedAt instanceof Date ? set.revokedAt : new Date();
    const docMatches = (doc: SessionDoc): boolean => {
      if (f.revokedAt === null && doc.revokedAt !== null) {
        return false;
      }
      if (typeof f.userId === "string" || f.userId instanceof Types.ObjectId) {
        if (doc.userId.toString() !== String(f.userId)) {
          return false;
        }
      }
      if (Array.isArray(f.$or)) {
        const alternatives = f.$or.filter(
          (entry): entry is Loose => typeof entry === "object" && entry !== null
        );
        const matched = alternatives.some((alternative) => {
          if (typeof alternative.tokenHash === "string") {
            return doc.tokenHash === alternative.tokenHash;
          }
          if (typeof alternative.usedTokenHashes === "string") {
            return doc.usedTokenHashes.includes(alternative.usedTokenHashes);
          }
          return false;
        });
        if (!matched) {
          return false;
        }
      }
      return true;
    };

    let modifiedCount = 0;
    for (const doc of this.docs) {
      if (docMatches(doc)) {
        doc.revokedAt = revokedAt;
        modifiedCount += 1;
      }
    }
    return Promise.resolve({ modifiedCount });
  }

  addActiveSession(
    userId: string,
    rawToken: string,
    expiresAt = new Date(Date.now() + REFRESH_TTL_MS)
  ): SessionDoc {
    const doc: SessionDoc = {
      _id: new Types.ObjectId(),
      userId: toObjectId(userId),
      tokenHash: sha256(rawToken),
      usedTokenHashes: [],
      expiresAt,
      revokedAt: null,
    };
    this.docs.push(doc);
    return doc;
  }

  install(): () => void {
    const { RefreshSession } = cachedModules!;
    const originalCreate = RefreshSession.create;
    const originalFindOneAndUpdate = RefreshSession.findOneAndUpdate;
    const originalFindOne = RefreshSession.findOne;
    const originalUpdateOne = RefreshSession.updateOne;
    const originalUpdateMany = RefreshSession.updateMany;
    RefreshSession.create = ((doc: unknown) =>
      this.create(doc)) as unknown as typeof RefreshSession.create;
    RefreshSession.findOneAndUpdate = ((filter: unknown, update: unknown) =>
      this.findOneAndUpdate(filter, update)) as unknown as typeof RefreshSession.findOneAndUpdate;
    RefreshSession.findOne = ((filter: unknown) =>
      this.findOne(filter)) as unknown as typeof RefreshSession.findOne;
    RefreshSession.updateOne = ((filter: unknown, update: unknown) =>
      this.updateOne(filter, update)) as unknown as typeof RefreshSession.updateOne;
    RefreshSession.updateMany = ((filter: unknown, update: unknown) =>
      this.updateMany(filter, update)) as unknown as typeof RefreshSession.updateMany;
    return () => {
      RefreshSession.create = originalCreate;
      RefreshSession.findOneAndUpdate = originalFindOneAndUpdate;
      RefreshSession.findOne = originalFindOne;
      RefreshSession.updateOne = originalUpdateOne;
      RefreshSession.updateMany = originalUpdateMany;
    };
  }
}

function setCookieHeaders(response: globalThis.Response): string[] {
  const headers = response.headers as unknown as {
    getSetCookie?: () => string[];
    get: (name: string) => string | null;
  };
  if (typeof headers.getSetCookie === "function") {
    return headers.getSetCookie();
  }
  const single = headers.get("set-cookie");
  return single ? [single] : [];
}

function cookieHeader(response: globalThis.Response, name: string): string | undefined {
  return setCookieHeaders(response).find((header) => header.startsWith(`${name}=`));
}

function cookieValue(response: globalThis.Response, name: string): string | undefined {
  const header = cookieHeader(response, name);
  if (!header) {
    return undefined;
  }
  return header.slice(`${name}=`.length).split(";")[0];
}

function assertCookieCleared(response: globalThis.Response, name: string): void {
  const header = cookieHeader(response, name);
  assert.ok(header, `${name} cookie header missing`);
  assert.equal(cookieValue(response, name), "", `${name} cookie not cleared`);
  assert.match(header, /Expires=Thu, 01 Jan 1970/);
}

function assertFreshRefreshCookie(response: globalThis.Response): string {
  const value = cookieValue(response, "refreshToken");
  assert.ok(value !== undefined);
  assert.match(value, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(value, /\./);
  return value;
}

function assertHttpOnlyCookie(response: globalThis.Response, name: string): void {
  const header = cookieHeader(response, name);
  assert.ok(header, `${name} cookie header missing`);
  assert.match(header, /HttpOnly/i);
}

function withCookieDomain(value: string | undefined, run: () => Promise<void>): Promise<void> {
  const original = process.env.COOKIE_DOMAIN;
  if (value === undefined) {
    delete process.env.COOKIE_DOMAIN;
  } else {
    process.env.COOKIE_DOMAIN = value;
  }
  return run().finally(() => {
    if (original === undefined) {
      delete process.env.COOKIE_DOMAIN;
    } else {
      process.env.COOKIE_DOMAIN = original;
    }
  });
}

function assertCookieDomain(response: globalThis.Response, name: string, domain: string): void {
  const header = cookieHeader(response, name);
  assert.ok(header, `${name} cookie header missing`);
  assert.ok(header.includes(`Domain=${domain}`), `${name} cookie missing Domain=${domain}`);
}

function assertNoCookieDomain(response: globalThis.Response, name: string): void {
  const header = cookieHeader(response, name);
  assert.ok(header, `${name} cookie header missing`);
  assert.doesNotMatch(header, /Domain=/i, `${name} cookie must not set Domain`);
}

function assertBaseCookieFlags(response: globalThis.Response, name: string): void {
  const header = cookieHeader(response, name);
  assert.ok(header, `${name} cookie header missing`);
  assert.match(header, /HttpOnly/i);
  assert.match(header, /SameSite=Lax/i);
}

function assertTokenPayload(
  modules: SessionModules,
  token: string,
  userId: string,
  tokenVersion: number
): void {
  const payload = modules.jwtUtils.verifyAccessToken(token) as unknown as Loose;
  assert.equal(payload.userId, userId);
  assert.equal(payload.tokenVersion, tokenVersion);
  assert.equal(typeof payload.exp, "number");
  assert.equal(typeof payload.iat, "number");
  assert.equal(Number(payload.exp) - Number(payload.iat), 15 * 60);
}

interface RecordedResponse {
  statusCode: number;
  body: unknown;
  cookies: Array<{ name: string; value: string }>;
  cleared: string[];
  res: Response;
}

function createResponseRecorder(): RecordedResponse {
  const recorded: RecordedResponse = {
    statusCode: 200,
    body: undefined,
    cookies: [],
    cleared: [],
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
    cookie(name: string, value: string): unknown {
      recorded.cookies.push({ name, value });
      return res;
    },
    clearCookie(name: string): unknown {
      recorded.cleared.push(name);
      return res;
    },
  };
  recorded.res = res as unknown as Response;
  return recorded;
}

interface SessionContext {
  modules: SessionModules;
  baseUrl: string;
  fakeUsers: FakeUsers;
  fakeSessions: FakeRefreshSessions;
}

async function withSessionEnv(run: (context: SessionContext) => Promise<void>): Promise<void> {
  const modules = await load();
  const store = new modules.store.MemoryRateLimitStore({ cleanupIntervalMs: 0 });
  modules.middleware.setDefaultRateLimitStore(store);
  const fakeUsers = new FakeUsers();
  const fakeSessions = new FakeRefreshSessions();
  const restoreUsers = fakeUsers.install();
  const restoreSessions = fakeSessions.install();
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use("/api/auth", modules.authRoutes.default);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && typeof address !== "string");
  try {
    await run({
      modules,
      baseUrl: `http://127.0.0.1:${address.port}`,
      fakeUsers,
      fakeSessions,
    });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    restoreUsers();
    restoreSessions();
    modules.middleware.setDefaultRateLimitStore(null);
    store.dispose();
  }
}

function postLogin(baseUrl: string, email: string, password: string): Promise<globalThis.Response> {
  return fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
}

function postRefresh(baseUrl: string, refreshToken?: string): Promise<globalThis.Response> {
  const headers: Record<string, string> = {};
  if (refreshToken !== undefined) {
    headers.cookie = `refreshToken=${refreshToken}`;
  }
  return fetch(`${baseUrl}/api/auth/refresh`, { method: "POST", headers });
}

function postLogout(baseUrl: string, refreshToken?: string): Promise<globalThis.Response> {
  const headers: Record<string, string> = {};
  if (refreshToken !== undefined) {
    headers.cookie = `refreshToken=${refreshToken}`;
  }
  return fetch(`${baseUrl}/api/auth/logout`, { method: "POST", headers });
}

test("session service creates, rotates with explicit clock, detects reuse and revokes malformed safely", async () => {
  const modules = await load();
  const fakeSessions = new FakeRefreshSessions();
  const restore = fakeSessions.install();
  const userId = new Types.ObjectId().toString();
  const t0 = new Date("2026-01-01T00:00:00.000Z");

  try {
    const raw = await modules.session.createSession(userId, t0);
    assert.match(raw, /^[0-9a-f]{64}$/);
    assert.equal(fakeSessions.docs.length, 1);
    const doc = fakeSessions.docs[0];
    assert.equal(doc.userId.toString(), userId);
    assert.equal(doc.tokenHash, modules.session.hashToken(raw));
    assert.deepEqual(doc.usedTokenHashes, []);
    assert.equal(doc.expiresAt.getTime(), t0.getTime() + REFRESH_TTL_MS);
    assert.equal(doc.revokedAt, null);

    const nextNow = new Date(t0.getTime() + 1_000);
    const rotated = await modules.session.rotateRefreshToken(raw, nextNow);
    assert.ok(rotated !== null);
    assert.equal(rotated.userId, userId);
    assert.match(rotated.refreshToken, /^[0-9a-f]{64}$/);
    assert.notEqual(rotated.refreshToken, raw);
    assert.equal(doc.tokenHash, modules.session.hashToken(rotated.refreshToken));
    assert.deepEqual(doc.usedTokenHashes, [modules.session.hashToken(raw)]);
    assert.equal(doc.expiresAt.getTime(), nextNow.getTime() + REFRESH_TTL_MS);

    const callsBeforeMalformed = fakeSessions.totalCalls();
    assert.equal(await modules.session.rotateRefreshToken("not-a-token", nextNow), null);
    assert.equal(await modules.session.rotateRefreshToken(["a".repeat(64)], nextNow), null);
    await modules.session.revokeSessionByToken("short");
    assert.equal(fakeSessions.totalCalls(), callsBeforeMalformed);

    const reuseNow = new Date(t0.getTime() + 2_000);
    assert.equal(await modules.session.rotateRefreshToken(raw, reuseNow), null);
    assert.equal(doc.revokedAt?.getTime(), reuseNow.getTime());
  } finally {
    restore();
  }
});

test("register and login create hashed sessions, 64-hex refresh cookies and current tokenVersion access tokens", async () => {
  await withSessionEnv(async ({ modules, baseUrl, fakeUsers, fakeSessions }) => {
    const registerResponse = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        firstName: "Ana",
        lastName: "Diaz",
        email: "ana@example.com",
        password: "password123",
      }),
    });
    assert.equal(registerResponse.status, 201);
    assert.deepEqual(await registerResponse.json(), {
      message: "User registered successfully",
      user: {
        id: fakeUsers.users[0]._id.toString(),
        firstName: "Ana",
        lastName: "Diaz",
        email: "ana@example.com",
        role: "user",
      },
    });
    const registerRefresh = assertFreshRefreshCookie(registerResponse);
    assertHttpOnlyCookie(registerResponse, "refreshToken");
    assertHttpOnlyCookie(registerResponse, "accessToken");
    assert.equal(fakeSessions.docs.length, 1);
    const registerDoc = fakeSessions.docs[0];
    assert.equal(registerDoc.tokenHash, sha256(registerRefresh));
    assert.deepEqual(registerDoc.usedTokenHashes, []);
    assert.equal(registerDoc.revokedAt, null);
    const now = Date.now();
    assert.ok(registerDoc.expiresAt.getTime() > now + REFRESH_TTL_MS - 60_000);
    assert.ok(registerDoc.expiresAt.getTime() < now + REFRESH_TTL_MS + 60_000);

    const user = fakeUsers.addUser({
      email: "user@example.com",
      password: "secret123",
      tokenVersion: 2,
    });
    const loginResponse = await postLogin(baseUrl, "user@example.com", "secret123");
    assert.equal(loginResponse.status, 200);
    assert.deepEqual(await loginResponse.json(), {
      message: "Login successful",
      user: {
        id: user._id.toString(),
        firstName: "Ana",
        lastName: "Diaz",
        email: "user@example.com",
        role: "user",
      },
    });
    const loginRefresh = assertFreshRefreshCookie(loginResponse);
    const loginAccess = cookieValue(loginResponse, "accessToken");
    assert.ok(loginAccess !== undefined);
    assertTokenPayload(modules, loginAccess, user._id.toString(), 2);
    assert.equal(fakeSessions.docs.length, 2);
    assert.equal(fakeSessions.docs[1].tokenHash, sha256(loginRefresh));
  });
});

test("refresh rotates the cookie, stores used hashes, extends expiry and signs the current tokenVersion", async () => {
  await withSessionEnv(async ({ modules, baseUrl, fakeUsers, fakeSessions }) => {
    const user = fakeUsers.addUser({
      email: "user@example.com",
      password: "secret123",
      tokenVersion: 3,
    });
    const loginResponse = await postLogin(baseUrl, "user@example.com", "secret123");
    const firstRefresh = assertFreshRefreshCookie(loginResponse);
    const firstDoc = fakeSessions.docs[0];
    const initialExpiry = firstDoc.expiresAt.getTime();

    const refreshResponse = await postRefresh(baseUrl, firstRefresh);
    assert.equal(refreshResponse.status, 200);
    assert.deepEqual(await refreshResponse.json(), { message: "Session refreshed" });
    const secondRefresh = assertFreshRefreshCookie(refreshResponse);
    assert.notEqual(secondRefresh, firstRefresh);
    const newAccess = cookieValue(refreshResponse, "accessToken");
    assert.ok(newAccess !== undefined);
    assertTokenPayload(modules, newAccess, user._id.toString(), 3);
    assert.equal(fakeSessions.docs.length, 1);
    assert.equal(firstDoc.tokenHash, sha256(secondRefresh));
    assert.deepEqual(firstDoc.usedTokenHashes, [sha256(firstRefresh)]);
    assert.ok(firstDoc.expiresAt.getTime() >= initialExpiry);
    assert.ok(firstDoc.expiresAt.getTime() > Date.now() + REFRESH_TTL_MS - 60_000);
  });
});

test("reusing a rotated refresh token revokes the chain and rejects the latest token", async () => {
  await withSessionEnv(async ({ baseUrl, fakeUsers, fakeSessions }) => {
    fakeUsers.addUser({ email: "user@example.com", password: "secret123" });
    const loginResponse = await postLogin(baseUrl, "user@example.com", "secret123");
    const firstRefresh = assertFreshRefreshCookie(loginResponse);

    const firstRotation = await postRefresh(baseUrl, firstRefresh);
    assert.equal(firstRotation.status, 200);
    const secondRefresh = assertFreshRefreshCookie(firstRotation);

    const reuse = await postRefresh(baseUrl, firstRefresh);
    assert.equal(reuse.status, 401);
    assert.deepEqual(await reuse.json(), { message: "Invalid or expired refresh token" });
    assertCookieCleared(reuse, "accessToken");
    assertCookieCleared(reuse, "refreshToken");
    assert.ok(fakeSessions.docs[0].revokedAt instanceof Date);

    const afterRevoke = await postRefresh(baseUrl, secondRefresh);
    assert.equal(afterRevoke.status, 401);
    assert.deepEqual(await afterRevoke.json(), {
      message: "Invalid or expired refresh token",
    });
    assertCookieCleared(afterRevoke, "refreshToken");
  });

  await withSessionEnv(async ({ baseUrl, fakeUsers, fakeSessions }) => {
    fakeUsers.addUser({ email: "user@example.com", password: "secret123" });
    const loginResponse = await postLogin(baseUrl, "user@example.com", "secret123");
    const firstRefresh = assertFreshRefreshCookie(loginResponse);
    const secondRotation = await postRefresh(baseUrl, firstRefresh);
    const secondRefresh = assertFreshRefreshCookie(secondRotation);
    const thirdRotation = await postRefresh(baseUrl, secondRefresh);
    assert.equal(thirdRotation.status, 200);
    const thirdRefresh = assertFreshRefreshCookie(thirdRotation);

    const reuse = await postRefresh(baseUrl, firstRefresh);
    assert.equal(reuse.status, 401);
    assert.deepEqual(await reuse.json(), { message: "Invalid or expired refresh token" });
    assert.ok(fakeSessions.docs[0].revokedAt instanceof Date);

    const rejectedLatest = await postRefresh(baseUrl, thirdRefresh);
    assert.equal(rejectedLatest.status, 401);
    assert.deepEqual(await rejectedLatest.json(), {
      message: "Invalid or expired refresh token",
    });
    assertCookieCleared(rejectedLatest, "refreshToken");
  });
});

test("concurrent double refresh succeeds once and leaves the session revoked", async () => {
  await withSessionEnv(async ({ baseUrl, fakeUsers, fakeSessions }) => {
    fakeUsers.addUser({ email: "user@example.com", password: "secret123" });
    const loginResponse = await postLogin(baseUrl, "user@example.com", "secret123");
    const refreshToken = assertFreshRefreshCookie(loginResponse);

    const responses = await Promise.all([
      postRefresh(baseUrl, refreshToken),
      postRefresh(baseUrl, refreshToken),
    ]);
    const statuses = responses.map((response) => response.status).sort();
    assert.deepEqual(statuses, [200, 401]);
    const winner = responses.find((response) => response.status === 200);
    assert.ok(winner);
    const winnerRefresh = assertFreshRefreshCookie(winner);
    assert.ok(fakeSessions.docs[0].revokedAt instanceof Date);

    const nextTry = await postRefresh(baseUrl, winnerRefresh);
    assert.equal(nextTry.status, 401);
    assert.deepEqual(await nextTry.json(), {
      message: "Invalid or expired refresh token",
    });
  });
});

test("refresh rejects malformed, legacy, expired, revoked, unknown and deleted-user tokens generically", async () => {
  await withSessionEnv(async ({ modules, baseUrl, fakeUsers, fakeSessions }) => {
    const missing = await postRefresh(baseUrl);
    assert.equal(missing.status, 401);
    assert.deepEqual(await missing.json(), { message: "Refresh token not provided" });
    assert.equal(fakeSessions.totalCalls(), 0);

    const legacyToken = jwt.sign(
      { userId: new Types.ObjectId().toString() },
      ACCESS_SECRET as string,
      { expiresIn: "7d" }
    );
    const malformedCases = ["abc.def.ghi", legacyToken, "", "z".repeat(64), "a".repeat(63)];
    for (const token of malformedCases) {
      const response = await postRefresh(baseUrl, token);
      assert.equal(response.status, 401, token.slice(0, 12));
      assert.deepEqual(await response.json(), {
        message: "Invalid or expired refresh token",
      });
      assertCookieCleared(response, "refreshToken");
    }
    assert.equal(fakeSessions.totalCalls(), 0);

    const arrayRecorded = createResponseRecorder();
    const arrayRequest = {
      cookies: { refreshToken: ["a".repeat(64), "b".repeat(64)] },
    } as unknown as Request;
    await modules.authController.refresh(arrayRequest, arrayRecorded.res);
    assert.equal(arrayRecorded.statusCode, 401);
    assert.deepEqual(arrayRecorded.body, { message: "Invalid or expired refresh token" });
    assert.deepEqual(arrayRecorded.cleared.sort(), ["accessToken", "refreshToken"]);
    assert.equal(fakeSessions.totalCalls(), 0);

    const expiredToken = randomToken();
    const expiredDoc = fakeSessions.addActiveSession(
      new Types.ObjectId().toString(),
      expiredToken,
      new Date(Date.now() - 1_000)
    );
    const expired = await postRefresh(baseUrl, expiredToken);
    assert.equal(expired.status, 401);
    assert.deepEqual(await expired.json(), { message: "Invalid or expired refresh token" });
    assertCookieCleared(expired, "refreshToken");
    assert.equal(expiredDoc.revokedAt, null);

    const revokedToken = randomToken();
    const revokedDoc = fakeSessions.addActiveSession(new Types.ObjectId().toString(), revokedToken);
    revokedDoc.revokedAt = new Date();
    const revoked = await postRefresh(baseUrl, revokedToken);
    assert.equal(revoked.status, 401);
    assert.deepEqual(await revoked.json(), { message: "Invalid or expired refresh token" });
    assertCookieCleared(revoked, "refreshToken");

    const unknown = await postRefresh(baseUrl, randomToken());
    assert.equal(unknown.status, 401);
    assert.deepEqual(await unknown.json(), { message: "Invalid or expired refresh token" });
    assertCookieCleared(unknown, "refreshToken");

    const deletedUserToken = randomToken();
    const deletedDoc = fakeSessions.addActiveSession(
      new Types.ObjectId().toString(),
      deletedUserToken
    );
    const deletedUser = await postRefresh(baseUrl, deletedUserToken);
    assert.equal(deletedUser.status, 401);
    assert.deepEqual(await deletedUser.json(), {
      message: "Invalid or expired refresh token",
    });
    assertCookieCleared(deletedUser, "refreshToken");
    assert.ok(deletedDoc.revokedAt instanceof Date);
    assert.notEqual(deletedDoc.tokenHash, sha256(deletedUserToken));
    assert.equal(fakeUsers.findByIdCalls >= 1, true);
  });
});

test("logout revokes active and used sessions, clears cookies and is idempotent", async () => {
  await withSessionEnv(async ({ baseUrl, fakeUsers, fakeSessions }) => {
    fakeUsers.addUser({ email: "user@example.com", password: "secret123" });
    const loginResponse = await postLogin(baseUrl, "user@example.com", "secret123");
    const refreshToken = assertFreshRefreshCookie(loginResponse);

    const logoutResponse = await postLogout(baseUrl, refreshToken);
    assert.equal(logoutResponse.status, 200);
    assert.deepEqual(await logoutResponse.json(), { message: "Logged out successfully" });
    assertCookieCleared(logoutResponse, "accessToken");
    assertCookieCleared(logoutResponse, "refreshToken");
    const revokedAt = fakeSessions.docs[0].revokedAt;
    assert.ok(revokedAt instanceof Date);

    const afterLogout = await postRefresh(baseUrl, refreshToken);
    assert.equal(afterLogout.status, 401);
    assertCookieCleared(afterLogout, "refreshToken");

    const secondLogout = await postLogout(baseUrl, refreshToken);
    assert.equal(secondLogout.status, 200);
    assert.deepEqual(await secondLogout.json(), { message: "Logged out successfully" });
    assert.equal(fakeSessions.docs[0].revokedAt?.getTime(), revokedAt.getTime());

    const noCookieLogout = await postLogout(baseUrl);
    assert.equal(noCookieLogout.status, 200);
    assert.deepEqual(await noCookieLogout.json(), { message: "Logged out successfully" });
    assertCookieCleared(noCookieLogout, "refreshToken");
  });

  await withSessionEnv(async ({ baseUrl, fakeUsers, fakeSessions }) => {
    fakeUsers.addUser({ email: "user@example.com", password: "secret123" });
    const loginResponse = await postLogin(baseUrl, "user@example.com", "secret123");
    const firstRefresh = assertFreshRefreshCookie(loginResponse);
    const rotation = await postRefresh(baseUrl, firstRefresh);
    assert.equal(rotation.status, 200);
    const secondRefresh = assertFreshRefreshCookie(rotation);

    const logoutWithUsed = await postLogout(baseUrl, firstRefresh);
    assert.equal(logoutWithUsed.status, 200);
    assert.deepEqual(await logoutWithUsed.json(), { message: "Logged out successfully" });
    assert.ok(fakeSessions.docs[0].revokedAt instanceof Date);

    const rejected = await postRefresh(baseUrl, secondRefresh);
    assert.equal(rejected.status, 401);
    assertCookieCleared(rejected, "refreshToken");
  });
});

test("logout still clears cookies and returns 200 when session revocation fails", async () => {
  await withSessionEnv(async ({ baseUrl, fakeUsers, fakeSessions }) => {
    fakeUsers.addUser({ email: "user@example.com", password: "secret123" });
    const loginResponse = await postLogin(baseUrl, "user@example.com", "secret123");
    const refreshToken = assertFreshRefreshCookie(loginResponse);
    const originalUpdateMany = fakeSessions.updateMany.bind(fakeSessions);
    fakeSessions.updateMany = async () => {
      throw new Error("database unavailable");
    };
    try {
      const logoutResponse = await postLogout(baseUrl, refreshToken);
      assert.equal(logoutResponse.status, 200);
      assert.deepEqual(await logoutResponse.json(), { message: "Logged out successfully" });
      assertCookieCleared(logoutResponse, "accessToken");
      assertCookieCleared(logoutResponse, "refreshToken");
    } finally {
      fakeSessions.updateMany = originalUpdateMany;
    }
  });
});

test("changePassword increments tokenVersion, revokes sessions, clears cookies and kills old access and socket tokens", async () => {
  await withSessionEnv(async ({ modules, baseUrl, fakeUsers, fakeSessions }) => {
    const user = fakeUsers.addUser({
      email: "user@example.com",
      password: "old-password",
      tokenVersion: 0,
    });
    const loginResponse = await postLogin(baseUrl, "user@example.com", "old-password");
    const oldAccess = cookieValue(loginResponse, "accessToken");
    const oldRefresh = assertFreshRefreshCookie(loginResponse);
    assert.ok(oldAccess !== undefined);

    const changeResponse = await fetch(`${baseUrl}/api/auth/change-password`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${oldAccess}`,
      },
      body: JSON.stringify({
        currentPassword: "old-password",
        newPassword: "new-password",
      }),
    });
    assert.equal(changeResponse.status, 200);
    assert.deepEqual(await changeResponse.json(), {
      message: "Password changed successfully",
    });
    assertCookieCleared(changeResponse, "accessToken");
    assertCookieCleared(changeResponse, "refreshToken");
    assert.equal(user.tokenVersion, 1);
    assert.equal(user.password, "new-password");
    assert.equal(fakeUsers.saves, 1);
    assert.ok(fakeSessions.docs[0].revokedAt instanceof Date);

    const oldAccessResponse = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { authorization: `Bearer ${oldAccess}` },
    });
    assert.equal(oldAccessResponse.status, 401);
    assert.deepEqual(await oldAccessResponse.json(), {
      message: "Invalid or expired token",
    });

    const oldRefreshResponse = await postRefresh(baseUrl, oldRefresh);
    assert.equal(oldRefreshResponse.status, 401);
    assert.deepEqual(await oldRefreshResponse.json(), {
      message: "Invalid or expired refresh token",
    });
    assertCookieCleared(oldRefreshResponse, "refreshToken");

    await assert.rejects(modules.socket.authenticateSocketToken(oldAccess), {
      message: "Invalid or expired token",
    });

    const freshLogin = await postLogin(baseUrl, "user@example.com", "new-password");
    assert.equal(freshLogin.status, 200);
    const freshAccess = cookieValue(freshLogin, "accessToken");
    const freshRefresh = assertFreshRefreshCookie(freshLogin);
    assert.ok(freshAccess !== undefined);
    assertTokenPayload(modules, freshAccess, user._id.toString(), 1);

    const freshMe = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { authorization: `Bearer ${freshAccess}` },
    });
    assert.equal(freshMe.status, 200);

    const socketPayload = await modules.socket.authenticateSocketToken(freshAccess);
    assert.equal(socketPayload.userId, user._id.toString());
    assert.equal(socketPayload.tokenVersion, 1);
    assert.equal(fakeSessions.docs.length, 2);
    assert.equal(fakeSessions.docs[1].tokenHash, sha256(freshRefresh));
  });
});

test("resetPassword increments tokenVersion, revokes sessions, clears cookies and rejects invalid reset tokens", async () => {
  await withSessionEnv(async ({ baseUrl, fakeUsers, fakeSessions }) => {
    const resetToken = randomToken();
    const user = fakeUsers.addUser({
      email: "user@example.com",
      password: "old-password",
      tokenVersion: 0,
      passwordResetToken: sha256(resetToken),
      passwordResetExpires: new Date(Date.now() + 3_600_000),
    });
    const loginResponse = await postLogin(baseUrl, "user@example.com", "old-password");
    const oldAccess = cookieValue(loginResponse, "accessToken");
    const oldRefresh = assertFreshRefreshCookie(loginResponse);
    assert.ok(oldAccess !== undefined);

    const resetResponse = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: resetToken, newPassword: "new-password" }),
    });
    assert.equal(resetResponse.status, 200);
    assert.deepEqual(await resetResponse.json(), {
      message: "Password has been reset successfully",
    });
    assertCookieCleared(resetResponse, "accessToken");
    assertCookieCleared(resetResponse, "refreshToken");
    assert.equal(user.tokenVersion, 1);
    assert.equal(user.password, "new-password");
    assert.equal(user.passwordResetToken, null);
    assert.equal(user.passwordResetExpires, null);
    assert.equal(fakeUsers.saves, 1);
    assert.ok(fakeSessions.docs[0].revokedAt instanceof Date);

    const oldAccessResponse = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { authorization: `Bearer ${oldAccess}` },
    });
    assert.equal(oldAccessResponse.status, 401);
    assert.deepEqual(await oldAccessResponse.json(), {
      message: "Invalid or expired token",
    });

    const oldRefreshResponse = await postRefresh(baseUrl, oldRefresh);
    assert.equal(oldRefreshResponse.status, 401);
    assert.deepEqual(await oldRefreshResponse.json(), {
      message: "Invalid or expired refresh token",
    });

    const freshLogin = await postLogin(baseUrl, "user@example.com", "new-password");
    assert.equal(freshLogin.status, 200);
  });

  await withSessionEnv(async ({ baseUrl, fakeUsers }) => {
    const expiresAt = new Date(Date.now() - 1_000);
    fakeUsers.addUser({
      email: "user@example.com",
      password: "old-password",
      tokenVersion: 4,
      passwordResetToken: sha256("expired-token"),
      passwordResetExpires: expiresAt,
    });
    const expired = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "expired-token", newPassword: "new-password" }),
    });
    assert.equal(expired.status, 400);
    assert.deepEqual(await expired.json(), { message: "Token is invalid or has expired" });

    const invalid = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "wrong-token", newPassword: "new-password" }),
    });
    assert.equal(invalid.status, 400);
    assert.deepEqual(await invalid.json(), { message: "Token is invalid or has expired" });
  });
});

test("changePassword revokes sessions before saving tokenVersion and rejects refresh during the gap", async () => {
  await withSessionEnv(async ({ baseUrl, fakeUsers, fakeSessions }) => {
    const user = fakeUsers.addUser({
      email: "user@example.com",
      password: "old-password",
      tokenVersion: 0,
    });
    const loginResponse = await postLogin(baseUrl, "user@example.com", "old-password");
    const oldAccess = cookieValue(loginResponse, "accessToken");
    const oldRefresh = assertFreshRefreshCookie(loginResponse);
    assert.ok(oldAccess !== undefined);

    const order: string[] = [];
    const originalUpdateMany = fakeSessions.updateMany.bind(fakeSessions);
    fakeSessions.updateMany = (filter, update) => {
      order.push("revoke");
      return originalUpdateMany(filter, update);
    };
    let releaseSave: () => void = () => {};
    let markSaveStarted: () => void = () => {};
    const saveStarted = new Promise<void>((resolve) => {
      markSaveStarted = resolve;
    });
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    user.save = async () => {
      order.push("save");
      markSaveStarted();
      await saveGate;
      fakeUsers.saves += 1;
      return user;
    };

    const changePromise = fetch(`${baseUrl}/api/auth/change-password`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${oldAccess}`,
      },
      body: JSON.stringify({
        currentPassword: "old-password",
        newPassword: "new-password",
      }),
    });
    await saveStarted;

    const refreshDuringGap = await postRefresh(baseUrl, oldRefresh);
    assert.equal(refreshDuringGap.status, 401);
    assert.deepEqual(await refreshDuringGap.json(), {
      message: "Invalid or expired refresh token",
    });
    assertCookieCleared(refreshDuringGap, "accessToken");
    assertCookieCleared(refreshDuringGap, "refreshToken");

    releaseSave();
    const changeResponse = await changePromise;
    assert.equal(changeResponse.status, 200);
    assert.deepEqual(await changeResponse.json(), {
      message: "Password changed successfully",
    });
    assert.deepEqual(order, ["revoke", "save"]);
    assert.equal(user.tokenVersion, 1);

    const oldAccessResponse = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { authorization: `Bearer ${oldAccess}` },
    });
    assert.equal(oldAccessResponse.status, 401);
    assert.deepEqual(await oldAccessResponse.json(), {
      message: "Invalid or expired token",
    });
  });
});

test("resetPassword revokes sessions before saving tokenVersion and rejects refresh during the gap", async () => {
  await withSessionEnv(async ({ baseUrl, fakeUsers, fakeSessions }) => {
    const resetToken = randomToken();
    const user = fakeUsers.addUser({
      email: "user@example.com",
      password: "old-password",
      tokenVersion: 3,
      passwordResetToken: sha256(resetToken),
      passwordResetExpires: new Date(Date.now() + 3_600_000),
    });
    const loginResponse = await postLogin(baseUrl, "user@example.com", "old-password");
    const oldAccess = cookieValue(loginResponse, "accessToken");
    const oldRefresh = assertFreshRefreshCookie(loginResponse);
    assert.ok(oldAccess !== undefined);

    const order: string[] = [];
    const originalUpdateMany = fakeSessions.updateMany.bind(fakeSessions);
    fakeSessions.updateMany = (filter, update) => {
      order.push("revoke");
      return originalUpdateMany(filter, update);
    };
    let releaseSave: () => void = () => {};
    let markSaveStarted: () => void = () => {};
    const saveStarted = new Promise<void>((resolve) => {
      markSaveStarted = resolve;
    });
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    user.save = async () => {
      order.push("save");
      markSaveStarted();
      await saveGate;
      fakeUsers.saves += 1;
      return user;
    };

    const resetPromise = fetch(`${baseUrl}/api/auth/reset-password`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: resetToken, newPassword: "new-password" }),
    });
    await saveStarted;

    const refreshDuringGap = await postRefresh(baseUrl, oldRefresh);
    assert.equal(refreshDuringGap.status, 401);
    assert.deepEqual(await refreshDuringGap.json(), {
      message: "Invalid or expired refresh token",
    });
    assertCookieCleared(refreshDuringGap, "refreshToken");

    releaseSave();
    const resetResponse = await resetPromise;
    assert.equal(resetResponse.status, 200);
    assert.deepEqual(await resetResponse.json(), {
      message: "Password has been reset successfully",
    });
    assert.deepEqual(order, ["revoke", "save"]);
    assert.equal(user.tokenVersion, 4);

    const oldAccessResponse = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { authorization: `Bearer ${oldAccess}` },
    });
    assert.equal(oldAccessResponse.status, 401);
    assert.deepEqual(await oldAccessResponse.json(), {
      message: "Invalid or expired token",
    });
  });
});

test("authenticate rejects missing tokens without DB, pre-deploy payloads and fails closed with 500 on DB errors", async () => {
  await withSessionEnv(async ({ modules, baseUrl, fakeUsers }) => {
    const missing = await fetch(`${baseUrl}/api/auth/me`);
    assert.equal(missing.status, 401);
    assert.deepEqual(await missing.json(), { message: "Authorization token is required" });
    assert.equal(fakeUsers.findByIdCalls, 0);

    const user = fakeUsers.addUser({ email: "user@example.com", password: "secret123" });
    const legacyToken = jwt.sign({ userId: user._id.toString() }, ACCESS_SECRET as string, {
      expiresIn: "15m",
    });
    for (const token of [
      legacyToken,
      jwt.sign({ userId: user._id.toString(), tokenVersion: "0" }, ACCESS_SECRET as string, {
        expiresIn: "15m",
      }),
      jwt.sign({ userId: user._id.toString(), tokenVersion: -1 }, ACCESS_SECRET as string, {
        expiresIn: "15m",
      }),
    ]) {
      const response = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(response.status, 401);
      assert.deepEqual(await response.json(), {
        message: "Invalid or expired token",
      });
    }
    assert.equal(fakeUsers.findByIdCalls, 0);

    const validToken = modules.jwtUtils.signAccessToken(user._id, 0);
    const mismatched = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { authorization: `Bearer ${validToken}` },
    });
    assert.equal(mismatched.status, 200);

    user.tokenVersion = 1;
    const oldVersion = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { authorization: `Bearer ${validToken}` },
    });
    assert.equal(oldVersion.status, 401);
    assert.deepEqual(await oldVersion.json(), {
      message: "Invalid or expired token",
    });
    await assert.rejects(modules.socket.authenticateSocketToken(validToken), {
      message: "Invalid or expired token",
    });

    const currentToken = modules.jwtUtils.signAccessToken(user._id, 1);
    fakeUsers.findByIdError = new Error("database unavailable");
    const dbError = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { authorization: `Bearer ${currentToken}` },
    });
    assert.equal(dbError.status, 500);
    assert.deepEqual(await dbError.json(), { message: "Authentication failed" });
    await assert.rejects(modules.socket.authenticateSocketToken(currentToken), {
      message: "Invalid or expired token",
    });
  });
});

test("COOKIE_DOMAIN scopes auth cookies and clears across login, refresh, logout and password flows", async () => {
  await withCookieDomain(".flowix.lat", async () => {
    await withSessionEnv(async ({ baseUrl, fakeUsers }) => {
      fakeUsers.addUser({ email: "user@example.com", password: "secret123" });
      const loginResponse = await postLogin(baseUrl, "user@example.com", "secret123");
      assert.equal(loginResponse.status, 200);
      for (const name of ["accessToken", "refreshToken"]) {
        assertCookieDomain(loginResponse, name, ".flowix.lat");
        assertBaseCookieFlags(loginResponse, name);
      }
      const refreshToken = assertFreshRefreshCookie(loginResponse);

      const refreshResponse = await postRefresh(baseUrl, refreshToken);
      assert.equal(refreshResponse.status, 200);
      for (const name of ["accessToken", "refreshToken"]) {
        assertCookieDomain(refreshResponse, name, ".flowix.lat");
        assertBaseCookieFlags(refreshResponse, name);
      }
      const rotated = assertFreshRefreshCookie(refreshResponse);

      const logoutResponse = await postLogout(baseUrl, rotated);
      assert.equal(logoutResponse.status, 200);
      for (const name of ["accessToken", "refreshToken"]) {
        assertCookieDomain(logoutResponse, name, ".flowix.lat");
        assertCookieCleared(logoutResponse, name);
      }

      const loginAgain = await postLogin(baseUrl, "user@example.com", "secret123");
      assert.equal(loginAgain.status, 200);
      const accessToken = cookieValue(loginAgain, "accessToken");
      assert.ok(accessToken !== undefined);
      const changeResponse = await fetch(`${baseUrl}/api/auth/change-password`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ currentPassword: "secret123", newPassword: "new-password" }),
      });
      assert.equal(changeResponse.status, 200);
      for (const name of ["accessToken", "refreshToken"]) {
        assertCookieDomain(changeResponse, name, ".flowix.lat");
        assertCookieCleared(changeResponse, name);
      }

      const resetToken = randomToken();
      fakeUsers.addUser({
        email: "reset@example.com",
        password: "old-password",
        passwordResetToken: sha256(resetToken),
        passwordResetExpires: new Date(Date.now() + 3_600_000),
      });
      const resetResponse = await fetch(`${baseUrl}/api/auth/reset-password`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: resetToken, newPassword: "new-password" }),
      });
      assert.equal(resetResponse.status, 200);
      for (const name of ["accessToken", "refreshToken"]) {
        assertCookieDomain(resetResponse, name, ".flowix.lat");
        assertCookieCleared(resetResponse, name);
      }
    });
  });
});

test("unset or blank COOKIE_DOMAIN emits no Domain and keeps cookie flags", async () => {
  for (const value of [undefined, "", "   "]) {
    await withCookieDomain(value, async () => {
      await withSessionEnv(async ({ baseUrl, fakeUsers }) => {
        fakeUsers.addUser({ email: "user@example.com", password: "secret123" });
        const loginResponse = await postLogin(baseUrl, "user@example.com", "secret123");
        assert.equal(loginResponse.status, 200);
        for (const name of ["accessToken", "refreshToken"]) {
          assertNoCookieDomain(loginResponse, name);
          assertBaseCookieFlags(loginResponse, name);
        }
        const refreshToken = assertFreshRefreshCookie(loginResponse);

        const refreshResponse = await postRefresh(baseUrl, refreshToken);
        assert.equal(refreshResponse.status, 200);
        for (const name of ["accessToken", "refreshToken"]) {
          assertNoCookieDomain(refreshResponse, name);
          assertBaseCookieFlags(refreshResponse, name);
        }

        const logoutResponse = await postLogout(baseUrl, assertFreshRefreshCookie(refreshResponse));
        assert.equal(logoutResponse.status, 200);
        for (const name of ["accessToken", "refreshToken"]) {
          assertNoCookieDomain(logoutResponse, name);
          assertCookieCleared(logoutResponse, name);
        }
      });
    });
  }
});
