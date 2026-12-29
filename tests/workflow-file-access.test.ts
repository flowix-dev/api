import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { afterEach } from "node:test";
import type { Request, Response } from "express";
import { Types } from "mongoose";
import type { IWorkflowNode } from "../src/interfaces/WorkflowNode";

process.env.ACCESS_TOKEN_SECRET ??= "test-access-token-secret";
process.env.REFRESH_TOKEN_SECRET ??= "test-refresh-token-secret";
process.env.S3_ACCESS_KEY ??= "test-s3-access-key";
process.env.S3_SECRET_KEY ??= "test-s3-secret-key";

const USER_A = "64b000000000000000000001";
const USER_B = "64b000000000000000000002";
const WORKFLOW_ID = "64b000000000000000000020";
const CHATBOT_ID = "64b000000000000000000021";
const ASSISTANT_ID = "64b000000000000000000022";
const EXECUTION_ID = "64b000000000000000000010";

interface FileModules {
  keys: typeof import("../src/utils/fileKeys");
  access: typeof import("../src/services/file-access");
  controller: typeof import("../src/controllers/workflow.controller");
  context: typeof import("../src/workflow/execution/ExecutionContext");
  uploadExecutor: typeof import("../src/workflow/executors/file-upload.executor");
  parserExecutor: typeof import("../src/workflow/executors/file-parser.executor");
  s3: typeof import("../src/utils/s3");
  Workflow: typeof import("../src/models/Workflow").Workflow;
  Chatbot: typeof import("../src/models/Chatbot").Chatbot;
  Assistant: typeof import("../src/models/Assistant").Assistant;
  User: typeof import("../src/models/User").User;
  chatbotService: typeof import("../src/services/chatbot.service");
  assistantService: typeof import("../src/services/assistant.service");
}

let cached: FileModules | null = null;

async function load(): Promise<FileModules> {
  if (!cached) {
    const [
      keys,
      access,
      controller,
      context,
      uploadExecutor,
      parserExecutor,
      s3,
      workflowModel,
      chatbotModel,
      assistantModel,
      userModel,
      chatbotService,
      assistantService,
    ] = await Promise.all([
      import("../src/utils/fileKeys"),
      import("../src/services/file-access"),
      import("../src/controllers/workflow.controller"),
      import("../src/workflow/execution/ExecutionContext"),
      import("../src/workflow/executors/file-upload.executor"),
      import("../src/workflow/executors/file-parser.executor"),
      import("../src/utils/s3"),
      import("../src/models/Workflow"),
      import("../src/models/Chatbot"),
      import("../src/models/Assistant"),
      import("../src/models/User"),
      import("../src/services/chatbot.service"),
      import("../src/services/assistant.service"),
    ]);
    cached = {
      keys,
      access,
      controller,
      context,
      uploadExecutor,
      parserExecutor,
      s3,
      Workflow: workflowModel.Workflow,
      Chatbot: chatbotModel.Chatbot,
      Assistant: assistantModel.Assistant,
      User: userModel.User,
      chatbotService,
      assistantService,
    };
  }
  return cached;
}

const originalApiBaseUrl = process.env.API_BASE_URL;

afterEach(() => {
  if (originalApiBaseUrl === undefined) {
    delete process.env.API_BASE_URL;
  } else {
    process.env.API_BASE_URL = originalApiBaseUrl;
  }
});

function replaceProperty(holder: unknown, key: string, value: unknown): () => void {
  const target = holder as Record<string, unknown>;
  const original = target[key];
  target[key] = value;
  return () => {
    target[key] = original;
  };
}

function commandName(command: unknown): string {
  if (typeof command !== "object" || command === null) {
    return "";
  }
  const ctor = (command as { constructor?: unknown }).constructor;
  if (typeof ctor === "function") {
    return ctor.name;
  }
  return "";
}

function commandInput(command: unknown): Record<string, unknown> {
  if (typeof command !== "object" || command === null) {
    return {};
  }
  const input = (command as { input?: unknown }).input;
  if (typeof input === "object" && input !== null) {
    return input as Record<string, unknown>;
  }
  return {};
}

interface S3Call {
  name: string;
  input: Record<string, unknown>;
}

interface GetObjectResult {
  body: Buffer;
  contentType?: string;
  name?: string;
}

interface S3Stub {
  calls: S3Call[];
  restore: () => void;
}

function installS3(
  behavior: {
    getObject?: (input: Record<string, unknown>) => GetObjectResult | Error;
  } = {}
): S3Stub {
  const client = cached!.s3.getS3Client();
  const target = client as unknown as { send: (command: unknown) => Promise<unknown> };
  const hadOwn = Object.prototype.hasOwnProperty.call(target, "send");
  const original = target.send;
  const calls: S3Call[] = [];

  target.send = async (command: unknown): Promise<unknown> => {
    const name = commandName(command);
    const input = commandInput(command);
    calls.push({ name, input });
    if (name === "GetObjectCommand") {
      const getObject = behavior.getObject ?? (() => ({ body: Buffer.from("") }));
      const result = getObject(input);
      if (result instanceof Error) {
        throw result;
      }
      return {
        Body: { transformToByteArray: async () => result.body },
        ContentType: result.contentType,
        Metadata: result.name === undefined ? {} : { originalname: result.name },
      };
    }
    if (name === "PutObjectCommand" || name === "DeleteObjectCommand") {
      return {};
    }
    return {};
  };

  return {
    calls,
    restore: () => {
      if (hadOwn) {
        target.send = original;
      } else {
        delete (target as unknown as Record<string, unknown>).send;
      }
    },
  };
}

function getObjectCalls(stub: S3Stub): S3Call[] {
  return stub.calls.filter((call) => call.name === "GetObjectCommand");
}

function putObjectCalls(stub: S3Stub): S3Call[] {
  return stub.calls.filter((call) => call.name === "PutObjectCommand");
}

interface ExistsCall {
  model: "workflow" | "chatbot" | "assistant";
  filter: unknown;
}

interface ExistsStub {
  calls: ExistsCall[];
  restore: () => void;
}

function installExists(answers: Partial<Record<ExistsCall["model"], boolean>> = {}): ExistsStub {
  const models = {
    workflow: cached!.Workflow,
    chatbot: cached!.Chatbot,
    assistant: cached!.Assistant,
  };
  const calls: ExistsCall[] = [];
  const restores: Array<() => void> = [];

  for (const modelName of ["workflow", "chatbot", "assistant"] as const) {
    const model = models[modelName];
    const stub = async (filter: unknown): Promise<unknown> => {
      calls.push({ model: modelName, filter });
      return answers[modelName] ? { _id: "owned" } : null;
    };
    restores.push(replaceProperty(model, "exists", stub));
  }

  return {
    calls,
    restore: () => {
      restores.forEach((restore) => restore());
    },
  };
}

interface RecordedResponse {
  statusCode: number;
  body: unknown;
  headers: Record<string, string>;
  sent: boolean;
  res: Response;
}

function createResponse(): RecordedResponse {
  const recorded: RecordedResponse = {
    statusCode: 200,
    body: undefined,
    headers: {},
    sent: false,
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
    send(payload: unknown): unknown {
      recorded.body = payload;
      recorded.sent = true;
      return res;
    },
    setHeader(name: string, value: string): unknown {
      recorded.headers[name] = value;
      return res;
    },
  };
  recorded.res = res as unknown as Response;
  return recorded;
}

async function download(key: unknown, userId = USER_A): Promise<RecordedResponse> {
  const recorded = createResponse();
  const req = {
    params: { key },
    user: { userId },
  } as unknown as Request;
  await cached!.controller.downloadFile(req, recorded.res);
  return recorded;
}

function makeNode(id: number): IWorkflowNode {
  return {
    id,
    nodeDefinitionId: new Types.ObjectId("64b000000000000000000030"),
    disabled: false,
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    inputs: {},
  };
}

function makeFile(
  overrides: Partial<{ name: string; buffer: Buffer; type: string; size: number }> = {}
) {
  return {
    buffer: overrides.buffer ?? Buffer.from("file-body"),
    originalname: overrides.name ?? "my report?.pdf",
    mimetype: overrides.type ?? "application/pdf",
    size: overrides.size ?? 9,
  };
}

test("file key builders are owner-prefixed, sanitized and reject an empty owner", async () => {
  const { keys } = await load();

  assert.equal(
    keys.buildWorkflowFileKey(USER_A, WORKFLOW_ID, 3, "my report?.pdf"),
    `users/${USER_A}/workflow-files/${WORKFLOW_ID}/3/my report_.pdf`
  );
  assert.equal(
    keys.buildWorkflowFileKey(USER_A, WORKFLOW_ID, 3, "a/b\\c:d.txt"),
    `users/${USER_A}/workflow-files/${WORKFLOW_ID}/3/a_b_c_d.txt`
  );
  assert.equal(
    keys.buildChatbotFileKey(USER_A, CHATBOT_ID, "notes (1).txt"),
    `users/${USER_A}/chatbot-files/${CHATBOT_ID}/notes _1_.txt`
  );
  assert.equal(
    keys.buildAssistantFileKey(USER_A, ASSISTANT_ID, "spec.md"),
    `users/${USER_A}/assistant-files/${ASSISTANT_ID}/spec.md`
  );

  for (const badOwner of ["", "   "]) {
    assert.throws(() => keys.buildWorkflowFileKey(badOwner, WORKFLOW_ID, 1, "a.txt"));
    assert.throws(() => keys.buildChatbotFileKey(badOwner, CHATBOT_ID, "a.txt"));
    assert.throws(() => keys.buildAssistantFileKey(badOwner, ASSISTANT_ID, "a.txt"));
  }
});

test("isSafeFileKey rejects unsafe shapes without normalization", async () => {
  const { access } = await load();

  const valid = [
    `users/${USER_A}/workflow-files/${WORKFLOW_ID}/3/file name.pdf`,
    `workflow-files/${WORKFLOW_ID}/3`,
  ];
  for (const key of valid) {
    assert.equal(access.isSafeFileKey(key), true, key);
  }

  const invalid: unknown[] = [
    "",
    null,
    undefined,
    42,
    "/",
    "/users/a",
    "users//a",
    "users/a/",
    "users/a/../b",
    "users/./a",
    "users\\a\\b",
    "users/a/\u0000x",
    `users/${USER_A}/workflow-files/${WORKFLOW_ID}/3/${"a".repeat(1024)}`,
  ];
  for (const key of invalid) {
    assert.equal(access.isSafeFileKey(key), false, String(key));
  }
});

test("downloadFile denies foreign, unsafe and unknown-owner keys before any S3 read", async () => {
  await load();
  const s3 = installS3();
  const exists = installExists();
  try {
    const uuid = randomUUID();
    const deniedKeys: Array<{ label: string; key: unknown }> = [
      {
        label: "foreign owner",
        key: `users/${USER_B}/workflow-files/${WORKFLOW_ID}/3/${uuid}-x.pdf`,
      },
      {
        label: "owner prefix trick",
        key: `users/${USER_A}evil/workflow-files/${WORKFLOW_ID}/3/${uuid}-x.pdf`,
      },
      {
        label: "dotdot segment",
        key: `users/${USER_A}/../${USER_B}/workflow-files/${WORKFLOW_ID}/3/x.pdf`,
      },
      {
        label: "dot segment",
        key: `users/${USER_A}/./workflow-files/${WORKFLOW_ID}/3/x.pdf`,
      },
      {
        label: "empty segment",
        key: `users/${USER_A}//workflow-files/${WORKFLOW_ID}/3/x.pdf`,
      },
      {
        label: "backslash",
        key: `users/${USER_A}\\workflow-files\\${WORKFLOW_ID}\\3\\x.pdf`,
      },
      {
        label: "unknown kind",
        key: `users/${USER_A}/secrets/${WORKFLOW_ID}/x.pdf`,
      },
      {
        label: "malformed workflow id",
        key: `users/${USER_A}/workflow-files/abc/1/x.pdf`,
      },
      {
        label: "missing rest segment",
        key: `users/${USER_A}/workflow-files/${WORKFLOW_ID}`,
      },
      {
        label: "malformed legacy workflow id",
        key: "workflow-files/abc/1",
      },
      {
        label: "malformed legacy node id",
        key: `workflow-files/${WORKFLOW_ID}/abc`,
      },
      {
        label: "legacy workflow without node",
        key: `workflow-files/${WORKFLOW_ID}`,
      },
      {
        label: "malformed legacy chatbot id",
        key: "chatbot-files/zzz/x.pdf",
      },
      {
        label: "legacy chatbot without rest",
        key: `chatbot-files/${CHATBOT_ID}`,
      },
      {
        label: "malformed legacy assistant id",
        key: "assistant-files/zzz/x.pdf",
      },
      {
        label: "unknown prefix",
        key: "secrets/x",
      },
      {
        label: "empty key",
        key: "",
      },
      {
        label: "root slash key",
        key: "/",
      },
      {
        label: "dotdot only",
        key: "../x",
      },
      {
        label: "control char",
        key: `users/${USER_A}/workflow-files/${WORKFLOW_ID}/3/a\u0000b.pdf`,
      },
      {
        label: "oversized key",
        key: `users/${USER_A}/workflow-files/${WORKFLOW_ID}/3/${"a".repeat(1024)}`,
      },
      {
        label: "non-string key",
        key: undefined,
      },
    ];

    for (const item of deniedKeys) {
      const beforeExists = exists.calls.length;
      const beforeGets = getObjectCalls(s3).length;
      const response = await download(item.key);

      assert.equal(response.statusCode, 404, item.label);
      assert.deepEqual(response.body, { message: "File not found" }, item.label);
      assert.equal(getObjectCalls(s3).length, beforeGets, `${item.label}: no S3 read`);
      assert.equal(exists.calls.length, beforeExists, `${item.label}: no DB query`);

      const serialized = JSON.stringify(response.body);
      assert.equal(serialized.includes("Cast to ObjectId"), false, item.label);
      if (typeof item.key === "string" && item.key.length > 0) {
        assert.equal(serialized.includes(item.key), false, item.label);
      }
    }
  } finally {
    s3.restore();
    exists.restore();
  }
});

test("downloadFile denies legacy keys whose owner lookup fails", async () => {
  await load();
  const s3 = installS3();
  const exists = installExists();
  try {
    const cases: Array<{
      model: ExistsCall["model"];
      key: string;
      docId: string;
    }> = [
      { model: "workflow", key: `workflow-files/${WORKFLOW_ID}/3`, docId: WORKFLOW_ID },
      { model: "chatbot", key: `chatbot-files/${CHATBOT_ID}/file.txt`, docId: CHATBOT_ID },
      {
        model: "assistant",
        key: `assistant-files/${ASSISTANT_ID}/file.txt`,
        docId: ASSISTANT_ID,
      },
    ];

    for (const item of cases) {
      const beforeExists = exists.calls.length;
      const beforeGets = getObjectCalls(s3).length;
      const response = await download(item.key);

      assert.equal(response.statusCode, 404, item.key);
      assert.deepEqual(response.body, { message: "File not found" }, item.key);
      assert.equal(getObjectCalls(s3).length, beforeGets, `${item.key}: no S3 read`);
      assert.equal(exists.calls.length, beforeExists + 1, `${item.key}: one exists call`);
      assert.deepEqual(exists.calls[beforeExists], {
        model: item.model,
        filter: { _id: item.docId, authorId: USER_A },
      });
    }
  } finally {
    s3.restore();
    exists.restore();
  }
});

test("downloadFile serves owner keys with inline headers and nosniff", async () => {
  await load();
  const body = Buffer.from("pdf-bytes");
  const s3 = installS3({
    getObject: () => ({ body, contentType: "application/pdf", name: "a.pdf" }),
  });
  const exists = installExists();
  try {
    const key = `users/${USER_A}/workflow-files/${WORKFLOW_ID}/3/${randomUUID()}-a.pdf`;
    const response = await download(`/${key}`);

    assert.equal(response.statusCode, 200);
    assert.equal(response.sent, true);
    assert.deepEqual(response.body, body);
    assert.deepEqual(response.headers, {
      "Content-Type": "application/pdf",
      "Content-Disposition": 'inline; filename="a.pdf"',
      "X-Content-Type-Options": "nosniff",
    });
    const gets = getObjectCalls(s3);
    assert.equal(gets.length, 1);
    assert.equal(gets[0].input.Key, key);
    assert.equal(exists.calls.length, 0);

    const arrayKey = key.split("/");
    const arrayResponse = await download(arrayKey);
    assert.equal(arrayResponse.statusCode, 200);
    assert.equal(getObjectCalls(s3)[1].input.Key, key);
  } finally {
    s3.restore();
    exists.restore();
  }
});

test("downloadFile keeps header sanitization and optional headers", async () => {
  await load();
  const body = Buffer.from("plain");
  const s3 = installS3({
    getObject: () => ({ body, name: 'a"b\\c.pdf' }),
  });
  try {
    const key = `users/${USER_A}/workflow-files/${WORKFLOW_ID}/3/${randomUUID()}-x.pdf`;
    const response = await download(key);

    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["Content-Disposition"], 'inline; filename="abc.pdf"');
    assert.equal(response.headers["X-Content-Type-Options"], "nosniff");
    assert.equal(response.headers["Content-Type"], undefined);
  } finally {
    s3.restore();
  }
});

test("downloadFile serves owned legacy keys after a matching exists lookup", async () => {
  await load();
  const body = Buffer.from("legacy");
  const s3 = installS3({ getObject: () => ({ body, contentType: "text/plain", name: "x.txt" }) });
  try {
    const cases: Array<{
      model: ExistsCall["model"];
      key: string;
      docId: string;
    }> = [
      { model: "workflow", key: `workflow-files/${WORKFLOW_ID}/3`, docId: WORKFLOW_ID },
      { model: "chatbot", key: `chatbot-files/${CHATBOT_ID}/file.txt`, docId: CHATBOT_ID },
      {
        model: "assistant",
        key: `assistant-files/${ASSISTANT_ID}/file.txt`,
        docId: ASSISTANT_ID,
      },
    ];

    for (const item of cases) {
      const exists = installExists({ [item.model]: true });
      try {
        const response = await download(item.key);
        assert.equal(response.statusCode, 200, item.key);
        assert.equal(response.sent, true, item.key);
        assert.deepEqual(response.body, body, item.key);
        assert.equal(response.headers["X-Content-Type-Options"], "nosniff", item.key);
        assert.deepEqual(exists.calls, [
          {
            model: item.model,
            filter: { _id: item.docId, authorId: USER_A },
          },
        ]);
      } finally {
        exists.restore();
      }
    }
    const gets = getObjectCalls(s3);
    assert.equal(gets.length, 3);
    assert.deepEqual(
      gets.map((call) => call.input.Key),
      cases.map((item) => item.key)
    );
  } finally {
    s3.restore();
  }
});

test("downloadFile maps a missing S3 object to the fixed 404 message", async () => {
  await load();
  const exists = installExists();
  const s3 = installS3({
    getObject: () => new Error("NoSuchKey: leaked key detail"),
  });
  try {
    const key = `users/${USER_A}/workflow-files/${WORKFLOW_ID}/3/${randomUUID()}-missing.pdf`;
    const response = await download(key);

    assert.equal(response.statusCode, 404);
    assert.deepEqual(response.body, { message: "File not found" });
    const serialized = JSON.stringify(response.body);
    assert.equal(serialized.includes("NoSuchKey"), false);
    assert.equal(serialized.includes(key), false);
    assert.equal(exists.calls.length, 0);
  } finally {
    s3.restore();
    exists.restore();
  }
});

test("FileUploadExecutor writes distinct owner-prefixed keys with unchanged outputs", async () => {
  await load();
  process.env.API_BASE_URL = "https://api.example.test/";
  const s3 = installS3();
  const { context, uploadExecutor } = cached!;
  try {
    const file = makeFile();
    const makeContext = () => {
      const ctx = new context.ExecutionContext();
      ctx.workflowId = WORKFLOW_ID;
      ctx.userId = USER_A;
      ctx.executionId = EXECUTION_ID;
      ctx.uploadedFile = file;
      return ctx;
    };
    const executor = new uploadExecutor.FileUploadExecutor();
    const node = makeNode(3);

    const first = await executor.execute(node, {}, makeContext());
    const second = await executor.execute(node, {}, makeContext());

    const firstKey = first.outputs.key as string;
    const secondKey = second.outputs.key as string;
    const pattern = new RegExp(
      `^users/${USER_A}/workflow-files/${WORKFLOW_ID}/3/[0-9a-f-]{36}-my report_\\.pdf$`
    );
    assert.match(firstKey, pattern);
    assert.match(secondKey, pattern);
    assert.notEqual(firstKey, secondKey);

    const expectedOutputs = (key: string) => ({
      url: `https://api.example.test/api/workflows/files/${key}`,
      key,
      name: "my report_.pdf",
      size: file.size,
      type: "application/pdf",
    });
    assert.deepEqual(first.outputs, expectedOutputs(firstKey));
    assert.deepEqual(second.outputs, expectedOutputs(secondKey));

    const puts = putObjectCalls(s3);
    assert.equal(puts.length, 2);
    assert.equal(puts[0].input.Key, firstKey);
    assert.equal(puts[1].input.Key, secondKey);
    assert.deepEqual(puts[0].input.Metadata, { originalname: "my report_.pdf" });

    const ctx = makeContext();
    const withContext = await new uploadExecutor.FileUploadExecutor().execute(node, {}, ctx);
    assert.equal(ctx.uploadedFiles.get(3), file);
    assert.match(withContext.outputs.key as string, pattern);

    const noOwner = makeContext();
    noOwner.userId = "";
    const putsBefore = putObjectCalls(s3).length;
    await assert.rejects(new uploadExecutor.FileUploadExecutor().execute(node, {}, noOwner), {
      message: "File owner is required",
    });
    assert.equal(putObjectCalls(s3).length, putsBefore);

    const noFile = makeContext();
    noFile.uploadedFile = null;
    await assert.rejects(new uploadExecutor.FileUploadExecutor().execute(node, {}, noFile), {
      message: "No se proporcionó un archivo. Subí un archivo al ejecutar el workflow.",
    });
  } finally {
    s3.restore();
  }
});

interface FakeFileRecord {
  key: string;
  name: string;
  type: string;
  size: number;
}

interface FakeOwnerDoc {
  _id: Types.ObjectId;
  files: FakeFileRecord[];
  saved: number;
  save: () => Promise<unknown>;
  toObject: () => Record<string, unknown>;
}

function makeOwnerDoc(id: string): FakeOwnerDoc {
  const doc: FakeOwnerDoc = {
    _id: new Types.ObjectId(id),
    files: [],
    saved: 0,
    async save() {
      doc.saved += 1;
      return doc;
    },
    toObject() {
      return { _id: doc._id, files: [...doc.files] };
    },
  };
  return doc;
}

function stubUserLookup(): { restore: () => void } {
  const restore = replaceProperty(cached!.User, "findById", () => ({
    select: () => ({ lean: async () => null }),
  }));
  return { restore };
}

test("ChatbotService.uploadFile stores distinct owner-prefixed keys with the same record shape", async () => {
  await load();
  const s3 = installS3();
  const chatbot = makeOwnerDoc(CHATBOT_ID);
  const restores: Array<() => void> = [];
  try {
    restores.push(replaceProperty(cached!.Chatbot, "findOne", async () => chatbot));
    restores.push(stubUserLookup().restore);

    const file = {
      buffer: Buffer.from(""),
      originalname: "notes?.txt",
      mimetype: "text/plain",
      size: 0,
    };
    const service = new cached!.chatbotService.ChatbotService();
    const first = await service.uploadFile(CHATBOT_ID, USER_A, file);
    const second = await service.uploadFile(CHATBOT_ID, USER_A, file);

    assert.equal(chatbot.saved, 2);
    assert.equal((first.files as FakeFileRecord[]).length, 1);
    assert.equal((second.files as FakeFileRecord[]).length, 2);

    const pattern = new RegExp(
      `^users/${USER_A}/chatbot-files/${CHATBOT_ID}/[0-9a-f-]{36}-notes_\\.txt$`
    );
    const keys = chatbot.files.map((record) => record.key);
    assert.equal(keys.length, 2);
    for (const key of keys) {
      assert.match(key, pattern);
    }
    assert.notEqual(keys[0], keys[1]);
    assert.deepEqual(Object.keys(chatbot.files[0]), ["key", "name", "type", "size"]);
    assert.deepEqual(chatbot.files[0], {
      key: keys[0],
      name: "notes_.txt",
      type: "text/plain",
      size: 0,
    });

    const puts = putObjectCalls(s3);
    assert.equal(puts.length, 2);
    assert.equal(puts[0].input.Key, keys[0]);
    assert.deepEqual(puts[0].input.Metadata, { originalname: "notes_.txt" });

    const putsBefore = puts.length;
    await assert.rejects(service.uploadFile(CHATBOT_ID, "", file), {
      message: "File owner is required",
    });
    assert.equal(putObjectCalls(s3).length, putsBefore);
  } finally {
    restores.reverse().forEach((restore) => restore());
    s3.restore();
  }
});

test("AssistantService.uploadFile stores distinct owner-prefixed keys with the same record shape", async () => {
  await load();
  const s3 = installS3();
  const assistant = makeOwnerDoc(ASSISTANT_ID);
  const restores: Array<() => void> = [];
  try {
    restores.push(replaceProperty(cached!.Assistant, "findOne", async () => assistant));
    restores.push(stubUserLookup().restore);

    const file = {
      buffer: Buffer.from(""),
      originalname: "spec?.md",
      mimetype: "text/markdown",
      size: 0,
    };
    const service = new cached!.assistantService.AssistantService();
    const first = await service.uploadFile(ASSISTANT_ID, USER_A, file);
    const second = await service.uploadFile(ASSISTANT_ID, USER_A, file);

    assert.equal(assistant.saved, 2);
    assert.equal((first.files as FakeFileRecord[]).length, 1);
    assert.equal((second.files as FakeFileRecord[]).length, 2);

    const pattern = new RegExp(
      `^users/${USER_A}/assistant-files/${ASSISTANT_ID}/[0-9a-f-]{36}-spec_\\.md$`
    );
    const keys = assistant.files.map((record) => record.key);
    assert.equal(keys.length, 2);
    for (const key of keys) {
      assert.match(key, pattern);
    }
    assert.notEqual(keys[0], keys[1]);
    assert.deepEqual(Object.keys(assistant.files[0]), ["key", "name", "type", "size"]);
    assert.deepEqual(assistant.files[0], {
      key: keys[0],
      name: "spec_.md",
      type: "text/markdown",
      size: 0,
    });

    const puts = putObjectCalls(s3);
    assert.equal(puts.length, 2);
    assert.equal(puts[0].input.Key, keys[0]);

    const putsBefore = puts.length;
    await assert.rejects(service.uploadFile(ASSISTANT_ID, "", file), {
      message: "File owner is required",
    });
    assert.equal(putObjectCalls(s3).length, putsBefore);
  } finally {
    restores.reverse().forEach((restore) => restore());
    s3.restore();
  }
});

test("FileParserExecutor resolves root and /api file urls for in-memory buffers and S3 keys", async () => {
  await load();
  const { context, parserExecutor, keys } = cached!;
  const s3 = installS3({
    getObject: () => ({
      body: Buffer.from("from s3 legacy"),
      contentType: "text/plain",
      name: "legacy.txt",
    }),
  });
  try {
    const node = makeNode(7);
    const uploaded = {
      buffer: Buffer.from("hello from memory"),
      originalname: "mem.txt",
      mimetype: "text/plain",
      size: 17,
    };
    const ctx = new context.ExecutionContext();
    ctx.userId = USER_A;
    ctx.workflowId = WORKFLOW_ID;
    ctx.uploadedFiles.set(7, uploaded);

    const newKey = keys.buildWorkflowFileKey(USER_A, WORKFLOW_ID, 7, `${randomUUID()}-mem.txt`);
    const executor = new parserExecutor.FileParserExecutor();
    for (const fileUrl of [
      `https://api.flowix.lat/workflows/files/${newKey}`,
      `http://localhost:8000/api/workflows/files/${newKey}`,
    ]) {
      const memoryResult = await executor.execute(node, { url: fileUrl }, ctx);
      assert.equal(memoryResult.outputs.text, "hello from memory", fileUrl);
      assert.equal(memoryResult.outputs.format, "text", fileUrl);
      assert.equal(getObjectCalls(s3).length, 0, fileUrl);
    }

    const legacyKey = `workflow-files/${WORKFLOW_ID}/7`;
    let expectedGets = 0;
    for (const fileUrl of [
      `https://api.flowix.lat/workflows/files/${legacyKey}`,
      `http://localhost:8000/api/workflows/files/${legacyKey}`,
    ]) {
      const legacyResult = await executor.execute(node, { url: fileUrl }, ctx);
      assert.equal(legacyResult.outputs.text, "from s3 legacy", fileUrl);
      assert.equal(legacyResult.outputs.format, "text", fileUrl);
      expectedGets += 1;
      const gets = getObjectCalls(s3);
      assert.equal(gets.length, expectedGets, fileUrl);
      assert.equal(gets[gets.length - 1].input.Key, legacyKey, fileUrl);
    }
  } finally {
    s3.restore();
  }
});
