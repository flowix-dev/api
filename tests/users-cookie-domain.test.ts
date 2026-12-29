import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import cookieParser from "cookie-parser";
import express from "express";
import type { Express } from "express";
import { Types } from "mongoose";

process.env.ACCESS_TOKEN_SECRET ??= "test-access-token-secret";
process.env.REFRESH_TOKEN_SECRET ??= "test-refresh-token-secret";

interface UsersModules {
  usersRoutes: typeof import("../src/routes/users.routes");
  jwtUtils: typeof import("../src/utils/jwt");
  User: typeof import("../src/models/User").User;
}

let cachedModules: UsersModules | null = null;

async function load(): Promise<UsersModules> {
  if (!cachedModules) {
    const [usersRoutes, jwtUtils, userModel] = await Promise.all([
      import("../src/routes/users.routes"),
      import("../src/utils/jwt"),
      import("../src/models/User"),
    ]);
    cachedModules = {
      usersRoutes,
      jwtUtils,
      User: userModel.User,
    };
  }
  return cachedModules;
}

function createUsersApp(usersRoutes: UsersModules["usersRoutes"]): Express {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use("/users", usersRoutes.default);
  return app;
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

function refreshCookieHeader(response: globalThis.Response): string {
  const header = setCookieHeaders(response).find((candidate) =>
    candidate.startsWith("refreshToken=")
  );
  assert.ok(header, "refreshToken cookie header missing");
  return header;
}

async function runDeleteAccount(run: (url: string, token: string) => Promise<void>): Promise<void> {
  const { usersRoutes, jwtUtils, User } = await load();
  const userId = new Types.ObjectId();
  const originalFindById = User.findById;
  const originalFindByIdAndDelete = User.findByIdAndDelete;
  User.findById = (() => ({
    select: () => ({
      lean: async () => ({ tokenVersion: 0 }),
    }),
  })) as unknown as typeof User.findById;
  User.findByIdAndDelete = (async () => ({
    _id: userId,
  })) as unknown as typeof User.findByIdAndDelete;
  const app = createUsersApp(usersRoutes);
  const token = jwtUtils.signAccessToken(userId, 0);

  try {
    await withServer(app, async (baseUrl) => {
      await run(`${baseUrl}/users/me`, token);
    });
  } finally {
    User.findById = originalFindById;
    User.findByIdAndDelete = originalFindByIdAndDelete;
  }
}

test("deleteAccount clears refreshToken with COOKIE_DOMAIN and preserves flags", async () => {
  await withCookieDomain(".flowix.lat", async () => {
    await runDeleteAccount(async (url, token) => {
      const response = await fetch(url, {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(response.status, 200);
      const header = refreshCookieHeader(response);
      assert.match(header, /^refreshToken=;/);
      assert.match(header, /Domain=\.flowix\.lat/);
      assert.match(header, /HttpOnly/i);
      assert.match(header, /SameSite=Strict/i);
      assert.match(header, /Expires=Thu, 01 Jan 1970/);
      assert.doesNotMatch(header, /Secure/i);
    });
  });
});

test("deleteAccount omits Domain when COOKIE_DOMAIN is unset or blank", async () => {
  for (const value of [undefined, "", "   "]) {
    await withCookieDomain(value, async () => {
      await runDeleteAccount(async (url, token) => {
        const response = await fetch(url, {
          method: "DELETE",
          headers: { authorization: `Bearer ${token}` },
        });
        assert.equal(response.status, 200);
        const header = refreshCookieHeader(response);
        assert.match(header, /^refreshToken=;/);
        assert.doesNotMatch(header, /Domain=/i);
        assert.match(header, /HttpOnly/i);
        assert.match(header, /SameSite=Strict/i);
        assert.match(header, /Expires=Thu, 01 Jan 1970/);
      });
    });
  }
});
