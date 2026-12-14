import { Request, Response } from "express";
import { workflowChatService } from "../services/workflow-chat.service";
import { logServerError } from "../utils/errorLog";

const INSUFFICIENT_FUNDS_MESSAGE =
  "No tenés créditos disponibles en Puter. Añadí créditos en puter.com para poder usar el asistente.";
const SEND_MESSAGE_ERROR = "Failed to send message";

export class WorkflowChatController {
  private sendEvent(res: Response, event: string, data: unknown): void {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  async getHistory(req: Request, res: Response): Promise<void> {
    try {
      const workflowId = req.params.workflowId as string;
      const userId = req.user?.userId;

      if (!userId) {
        res.status(401).json({ message: "Unauthorized" });
        return;
      }

      const messages = await workflowChatService.getHistory(workflowId, userId);
      res.json({ messages });
    } catch (error) {
      logServerError("getHistory", error);
      res.status(400).json({ message: "Failed to get chat history" });
    }
  }

  async sendMessage(req: Request, res: Response): Promise<void> {
    try {
      const workflowId = req.params.workflowId as string;
      const { content } = req.body;
      const userId = req.user?.userId;

      if (!userId) {
        res.status(401).json({ message: "Unauthorized" });
        return;
      }

      if (!content?.trim()) {
        res.status(400).json({ message: "Content is required" });
        return;
      }

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");

      const message = await workflowChatService.sendMessage(workflowId, userId, content.trim(), {
        onUserMessage: (msg) => {
          this.sendEvent(res, "message.started", {
            _id: msg._id,
            role: msg.role,
            content: msg.content,
          });
        },
        onContentDelta: (delta) => {
          this.sendEvent(res, "content.delta", { delta });
        },
        onToolStart: (call) => {
          this.sendEvent(res, "tool.started", {
            id: call.id,
            name: call.name,
            arguments: call.arguments,
          });
        },
        onToolEnd: (call) => {
          this.sendEvent(res, "tool.finished", {
            id: call.id,
            name: call.name,
            output: call.output,
            error: call.error,
            status: call.status,
          });
        },
        onAssistantMessage: (msg) => {
          this.sendEvent(res, "message.completed", {
            _id: msg._id,
            role: msg.role,
            content: msg.content,
            toolCalls: msg.toolCalls,
          });
        },
        onWorkflowSwitched: (newWorkflowId) => {
          this.sendEvent(res, "workflow.switched", { workflowId: newWorkflowId });
        },
        onWorkflowUpdated: (updatedId) => {
          this.sendEvent(res, "workflow.updated", { workflowId: updatedId });
        },
      });

      this.sendEvent(res, "done", { _id: message._id });
      res.end();
    } catch (error) {
      logServerError("sendMessage", error);
      const raw = error instanceof Error ? JSON.stringify(error) : String(error);
      const message = /insufficient_funds|no usage left|insufficient funds/i.test(raw)
        ? INSUFFICIENT_FUNDS_MESSAGE
        : SEND_MESSAGE_ERROR;
      if (res.headersSent) {
        this.sendEvent(res, "message.completed", {
          _id: `error-${Date.now()}`,
          role: "assistant",
          content: message,
          toolCalls: [],
        });
        this.sendEvent(res, "done", {});
        res.end();
      } else {
        res.status(400).json({ message });
      }
    }
  }
}

export const workflowChatController = new WorkflowChatController();
