import { Router } from "express";
import authRoutes from "./routes/auth.routes";
import usersRoutes from "./routes/users.routes";
import workflowRoutes from "./routes/workflow.routes";
import executionRoutes from "./routes/execution.routes";
import nodeDefinitionsRoutes from "./routes/node-definitions.routes";
import chatRoutes from "./routes/chat.routes";
import modelRoutes from "./routes/model.routes";
import assistantRoutes from "./routes/assistant.routes";
import credentialRoutes from "./routes/credential.routes";
import webhookRoutes from "./routes/webhook.routes";
import workflowChatRoutes from "./routes/workflow-chat.routes";
import chatbotRoutes from "./routes/chatbot.routes";
import publicChatbotRoutes from "./routes/public-chatbot.routes";

export function createApiRouter(): Router {
  const router = Router();

  router.use("/auth", authRoutes);
  router.use("/users", usersRoutes);
  router.use("/workflows", workflowRoutes);
  router.use("/node-definitions", nodeDefinitionsRoutes);
  router.use("/executions", executionRoutes);
  router.use("/chats", chatRoutes);
  router.use("/models", modelRoutes);
  router.use("/assistants", assistantRoutes);
  router.use("/credentials", credentialRoutes);
  router.use("/webhooks", webhookRoutes);
  router.use("/workflow-chat", workflowChatRoutes);
  router.use("/chatbots", publicChatbotRoutes);
  router.use("/chatbots", chatbotRoutes);

  return router;
}
