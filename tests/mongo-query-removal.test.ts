import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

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

test("the mongo.query executor module is deleted", () => {
  assert.equal(
    existsSync(join(process.cwd(), "src/workflow/executors/mongo-query.executor.ts")),
    false,
    "src/workflow/executors/mongo-query.executor.ts must not exist"
  );
});

test("no source file reaches the application MongoDB connection", () => {
  const forbidden: Array<{ label: string; pattern: RegExp }> = [
    { label: "mongoose.connection", pattern: /mongoose\.connection/ },
    { label: "db.collection(", pattern: /\.collection\s*\(/ },
    { label: "MongoQueryExecutor", pattern: /MongoQueryExecutor/ },
  ];
  const offenders: string[] = [];

  for (const file of walkSources("src")) {
    const source = readFileSync(join(process.cwd(), file), "utf8");
    for (const rule of forbidden) {
      if (rule.pattern.test(source)) {
        offenders.push(`${file} matches ${rule.label}`);
      }
    }
  }

  assert.deepEqual(offenders, []);
});

test("executors/index.ts does not import, register or export mongo.query", () => {
  const source = readSource("src/workflow/executors/index.ts");

  assert.doesNotMatch(source, /mongo\.query/);
  assert.doesNotMatch(source, /MongoQueryExecutor/);
  assert.doesNotMatch(source, /mongo-query\.executor/);
});

test("the registry has no executor for mongo.query", async () => {
  // The executor bundle transitively loads services that read JWT secrets at
  // module load (src/utils/jwt.ts). Defaults keep this test hermetic: no .env,
  // no MongoDB connection and no network.
  process.env.ACCESS_TOKEN_SECRET ??= "test-access-token-secret";
  process.env.REFRESH_TOKEN_SECRET ??= "test-refresh-token-secret";

  // Same module `src/index.ts` loads at boot.
  const { executorRegistry } = await import("../src/workflow/executors");

  assert.equal(executorRegistry.hasExecutor("mongo.query"), false);
  assert.throws(() => executorRegistry.getExecutor("mongo.query"), {
    message: "No executor registered for fnKey: mongo.query",
  });
});

test("the seed has no mongo.query definition and keeps pruning obsolete rows", () => {
  const seed = readSource("src/scripts/seed.ts");

  assert.doesNotMatch(seed, /fnKey: "mongo\.query"/);
  assert.doesNotMatch(seed, /name: "Mongo Query"/);

  // Removing the entry is only enough because the prune deletes definitions
  // whose fnKey is absent from the seed list.
  assert.match(seed, /const seedFnKeys = seedNodeDefinitions\.map\(\(def\) => def\.fnKey\)/);
  assert.match(
    seed,
    /NodeDefinition\.deleteMany\(\{[\s\S]*?fnKey: (?:mongoose\.trusted\()?\{ \$nin: seedFnKeys/
  );
});

test("chat and chatbot tool lists are definition-driven, not hardcoded", () => {
  const sources = [
    readSource("src/services/chat.service.ts"),
    readSource("src/services/chatbot-chat.service.ts"),
  ];

  for (const source of sources) {
    assert.doesNotMatch(source, /mongo\.query/);
  }

  // Tools come from the NodeDefinition collection, so deleting the row removes
  // the tool from pre-saved chatbots too.
  assert.match(sources[0], /NodeDefinition\.find\(/);
  assert.match(sources[1], /NodeDefinition\.find\(/);
});
