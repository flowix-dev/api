import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

process.env.ACCESS_TOKEN_SECRET ??= "test-access-token-secret";
process.env.REFRESH_TOKEN_SECRET ??= "test-refresh-token-secret";

const VALID_SECRET = "a".repeat(32);

function readFile(relativePath: string): string {
  return readFileSync(join(process.cwd(), relativePath), "utf8");
}

function parseEnvExample(source: string): Map<string, string> {
  const entries = new Map<string, string>();
  for (const line of source.split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match) {
      entries.set(match[1], match[2]);
    }
  }
  return entries;
}

test(".env.example has empty secret values and keeps non-secret dev defaults", async () => {
  const source = readFile(".env.example");
  const entries = parseEnvExample(source);
  for (const key of [
    "S3_ACCESS_KEY",
    "S3_SECRET_KEY",
    "ACCESS_TOKEN_SECRET",
    "REFRESH_TOKEN_SECRET",
    "WEBHOOK_SECRET",
    "WHATSAPP_VERIFY_TOKEN",
  ]) {
    assert.equal(entries.get(key), "", key);
  }
  assert.equal(source.includes("generate-a-strong-random-secret"), false);
  assert.equal(source.includes("flowix-verify-token"), false);
  assert.doesNotMatch(source, /^[A-Z0-9_]*SECRET[A-Z0-9_]*=test$/m);
  assert.doesNotMatch(source, /^S3_(ACCESS|SECRET)_KEY=test$/m);
  assert.equal(entries.get("NODE_ENV"), "development");
  assert.equal(entries.get("PORT"), "8000");
  assert.equal(entries.get("API_BASE_URL"), "http://localhost:8000");
  assert.equal(entries.get("COOKIE_DOMAIN"), "");
  assert.equal(entries.get("S3_ENDPOINT"), "http://localhost:4566");
  assert.equal(entries.get("S3_REGION"), "us-east-1");
  assert.match(source, /openssl rand -hex 32/);
});

test("production validator skips non-production environments", async () => {
  const { validateProductionConfig } = await import("../src/utils/config");

  assert.doesNotThrow(() => validateProductionConfig({}));
  assert.doesNotThrow(() => validateProductionConfig({ NODE_ENV: "development" }));
  assert.doesNotThrow(() => validateProductionConfig({ NODE_ENV: "test" }));
});

test("production validator accepts four strong distinct secrets", async () => {
  const { validateProductionConfig } = await import("../src/utils/config");

  assert.doesNotThrow(() =>
    validateProductionConfig({
      NODE_ENV: "production",
      WEBHOOK_SECRET: "w".repeat(32),
      WHATSAPP_VERIFY_TOKEN: "t".repeat(32),
      S3_ACCESS_KEY: "A".repeat(20),
      S3_SECRET_KEY: "s".repeat(32),
    })
  );
});

test("production validator rejects missing, short and placeholder secrets without echoing values", async () => {
  const { validateProductionConfig } = await import("../src/utils/config");
  const base = {
    NODE_ENV: "production",
    WEBHOOK_SECRET: VALID_SECRET,
    WHATSAPP_VERIFY_TOKEN: VALID_SECRET,
    S3_ACCESS_KEY: "A".repeat(20),
    S3_SECRET_KEY: VALID_SECRET,
  };
  const invalidCases: Array<{
    label: string;
    overrides: Record<string, string | undefined>;
    expectedNames: string[];
    secretValue: string;
  }> = [
    {
      label: "missing all",
      overrides: {
        WEBHOOK_SECRET: undefined,
        WHATSAPP_VERIFY_TOKEN: undefined,
        S3_ACCESS_KEY: undefined,
        S3_SECRET_KEY: undefined,
      },
      expectedNames: ["WEBHOOK_SECRET", "WHATSAPP_VERIFY_TOKEN", "S3_ACCESS_KEY", "S3_SECRET_KEY"],
      secretValue: "",
    },
    {
      label: "blank values",
      overrides: { WEBHOOK_SECRET: "   ", WHATSAPP_VERIFY_TOKEN: "  ", S3_ACCESS_KEY: "  " },
      expectedNames: ["WEBHOOK_SECRET", "WHATSAPP_VERIFY_TOKEN", "S3_ACCESS_KEY"],
      secretValue: "   ",
    },
    {
      label: "short secret",
      overrides: { S3_SECRET_KEY: "x".repeat(31) },
      expectedNames: ["S3_SECRET_KEY"],
      secretValue: "x".repeat(31),
    },
    {
      label: "missing access key",
      overrides: { S3_ACCESS_KEY: undefined },
      expectedNames: ["S3_ACCESS_KEY"],
      secretValue: "",
    },
    {
      label: "placeholder values",
      overrides: {
        WEBHOOK_SECRET: " Test ",
        WHATSAPP_VERIFY_TOKEN: "Flowix-Verify-Token",
        S3_ACCESS_KEY: "generate-a-strong-random-secret",
        S3_SECRET_KEY: "flowix-verify-token",
      },
      expectedNames: ["WEBHOOK_SECRET", "WHATSAPP_VERIFY_TOKEN", "S3_ACCESS_KEY", "S3_SECRET_KEY"],
      secretValue: "generate-a-strong-random-secret",
    },
  ];

  for (const item of invalidCases) {
    const env: Record<string, string | undefined> = { ...base, ...item.overrides };
    let caught: unknown = null;
    try {
      validateProductionConfig(env);
    } catch (error: unknown) {
      caught = error;
    }
    assert.ok(caught instanceof Error, item.label);
    const message = (caught as Error).message;
    for (const name of item.expectedNames) {
      assert.ok(message.includes(name), `${item.label}: ${name}`);
    }
    if (item.secretValue.trim().length > 0) {
      assert.equal(message.includes(item.secretValue.trim()), false, item.label);
    }
  }
});

test("s3 client validates credentials on every call without test/test fallback", async () => {
  const s3 = await import("../src/utils/s3");
  const originalAccess = process.env.S3_ACCESS_KEY;
  const originalSecret = process.env.S3_SECRET_KEY;
  try {
    delete process.env.S3_ACCESS_KEY;
    delete process.env.S3_SECRET_KEY;
    assert.throws(
      () => s3.getS3Client(),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /S3_ACCESS_KEY/);
        assert.match(error.message, /S3_SECRET_KEY/);
        return true;
      }
    );

    process.env.S3_ACCESS_KEY = "local-access";
    assert.throws(
      () => s3.getS3Client(),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /S3_SECRET_KEY/);
        assert.doesNotMatch(error.message, /S3_ACCESS_KEY/);
        return true;
      }
    );

    process.env.S3_SECRET_KEY = "local-secret";
    assert.doesNotThrow(() => s3.getS3Client());

    delete process.env.S3_SECRET_KEY;
    assert.throws(() => s3.getS3Client(), /S3_SECRET_KEY/);

    process.env.S3_SECRET_KEY = "local-secret";
    delete process.env.S3_ACCESS_KEY;
    assert.throws(() => s3.getS3Client(), /S3_ACCESS_KEY/);
  } finally {
    if (originalAccess === undefined) {
      delete process.env.S3_ACCESS_KEY;
    } else {
      process.env.S3_ACCESS_KEY = originalAccess;
    }
    if (originalSecret === undefined) {
      delete process.env.S3_SECRET_KEY;
    } else {
      process.env.S3_SECRET_KEY = originalSecret;
    }
  }
});

test("index start validates production config before connecting or listening", () => {
  const source = readFile("src/index.ts");
  const validateIndex = source.indexOf("validateProductionConfig(process.env)");
  const connectIndex = source.indexOf("mongoose.connect(MONGODB_URI)");
  const listenIndex = source.indexOf("server.listen(");
  assert.ok(validateIndex > 0);
  assert.ok(validateIndex < connectIndex);
  assert.ok(connectIndex < listenIndex);
});
