import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const PROD_COMPOSE_SHA256 = "4cc922d2ce7cddb31893a140433eb001b1f18c837e1e9616ab44dddbea658a6c";

function readFile(relativePath: string): string {
  return readFileSync(join(process.cwd(), relativePath), "utf8");
}

test("dev compose binds every port to loopback and prod compose stays unchanged", () => {
  const devCompose = readFile("docker-compose.yml");
  for (const binding of [
    '"127.0.0.1:27017:27017"',
    '"127.0.0.1:6379:6379"',
    '"127.0.0.1:4566:4566"',
    '"127.0.0.1:4571:4571"',
  ]) {
    assert.ok(devCompose.includes(binding), binding);
  }
  for (const unbound of ['"27017:27017"', '"6379:6379"', '"4566:4566"', '"4571:4571"']) {
    assert.equal(devCompose.includes(unbound), false, unbound);
  }
  const top = devCompose.trimStart().split("\n").slice(0, 3).join("\n");
  assert.match(top, /local-development/i);
  assert.match(top, /127\.0\.0\.1/);
  assert.match(top, /docker-compose\.prod\.yml/);
  assert.match(top, /never expose/i);
  assert.match(devCompose, /image: mongo:7\.0/);
  assert.match(devCompose, /image: redis:7\.2/);
  assert.match(devCompose, /image: localstack\/localstack:2\.0/);

  const prodCompose = readFile("docker-compose.prod.yml");
  const hash = crypto.createHash("sha256").update(prodCompose).digest("hex");
  assert.equal(hash, PROD_COMPOSE_SHA256);
  assert.equal(prodCompose.includes("ports:"), false);
  assert.match(prodCompose, /expose:\r?\n\s+- "8000"/);
  assert.match(prodCompose, /apps-network:[\s\S]*external: true/);
});
