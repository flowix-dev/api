import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { IWorkflowNode } from "../../interfaces/WorkflowNode";
import { INodeExecutor, ExecutorResult } from "./registry";
import { ExecutionContext } from "../execution/ExecutionContext";
import { WorkflowExecution } from "../../models/WorkflowExecution";
import { IWebhookWait } from "../../interfaces/WorkflowExecution";
import { API_PREFIX } from "../../api-prefix";
import { getApiBaseUrl } from "../../utils/apiBaseUrl";

const TOKEN_REGEX = /^([0-9a-f]{64})\.([0-9a-f]{64})$/;
const WORKFLOW_ID_REGEX = /^[0-9a-f]{24}$/;
const NODE_ID_REGEX = /^(0|[1-9][0-9]*)$/;
const moduleRandomSecret = randomBytes(32);

export type WebhookWaitResolution = "invalid-token" | "not-waiting" | "resolved";

interface PendingWebhook {
  workflowId: string;
  nodeId: number;
  nonce: string;
  url: string;
  resolve: (data: unknown) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
}

interface MintedToken {
  nonce: string;
  token: string;
}

const pendingWebhooks = new Map<string, PendingWebhook>();

function masterSecret(): Buffer {
  const configured = process.env.WEBHOOK_WAIT_SECRET?.trim();
  return configured ? Buffer.from(configured, "utf8") : moduleRandomSecret;
}

function perWorkflowKey(workflowId: string): Buffer {
  return createHmac("sha256", masterSecret()).update(`webhook-wait:${workflowId}`).digest();
}

function signWait(workflowId: string, nodeId: number, nonce: string): Buffer {
  return createHmac("sha256", perWorkflowKey(workflowId))
    .update(`${workflowId}:${nodeId}:${nonce}`)
    .digest();
}

function mintToken(workflowId: string, nodeId: number): MintedToken {
  const nonce = randomBytes(32).toString("hex");
  const signature = signWait(workflowId, nodeId, nonce).toString("hex");
  return { nonce, token: `${nonce}.${signature}` };
}

export function createWebhookWaitToken(workflowId: string, nodeId: number): string {
  return mintToken(workflowId, nodeId).token;
}

interface VerifiedToken {
  workflowId: string;
  nodeId: number;
  nonce: string;
}

function verifyWebhookWaitToken(
  workflowId: unknown,
  nodeId: unknown,
  token: unknown
): VerifiedToken | null {
  if (typeof workflowId !== "string" || typeof nodeId !== "string" || typeof token !== "string") {
    return null;
  }
  if (!WORKFLOW_ID_REGEX.test(workflowId) || !NODE_ID_REGEX.test(nodeId)) {
    return null;
  }
  const match = TOKEN_REGEX.exec(token);
  if (!match) {
    return null;
  }
  const parsedNodeId = Number(nodeId);
  if (!Number.isSafeInteger(parsedNodeId)) {
    return null;
  }
  const nonce = match[1];
  const supplied = Buffer.from(match[2], "hex");
  const expected = signWait(workflowId, parsedNodeId, nonce);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return null;
  }
  return { workflowId, nodeId: parsedNodeId, nonce };
}

export function getPendingWebhookUrl(workflowId: string, nodeId: number, token: string): string {
  return `${getApiBaseUrl()}${API_PREFIX}/webhooks/${workflowId}/${nodeId}/wait?token=${token}`;
}

export function resolveWebhookWait(
  workflowId: unknown,
  nodeId: unknown,
  token: unknown,
  data: unknown
): WebhookWaitResolution {
  const verified = verifyWebhookWaitToken(workflowId, nodeId, token);
  if (!verified) {
    return "invalid-token";
  }

  const pending = pendingWebhooks.get(verified.nonce);
  if (
    !pending ||
    pending.workflowId !== verified.workflowId ||
    pending.nodeId !== verified.nodeId
  ) {
    return "not-waiting";
  }

  pendingWebhooks.delete(verified.nonce);
  clearTimeout(pending.timeout);
  pending.resolve(data);
  return "resolved";
}

async function persistWebhookWait(executionId: string, webhookWait: IWebhookWait): Promise<void> {
  if (!executionId) {
    return;
  }
  try {
    await WorkflowExecution.updateOne({ _id: executionId }, { $set: { webhookWait } });
  } catch (error: unknown) {
    console.error(
      "Failed to persist webhook wait:",
      error instanceof Error ? error.name : "UnknownError"
    );
  }
}

async function clearPersistedWebhookWait(executionId: string): Promise<void> {
  if (!executionId) {
    return;
  }
  try {
    await WorkflowExecution.updateOne({ _id: executionId }, { $unset: { webhookWait: 1 } });
  } catch (error: unknown) {
    console.error(
      "Failed to clear webhook wait:",
      error instanceof Error ? error.name : "UnknownError"
    );
  }
}

function parseWaitResult(value: unknown): unknown {
  if (typeof value !== "string") {
    return value;
  }
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

export class WebhookWaitExecutor implements INodeExecutor {
  async execute(
    node: IWorkflowNode,
    inputs: Record<string, unknown>,
    context?: ExecutionContext
  ): Promise<ExecutorResult> {
    if (!context) {
      throw new Error("ExecutionContext requerido para Webhook Wait");
    }

    const workflowId = context.workflowId;
    if (!WORKFLOW_ID_REGEX.test(workflowId) || !Number.isInteger(node.id) || node.id < 0) {
      throw new Error("Webhook Wait requiere un workflowId válido en el contexto");
    }

    const timeout = Number(inputs.timeout ?? 300);
    const timeoutMs = timeout * 1000;
    const executionId = context.executionId;
    const { nonce, token } = mintToken(workflowId, node.id);
    const url = getPendingWebhookUrl(workflowId, node.id, token);
    const expiresAt = new Date(Date.now() + timeoutMs);

    const waitPromise = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingWebhooks.delete(nonce);
        void clearPersistedWebhookWait(executionId);
        reject(new Error(`Webhook Wait timeout after ${timeout}s`));
      }, timeoutMs);

      pendingWebhooks.set(nonce, {
        workflowId,
        nodeId: node.id,
        nonce,
        url,
        resolve: (data: unknown) => {
          void clearPersistedWebhookWait(executionId);
          resolve(data);
        },
        reject,
        timeout: timer,
      });
    });

    void persistWebhookWait(executionId, { nodeId: node.id, url, expiresAt });

    const result = await waitPromise;
    const data = parseWaitResult(result);

    return {
      outputs: {
        data,
        receivedAt: new Date().toISOString(),
      },
    };
  }
}
