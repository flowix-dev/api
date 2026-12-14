import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";

process.env.ACCESS_TOKEN_SECRET ??= "test-access-token-secret";
process.env.REFRESH_TOKEN_SECRET ??= "test-refresh-token-secret";

const USER_ID = "64b000000000000000000001";
const RAW_MESSAGE =
  'Cast to ObjectId failed for value "secret-id" MongoServerError E11000 invalid_grant Bad code';
const FORBIDDEN = [
  "Cast to ObjectId",
  "secret-id",
  "MongoServerError",
  "E11000",
  "invalid_grant",
  "Bad code",
];

interface ControllerModules {
  workflowController: typeof import("../src/controllers/workflow.controller");
  usersController: typeof import("../src/controllers/users.controller");
  credentialController: typeof import("../src/controllers/credential.controller");
  workflowChatControllerModule: typeof import("../src/controllers/workflow-chat.controller");
  workflowService: typeof import("../src/services/workflow.service").workflowService;
  workflowChatService: typeof import("../src/services/workflow-chat.service").workflowChatService;
  errors: typeof import("../src/errors");
  User: typeof import("../src/models/User").User;
  OAuthState: typeof import("../src/models/OAuthState").OAuthState;
}

let cached: ControllerModules | null = null;

async function load(): Promise<ControllerModules> {
  if (!cached) {
    const [
      workflowController,
      usersController,
      credentialController,
      workflowChatControllerModule,
      workflowServiceModule,
      workflowChatServiceModule,
      errors,
      userModel,
      oauthStateModel,
    ] = await Promise.all([
      import("../src/controllers/workflow.controller"),
      import("../src/controllers/users.controller"),
      import("../src/controllers/credential.controller"),
      import("../src/controllers/workflow-chat.controller"),
      import("../src/services/workflow.service"),
      import("../src/services/workflow-chat.service"),
      import("../src/errors"),
      import("../src/models/User"),
      import("../src/models/OAuthState"),
    ]);
    cached = {
      workflowController,
      usersController,
      credentialController,
      workflowChatControllerModule,
      workflowService: workflowServiceModule.workflowService,
      workflowChatService: workflowChatServiceModule.workflowChatService,
      errors,
      User: userModel.User,
      OAuthState: oauthStateModel.OAuthState,
    };
  }
  return cached;
}

function stubMethod(holder: unknown, key: string, replacement: unknown): () => void {
  const target = holder as Record<string, unknown>;
  const hadOwn = Object.prototype.hasOwnProperty.call(target, key);
  const original = target[key];
  target[key] = replacement;
  return () => {
    if (hadOwn) {
      target[key] = original;
    } else {
      Reflect.deleteProperty(target, key);
    }
  };
}

function captureConsoleError(): { messages: string[]; restore: () => void } {
  const original = console.error;
  const messages: string[] = [];
  console.error = (...args: unknown[]): void => {
    messages.push(
      args.map((item) => (item instanceof Error ? item.stack : String(item))).join(" ")
    );
  };
  return {
    messages,
    restore: () => {
      console.error = original;
    },
  };
}

interface RecordedResponse {
  statusCode: number;
  body: unknown;
  chunks: string[];
  headersSent: boolean;
  ended: boolean;
  redirectedTo: string | null;
  res: Response;
}

interface ResponseOptions {
  headersSent?: boolean;
}

function createResponse(options: ResponseOptions = {}): RecordedResponse {
  const recorded: RecordedResponse = {
    statusCode: 200,
    body: undefined,
    chunks: [],
    headersSent: options.headersSent ?? false,
    ended: false,
    redirectedTo: null,
    res: undefined as unknown as Response,
  };
  const res = {
    get headersSent(): boolean {
      return recorded.headersSent;
    },
    status(code: number): unknown {
      recorded.statusCode = code;
      return res;
    },
    json(payload: unknown): unknown {
      recorded.body = payload;
      return res;
    },
    send(payload: unknown): unknown {
      recorded.body = payload;
      return res;
    },
    setHeader(): void {},
    write(chunk: string): boolean {
      recorded.chunks.push(chunk);
      return true;
    },
    end(): void {
      recorded.ended = true;
    },
    redirect(url: string): void {
      recorded.redirectedTo = url;
    },
  };
  recorded.res = res as unknown as Response;
  return recorded;
}

function makeError(message: string, name = "Error"): Error {
  const error = new Error(message);
  error.name = name;
  Object.defineProperty(error, "stack", {
    value: `${name}: ${message}\n    at test`,
    configurable: true,
  });
  return error;
}

function throwingUserRequest(error: Error): Request {
  return {
    params: {},
    query: {},
    body: {},
    get user(): never {
      throw error;
    },
  } as unknown as Request;
}

function assertFixedResponse(
  recorded: RecordedResponse,
  status: number,
  expected: string,
  logs: string[],
  errorMessage: string,
  handlerName: string
): void {
  assert.equal(recorded.statusCode, status);
  assert.deepEqual(recorded.body, { message: expected });
  const serialized = JSON.stringify(recorded.body);
  for (const forbidden of FORBIDDEN) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
  const logText = logs.join("\n");
  assert.ok(logText.includes(handlerName), `log should include ${handlerName}`);
  assert.ok(logText.includes(errorMessage), "log should include the original error detail");
}

async function runWorkflowHandler(
  handlerName: string,
  handler: (req: Request, res: Response) => Promise<void>,
  request: Request,
  status: number,
  expected: string
): Promise<void> {
  const capture = captureConsoleError();
  try {
    const recorded = createResponse();
    await handler(request, recorded.res);
    assertFixedResponse(recorded, status, expected, capture.messages, RAW_MESSAGE, handlerName);
  } finally {
    capture.restore();
  }
}

test("workflow controller maps every error to its fixed public message and logs details", async () => {
  const { workflowController, workflowService, errors } = await load();
  const rawError = makeError(RAW_MESSAGE, "MongoServerError");
  const userErrorRequest = throwingUserRequest(rawError);
  const workflowRequest = {
    params: { workflowId: "64b000000000000000000020" },
    query: {},
    body: { name: "Flow" },
    file: undefined,
    user: { userId: USER_ID },
  } as unknown as Request;

  await runWorkflowHandler(
    "listWorkflows",
    workflowController.listWorkflows,
    userErrorRequest,
    400,
    "Failed to list workflows"
  );
  await runWorkflowHandler(
    "getWorkflow",
    workflowController.getWorkflow,
    userErrorRequest,
    404,
    "Failed to get workflow"
  );
  await runWorkflowHandler(
    "createWorkflow",
    workflowController.createWorkflow,
    userErrorRequest,
    400,
    "Failed to create workflow"
  );
  await runWorkflowHandler(
    "updateWorkflow",
    workflowController.updateWorkflow,
    userErrorRequest,
    400,
    "Failed to update workflow"
  );
  await runWorkflowHandler(
    "deleteWorkflow",
    workflowController.deleteWorkflow,
    userErrorRequest,
    400,
    "Failed to delete workflow"
  );
  await runWorkflowHandler(
    "cancelExecution",
    workflowController.cancelExecution,
    userErrorRequest,
    400,
    "Failed to cancel execution"
  );
  await runWorkflowHandler(
    "getExecution",
    workflowController.getExecution,
    userErrorRequest,
    404,
    "Failed to get execution"
  );
  await runWorkflowHandler(
    "getWorkflowExecutions",
    workflowController.getWorkflowExecutions,
    userErrorRequest,
    400,
    "Failed to get executions"
  );
  await runWorkflowHandler(
    "getUserExecutions",
    workflowController.getUserExecutions,
    userErrorRequest,
    400,
    "Failed to get executions"
  );
  await runWorkflowHandler(
    "downloadFile",
    workflowController.downloadFile,
    {
      params: {
        get key(): never {
          throw rawError;
        },
      },
      user: { userId: USER_ID },
    } as unknown as Request,
    404,
    "File not found"
  );

  const restoreNotFound = stubMethod(workflowService, "runWorkflow", async () => {
    throw new errors.NotFoundError("Workflow not found");
  });
  const captureNotFound = captureConsoleError();
  try {
    const recorded = createResponse();
    await workflowController.runWorkflow(workflowRequest, recorded.res);
    assert.equal(recorded.statusCode, 404);
    assert.deepEqual(recorded.body, { message: "Workflow not found" });
    assert.match(captureNotFound.messages.join("\n"), /NotFoundError/);
  } finally {
    captureNotFound.restore();
    restoreNotFound();
  }

  const restoreValidation = stubMethod(workflowService, "runWorkflow", async () => {
    throw new errors.WorkflowValidationError("Workflow validation failed: Graph has no trigger");
  });
  const captureValidation = captureConsoleError();
  try {
    const recorded = createResponse();
    await workflowController.runWorkflow(workflowRequest, recorded.res);
    assert.equal(recorded.statusCode, 400);
    assert.deepEqual(recorded.body, {
      message: "Workflow validation failed: Graph has no trigger",
    });
    assert.match(captureValidation.messages.join("\n"), /WorkflowValidationError/);
  } finally {
    captureValidation.restore();
    restoreValidation();
  }

  const restoreFakeValidation = stubMethod(workflowService, "runWorkflow", async () => {
    throw new Error("Workflow validation failed: not typed");
  });
  const captureFakeValidation = captureConsoleError();
  try {
    const recorded = createResponse();
    await workflowController.runWorkflow(workflowRequest, recorded.res);
    assert.equal(recorded.statusCode, 400);
    assert.deepEqual(recorded.body, { message: "Failed to run workflow" });
  } finally {
    captureFakeValidation.restore();
    restoreFakeValidation();
  }

  const restoreGenericRun = stubMethod(workflowService, "runWorkflow", async () => {
    throw rawError;
  });
  const captureGeneric = captureConsoleError();
  try {
    const recorded = createResponse();
    await workflowController.runWorkflow(workflowRequest, recorded.res);
    assertFixedResponse(
      recorded,
      400,
      "Failed to run workflow",
      captureGeneric.messages,
      RAW_MESSAGE,
      "runWorkflow"
    );
  } finally {
    captureGeneric.restore();
    restoreGenericRun();
  }
});

test("getExecution keeps the typed not-found domain message", async () => {
  const { workflowController, workflowService, errors } = await load();
  const restore = stubMethod(workflowService, "getExecution", async () => {
    throw new errors.NotFoundError("Execution not found");
  });
  const capture = captureConsoleError();
  try {
    const recorded = createResponse();
    await workflowController.getExecution(
      {
        params: { executionId: "64b000000000000000000010" },
        user: { userId: USER_ID },
      } as unknown as Request,
      recorded.res
    );
    assert.equal(recorded.statusCode, 404);
    assert.deepEqual(recorded.body, { message: "Execution not found" });
    assert.match(capture.messages.join("\n"), /NotFoundError/);
  } finally {
    capture.restore();
    restore();
  }
});

test("users.getPuterUsage returns a fixed 500 message and logs details", async () => {
  const { usersController, User } = await load();
  const rawError = makeError(RAW_MESSAGE, "MongoServerError");
  const restore = stubMethod(User, "findById", () => {
    throw rawError;
  });
  const capture = captureConsoleError();
  try {
    const recorded = createResponse();
    await usersController.getPuterUsage(
      {
        user: { userId: USER_ID },
      } as unknown as Request,
      recorded.res
    );
    assertFixedResponse(
      recorded,
      500,
      "Failed to fetch Puter usage",
      capture.messages,
      RAW_MESSAGE,
      "getPuterUsage"
    );
  } finally {
    capture.restore();
    restore();
  }
});

test("credential controller maps every error to its fixed public message and logs details", async () => {
  const { credentialController, OAuthState } = await load();
  const rawError = makeError(RAW_MESSAGE, "MongoServerError");

  await runWorkflowHandler(
    "getAuthUrl",
    credentialController.getAuthUrl,
    {
      params: { provider: "gmail" },
      get user(): never {
        throw rawError;
      },
    } as unknown as Request,
    400,
    "Failed to build auth URL"
  );

  await runWorkflowHandler(
    "getStatus",
    credentialController.getStatus,
    {
      params: { provider: "gmail" },
      get user(): never {
        throw rawError;
      },
    } as unknown as Request,
    400,
    "Failed to get status"
  );

  await runWorkflowHandler(
    "removeCredential",
    credentialController.removeCredential,
    {
      params: { provider: "gmail" },
      get user(): never {
        throw rawError;
      },
    } as unknown as Request,
    400,
    "Failed to remove credential"
  );

  const missing = createResponse();
  await credentialController.oauthCallback(
    {
      params: { provider: "gmail" },
      query: {},
      user: { userId: USER_ID },
    } as unknown as Request,
    missing.res
  );
  assert.equal(missing.statusCode, 400);
  assert.equal(missing.body, "Missing provider or code");

  const badState = createResponse();
  await credentialController.oauthCallback(
    {
      params: { provider: "gmail" },
      query: { code: "code", state: "not-hex" },
      user: { userId: USER_ID },
    } as unknown as Request,
    badState.res
  );
  assert.equal(badState.statusCode, 401);
  assert.equal(badState.body, "Invalid or expired state");

  const captureOuter = captureConsoleError();
  try {
    const outer = createResponse();
    await credentialController.oauthCallback(
      {
        get params(): never {
          throw rawError;
        },
        query: { code: "code", state: "a".repeat(64) },
        user: { userId: USER_ID },
      } as unknown as Request,
      outer.res
    );
    assert.equal(outer.statusCode, 400);
    assert.equal(outer.body, "Failed to connect account");
    for (const forbidden of FORBIDDEN) {
      assert.equal(String(outer.body).includes(forbidden), false, forbidden);
    }
    const logText = captureOuter.messages.join("\n");
    assert.ok(logText.includes("oauthCallback"));
    assert.ok(logText.includes(RAW_MESSAGE));
  } finally {
    captureOuter.restore();
  }

  const restoreOAuth = stubMethod(OAuthState, "findOneAndDelete", async () => {
    throw rawError;
  });
  const captureDb = captureConsoleError();
  try {
    const dbFailure = createResponse();
    await credentialController.oauthCallback(
      {
        params: { provider: "gmail" },
        query: { code: "code", state: "b".repeat(64) },
        user: { userId: USER_ID },
      } as unknown as Request,
      dbFailure.res
    );
    assert.equal(dbFailure.statusCode, 400);
    assert.equal(dbFailure.body, "Failed to connect account");
    assert.ok(captureDb.messages.join("\n").includes(RAW_MESSAGE));
  } finally {
    captureDb.restore();
    restoreOAuth();
  }
});

test("workflow-chat controller maps history and send failures to fixed messages", async () => {
  const { workflowChatControllerModule, workflowChatService } = await load();
  const rawError = makeError(RAW_MESSAGE, "CastError");
  const controller = workflowChatControllerModule.workflowChatController;

  const restoreHistory = stubMethod(workflowChatService, "getHistory", async () => {
    throw rawError;
  });
  const captureHistory = captureConsoleError();
  try {
    const recorded = createResponse();
    await controller.getHistory(
      {
        params: { workflowId: "64b000000000000000000020" },
        user: { userId: USER_ID },
      } as unknown as Request,
      recorded.res
    );
    assertFixedResponse(
      recorded,
      400,
      "Failed to get chat history",
      captureHistory.messages,
      RAW_MESSAGE,
      "getHistory"
    );
  } finally {
    captureHistory.restore();
    restoreHistory();
  }

  const restoreSend = stubMethod(workflowChatService, "sendMessage", async () => {
    throw rawError;
  });
  const captureSend = captureConsoleError();
  try {
    const recorded = createResponse();
    await controller.sendMessage(
      {
        params: { workflowId: "64b000000000000000000020" },
        body: { content: "hola" },
        user: { userId: USER_ID },
      } as unknown as Request,
      recorded.res
    );
    assertFixedResponse(
      recorded,
      400,
      "Failed to send message",
      captureSend.messages,
      RAW_MESSAGE,
      "sendMessage"
    );
  } finally {
    captureSend.restore();
    restoreSend();
  }

  const insufficient = new Error("provider failure");
  (insufficient as unknown as Record<string, unknown>).code = "insufficient_funds";
  const restoreFunds = stubMethod(workflowChatService, "sendMessage", async () => {
    throw insufficient;
  });
  const captureFunds = captureConsoleError();
  try {
    const recorded = createResponse();
    await controller.sendMessage(
      {
        params: { workflowId: "64b000000000000000000020" },
        body: { content: "hola" },
        user: { userId: USER_ID },
      } as unknown as Request,
      recorded.res
    );
    assert.equal(recorded.statusCode, 400);
    assert.deepEqual(recorded.body, {
      message:
        "No tenés créditos disponibles en Puter. Añadí créditos en puter.com para poder usar el asistente.",
    });
    assert.ok(captureFunds.messages.join("\n").includes("provider failure"));
  } finally {
    captureFunds.restore();
    restoreFunds();
  }

  const restoreHeaders = stubMethod(workflowChatService, "sendMessage", async () => {
    throw rawError;
  });
  const captureHeaders = captureConsoleError();
  try {
    const recorded = createResponse({ headersSent: true });
    await controller.sendMessage(
      {
        params: { workflowId: "64b000000000000000000020" },
        body: { content: "hola" },
        user: { userId: USER_ID },
      } as unknown as Request,
      recorded.res
    );
    assert.equal(recorded.statusCode, 200);
    assert.equal(recorded.ended, true);
    assert.equal(recorded.chunks.length, 2);
    assert.match(recorded.chunks[0], /^event: message\.completed\ndata: /);
    const payload = JSON.parse(recorded.chunks[0].split("data: ")[1].trim()) as {
      content: string;
      role: string;
      toolCalls: unknown[];
    };
    assert.equal(payload.content, "Failed to send message");
    assert.equal(payload.role, "assistant");
    assert.deepEqual(payload.toolCalls, []);
    assert.equal(recorded.chunks[1], "event: done\ndata: {}\n\n");
    const serialized = recorded.chunks.join("");
    for (const forbidden of FORBIDDEN) {
      assert.equal(serialized.includes(forbidden), false, forbidden);
    }
    assert.ok(captureHeaders.messages.join("\n").includes(RAW_MESSAGE));
  } finally {
    captureHeaders.restore();
    restoreHeaders();
  }
});
