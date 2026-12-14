import assert from "node:assert/strict";
import test from "node:test";
import { Types } from "mongoose";

process.env.ACCESS_TOKEN_SECRET ??= "test-access-token-secret";
process.env.REFRESH_TOKEN_SECRET ??= "test-refresh-token-secret";

const USER_A = "64b000000000000000000001";
const WORKFLOW_ID = "64b000000000000000000020";

interface TestNode {
  id: number;
  nodeDefinitionId: Types.ObjectId;
  name: string;
  disabled: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  inputs: Record<string, unknown>;
}

interface TestEdge {
  sourceNodeId: number;
  sourceKey: string;
  targetNodeId: number;
  targetKey: string;
}

interface TestWorkflow {
  _id: Types.ObjectId;
  name: string;
  authorId: Types.ObjectId;
  nodes: TestNode[];
  edges: TestEdge[];
  save(): Promise<TestWorkflow>;
}

interface NodeExecutionRecord {
  nodeId: number;
  nodeName?: string;
  status: string;
  startedAt?: Date;
  completedAt?: Date;
  duration?: number;
  error?: string;
  inputData?: unknown;
  outputData?: unknown;
}

interface ExecutionRecord {
  _id: Types.ObjectId;
  workflowId: Types.ObjectId;
  triggeredBy: Types.ObjectId;
  triggerType: string;
  status: string;
  startedAt: Date;
  nodeExecutions: NodeExecutionRecord[];
  workflowSnapshot: {
    name: string;
    authorId: Types.ObjectId;
    nodes: TestNode[];
    edges: TestEdge[];
  };
}

interface ExecutorOutput {
  outputs: Record<string, unknown>;
  skipEdges?: string[];
}

interface TestExecutor {
  batchMode?: "auto" | "never";
  execute(node: { id: number }, inputs: Record<string, unknown>): Promise<ExecutorOutput>;
}

interface ExecutorRegistryView {
  hasExecutor(fnKey: string): boolean;
  register(fnKey: string, factory: () => TestExecutor): void;
}

interface RunOptionsView {
  expectedOwnerId: string;
  maxWhileIterations?: number;
  maxConcurrentNodes?: number;
}

interface RunnerView {
  runWorkflowAndWait(
    workflowId: string,
    triggeredBy: string,
    options: RunOptionsView
  ): Promise<ExecutionRecord>;
}

interface LoadedModules {
  WorkflowRunner: new () => RunnerView;
  MAX_WHILE_ITERATIONS: number;
  Workflow: unknown;
  WorkflowExecution: unknown;
  NodeDefinition: unknown;
  executorRegistry: ExecutorRegistryView;
}

interface DefinitionRecord {
  _id: Types.ObjectId;
  fnKey: string;
  name: string;
  activationMode: string;
  inputs: unknown[];
}

interface NodeSpec {
  id: number;
  fnKey: string;
  disabled?: boolean;
}

interface HarnessSpec {
  nodes: NodeSpec[];
  edges: TestEdge[];
}

interface RunSettings {
  maxWhileIterations?: number;
  maxConcurrentNodes?: number;
  conditions: Record<number, (evaluation: number) => unknown>;
}

interface RunResult {
  finalUpdate: Record<string, unknown>;
  updates: Array<Record<string, unknown>>;
  nodeExecutions: NodeExecutionRecord[];
  bodyRuns: Map<number, number>;
  evaluations: Map<number, number>;
}

interface RunnerHarness {
  run(settings: RunSettings): Promise<RunResult>;
  dispose(): void;
}

interface ControlState {
  conditionByNode: Map<number, (evaluation: number) => unknown>;
  evaluations: Map<number, number>;
  bodyRuns: Map<number, number>;
}

type UnknownRecord = Record<string, unknown>;

const controlState: ControlState = {
  conditionByNode: new Map(),
  evaluations: new Map(),
  bodyRuns: new Map(),
};

let modulesPromise: Promise<LoadedModules> | null = null;

const alwaysTrue = (): unknown => true;

function sequence(values: unknown[]): (evaluation: number) => unknown {
  return (evaluation) => (evaluation <= values.length ? values[evaluation - 1] : false);
}

function createWhileExecutor(): TestExecutor {
  return {
    batchMode: "never",
    async execute(node: { id: number }): Promise<ExecutorOutput> {
      const evaluation = (controlState.evaluations.get(node.id) ?? 0) + 1;
      controlState.evaluations.set(node.id, evaluation);
      const condition = controlState.conditionByNode.get(node.id)?.(evaluation) ?? false;
      const shouldContinue = condition === true;
      return {
        outputs: { condition, shouldContinue },
        skipEdges: shouldContinue ? ["false"] : ["true"],
      };
    },
  };
}

function createBodyExecutor(): TestExecutor {
  return {
    batchMode: "never",
    async execute(node: { id: number }): Promise<ExecutorOutput> {
      controlState.bodyRuns.set(node.id, (controlState.bodyRuns.get(node.id) ?? 0) + 1);
      return { outputs: { result: "executed" } };
    },
  };
}

function loadModules(): Promise<LoadedModules> {
  modulesPromise ??= (async () => {
    const [runnerModule, workflowModel, executionModel, definitionModel, registryModule] =
      await Promise.all([
        import("../src/workflow/execution/WorkflowRunner"),
        import("../src/models/Workflow"),
        import("../src/models/WorkflowExecution"),
        import("../src/models/NodeDefinition"),
        import("../src/workflow/executors/registry"),
      ]);
    const executorRegistry = registryModule.executorRegistry as ExecutorRegistryView;
    if (!executorRegistry.hasExecutor("while")) {
      executorRegistry.register("while", createWhileExecutor);
    }
    if (!executorRegistry.hasExecutor("noop")) {
      executorRegistry.register("noop", createBodyExecutor);
    }
    return {
      WorkflowRunner: runnerModule.WorkflowRunner,
      MAX_WHILE_ITERATIONS: runnerModule.MAX_WHILE_ITERATIONS,
      Workflow: workflowModel.Workflow,
      WorkflowExecution: executionModel.WorkflowExecution,
      NodeDefinition: definitionModel.NodeDefinition,
      executorRegistry,
    };
  })();
  return modulesPromise;
}

function asStubbable(value: unknown): UnknownRecord {
  return value as UnknownRecord;
}

function stubMethod(
  target: UnknownRecord,
  method: string,
  impl: (...args: unknown[]) => unknown
): () => void {
  const original = target[method];
  target[method] = impl;
  return () => {
    target[method] = original;
  };
}

function makeExecutionRecord(workflow: TestWorkflow): ExecutionRecord {
  return {
    _id: new Types.ObjectId(),
    workflowId: workflow._id,
    triggeredBy: new Types.ObjectId(USER_A),
    triggerType: "child",
    status: "running",
    startedAt: new Date(),
    nodeExecutions: [],
    workflowSnapshot: {
      name: workflow.name,
      authorId: workflow.authorId,
      nodes: workflow.nodes,
      edges: workflow.edges,
    },
  };
}

async function createHarness(spec: HarnessSpec): Promise<RunnerHarness> {
  const mods = await loadModules();
  const definitions: DefinitionRecord[] = [];
  const definitionIdByFnKey = new Map<string, Types.ObjectId>();

  for (const node of spec.nodes) {
    if (definitionIdByFnKey.has(node.fnKey)) {
      continue;
    }
    const definitionId = new Types.ObjectId();
    definitionIdByFnKey.set(node.fnKey, definitionId);
    definitions.push({
      _id: definitionId,
      fnKey: node.fnKey,
      name: node.fnKey,
      activationMode: "all",
      inputs: [],
    });
  }

  const nodes: TestNode[] = spec.nodes.map((node) => ({
    id: node.id,
    nodeDefinitionId: definitionIdByFnKey.get(node.fnKey)!,
    name: `node-${node.id}`,
    disabled: node.disabled ?? false,
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    inputs: {},
  }));

  const workflow: TestWorkflow = {
    _id: new Types.ObjectId(WORKFLOW_ID),
    name: "while-test",
    authorId: new Types.ObjectId(USER_A),
    nodes,
    edges: spec.edges,
    async save(): Promise<TestWorkflow> {
      return workflow;
    },
  };

  let updates: Array<Record<string, unknown>> = [];
  let currentExecution = makeExecutionRecord(workflow);

  const restores: Array<() => void> = [
    stubMethod(asStubbable(mods.Workflow), "findOne", async () => workflow),
    stubMethod(asStubbable(mods.WorkflowExecution), "create", async () => {
      currentExecution = makeExecutionRecord(workflow);
      return currentExecution;
    }),
    stubMethod(
      asStubbable(mods.WorkflowExecution),
      "findByIdAndUpdate",
      async (_executionId: unknown, update: unknown) => {
        const set = (update as { $set?: Record<string, unknown> }).$set;
        if (set) {
          updates.push(set);
        }
        return currentExecution;
      }
    ),
    stubMethod(asStubbable(mods.WorkflowExecution), "findById", async () => currentExecution),
    stubMethod(asStubbable(mods.NodeDefinition), "find", async () => definitions),
    stubMethod(asStubbable(mods.NodeDefinition), "findById", async (id: unknown) => {
      return definitions.find((definition) => definition._id.toString() === String(id)) ?? null;
    }),
  ];

  const runner = new mods.WorkflowRunner();

  return {
    async run(settings: RunSettings): Promise<RunResult> {
      updates = [];
      controlState.conditionByNode.clear();
      controlState.evaluations.clear();
      controlState.bodyRuns.clear();
      for (const [key, condition] of Object.entries(settings.conditions)) {
        controlState.conditionByNode.set(Number(key), condition);
      }

      await runner.runWorkflowAndWait(WORKFLOW_ID, USER_A, {
        expectedOwnerId: USER_A,
        maxWhileIterations: settings.maxWhileIterations,
        maxConcurrentNodes: settings.maxConcurrentNodes ?? 1,
      });

      const finalUpdate = updates.find((entry) => "status" in entry);
      if (!finalUpdate) {
        throw new Error("final execution update was not persisted");
      }
      const rawNodeExecutions = finalUpdate.nodeExecutions;
      if (!Array.isArray(rawNodeExecutions)) {
        throw new Error("final execution update is missing nodeExecutions");
      }

      return {
        finalUpdate,
        updates,
        nodeExecutions: rawNodeExecutions as NodeExecutionRecord[],
        bodyRuns: new Map(controlState.bodyRuns),
        evaluations: new Map(controlState.evaluations),
      };
    },
    dispose(): void {
      restores.forEach((restore) => restore());
    },
  };
}

async function withHarness(
  spec: HarnessSpec,
  body: (harness: RunnerHarness) => Promise<void>
): Promise<void> {
  const harness = await createHarness(spec);
  try {
    await body(harness);
  } finally {
    harness.dispose();
  }
}

function failedExecutionsFor(result: RunResult, nodeId: number): NodeExecutionRecord[] {
  return result.nodeExecutions.filter(
    (execution) => execution.nodeId === nodeId && execution.status === "failed"
  );
}

function trueEdge(sourceNodeId: number, targetNodeId: number): TestEdge {
  return { sourceNodeId, sourceKey: "true", targetNodeId, targetKey: "in" };
}

function falseEdge(sourceNodeId: number, targetNodeId: number): TestEdge {
  return { sourceNodeId, sourceKey: "false", targetNodeId, targetKey: "in" };
}

test(
  "while loop limit defaults to 100 and fails the node and execution",
  { timeout: 10000 },
  async () => {
    const mods = await loadModules();
    assert.equal(mods.MAX_WHILE_ITERATIONS, 100);

    await withHarness(
      {
        nodes: [
          { id: 5, fnKey: "while" },
          { id: 6, fnKey: "noop" },
        ],
        edges: [trueEdge(5, 6)],
      },
      async (harness) => {
        const result = await harness.run({ conditions: { 5: alwaysTrue } });

        assert.equal(result.bodyRuns.get(6), 100);
        assert.equal(result.evaluations.get(5), 101);

        const failures = failedExecutionsFor(result, 5);
        assert.equal(failures.length, 1);
        assert.equal(
          failures[0].error,
          "While loop exceeded the maximum of 100 iterations (node 5)"
        );
        assert.ok(failures[0].completedAt instanceof Date);
        assert.equal(typeof failures[0].duration, "number");

        assert.equal(result.finalUpdate.status, "failed");
        assert.ok(result.finalUpdate.completedAt instanceof Date);
        assert.equal(typeof result.finalUpdate.duration, "number");
        assert.equal(result.finalUpdate.error, "One or more nodes failed");
        assert.notEqual(result.finalUpdate.status, "running");
      }
    );
  }
);

test(
  "while loop fails when the next iteration would exceed a small limit",
  { timeout: 10000 },
  async () => {
    await withHarness(
      {
        nodes: [
          { id: 5, fnKey: "while" },
          { id: 6, fnKey: "noop" },
          { id: 7, fnKey: "noop" },
        ],
        edges: [trueEdge(5, 6), falseEdge(5, 7)],
      },
      async (harness) => {
        const result = await harness.run({
          maxWhileIterations: 3,
          conditions: { 5: alwaysTrue },
        });

        assert.equal(result.bodyRuns.get(6), 3);
        assert.equal(result.bodyRuns.get(7) ?? 0, 0);
        assert.equal(result.evaluations.get(5), 4);

        const failures = failedExecutionsFor(result, 5);
        assert.equal(failures.length, 1);
        assert.equal(failures[0].error, "While loop exceeded the maximum of 3 iterations (node 5)");
        assert.equal(result.finalUpdate.status, "failed");
        assert.equal(result.finalUpdate.error, "One or more nodes failed");
      }
    );
  }
);

test("while loop allows exiting false at the limit boundary", { timeout: 10000 }, async () => {
  await withHarness(
    {
      nodes: [
        { id: 5, fnKey: "while" },
        { id: 6, fnKey: "noop" },
        { id: 7, fnKey: "noop" },
      ],
      edges: [trueEdge(5, 6), falseEdge(5, 7)],
    },
    async (harness) => {
      const result = await harness.run({
        maxWhileIterations: 3,
        conditions: { 5: sequence([true, true, true, false]) },
      });

      assert.equal(result.bodyRuns.get(6), 3);
      assert.equal(result.bodyRuns.get(7), 1);
      assert.equal(result.evaluations.get(5), 4);
      assert.equal(failedExecutionsFor(result, 5).length, 0);
      assert.equal(result.finalUpdate.status, "completed");
      assert.equal(result.finalUpdate.error, undefined);
    }
  );
});

test(
  "normal while loop under the limit completes with its downstream node",
  { timeout: 10000 },
  async () => {
    await withHarness(
      {
        nodes: [
          { id: 5, fnKey: "while" },
          { id: 6, fnKey: "noop" },
          { id: 7, fnKey: "noop" },
        ],
        edges: [trueEdge(5, 6), falseEdge(5, 7)],
      },
      async (harness) => {
        const result = await harness.run({
          conditions: { 5: sequence([true, true, false]) },
        });

        assert.equal(result.bodyRuns.get(6), 2);
        assert.equal(result.bodyRuns.get(7), 1);
        assert.equal(result.evaluations.get(5), 3);
        assert.equal(
          result.nodeExecutions.some((execution) => execution.status === "failed"),
          false
        );
        assert.equal(result.finalUpdate.status, "completed");
        assert.equal(result.finalUpdate.error, undefined);
      }
    );
  }
);

test("invalid while loop limits fall back to the default 100", { timeout: 10000 }, async () => {
  await withHarness(
    {
      nodes: [
        { id: 5, fnKey: "while" },
        { id: 6, fnKey: "noop" },
      ],
      edges: [trueEdge(5, 6)],
    },
    async (harness) => {
      const invalidLimits = [0, -5, Number.NaN, Number.POSITIVE_INFINITY, 2.5];
      for (const maxWhileIterations of invalidLimits) {
        const result = await harness.run({
          maxWhileIterations,
          conditions: { 5: alwaysTrue },
        });

        assert.equal(result.bodyRuns.get(6), 100);
        assert.equal(result.evaluations.get(5), 101);
        const failures = failedExecutionsFor(result, 5);
        assert.equal(failures.length, 1);
        assert.equal(
          failures[0].error,
          "While loop exceeded the maximum of 100 iterations (node 5)"
        );
        assert.equal(result.finalUpdate.status, "failed");
        assert.equal(result.finalUpdate.error, "One or more nodes failed");
      }
    }
  );
});

test("while loop counters reset between executions", { timeout: 10000 }, async () => {
  await withHarness(
    {
      nodes: [
        { id: 5, fnKey: "while" },
        { id: 6, fnKey: "noop" },
      ],
      edges: [trueEdge(5, 6)],
    },
    async (harness) => {
      for (const runIndex of [1, 2]) {
        const result = await harness.run({
          maxWhileIterations: 2,
          conditions: { 5: alwaysTrue },
        });

        assert.equal(result.bodyRuns.get(6), 2, `run ${runIndex} body count`);
        assert.equal(result.evaluations.get(5), 3, `run ${runIndex} while evaluations`);
        const failures = failedExecutionsFor(result, 5);
        assert.equal(failures.length, 1);
        assert.equal(failures[0].error, "While loop exceeded the maximum of 2 iterations (node 5)");
        assert.equal(result.finalUpdate.status, "failed");
      }
    }
  );
});

test("two while nodes in one execution keep independent budgets", { timeout: 10000 }, async () => {
  await withHarness(
    {
      nodes: [
        { id: 1, fnKey: "while" },
        { id: 2, fnKey: "noop" },
        { id: 3, fnKey: "while" },
        { id: 4, fnKey: "noop" },
      ],
      edges: [trueEdge(1, 2), trueEdge(3, 4)],
    },
    async (harness) => {
      const result = await harness.run({
        maxWhileIterations: 3,
        conditions: {
          1: sequence([true, true, false]),
          3: sequence([true, true, false]),
        },
      });

      assert.equal(result.bodyRuns.get(2), 2);
      assert.equal(result.bodyRuns.get(4), 2);
      assert.equal(result.finalUpdate.status, "completed");
      assert.equal(result.finalUpdate.error, undefined);
      assert.equal(
        result.nodeExecutions.some((execution) => execution.status === "failed"),
        false
      );
    }
  );
});

test(
  "inner while loop resets its budget on every activation by the outer loop",
  { timeout: 10000 },
  async () => {
    await withHarness(
      {
        nodes: [
          { id: 10, fnKey: "while" },
          { id: 11, fnKey: "noop" },
          { id: 20, fnKey: "while" },
          { id: 21, fnKey: "noop" },
        ],
        edges: [falseEdge(20, 10), trueEdge(20, 21), falseEdge(10, 11)],
      },
      async (harness) => {
        let outerTrueIterations = 0;
        const result = await harness.run({
          maxWhileIterations: 3,
          conditions: {
            20: (evaluation) => evaluation % 3 !== 0,
            10: (evaluation) => {
              if (evaluation <= 2) {
                outerTrueIterations++;
                return true;
              }
              return false;
            },
          },
        });

        assert.equal(outerTrueIterations, 2);
        assert.equal(result.evaluations.get(20), 9);
        assert.equal(result.bodyRuns.get(21), 6);
        assert.equal(result.bodyRuns.get(11), 1);
        assert.equal(failedExecutionsFor(result, 10).length, 0);
        assert.equal(failedExecutionsFor(result, 20).length, 0);
        assert.equal(result.finalUpdate.status, "completed");
        assert.equal(result.finalUpdate.error, undefined);
      }
    );
  }
);

test("truthy non-boolean while condition takes the false path", { timeout: 10000 }, async () => {
  await withHarness(
    {
      nodes: [
        { id: 5, fnKey: "while" },
        { id: 6, fnKey: "noop" },
        { id: 7, fnKey: "noop" },
      ],
      edges: [trueEdge(5, 6), falseEdge(5, 7)],
    },
    async (harness) => {
      const result = await harness.run({
        conditions: { 5: sequence(["yes"]) },
      });

      assert.equal(result.bodyRuns.get(6) ?? 0, 0);
      assert.equal(result.bodyRuns.get(7), 1);
      assert.equal(result.evaluations.get(5), 1);
      assert.equal(result.finalUpdate.status, "completed");
    }
  );
});
