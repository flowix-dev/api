import { Request, Response, Router } from "express";
import mongoose from "mongoose";
import { workflowService } from "../services/workflow.service";
import { resolveWebhookWait } from "../workflow/executors/webhook-wait.executor";
import { verifyWebhookSignature } from "../middleware/webhook-auth";
import { verifyWhatsAppSignature } from "../middleware/whatsapp-signature";

interface WhatsAppValue {
  metadata?: { phone_number_id?: unknown };
}

interface WhatsAppChange {
  value?: WhatsAppValue;
}

interface WhatsAppEntry {
  changes?: WhatsAppChange[];
}

interface WhatsAppPayload extends Record<string, unknown> {
  object?: unknown;
  entry?: WhatsAppEntry[];
}

const router = Router();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function parseWhatsAppPayload(raw: unknown): WhatsAppPayload | null {
  if (!Buffer.isBuffer(raw)) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(raw.toString("utf8"));
    return isRecord(parsed) ? (parsed as WhatsAppPayload) : null;
  } catch {
    return null;
  }
}

async function dispatchWhatsAppWorkflows(payload: WhatsAppPayload): Promise<void> {
  if (payload.object !== "whatsapp_business_account") {
    return;
  }

  const { Workflow } = await import("../models/Workflow");
  const { NodeDefinition } = await import("../models/NodeDefinition");
  const value = payload.entry?.[0]?.changes?.[0]?.value;
  const incomingPhoneId = readString(value?.metadata?.phone_number_id) ?? "";

  const defs = await NodeDefinition.find({ fnKey: "whatsapp.trigger" }).lean();
  const ids = defs.map((definition) => definition._id.toString());
  const workflows = await Workflow.find({
    "nodes.nodeDefinitionId": mongoose.trusted({ $in: ids }),
  }).lean();

  for (const workflow of workflows) {
    const node = workflow.nodes.find((candidate) =>
      ids.includes(candidate.nodeDefinitionId.toString())
    );
    const phoneId = readString(node?.inputs.phoneNumberId);
    if (phoneId && incomingPhoneId && phoneId !== incomingPhoneId) continue;
    workflowService.runWebhookWorkflow(workflow._id.toString(), payload).catch(() => {});
  }
}

export async function handleWhatsAppVerification(req: Request, res: Response): Promise<void> {
  const mode = req.query["hub.mode"] as string;
  const token = req.query["hub.verify_token"] as string;
  const challenge = req.query["hub.challenge"] as string;
  if (mode === "subscribe" && token === process.env.WHATSAPP_VERIFY_TOKEN) {
    res.status(200).send(challenge);
    return;
  }
  res.sendStatus(403);
}

export async function handleWhatsAppWebhook(req: Request, res: Response): Promise<void> {
  try {
    const payload = parseWhatsAppPayload(req.body);
    if (payload) {
      await dispatchWhatsAppWorkflows(payload);
    }
    res.sendStatus(200);
  } catch {
    res.sendStatus(200);
  }
}

router.get("/whatsapp", handleWhatsAppVerification);

router.post("/whatsapp", verifyWhatsAppSignature, handleWhatsAppWebhook);

router.post("/:workflowId", verifyWebhookSignature, async (req, res) => {
  try {
    const body = req.body;
    const workflowId = req.params.workflowId as string;

    if (body.type === "url_verification" && body.challenge) {
      res.status(200).json({ challenge: body.challenge });
      return;
    }

    if (body.object === "whatsapp_business_account") {
      const entry = body.entry?.[0];
      const changes = entry?.changes?.[0];
      if (changes?.field === "messages") {
        const execution = await workflowService.runWebhookWorkflow(workflowId, body);
        res.status(202).json({
          message: "Workflow execution started",
          execution: {
            _id: execution._id,
            status: execution.status,
          },
        });
        return;
      }
    }

    const execution = await workflowService.runWebhookWorkflow(workflowId, body);
    res.status(202).json({
      message: "Workflow execution started",
      execution: {
        _id: execution._id,
        status: execution.status,
      },
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Failed to run workflow";
    res.status(400).json({ message });
  }
});

function readWaitToken(value: unknown): string | null {
  if (typeof value !== "string" || value.trim().length === 0) {
    return null;
  }
  return value;
}

export async function handleWebhookWait(req: Request, res: Response): Promise<void> {
  const token = readWaitToken(req.query.token);
  if (!token) {
    res.status(401).json({ message: "Missing webhook wait token" });
    return;
  }

  try {
    const outcome = resolveWebhookWait(req.params.workflowId, req.params.nodeId, token, req.body);

    if (outcome === "invalid-token") {
      res.status(401).json({ message: "Invalid webhook wait token" });
      return;
    }

    if (outcome === "not-waiting") {
      res.status(404).json({ message: "No pending webhook wait found" });
      return;
    }

    res.status(200).json({ message: "Event received" });
  } catch {
    res.status(500).json({ message: "Failed to resolve webhook" });
  }
}

router.post("/:workflowId/:nodeId/wait", handleWebhookWait);

export default router;
