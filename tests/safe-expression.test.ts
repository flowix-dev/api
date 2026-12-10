import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { evaluateExpression } from "../src/workflow/expression";
import { ArrayOperationsExecutor } from "../src/workflow/executors/array-operations.executor";

const executor = new ArrayOperationsExecutor();

async function run(inputs: Record<string, unknown>): Promise<unknown> {
  const result = await executor.execute({} as never, inputs);
  return result.outputs.result;
}

function readSource(relativePath: string): string {
  return readFileSync(join(process.cwd(), relativePath), "utf8");
}

function messageStarts(prefix: string): (error: unknown) => boolean {
  return (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.ok(
      error.message.startsWith(prefix),
      `expected message starting with "${prefix}", got "${error.message}"`
    );
    return true;
  };
}

test("no dynamic evaluation exists in the expression path", () => {
  const sources = [
    readSource("src/workflow/executors/array-operations.executor.ts"),
    readSource("src/workflow/expression/index.ts"),
  ];

  for (const source of sources) {
    assert.doesNotMatch(source, /\bnew\s+Function\b/);
    assert.doesNotMatch(source, /\beval\s*\(/);
    assert.doesNotMatch(source, /\bAsyncFunction\b/);
    assert.doesNotMatch(source, /\bvm\s*\./);
  }
});

test("legitimate filter expressions keep working", async () => {
  assert.deepEqual(
    await run({ operation: "filter", array: [1, 6, 11], expression: "item > 5" }),
    [6, 11]
  );
  assert.deepEqual(
    await run({ operation: "filter", array: [10, 20, 30], expression: "index < 2" }),
    [10, 20]
  );
  assert.deepEqual(
    await run({
      operation: "filter",
      array: [{ status: "active" }, { status: "off" }],
      expression: 'item.status == "active"',
    }),
    [{ status: "active" }]
  );
  assert.deepEqual(
    await run({
      operation: "filter",
      array: [
        { price: 9, stock: 1 },
        { price: 2, stock: 1 },
      ],
      expression: "item.price > 5 && item.stock > 0",
    }),
    [{ price: 9, stock: 1 }]
  );
});

test("legitimate map expressions keep working", async () => {
  assert.deepEqual(
    await run({ operation: "map", array: [1, 2, 3], expression: "item * 2" }),
    [2, 4, 6]
  );
  assert.deepEqual(
    await run({
      operation: "map",
      array: [{ name: "a" }, { name: "b" }],
      expression: "item.name",
    }),
    ["a", "b"]
  );
  assert.deepEqual(await run({ operation: "map", array: ["a"], expression: 'item + "!"' }), ["a!"]);
});

test("paths iterate, bracket access and built-in roots work", () => {
  assert.equal(evaluateExpression("item.name", { item: { name: "x" }, index: 0, array: [] }), "x");
  assert.equal(
    evaluateExpression('item["name"]', { item: { name: "x" }, index: 0, array: [] }),
    "x"
  );
  assert.equal(evaluateExpression("item[0]", { item: ["a"], index: 0, array: [] }), "a");
  assert.equal(evaluateExpression("array.length", { item: 0, index: 0, array: [1, 2, 3] }), 3);
  assert.equal(evaluateExpression("index + 1", { item: 0, index: 4, array: [] }), 5);
});

test("operator semantics follow the documented rules", () => {
  const scope = { item: { count: "2", active: false, text: "x" }, index: 0, array: [] };

  assert.equal(evaluateExpression("item.count == 2", scope), true);
  assert.equal(evaluateExpression("item.count === 2", scope), false);
  assert.equal(evaluateExpression("item.count != 2", scope), false);
  assert.equal(evaluateExpression("!item.active", scope), true);
  assert.equal(evaluateExpression("item.active || item.count", scope), true);
  assert.equal(evaluateExpression('"value: " + item.count', scope), "value: 2");
  assert.equal(evaluateExpression("item.text > 0", scope), false);
  assert.equal(evaluateExpression("item.missing == null", scope), true);
});

test("reading through null or undefined yields undefined without throwing", async () => {
  assert.equal(evaluateExpression("item.missing", { item: {}, index: 0, array: [] }), undefined);
  assert.equal(
    evaluateExpression("item.deep.value", { item: { deep: null }, index: 0, array: [] }),
    undefined
  );

  assert.deepEqual(await run({ operation: "map", array: [{ a: 1 }], expression: "item.missing" }), [
    null,
  ]);
  assert.deepEqual(
    await run({ operation: "filter", array: [null, { a: 1 }], expression: "item.a > 0" }),
    [{ a: 1 }]
  );
});

test("injection payloads are rejected and never execute", async () => {
  const payloads: Array<{ expression: string; token: string; position: number }> = [
    {
      expression: 'process.mainModule.require("child_process").execSync("id").toString()',
      token: "process",
      position: 1,
    },
    { expression: 'require("fs")', token: "require", position: 1 },
    {
      expression: 'item.constructor.constructor("return 1")()',
      token: "constructor",
      position: 6,
    },
    { expression: "globalThis.__pwned = 1", token: "globalThis", position: 1 },
    { expression: "__proto__", token: "__proto__", position: 1 },
    { expression: "prototype", token: "prototype", position: 1 },
    { expression: "this", token: "this", position: 1 },
    { expression: "global", token: "global", position: 1 },
    { expression: "() => 1", token: ")", position: 2 },
    { expression: "function(){}", token: "function", position: 1 },
    { expression: "`x`", token: "`", position: 1 },
    { expression: "item.toString()", token: "(", position: 14 },
  ];

  for (const payload of payloads) {
    await assert.rejects(
      () => run({ operation: "map", array: [1], expression: payload.expression }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /^Expresión no permitida:/);
        assert.ok(
          error.message.includes(`: ${payload.token} en la posición ${payload.position}`),
          `unexpected message for ${payload.expression}: ${error.message}`
        );
        return true;
      }
    );
    assert.equal((globalThis as Record<string, unknown>).__pwned, undefined);
  }
});

test("missing and blank expressions are rejected per operation", async () => {
  await assert.rejects(() => run({ operation: "filter", array: [1] }), {
    message: "expression es requerido para filter",
  });
  await assert.rejects(() => run({ operation: "map", array: [1], expression: "   " }), {
    message: "expression es requerido para map",
  });
});

test("invalid operations are rejected with the allowed values", async () => {
  await assert.rejects(() => run({ operation: "eval", array: [1] }), {
    message:
      "Operación inválida: eval. Valores permitidos: push, join, filter, map, concat, slice.",
  });
});

test("validation precedes iteration over empty arrays", async () => {
  await assert.rejects(
    () => run({ operation: "filter", array: [], expression: "item.constructor" }),
    {
      message: "Expresión no permitida: constructor en la posición 6",
    }
  );
  await assert.rejects(
    () => run({ operation: "map", array: [], expression: "1 +" }),
    messageStarts("Expresión inválida:")
  );
});

test("malformed expressions fail with an invalid-expression error", async () => {
  for (const expression of ["(1 + 2", "1 +", "1 + * 2"]) {
    await assert.rejects(
      () => run({ operation: "map", array: [1], expression }),
      messageStarts("Expresión inválida:")
    );
  }
});

test("expression length and nesting limits are enforced", async () => {
  await assert.rejects(
    () => run({ operation: "map", array: [1], expression: "1".repeat(513) }),
    messageStarts("Expresión inválida:")
  );
  const nested = `${"(".repeat(33)}1${")".repeat(33)}`;
  await assert.rejects(
    () => run({ operation: "map", array: [1], expression: nested }),
    messageStarts("Expresión inválida:")
  );
  const tooManySegments = `item${".field".repeat(17)}`;
  await assert.rejects(
    () => run({ operation: "map", array: [{}], expression: tooManySegments }),
    messageStarts("Expresión inválida:")
  );
});

test("array input must be an array", async () => {
  await assert.rejects(() => run({ operation: "map", array: "abc", expression: "item" }), {
    message: "array debe ser un array",
  });
  await assert.rejects(() => run({ operation: "map", expression: "item" }), {
    message: "array es requerido",
  });
});

test("the seed entry is explicitly workflow-only", () => {
  const seed = readSource("src/scripts/seed.ts");
  const match = seed.match(/fnKey: "array\.operations"[\s\S]*?\n {2}\},/);
  assert.ok(match, "array.operations seed entry not found");
  const entry = match[0];

  assert.match(entry, /scope: "workflow"/);
  assert.match(entry, /publicTool: false/);
  assert.doesNotMatch(entry, /publicTool: true/);
  assert.doesNotMatch(entry, /JS expression|Expresión JS/);
  assert.match(entry, /Operators:|Operadores:/);
  assert.match(entry, /item\.price > 5 && item\.stock > 0/);
});
