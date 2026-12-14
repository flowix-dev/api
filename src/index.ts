import "dotenv/config";
import http from "http";
import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import mongoose from "mongoose";
import { API_PREFIX } from "./api-prefix";
import { createApiRouter } from "./api-router";
import "./workflow/executors/index";
import { connectRedis, disconnectRedis, redisHealth } from "./utils/redis";
import { applyMongooseOptions } from "./utils/mongooseOptions";
import { validateProductionConfig } from "./utils/config";
import { createSocketServer, wireWorkflowEvents } from "./socket";
import { workflowService } from "./services/workflow.service";
import { workflowScheduler } from "./workflow/WorkflowScheduler";
import { emailTriggerManager } from "./workflow/EmailTriggerManager";

process.on("uncaughtException", (error) => {
  console.error("[process] Uncaught exception (non-fatal):", error);
});

const app = express();
const server = http.createServer(app);
const PORT = process.env.PORT || 8000;
const MONGODB_URI = process.env.MONGODB_URI || "mongodb://localhost:27017/flowix";

applyMongooseOptions();

app.use(cors({ origin: process.env.CORS_ORIGIN || "http://localhost:3000", credentials: true }));
app.use(`${API_PREFIX}/webhooks/whatsapp`, express.raw({ type: "*/*" }));
app.use(express.json());
app.use(cookieParser());

app.use(API_PREFIX, createApiRouter());

app.get("/health", async (_req, res) => {
  const redisStatus = await redisHealth();
  res.json({
    status: "ok",
    timestamp: new Date().toISOString(),
    redis: redisStatus,
  });
});

async function start(): Promise<void> {
  try {
    validateProductionConfig(process.env);
    await mongoose.connect(MONGODB_URI);
    console.log("Connected to MongoDB");

    await connectRedis();

    createSocketServer(server);
    wireWorkflowEvents(workflowService.events);
    console.log("Socket.io initialized");

    workflowScheduler.start();
    console.log("Workflow scheduler started");

    emailTriggerManager.start();
    console.log("Email trigger manager started");

    server.listen(PORT, () => {
      console.log(`Server running on http://localhost:${PORT}`);
    });
  } catch (error) {
    console.error("Failed to start server:", error);
    process.exit(1);
  }
}

async function shutdown(): Promise<void> {
  try {
    workflowScheduler.stop();
    emailTriggerManager.stop();
    await disconnectRedis();
    await mongoose.disconnect();
    process.exit(0);
  } catch (error) {
    console.error("Error during shutdown:", error);
    process.exit(1);
  }
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

start();

export default app;
