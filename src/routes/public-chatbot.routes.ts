import { Request, Response, Router } from "express";
import multer from "multer";
import {
  PUBLIC_CHAT_UNAVAILABLE_MESSAGE,
  chatbotChatService,
} from "../services/chatbot-chat.service";
import { buildEmbedScript } from "../chatbot-widget";
import { parseFileBuffer } from "../utils/fileParser";
import { User } from "../models/User";
import { Chatbot } from "../models/Chatbot";
import { PublicChatbotUnauthorizedError } from "../errors";
import { API_PREFIX } from "../api-prefix";
import { getApiBaseUrl } from "../utils/apiBaseUrl";
import {
  chatbotConfigRateLimiter,
  chatbotMessagesRateLimiter,
  chatbotUploadRateLimiter,
} from "../middleware/rateLimit";
import {
  normalizeAvatarUrl,
  normalizeChatbotPosition,
  normalizePrimaryColor,
} from "../chatbot-validation";
import { logServerError } from "../utils/errorLog";

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

function sendPublicChatbotError(
  res: Response,
  error: unknown,
  fallbackMessage: string,
  status: number,
  handler: string
): void {
  if (error instanceof PublicChatbotUnauthorizedError) {
    res.status(401).json({ message: error.message });
    return;
  }
  if (error instanceof Error && error.message === "Dominio no permitido") {
    res.status(status).json({ message: error.message });
    return;
  }
  logServerError(handler, error);
  res.status(status).json({ message: fallbackMessage });
}

router.get("/:chatbotId/embed.js", async (req, res) => {
  try {
    const { chatbotId } = req.params;
    const chatbot = await Chatbot.findById(chatbotId).select("_id").lean();
    if (!chatbot) {
      res.status(404).send(`console.error("Chatbot not found");`);
      return;
    }

    const script = buildEmbedScript({
      apiUrl: getApiBaseUrl() + API_PREFIX,
      chatbotId,
    });
    res.setHeader("Content-Type", "application/javascript");
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.send(script);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load embed";
    res.status(500).send(`console.error(${JSON.stringify(message)});`);
  }
});

export async function getPublicChatbotConfig(req: Request, res: Response): Promise<void> {
  try {
    const chatbot = await chatbotChatService.validatePublicChatbot(
      req.params.chatbotId,
      req.query.token,
      req.headers.origin,
      req.headers.referer
    );

    const avatarUrl = normalizeAvatarUrl(chatbot.avatarUrl);
    res.json({
      chatbot: {
        name: chatbot.name,
        ...(avatarUrl !== undefined ? { avatarUrl } : {}),
        welcomeMessage: chatbot.welcomeMessage,
        placeholder: chatbot.placeholder,
        primaryColor: normalizePrimaryColor(chatbot.primaryColor),
        position: normalizeChatbotPosition(chatbot.position),
        autoOpen: chatbot.autoOpen,
        showPoweredBy: chatbot.showPoweredBy,
        allowFileUpload: chatbot.allowFileUpload,
      },
    });
  } catch (error) {
    sendPublicChatbotError(res, error, "Failed to load chatbot", 403, "getPublicChatbotConfig");
  }
}

router.get("/:chatbotId/config", chatbotConfigRateLimiter, getPublicChatbotConfig);

export async function uploadPublicChatbotFile(req: Request, res: Response): Promise<void> {
  try {
    const chatbot = await chatbotChatService.validatePublicChatbot(
      req.params.chatbotId,
      req.body?.token,
      req.headers.origin,
      req.headers.referer
    );

    if (!req.file) {
      res.status(400).json({ message: "No file uploaded" });
      return;
    }

    if (!chatbot.allowFileUpload) {
      res.status(403).json({ message: "Este chatbot no permite subir archivos" });
      return;
    }

    const owner = await User.findById(chatbot.authorId).select("puterToken").lean();
    const parsed = await parseFileBuffer(
      req.file.buffer,
      req.file.originalname,
      req.file.mimetype,
      owner?.puterToken ?? null
    );

    res.json({
      name: req.file.originalname,
      text: parsed.text,
      format: parsed.format,
    });
  } catch (error) {
    sendPublicChatbotError(res, error, "Failed to upload file", 400, "uploadPublicChatbotFile");
  }
}

router.post(
  "/:chatbotId/upload",
  chatbotUploadRateLimiter,
  upload.single("file"),
  uploadPublicChatbotFile
);

export async function sendPublicChatbotMessage(req: Request, res: Response): Promise<void> {
  try {
    const chatbot = await chatbotChatService.validatePublicChatbot(
      req.params.chatbotId,
      req.body?.token,
      req.headers.origin,
      req.headers.referer
    );

    const content = req.body?.content;
    if (typeof content !== "string" || !content.trim()) {
      res.status(400).json({ message: "Token y content son requeridos" });
      return;
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");

    const sendEvent = (event: string, data: unknown): void => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const text = await chatbotChatService.sendMessage(
        chatbot,
        { content: content.trim(), history: req.body?.history },
        {
          onContentDelta: (delta) => sendEvent("content.delta", { delta }),
          onToolStart: (name) => sendEvent("tool.started", { name }),
        }
      );

      sendEvent("message.completed", { content: text });
      sendEvent("done", {});
    } catch (error) {
      logServerError("sendPublicChatbotMessage", error);
      sendEvent("error", { message: PUBLIC_CHAT_UNAVAILABLE_MESSAGE });
    }

    res.end();
  } catch (error) {
    sendPublicChatbotError(res, error, "Failed to send message", 400, "sendPublicChatbotMessage");
  }
}

router.post("/:chatbotId/messages", chatbotMessagesRateLimiter, sendPublicChatbotMessage);

export default router;
