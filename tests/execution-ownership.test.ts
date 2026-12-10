import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { Types } from "mongoose";

// Modules on this path transitively import src/utils/jwt.ts, which throws at
// module load without secrets. Defaults keep the test hermetic: no .env, no
// MongoDB connection and no network. The dynamic imports below run after this.
process.env.ACCESS_TOKEN_SECRET ??= "test-access-token-secret";
process.env.REFRESH_TOKEN_SECRET ??= "test-refresh-token-secret";

const USER_A = "64b000000000000000000001";
const USER_B = "64b000000000000000000002";
const EXECUTION_ID = "64b000000000000000000010";
const WORKFLOW_ID = "64b000000000000000000020";
const DEFINITION_ID = "64b000000000000000000030";

type Loose = { [key: string]: any };

let modulesPromise: Promise<Loose> | null = null;

function loadModules(): Promise<Loose> {
  modulesPromise ??= (async () => {
    const [
      executionAccess,
      workflowServiceModule,
      controller,
      socket,
      workflowModel,
      executionModel,
      nodeDefinitionModel,
      userModel,
      runnerModule,
      errors,
    ] = await Promise.all([
      import("../src/services/execution-access"),
      import("../src/services/workflow.service"),
      import("../src/controllers/workflow.controller"),
      import("../src/socket"),
      import("../src/models/Workflow"),
      import("../src/models/WorkflowExecution"),
      import("../src/models/NodeDefinition"),
      import("../src/models/User"),
      import("../src/workflow/execution/WorkflowRunner"),
      import("../src/errors"),
    ]);

    return {
      ...executionAccess,
      workflowService: workflowServiceModule.workflowService,
      getExecution: controller.getExecution,
      runWorkflowController: controller.runWorkflow,
      subscribeToExecution: socket.subscribeToExecution,
      Workflow: workflowModel.Workflow,
      WorkflowExecution: executionModel.WorkflowExecution,
      NodeDefinition: nodeDefinitionModel.NodeDefinition,
      User: userModel.User,
      WorkflowRunner: runnerModule.WorkflowRunner,
      NotFoundError: errors.NotFoundError,
    };
  })();

  return modulesPromise;
}

function stubMethod(target: Loose, method: string, impl: (...args: any[]) => any): () => void {
  const original = target[method];
  target[method] = impl;
  return () => {
    target[method] = original;
  };
}

function makeExecution(overrides: Loose = {}): Loose {
  const execution: Loose = {
    _id: new Types.ObjectId(EXECUTION_ID),
    workflowId: new Types.ObjectId(WORKFLOW_ID),
    triggeredBy: new Types.ObjectId(USER_B),
    triggerType: "manual",
    status: "completed",
    startedAt: new Date(),
    nodeExecutions: [{ nodeId: 1, status: "completed" }],
    workflowSnapshot: {
      name: "wf",
      authorId: new Types.ObjectId(USER_B),
      nodes: [],
      edges: [],
    },
    populateCalls: [] as unknown[],
    async populate(paths: unknown) {
      execution.populateCalls.push(paths);
      return execution;
    },
  };
  Object.assign(execution, overrides);
  return execution;
}

function makeWorkflow(overrides: Loose = {}): Loose {
  const workflow: Loose = {
    _id: new Types.ObjectId(WORKFLOW_ID),
    name: "wf",
    authorId: new Types.ObjectId(USER_A),
    nodes: [validNode()],
    edges: [],
    saveCalls: 0,
  };
  Object.assign(workflow, overrides);
  workflow.save = async () => {
    workflow.saveCalls += 1;
    return workflow;
  };
  return workflow;
}

function validNode(): Loose {
  return {
    id: 1,
    nodeDefinitionId: new Types.ObjectId(DEFINITION_ID),
    name: "Start",
    disabled: false,
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    inputs: {},
  };
}

/** NodeDefinition row that resolves to the side-effect-free `noop` executor. */
function noopDefinition(): Loose {
  return {
    _id: new Types.ObjectId(DEFINITION_ID),
    fnKey: "noop",
    name: "Noop",
    activationMode: "all",
    inputs: [],
  };
}

/**
 * Real node execution needs the `noop` executor registered. Doing it once keeps
 * the run-path tests on the production code instead of stubbing `executeAsync`.
 */
async function registerNoopExecutor(): Promise<void> {
  const { executorRegistry } = await import("../src/workflow/executors/registry");
  const { NoopExecutor } = await import("../src/workflow/executors/noop.executor");
  if (!executorRegistry.hasExecutor("noop")) {
    executorRegistry.register("noop", () => new NoopExecutor());
  }
}

/** Waits for background (non-awaited) runner work to reach a condition. */
async function waitFor(predicate: () => boolean, label: string, timeoutMs = 2000): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`timed out waiting for ${label}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function workflowAuthorChain(authorId: unknown): Loose {
  return {
    select: () => ({ lean: async () => (authorId === null ? null : { authorId }) }),
  };
}

function fakeUserLookup(): Loose {
  return { select: () => ({ lean: async () => null }) };
}

function fakeRes(): Loose {
  const res: Loose = { statusCode: 200, body: undefined };
  res.status = (code: number) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body: unknown) => {
    res.body = body;
    return res;
  };
  return res;
}

function fakeReq(params: Loose, userId = USER_A): Loose {
  return { params, user: { userId }, query: {}, body: {}, file: undefined };
}

function makeSocket(userId: string): Loose {
  const socket: Loose = {
    userId,
    joined: [] as string[],
    events: [] as Array<{ event: string; payload: unknown }>,
    join(room: string) {
      socket.joined.push(room);
    },
    emit(event: string, payload: unknown) {
      socket.events.push({ event, payload });
    },
  };
  return socket;
}

function assertNotFound(error: unknown, message: string): boolean {
  assert.ok(error instanceof Error, "expected an Error");
  assert.equal(error.name, "NotFoundError");
  assert.equal(error.message, message);
  assert.doesNotMatch(error.message, /Cast to ObjectId/);
  return true;
}

// ---------------------------------------------------------------------------
// Pure ownership predicate
// ---------------------------------------------------------------------------

test("isExecutionOwner grants triggeredBy or workflow author and never the snapshot", async () => {
  const { isExecutionOwner } = await loadModules();

  assert.equal(isExecutionOwner({ triggeredBy: USER_A, workflowId: WORKFLOW_ID }, USER_B, USER_A), true);
  assert.equal(
    isExecutionOwner({ triggeredBy: USER_B, workflowId: WORKFLOW_ID }, USER_A, USER_A),
    true
  );
  assert.equal(
    isExecutionOwner({ triggeredBy: USER_B, workflowId: WORKFLOW_ID }, USER_B, USER_A),
    false
  );

  // Normalizes ObjectIds as well as strings.
  assert.equal(
    isExecutionOwner(
      { triggeredBy: new Types.ObjectId(USER_A), workflowId: new Types.ObjectId(WORKFLOW_ID) },
      null,
      USER_A
    ),
    true
  );

  // workflowSnapshot.authorId is not ownership evidence.
  assert.equal(
    isExecutionOwner(
      { workflowId: WORKFLOW_ID, workflowSnapshot: { authorId: USER_A } } as Loose,
      null,
      USER_A
    ),
    false
  );

  assert.equal(isExecutionOwner(null, USER_A, USER_A), false);
  assert.equal(isExecutionOwner({ triggeredBy: USER_A, workflowId: WORKFLOW_ID }, USER_A, ""), false);
});

test("legacy executions without triggeredBy fall back to the workflow author", async () => {
  const { isExecutionOwner } = await loadModules();

  assert.equal(isExecutionOwner({ triggeredBy: null, workflowId: WORKFLOW_ID }, USER_A, USER_A), true);
  assert.equal(
    isExecutionOwner({ triggeredBy: undefined, workflowId: WORKFLOW_ID }, USER_B, USER_A),
    false
  );
  assert.equal(isExecutionOwner({ triggeredBy: null }, USER_A, USER_A), false);
});

// ---------------------------------------------------------------------------
// Shared helper
// ---------------------------------------------------------------------------

test("assertExecutionAccess rejects malformed ids without a single Mongoose query", async () => {
  const { assertExecutionAccess, WorkflowExecution } = await loadModules();
  let queries = 0;
  const restore = stubMethod(WorkflowExecution, "findById", async () => {
    queries++;
    return null;
  });

  try {
    const malformed: unknown[] = [
      "abc",
      "{}",
      "zzzzzzzzzzzzzzzzzzzzzzzz",
      "",
      null,
      undefined,
      42,
      {},
    ];
    for (const id of malformed) {
      await assert.rejects(
        () => assertExecutionAccess(id, USER_A),
        (error: unknown) => assertNotFound(error, "Execution not found")
      );
    }
    assert.equal(queries, 0, "malformed ids must not reach the database");
  } finally {
    restore();
  }
});

test("assertExecutionAccess treats a missing execution as not found", async () => {
  const { assertExecutionAccess, WorkflowExecution, Workflow: WorkflowModel } = await loadModules();
  let workflowQueries = 0;
  const restores = [
    stubMethod(WorkflowExecution, "findById", async () => null),
    stubMethod(WorkflowModel, "findById", () => {
      workflowQueries++;
      return workflowAuthorChain(USER_A);
    }),
  ];

  try {
    await assert.rejects(
      () => assertExecutionAccess(EXECUTION_ID, USER_A),
      (error: unknown) => assertNotFound(error, "Execution not found")
    );
    assert.equal(workflowQueries, 0);
  } finally {
    restores.forEach((restore) => restore());
  }
});

test("assertExecutionAccess denies a foreign execution with the generic message", async () => {
  const { assertExecutionAccess, WorkflowExecution, Workflow: WorkflowModel } = await loadModules();
  const restores = [
    stubMethod(WorkflowExecution, "findById", async () =>
      makeExecution({ triggeredBy: new Types.ObjectId(USER_B) })
    ),
    stubMethod(WorkflowModel, "findById", () => workflowAuthorChain(new Types.ObjectId(USER_B))),
  ];

  try {
    await assert.rejects(
      () => assertExecutionAccess(EXECUTION_ID, USER_A),
      (error: unknown) => assertNotFound(error, "Execution not found")
    );
  } finally {
    restores.forEach((restore) => restore());
  }

  // A snapshot whose authorId is the caller must not grant access on its own.
  const snapshotRestores = [
    stubMethod(WorkflowExecution, "findById", async () =>
      makeExecution({
        triggeredBy: new Types.ObjectId(USER_B),
        workflowSnapshot: {
          name: "wf",
          authorId: new Types.ObjectId(USER_A),
          nodes: [],
          edges: [],
        },
      })
    ),
    stubMethod(WorkflowModel, "findById", () => workflowAuthorChain(new Types.ObjectId(USER_B))),
  ];

  try {
    await assert.rejects(
      () => assertExecutionAccess(EXECUTION_ID, USER_A),
      (error: unknown) => assertNotFound(error, "Execution not found")
    );
  } finally {
    snapshotRestores.forEach((restore) => restore());
  }
});

test("assertExecutionAccess allows the triggering user even when the workflow is gone", async () => {
  const { assertExecutionAccess, WorkflowExecution, Workflow: WorkflowModel } = await loadModules();
  const execution = makeExecution({ triggeredBy: new Types.ObjectId(USER_A) });
  let workflowQueries = 0;
  const restores = [
    stubMethod(WorkflowExecution, "findById", async () => execution),
    stubMethod(WorkflowModel, "findById", () => {
      workflowQueries++;
      return workflowAuthorChain(null);
    }),
  ];

  try {
    const resolved = await assertExecutionAccess(EXECUTION_ID, USER_A);
    assert.equal(resolved, execution);
    assert.equal(workflowQueries, 0, "triggeredBy match short-circuits the workflow lookup");
  } finally {
    restores.forEach((restore) => restore());
  }
});

test("assertExecutionAccess allows the workflow author and legacy null triggeredBy", async () => {
  const { assertExecutionAccess, WorkflowExecution, Workflow: WorkflowModel } = await loadModules();
  const restores = [
    stubMethod(WorkflowExecution, "findById", async () =>
      makeExecution({ triggeredBy: new Types.ObjectId(USER_B) })
    ),
    stubMethod(WorkflowModel, "findById", () => workflowAuthorChain(new Types.ObjectId(USER_A))),
  ];

  try {
    const resolved = await assertExecutionAccess(EXECUTION_ID, USER_A);
    assert.ok(resolved);
  } finally {
    restores.forEach((restore) => restore());
  }

  const legacyRestores = [
    stubMethod(WorkflowExecution, "findById", async () => makeExecution({ triggeredBy: null })),
    stubMethod(WorkflowModel, "findById", () => workflowAuthorChain(new Types.ObjectId(USER_A))),
  ];

  try {
    const resolved = await assertExecutionAccess(EXECUTION_ID, USER_A);
    assert.ok(resolved);
  } finally {
    legacyRestores.forEach((restore) => restore());
  }
});

test("assertExecutionAccess denies legacy null triggeredBy on a foreign workflow", async () => {
  const { assertExecutionAccess, WorkflowExecution, Workflow: WorkflowModel } = await loadModules();
  const restores = [
    stubMethod(WorkflowExecution, "findById", async () => makeExecution({ triggeredBy: null })),
    stubMethod(WorkflowModel, "findById", () => workflowAuthorChain(new Types.ObjectId(USER_B))),
  ];

  try {
    await assert.rejects(
      () => assertExecutionAccess(EXECUTION_ID, USER_A),
      (error: unknown) => assertNotFound(error, "Execution not found")
    );
  } finally {
    restores.forEach((restore) => restore());
  }
});

// ---------------------------------------------------------------------------
// GET /executions/:id controller
// ---------------------------------------------------------------------------

test("GET /executions/:id returns the populated execution to its owner", async () => {
  const { getExecution, WorkflowExecution } = await loadModules();
  const execution = makeExecution({ triggeredBy: new Types.ObjectId(USER_A) });
  const restore = stubMethod(WorkflowExecution, "findById", async () => execution);

  try {
    const res = fakeRes();
    await getExecution(fakeReq({ executionId: EXECUTION_ID }), res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.execution, execution);
    assert.ok(res.body.execution.workflowSnapshot);
    assert.ok(Array.isArray(res.body.execution.nodeExecutions));
    assert.deepEqual(execution.populateCalls, [
      [
        { path: "workflowId", select: "name" },
        { path: "triggeredBy", select: "firstName lastName email" },
      ],
    ]);
  } finally {
    restore();
  }
});

test("GET /executions/:id also allows the workflow author when triggeredBy is someone else", async () => {
  const { getExecution, WorkflowExecution, Workflow: WorkflowModel } = await loadModules();
  const execution = makeExecution({ triggeredBy: new Types.ObjectId(USER_B) });
  const restores = [
    stubMethod(WorkflowExecution, "findById", async () => execution),
    stubMethod(WorkflowModel, "findById", () => workflowAuthorChain(new Types.ObjectId(USER_A))),
  ];

  try {
    const res = fakeRes();
    await getExecution(fakeReq({ executionId: EXECUTION_ID }), res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.execution, execution);
    assert.equal(execution.populateCalls.length, 1);
  } finally {
    restores.forEach((restore) => restore());
  }
});

test("GET /executions/:id answers 404 for a foreign execution", async () => {
  const { getExecution, WorkflowExecution, Workflow: WorkflowModel } = await loadModules();
  const restores = [
    stubMethod(WorkflowExecution, "findById", async () =>
      makeExecution({ triggeredBy: new Types.ObjectId(USER_B) })
    ),
    stubMethod(WorkflowModel, "findById", () => workflowAuthorChain(new Types.ObjectId(USER_B))),
  ];

  try {
    const res = fakeRes();
    await getExecution(fakeReq({ executionId: EXECUTION_ID }), res);

    assert.equal(res.statusCode, 404);
    assert.deepEqual(res.body, { message: "Execution not found" });
    const serialized = JSON.stringify(res.body);
    assert.doesNotMatch(serialized, /Cast to ObjectId/);
    assert.doesNotMatch(serialized, new RegExp(EXECUTION_ID));
  } finally {
    restores.forEach((restore) => restore());
  }
});

test("GET /executions/:id answers 404 for missing and malformed ids without leaking", async () => {
  const { getExecution, WorkflowExecution } = await loadModules();
  let queries = 0;
  const restore = stubMethod(WorkflowExecution, "findById", async () => {
    queries++;
    return null;
  });

  try {
    // Missing execution.
    const missing = fakeRes();
    await getExecution(fakeReq({ executionId: EXECUTION_ID }), missing);
    assert.equal(missing.statusCode, 404);
    assert.deepEqual(missing.body, { message: "Execution not found" });
    assert.equal(queries, 1);

    // Malformed ids never reach the model.
    const malformedIds: unknown[] = ["abc", "{}", "zzzzzzzzzzzzzzzzzzzzzzzz"];
    for (const executionId of malformedIds) {
      const res = fakeRes();
      await getExecution(fakeReq({ executionId }), res);
      assert.equal(res.statusCode, 404);
      assert.deepEqual(res.body, { message: "Execution not found" });
      assert.doesNotMatch(JSON.stringify(res.body), /Cast to ObjectId/);
    }
    assert.equal(queries, 1, "malformed ids must not issue a query");
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// POST /workflows/:id/run controller
// ---------------------------------------------------------------------------

test("POST /workflows/:id/run runs the owner's workflow through the real execution path", async () => {
  const {
    runWorkflowController,
    Workflow,
    WorkflowExecution,
    NodeDefinition,
    User,
  } = await loadModules();
  await registerNoopExecutor();
  const created: Loose = {
    _id: new Types.ObjectId(EXECUTION_ID),
    workflowId: new Types.ObjectId(WORKFLOW_ID),
    triggeredBy: USER_A,
    status: "running",
    startedAt: new Date(),
  };
  const state = {
    findOne: [] as unknown[],
    create: [] as unknown[],
    workflowFindById: 0,
    users: 0,
    executionUpdates: 0,
    definitionLookups: 0,
  };
  const workflow = makeWorkflow();
  const restores = [
    stubMethod(Workflow, "findOne", async (filter: unknown) => {
      state.findOne.push(filter);
      return workflow;
    }),
    stubMethod(Workflow, "findById", () => {
      state.workflowFindById++;
      return workflowAuthorChain(new Types.ObjectId(USER_A));
    }),
    stubMethod(WorkflowExecution, "create", async (doc: unknown) => {
      state.create.push(doc);
      return created;
    }),
    stubMethod(WorkflowExecution, "findByIdAndUpdate", async () => {
      state.executionUpdates++;
      return created;
    }),
    stubMethod(NodeDefinition, "find", async () => []),
    stubMethod(NodeDefinition, "findById", async () => {
      state.definitionLookups++;
      return noopDefinition();
    }),
    stubMethod(User, "findById", () => {
      state.users++;
      return fakeUserLookup();
    }),
  ];

  try {
    const res = fakeRes();
    await runWorkflowController(fakeReq({ workflowId: WORKFLOW_ID }), res);

    assert.equal(res.statusCode, 202);
    assert.equal(res.body.message, "Workflow execution started");
    assert.equal(res.body.execution._id, created._id);
    assert.equal(res.body.execution.status, "running");
    assert.equal(res.body.execution.startedAt, created.startedAt);

    assert.equal(state.create.length, 1);
    const doc = state.create[0] as Loose;
    assert.equal(doc.triggeredBy, USER_A);
    assert.equal(doc.triggerType, "manual");
    assert.equal(doc.workflowSnapshot.authorId.toString(), USER_A);

    // Both the service and the runner mine the graph by id + author.
    assert.equal(state.findOne.length, 2);
    for (const filter of state.findOne) {
      assert.deepEqual(filter, { _id: WORKFLOW_ID, authorId: USER_A });
    }

    // The production executeAsync path really ran: the node executed and its
    // resolved inputs were persisted on the authorized document (save), without
    // reloading the graph by id.
    await waitFor(
      () => workflow.saveCalls > 0 && state.executionUpdates >= 2,
      "persistResolvedInputs to save and the run to finish"
    );
    assert.ok(state.definitionLookups > 0, "the node executor looked up its definition");
    assert.ok(state.executionUpdates > 0, "the execution was updated");
    assert.equal(
      state.workflowFindById,
      0,
      "no unchecked Workflow.findById anywhere on the run path"
    );
  } finally {
    restores.forEach((restore) => restore());
  }
});

test("POST /workflows/:id/run answers 404 for a non-owner and runs nothing", async () => {
  const { runWorkflowController, Workflow, WorkflowExecution, User } = await loadModules();
  const state = { findOne: [] as unknown[], create: 0, users: 0 };
  const restores = [
    stubMethod(Workflow, "findOne", async (filter: unknown) => {
      state.findOne.push(filter);
      return null;
    }),
    stubMethod(WorkflowExecution, "create", async () => {
      state.create++;
      return makeExecution();
    }),
    stubMethod(User, "findById", () => {
      state.users++;
      return fakeUserLookup();
    }),
  ];

  try {
    const res = fakeRes();
    await runWorkflowController(fakeReq({ workflowId: WORKFLOW_ID }, USER_B), res);

    assert.equal(res.statusCode, 404);
    assert.deepEqual(res.body, { message: "Workflow not found" });
    assert.equal(state.create, 0, "no execution document is created");
    assert.equal(state.users, 0, "no user/credential lookup happens");
    assert.deepEqual(state.findOne, [{ _id: WORKFLOW_ID, authorId: USER_B }]);
  } finally {
    restores.forEach((restore) => restore());
  }
});

test("POST /workflows/:id/run answers 404 for malformed ids before querying", async () => {
  const { runWorkflowController, Workflow, WorkflowExecution } = await loadModules();
  const state = { findOne: 0, create: 0 };
  const restores = [
    stubMethod(Workflow, "findOne", async () => {
      state.findOne++;
      return null;
    }),
    stubMethod(WorkflowExecution, "create", async () => {
      state.create++;
      return makeExecution();
    }),
  ];

  try {
    for (const workflowId of ["abc", "{}", "zzzzzzzzzzzzzzzzzzzzzzzz"]) {
      const res = fakeRes();
      await runWorkflowController(fakeReq({ workflowId }), res);
      assert.equal(res.statusCode, 404);
      assert.deepEqual(res.body, { message: "Workflow not found" });
      assert.doesNotMatch(JSON.stringify(res.body), /Cast to ObjectId/);
    }
    assert.equal(state.findOne, 0);
    assert.equal(state.create, 0);
  } finally {
    restores.forEach((restore) => restore());
  }
});

test("POST /workflows/:id/run keeps validation failures as 400 for the owner", async () => {
  const { runWorkflowController, Workflow, WorkflowExecution } = await loadModules();
  const state = { create: 0 };
  const restores = [
    stubMethod(Workflow, "findOne", async () => makeWorkflow({ nodes: [], edges: [] })),
    stubMethod(WorkflowExecution, "create", async () => {
      state.create++;
      return makeExecution();
    }),
  ];

  try {
    const res = fakeRes();
    await runWorkflowController(fakeReq({ workflowId: WORKFLOW_ID }), res);

    assert.equal(res.statusCode, 400);
    assert.match(res.body.message, /^Workflow validation failed:/);
    assert.equal(state.create, 0);
  } finally {
    restores.forEach((restore) => restore());
  }
});

// ---------------------------------------------------------------------------
// WorkflowRunner expected-owner assertion
// ---------------------------------------------------------------------------

test("WorkflowRunner.runWorkflow refuses a foreign expected owner before creating anything", async () => {
  const { WorkflowRunner, Workflow, WorkflowExecution } = await loadModules();
  const state = { findOne: [] as unknown[], create: 0 };
  const restores = [
    stubMethod(Workflow, "findOne", async (filter: unknown) => {
      state.findOne.push(filter);
      return null;
    }),
    stubMethod(WorkflowExecution, "create", async () => {
      state.create++;
      return makeExecution();
    }),
  ];

  try {
    const runner = new WorkflowRunner();
    await assert.rejects(
      () => runner.runWorkflow(WORKFLOW_ID, USER_A, { expectedOwnerId: USER_B }),
      (error: unknown) =>
        error instanceof Error && error.message === `Workflow not found: ${WORKFLOW_ID}`
    );
    assert.deepEqual(state.findOne, [{ _id: WORKFLOW_ID, authorId: USER_B }]);
    assert.equal(state.create, 0);
  } finally {
    restores.forEach((restore) => restore());
  }
});

test("WorkflowRunner.runWorkflowAndWait refuses a foreign expected owner", async () => {
  const { WorkflowRunner, Workflow, WorkflowExecution } = await loadModules();
  const state = { findOne: [] as unknown[], create: 0 };
  const restores = [
    stubMethod(Workflow, "findOne", async (filter: unknown) => {
      state.findOne.push(filter);
      return null;
    }),
    stubMethod(WorkflowExecution, "create", async () => {
      state.create++;
      return makeExecution();
    }),
  ];

  try {
    const runner = new WorkflowRunner();
    await assert.rejects(
      () => runner.runWorkflowAndWait(WORKFLOW_ID, USER_B, { expectedOwnerId: USER_B }),
      (error: unknown) =>
        error instanceof Error && error.message === `Workflow not found: ${WORKFLOW_ID}`
    );
    assert.deepEqual(state.findOne, [{ _id: WORKFLOW_ID, authorId: USER_B }]);
    assert.equal(state.create, 0);
  } finally {
    restores.forEach((restore) => restore());
  }
});

test("WorkflowRunner creates the execution and runs the real path when the owner matches", async () => {
  const { WorkflowRunner, Workflow, WorkflowExecution, NodeDefinition } = await loadModules();
  await registerNoopExecutor();
  const state = {
    findOne: [] as unknown[],
    create: [] as unknown[],
    workflowFindById: 0,
    executionUpdates: 0,
  };
  const workflow = makeWorkflow();
  const created = makeExecution({ triggeredBy: USER_A });
  const restores = [
    stubMethod(Workflow, "findOne", async (filter: unknown) => {
      state.findOne.push(filter);
      return workflow;
    }),
    stubMethod(Workflow, "findById", () => {
      state.workflowFindById++;
      return workflowAuthorChain(new Types.ObjectId(USER_A));
    }),
    stubMethod(WorkflowExecution, "create", async (doc: unknown) => {
      state.create.push(doc);
      return created;
    }),
    stubMethod(WorkflowExecution, "findByIdAndUpdate", async () => {
      state.executionUpdates++;
      return created;
    }),
    stubMethod(NodeDefinition, "find", async () => []),
    stubMethod(NodeDefinition, "findById", async () => noopDefinition()),
  ];

  try {
    const runner = new WorkflowRunner();
    const execution = await runner.runWorkflow(WORKFLOW_ID, USER_A, {
      expectedOwnerId: USER_A,
    });
    assert.equal(execution, created);

    await waitFor(
      () => workflow.saveCalls > 0 && state.executionUpdates >= 2,
      "persistResolvedInputs to save and the run to finish"
    );

    assert.deepEqual(state.findOne, [{ _id: WORKFLOW_ID, authorId: USER_A }]);
    assert.equal(state.create.length, 1);
    assert.equal((state.create[0] as Loose).triggeredBy, USER_A);
    assert.ok(state.executionUpdates > 0);
    assert.equal(
      state.workflowFindById,
      0,
      "the full run path never issues an unchecked Workflow.findById"
    );
  } finally {
    restores.forEach((restore) => restore());
  }
});

// ---------------------------------------------------------------------------
// Socket.IO subscribe:execution
// ---------------------------------------------------------------------------

test("subscribeToExecution joins the owner to the execution room", async () => {
  const { subscribeToExecution, WorkflowExecution } = await loadModules();
  const execution = makeExecution({ triggeredBy: new Types.ObjectId(USER_A) });
  const restore = stubMethod(WorkflowExecution, "findById", async () => execution);

  try {
    const socket = makeSocket(USER_A);
    await subscribeToExecution(socket, EXECUTION_ID);

    assert.deepEqual(socket.joined, [`execution:${EXECUTION_ID}`]);
    assert.deepEqual(socket.events, []);
  } finally {
    restore();
  }
});

test("subscribeToExecution denies foreign, missing and malformed executions without joining", async () => {
  const { subscribeToExecution, WorkflowExecution, Workflow: WorkflowModel } = await loadModules();
  let queries = 0;
  const restores = [
    stubMethod(WorkflowExecution, "findById", async (id: unknown) => {
      queries++;
      assert.equal(String(id), EXECUTION_ID);
      return makeExecution({ triggeredBy: new Types.ObjectId(USER_B) });
    }),
    stubMethod(WorkflowModel, "findById", () => workflowAuthorChain(new Types.ObjectId(USER_B))),
  ];

  try {
    const foreign = makeSocket(USER_A);
    await assert.doesNotReject(() => subscribeToExecution(foreign, EXECUTION_ID));
    assert.deepEqual(foreign.joined, []);
    assert.deepEqual(foreign.events, [
      {
        event: "execution:error",
        payload: { executionId: EXECUTION_ID, message: "Execution not found" },
      },
    ]);
  } finally {
    restores.forEach((restore) => restore());
  }

  const missingRestores = [
    stubMethod(WorkflowExecution, "findById", async () => {
      queries++;
      return null;
    }),
  ];

  try {
    const missing = makeSocket(USER_A);
    await subscribeToExecution(missing, EXECUTION_ID);
    assert.deepEqual(missing.joined, []);
    assert.equal(missing.events.length, 1);
    assert.deepEqual(missing.events[0].payload, {
      executionId: EXECUTION_ID,
      message: "Execution not found",
    });
  } finally {
    missingRestores.forEach((restore) => restore());
  }

  const queriesBeforeMalformed = queries;
  for (const executionId of ["abc", "{}", "zzzzzzzzzzzzzzzzzzzzzzzz", null]) {
    const malformed = makeSocket(USER_A);
    await subscribeToExecution(malformed, executionId);
    assert.deepEqual(malformed.joined, []);
    assert.equal(malformed.events.length, 1);
    assert.equal(malformed.events[0].event, "execution:error");
    assert.equal((malformed.events[0].payload as Loose).message, "Execution not found");
    assert.doesNotMatch(JSON.stringify(malformed.events[0].payload), /Cast to ObjectId/);
  }
  assert.equal(queries, queriesBeforeMalformed, "malformed ids must not query");
});

test("socket server wires the guarded handler and keeps unsubscribe unconditional", () => {
  const source = readFileSync(join(process.cwd(), "src/socket.ts"), "utf8");
  assert.match(source, /subscribeToExecution\(/);
  assert.match(source, /socket\.on\("unsubscribe:execution"[\s\S]*?socket\.leave\(/);
});

test("the runner module never reloads the graph with an unchecked Workflow.findById", () => {
  const source = readFileSync(
    join(process.cwd(), "src/workflow/execution/WorkflowRunner.ts"),
    "utf8"
  );
  assert.doesNotMatch(source, /Workflow\.findById\(/);
  assert.match(source, /Workflow\.findOne\(\{ _id: workflowId, authorId: expectedOwnerId \}\)/);
});

// ---------------------------------------------------------------------------
// Scheduler / webhook / child paths keep working
// ---------------------------------------------------------------------------

test("scheduler and email-style runs pass the author as expected owner", async () => {
  const { workflowService, Workflow, WorkflowExecution, NodeDefinition, User } = await loadModules();
  await registerNoopExecutor();
  const state = {
    findOne: [] as unknown[],
    create: [] as unknown[],
    workflowFindById: 0,
    executionUpdates: 0,
  };
  const workflow = makeWorkflow({ authorId: new Types.ObjectId(USER_A) });
  const restores = [
    stubMethod(Workflow, "findOne", async (filter: unknown) => {
      state.findOne.push(filter);
      return workflow;
    }),
    stubMethod(Workflow, "findById", () => {
      state.workflowFindById++;
      return workflowAuthorChain(new Types.ObjectId(USER_A));
    }),
    stubMethod(WorkflowExecution, "create", async (doc: unknown) => {
      state.create.push(doc);
      return makeExecution({ triggeredBy: USER_A });
    }),
    stubMethod(WorkflowExecution, "findByIdAndUpdate", async () => {
      state.executionUpdates++;
      return makeExecution({ triggeredBy: USER_A });
    }),
    stubMethod(NodeDefinition, "find", async () => []),
    stubMethod(NodeDefinition, "findById", async () => noopDefinition()),
    stubMethod(User, "findById", () => fakeUserLookup()),
  ];

  try {
    const authorId = workflow.authorId.toString();
    await workflowService.runWorkflow(WORKFLOW_ID, authorId);

    assert.equal(state.create.length, 1);
    assert.equal((state.create[0] as Loose).triggeredBy, authorId);
    assert.deepEqual(state.findOne, [
      { _id: WORKFLOW_ID, authorId },
      { _id: WORKFLOW_ID, authorId },
    ]);

    await waitFor(
      () => workflow.saveCalls > 0 && state.executionUpdates >= 2,
      "persistResolvedInputs to save and the run to finish"
    );
    assert.equal(
      state.workflowFindById,
      0,
      "scheduled runs never reload the graph by id"
    );
  } finally {
    restores.forEach((restore) => restore());
  }
});

test("runWebhookWorkflow still runs without a JWT user, using the workflow author", async () => {
  const { workflowService, Workflow, WorkflowExecution, NodeDefinition, User } = await loadModules();
  await registerNoopExecutor();
  const state = {
    findById: 0,
    findOne: [] as unknown[],
    create: [] as unknown[],
    executionUpdates: 0,
  };
  const workflow = makeWorkflow({ authorId: new Types.ObjectId(USER_A) });
  const restores = [
    stubMethod(Workflow, "findById", async () => {
      state.findById++;
      return workflow;
    }),
    stubMethod(Workflow, "findOne", async (filter: unknown) => {
      state.findOne.push(filter);
      return workflow;
    }),
    stubMethod(NodeDefinition, "find", async () => [
      { _id: new Types.ObjectId(DEFINITION_ID), fnKey: "webhook.trigger" },
    ]),
    stubMethod(NodeDefinition, "findById", async () => noopDefinition()),
    stubMethod(User, "findById", () => fakeUserLookup()),
    stubMethod(WorkflowExecution, "create", async (doc: unknown) => {
      state.create.push(doc);
      return makeExecution({ triggeredBy: USER_A });
    }),
    stubMethod(WorkflowExecution, "findByIdAndUpdate", async () => {
      state.executionUpdates++;
      return makeExecution({ triggeredBy: USER_A });
    }),
  ];

  try {
    const execution = await workflowService.runWebhookWorkflow(WORKFLOW_ID, { hello: "world" });

    assert.ok(execution._id);
    assert.equal(state.findById, 1, "the webhook path still loads by id (signature-gated)");
    assert.equal(state.create.length, 1);
    const doc = state.create[0] as Loose;
    assert.equal(doc.triggeredBy, USER_A.toString());
    assert.deepEqual(state.findOne, [{ _id: WORKFLOW_ID, authorId: USER_A.toString() }]);

    await waitFor(
      () => workflow.saveCalls > 0 && state.executionUpdates >= 2,
      "the webhook run to persist resolved inputs and finish"
    );
    assert.ok(state.executionUpdates > 0);
  } finally {
    restores.forEach((restore) => restore());
  }
});

test("runChildWorkflow scopes the child to the parent user and refuses a foreign child", async () => {
  const { workflowService, Workflow, WorkflowExecution, NodeDefinition } = await loadModules();
  await registerNoopExecutor();
  const state = {
    findOne: [] as unknown[],
    create: [] as unknown[],
    workflowFindById: 0,
    executionUpdates: 0,
  };
  const workflow = makeWorkflow({ authorId: new Types.ObjectId(USER_A) });
  const refreshed = makeExecution({ triggeredBy: USER_A });
  const restores = [
    stubMethod(Workflow, "findOne", async (filter: unknown) => {
      state.findOne.push(filter);
      return (filter as Loose).authorId === USER_A ? workflow : null;
    }),
    stubMethod(Workflow, "findById", () => {
      state.workflowFindById++;
      return workflowAuthorChain(new Types.ObjectId(USER_A));
    }),
    stubMethod(NodeDefinition, "find", async () => []),
    stubMethod(NodeDefinition, "findById", async () => noopDefinition()),
    stubMethod(WorkflowExecution, "create", async (doc: unknown) => {
      state.create.push(doc);
      return makeExecution({ triggeredBy: USER_A, _id: new Types.ObjectId(EXECUTION_ID) });
    }),
    stubMethod(WorkflowExecution, "findByIdAndUpdate", async () => {
      state.executionUpdates++;
      return makeExecution({ triggeredBy: USER_A });
    }),
    stubMethod(WorkflowExecution, "findById", async () => refreshed),
  ];

  try {
    await assert.rejects(
      () => workflowService.runChildWorkflow(WORKFLOW_ID, USER_B, {}),
      (error: unknown) =>
        error instanceof Error && error.message === "Workflow hijo no encontrado"
    );
    assert.equal(state.create.length, 0, "a foreign child never runs");

    const execution = await workflowService.runChildWorkflow(WORKFLOW_ID, USER_A, {
      foo: "bar",
    });
    assert.equal(execution, refreshed);
    assert.equal(state.create.length, 1);
    const doc = state.create[0] as Loose;
    assert.equal(doc.triggerType, "child");
    assert.equal(doc.triggeredBy, USER_A);

    const filters = state.findOne as Loose[];
    assert.deepEqual(filters[0], { _id: WORKFLOW_ID, authorId: USER_B });
    assert.deepEqual(filters[1], { _id: WORKFLOW_ID, authorId: USER_A });

    // runWorkflowAndWait awaits executeAsync, so the real path already saved.
    assert.ok(workflow.saveCalls > 0, "the child run persisted resolved inputs");
    assert.ok(state.executionUpdates > 0);
    assert.equal(state.workflowFindById, 0, "child runs never reload the graph by id");
  } finally {
    restores.forEach((restore) => restore());
  }
});
