import crypto from "crypto";
import { Chatbot } from "../models/Chatbot";
import { NodeDefinition } from "../models/NodeDefinition";
import { User } from "../models/User";
import mongoose from "mongoose";
import { IChatbot } from "../interfaces/Chatbot";
import { INodeDefinition } from "../interfaces/NodeDefinition";
import { IWorkflowNode } from "../interfaces/WorkflowNode";
import { executorRegistry } from "../workflow/executors";
import { ExecutionContext } from "../workflow/execution/ExecutionContext";
import type {
  ConverseContentBlock,
  ConverseMessage,
  ConverseStreamParams,
  StreamedToolUse,
  StreamResult,
} from "../chat/types";
import { streamConverse } from "../chat/puter";
import { getModelInfo, DEFAULT_MODEL_ID } from "../chat/models";
import { buildConverseTool, buildToolName } from "../chat/tools";
import { resolveLocalizedText } from "../utils/localizedText";
import { PublicChatbotUnauthorizedError } from "../errors";
import { readPublicChatbotId, readPublicToken, tokenMatches } from "./public-chatbot-token";
import { evaluateDomainAllowlist } from "./chatbot-domains";
import { getRedisIfReady } from "../utils/redis";
import {
  MemoryRateLimitStore,
  RateLimitHit,
  RateLimitStore,
  RedisRateLimitStore,
} from "../utils/rateLimitStore";
import { logServerError } from "../utils/errorLog";

export const MAX_HISTORY_MESSAGES = 10;
export const MAX_HISTORY_BYTES = 8192;
export const MAX_TOOL_ITERATIONS = 3;
export const MAX_TOKENS = 1024;
export const DAILY_MODEL_CALL_LIMIT = 100;
export const BUDGET_WINDOW_MS = 86_400_000;
export const PUBLIC_CHAT_UNAVAILABLE_MESSAGE =
  "El asistente no está disponible en este momento. Intentá de nuevo más tarde.";

export interface PublicChatEventSink {
  onContentDelta?: (text: string) => void;
  onToolStart?: (name: string) => void;
}

type ConverseFn = (token: string, params: ConverseStreamParams) => Promise<StreamResult>;

export interface ChatbotChatServiceDeps {
  streamConverse?: typeof streamConverse;
  converse?: ConverseFn;
  budgetStore?: RateLimitStore;
  now?: () => number;
}

interface PublicChatMessageInput {
  content: string;
  history?: unknown;
}

interface NormalizedHistoryEntry {
  role: "user" | "assistant";
  content: string;
}

async function loadConverse(token: string, params: ConverseStreamParams): Promise<StreamResult> {
  const { converse } = await import("../chat/puter");
  return converse(token, params);
}

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function isHistoryEntry(value: unknown): value is NormalizedHistoryEntry {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as { role?: unknown; content?: unknown };
  if (candidate.role !== "user" && candidate.role !== "assistant") {
    return false;
  }
  return typeof candidate.content === "string" && candidate.content.trim().length > 0;
}

function truncateUtf8(content: string, maxBytes: number): string {
  let bytes = 0;
  let result = "";
  for (const char of content) {
    const charBytes = Buffer.byteLength(char, "utf8");
    if (bytes + charBytes > maxBytes) {
      break;
    }
    result += char;
    bytes += charBytes;
  }
  return result;
}

export class ChatbotChatService {
  private readonly streamConverseFn: typeof streamConverse;
  private readonly converseFn: ConverseFn;
  private readonly budgetStore: RateLimitStore | null;
  private readonly now: () => number;
  private readonly fallbackBudgetStore = new MemoryRateLimitStore();

  constructor(deps: ChatbotChatServiceDeps = {}) {
    this.streamConverseFn = deps.streamConverse ?? streamConverse;
    this.converseFn = deps.converse ?? loadConverse;
    this.budgetStore = deps.budgetStore ?? null;
    this.now = deps.now ?? Date.now;
  }

  async validatePublicChatbot(
    chatbotId: unknown,
    rawToken: unknown,
    origin: unknown,
    referer?: unknown
  ): Promise<IChatbot> {
    const id = readPublicChatbotId(chatbotId);
    const token = readPublicToken(rawToken);
    const chatbot = await Chatbot.findById(id).lean();
    const matches = tokenMatches(token, chatbot?.publicToken ?? "");
    if (!chatbot || !matches) {
      throw new PublicChatbotUnauthorizedError();
    }

    if (
      chatbot.allowedDomains.length > 0 &&
      !evaluateDomainAllowlist(origin, referer, chatbot.allowedDomains)
    ) {
      throw new Error("Dominio no permitido");
    }

    return chatbot;
  }

  async sendMessage(
    chatbot: IChatbot,
    input: PublicChatMessageInput,
    sink: PublicChatEventSink
  ): Promise<string> {
    const modelInfo = getModelInfo(chatbot.model) ?? getModelInfo(DEFAULT_MODEL_ID)!;

    const owner = await User.findById(chatbot.authorId).select("puterToken").lean();
    if (!owner?.puterToken) {
      throw new Error("El dueño del chatbot no tiene Puter conectado");
    }

    const toolDefs = await this.buildTools(chatbot.tools.map((t) => t.fnKey));
    const tools = toolDefs.map(buildConverseTool);
    const system = this.buildSystemPrompt(chatbot, toolDefs);

    const messages = this.buildConversation(input);

    let finalText = "";
    for (let iteration = 0; iteration < MAX_TOOL_ITERATIONS; iteration++) {
      await this.reserveModelCall(chatbot._id.toString());

      const modelParams: ConverseStreamParams = {
        modelId: modelInfo.modelId,
        system,
        messages,
        tools,
        maxTokens: MAX_TOKENS,
        temperature: chatbot.temperature ?? 0.7,
      };

      let text: string;
      let toolUses: StreamedToolUse[];
      try {
        ({ text, toolUses } = await this.streamConverseFn(owner.puterToken, modelParams, (delta) =>
          sink.onContentDelta?.(delta)
        ));
      } catch (error) {
        const errMessage = error instanceof Error ? error.message : String(error);
        const isStreamingToolUseUnsupported =
          /tool use/i.test(errMessage) && /streaming/i.test(errMessage);
        if (!isStreamingToolUseUnsupported) {
          throw error;
        }
        const fallback = await this.converseFn(owner.puterToken, modelParams);
        text = fallback.text;
        toolUses = fallback.toolUses;
        if (text) {
          sink.onContentDelta?.(text);
        }
      }

      if (text) {
        finalText += text;
      }

      if (toolUses.length === 0) {
        break;
      }

      const assistantBlocks: ConverseContentBlock[] = [];
      const toolResultBlocks: ConverseContentBlock[] = [];

      for (const toolUse of toolUses) {
        const definition = toolDefs.find((def) => buildToolName(def.fnKey) === toolUse.name);
        assistantBlocks.push({
          toolUse: {
            toolUseId: toolUse.id,
            name: toolUse.name,
            input: toolUse.input,
          },
        });

        if (!definition) {
          toolResultBlocks.push({
            toolResult: {
              toolUseId: toolUse.id,
              content: [{ text: `Unknown tool: ${toolUse.name}` }],
              status: "error",
            },
          });
          continue;
        }

        sink.onToolStart?.(definition.name);
        try {
          const outputs = await this.executeTool(definition, toolUse.input, chatbot);
          toolResultBlocks.push({
            toolResult: {
              toolUseId: toolUse.id,
              content: [{ json: outputs }],
            },
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          toolResultBlocks.push({
            toolResult: {
              toolUseId: toolUse.id,
              content: [{ text: `Error: ${message}` }],
              status: "error",
            },
          });
        }
      }

      messages.push({ role: "assistant", content: assistantBlocks });
      messages.push({ role: "user", content: toolResultBlocks });
    }

    return finalText;
  }

  private resolveBudgetStore(): RateLimitStore {
    if (this.budgetStore) {
      return this.budgetStore;
    }
    const redis = getRedisIfReady();
    if (redis) {
      return new RedisRateLimitStore(redis);
    }
    return this.fallbackBudgetStore;
  }

  private async reserveModelCall(chatbotId: string): Promise<void> {
    const store = this.resolveBudgetStore();
    const key = `public-chat-budget:${sha256Hex(chatbotId)}`;
    let hit: RateLimitHit;
    try {
      hit = await store.hit(key, BUDGET_WINDOW_MS, this.now());
    } catch (error) {
      logServerError("chatbotChatService.reserveModelCall", error);
      const unavailable = new Error(PUBLIC_CHAT_UNAVAILABLE_MESSAGE);
      Object.assign(unavailable, { cause: error });
      throw unavailable;
    }
    if (hit.count > DAILY_MODEL_CALL_LIMIT) {
      throw new Error(PUBLIC_CHAT_UNAVAILABLE_MESSAGE);
    }
  }

  private normalizeHistory(raw: unknown): NormalizedHistoryEntry[] {
    if (!Array.isArray(raw)) {
      return [];
    }
    const recent = raw
      .filter(isHistoryEntry)
      .map((entry) => ({ role: entry.role, content: entry.content }))
      .slice(-MAX_HISTORY_MESSAGES);
    let totalBytes = recent.reduce(
      (sum, entry) => sum + Buffer.byteLength(entry.content, "utf8"),
      0
    );
    while (totalBytes > MAX_HISTORY_BYTES && recent.length > 1) {
      const removed = recent.shift()!;
      totalBytes -= Buffer.byteLength(removed.content, "utf8");
    }
    if (recent.length === 1 && totalBytes > MAX_HISTORY_BYTES) {
      return [
        {
          role: recent[0].role,
          content: truncateUtf8(recent[0].content, MAX_HISTORY_BYTES),
        },
      ];
    }
    return recent;
  }

  private async buildTools(fnKeys: string[]): Promise<INodeDefinition[]> {
    if (fnKeys.length === 0) {
      return [];
    }
    return NodeDefinition.find({
      fnKey: mongoose.trusted({ $in: fnKeys }),
      publicTool: true,
      scope: mongoose.trusted({ $in: ["chat", "all"] }),
    })
      .sort({ category: 1, name: 1 })
      .lean();
  }

  private async executeTool(
    definition: INodeDefinition,
    inputs: Record<string, unknown>,
    chatbot: IChatbot
  ): Promise<Record<string, unknown>> {
    const node: IWorkflowNode = {
      id: 0,
      nodeDefinitionId: definition._id,
      disabled: false,
      x: 0,
      y: 0,
      w: 200,
      h: 80,
      inputs,
    };
    const context = new ExecutionContext();
    context.userId = chatbot.authorId.toString();
    const executor = await executorRegistry.getExecutorForNode(node);
    const result = await executor.execute(node, inputs, context);
    return result.outputs;
  }

  private buildConversation(input: PublicChatMessageInput): ConverseMessage[] {
    const messages: ConverseMessage[] = [];

    for (const message of this.normalizeHistory(input.history)) {
      messages.push({ role: message.role, content: [{ text: message.content }] });
    }

    messages.push({ role: "user", content: [{ text: input.content }] });

    return messages;
  }

  private buildSystemPrompt(chatbot: IChatbot, toolDefinitions: INodeDefinition[]): string {
    const toolLines =
      toolDefinitions
        .map((def) => {
          const inputs =
            def.inputs
              .map(
                (input) =>
                  `${input.key}${input.required ? " (required)" : ""}${input.description ? `: ${resolveLocalizedText(input.description, "en")}` : ""}`
              )
              .join(", ") || "none";
          const outputs = def.outputs.map((output) => output.key).join(", ") || "none";
          return `- ${resolveLocalizedText(def.title, "en") || def.name} (${buildToolName(def.fnKey)}): inputs: ${inputs}; returns: ${outputs}`;
        })
        .join("\n") || "ninguna";

    return [chatbot.systemPrompt, "", "Herramientas disponibles:", toolLines].join("\n");
  }
}

export const chatbotChatService = new ChatbotChatService();
