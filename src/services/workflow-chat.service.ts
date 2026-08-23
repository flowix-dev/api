import { Types } from "mongoose";
import { Workflow } from "../models/Workflow";
import { NodeDefinition } from "../models/NodeDefinition";
import { WorkflowChatMessage } from "../models/WorkflowChatMessage";
import type { IWorkflowChatMessage, IWorkflowChatToolCall } from "../interfaces/WorkflowChat";
import type {
  ConverseContentBlock,
  ConverseMessage,
  ConverseStreamParams,
  ConverseTool,
  StreamedToolUse,
} from "../chat/types";
import { converse as puterConverse, streamConverse as puterStreamConverse } from "../chat/puter";
import { DEFAULT_MODEL_ID, getModelInfo } from "../chat/models";
import { User } from "../models/User";
import { buildConverseTool } from "../chat/tools";
import { executorRegistry } from "../workflow/executors/registry";
import { ExecutionContext } from "../workflow/execution/ExecutionContext";

const MAX_TOOL_ITERATIONS = 10;

export interface WorkflowChatEventSink {
  onUserMessage?: (message: IWorkflowChatMessage) => void;
  onContentDelta?: (text: string) => void;
  onToolStart?: (call: IWorkflowChatToolCall) => void;
  onToolEnd?: (call: IWorkflowChatToolCall) => void;
  onAssistantMessage?: (message: IWorkflowChatMessage) => void;
  onWorkflowSwitched?: (workflowId: string) => void;
  onWorkflowUpdated?: (workflowId: string) => void;
}

const META_TOOLS: ConverseTool[] = [
  {
    toolSpec: {
      name: "get_workflow",
      description: "Obtiene el workflow actual completo con todos sus nodos y edges.",
      inputSchema: { json: { type: "object", properties: {} } },
    },
  },
  {
    toolSpec: {
      name: "list_node_definitions",
      description:
        "Consulta la base de datos de nodos disponibles. Opcional: pasá 'q' para filtrar por nombre, categoría o fnKey y devolver solo los nodos que coinciden.",
      inputSchema: {
        json: {
          type: "object",
          properties: {
            q: {
              type: "string",
              description: "Filtro de búsqueda por nombre/categoría/fnKey (opcional)",
            },
          },
        },
      },
    },
  },
];

function buildToolResult(toolUseId: string, data: unknown): ConverseContentBlock {
  return {
    toolResult: {
      toolUseId,
      content: [{ json: data }],
    },
  };
}

function buildToolError(toolUseId: string, message: string): ConverseContentBlock {
  return {
    toolResult: {
      toolUseId,
      content: [{ text: `Error: ${message}` }],
      status: "error",
    },
  };
}

export class WorkflowChatService {
  async sendMessage(
    workflowId: string,
    userId: string,
    content: string,
    sink: WorkflowChatEventSink
  ): Promise<IWorkflowChatMessage> {
    const workflow = await Workflow.findOne({
      _id: workflowId,
      authorId: userId,
    }).lean();

    if (!workflow) {
      throw new Error("Workflow not found");
    }

    const userMessage = await WorkflowChatMessage.create({
      workflowId: new Types.ObjectId(workflowId),
      authorId: new Types.ObjectId(userId),
      role: "user",
      content,
      toolCalls: [],
    });
    sink.onUserMessage?.(userMessage);

    const nodeDefinitions = await NodeDefinition.find().sort({ category: 1, name: 1 });

    const allowedFnKeys = new Set(["edit.workflow", "list.workflows"]);
    const nodeTools = nodeDefinitions
      .filter((def) => allowedFnKeys.has(def.fnKey))
      .map((def) => buildConverseTool(def));
    const tools = [...META_TOOLS, ...nodeTools];
    const system = this.buildSystemPrompt(workflow, nodeDefinitions);

    const history = await WorkflowChatMessage.find({
      workflowId: new Types.ObjectId(workflowId),
    })
      .sort({ createdAt: 1 })
      .lean();

    const messages = this.buildConversation(history);

    const user = await User.findById(userId).select("puterToken").lean();
    const puterToken = user?.puterToken ?? null;

    let finalText = "";
    const finalToolCalls: IWorkflowChatToolCall[] = [];
    const modelAvailable = puterToken !== null;

    const modelInfo = getModelInfo(DEFAULT_MODEL_ID)!;

    const currentWorkflow = JSON.parse(JSON.stringify(workflow)) as {
      _id: unknown;
      nodes: Array<Record<string, unknown>>;
      edges: Array<Record<string, unknown>>;
    };

    for (let iteration = 0; iteration < MAX_TOOL_ITERATIONS; iteration++) {
      if (!modelAvailable) {
        finalText = "El modelo de IA no está disponible. Conectá Puter desde la configuración.";
        sink.onContentDelta?.(finalText);
        break;
      }

      let text: string;
      let toolUses: StreamedToolUse[];
      const modelParams: ConverseStreamParams = {
        modelId: modelInfo.modelId,
        system,
        messages,
        tools,
        maxTokens: 2048,
        temperature: 0.3,
      };

      try {
        ({ text, toolUses } = await puterStreamConverse(puterToken!, modelParams, (delta) =>
          sink.onContentDelta?.(delta)
        ));
      } catch (error) {
        const errMessage = error instanceof Error ? error.message : String(error);
        const isStreamingToolUseUnsupported =
          /tool use/i.test(errMessage) && /streaming/i.test(errMessage);

        if (isStreamingToolUseUnsupported) {
          const result = await puterConverse(puterToken!, modelParams);
          text = result.text;
          toolUses = result.toolUses;
          if (text) {
            sink.onContentDelta?.(text);
          }
        } else {
          throw error;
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
        assistantBlocks.push({
          toolUse: {
            toolUseId: toolUse.id,
            name: toolUse.name,
            input: toolUse.input,
          },
        });

        const toolCall: IWorkflowChatToolCall = {
          id: toolUse.id,
          name: toolUse.name,
          arguments: toolUse.input,
          status: "completed",
        };
        sink.onToolStart?.(toolCall);

        try {
          const result = await this.executeTool(
            toolUse.name,
            toolUse.input,
            currentWorkflow,
            workflowId,
            userId,
            nodeDefinitions,
            sink
          );

          toolCall.output = result;
          finalToolCalls.push(toolCall);
          sink.onToolEnd?.(toolCall);
          toolResultBlocks.push(buildToolResult(toolUse.id, result));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          toolCall.error = message;
          toolCall.status = "failed";
          finalToolCalls.push(toolCall);
          sink.onToolEnd?.(toolCall);
          toolResultBlocks.push(buildToolError(toolUse.id, message));
        }
      }

      messages.push({ role: "assistant", content: assistantBlocks });
      messages.push({ role: "user", content: toolResultBlocks });
    }

    let replyText = finalText;
    if (!replyText.trim()) {
      const edits = finalToolCalls.filter(
        (t) => t.name.includes("edit_workflow") || t.name.includes("create_workflow")
      );
      replyText =
        edits.length > 0
          ? `Listo, actualicé el workflow. Podés ver los cambios en el editor.`
          : finalToolCalls.length > 0
            ? `Listo, ejecuté las herramientas necesarias. ¿Querés que haga algo más?`
            : `¿En qué más te puedo ayudar?`;
      sink.onContentDelta?.(replyText);
    }

    const assistantMessage = await WorkflowChatMessage.create({
      workflowId: new Types.ObjectId(workflowId),
      authorId: new Types.ObjectId(userId),
      role: "assistant",
      content: replyText,
      toolCalls: finalToolCalls,
    });
    sink.onAssistantMessage?.(assistantMessage);

    return assistantMessage;
  }

  async getHistory(workflowId: string, userId: string): Promise<IWorkflowChatMessage[]> {
    const workflow = await Workflow.findOne({
      _id: workflowId,
      authorId: userId,
    }).lean();

    if (!workflow) {
      throw new Error("Workflow not found");
    }

    return WorkflowChatMessage.find({
      workflowId: new Types.ObjectId(workflowId),
    })
      .sort({ createdAt: 1 })
      .lean();
  }

  private async executeTool(
    toolName: string,
    inputs: Record<string, unknown>,
    workflow: {
      _id: unknown;
      nodes: Array<Record<string, unknown>>;
      edges: Array<Record<string, unknown>>;
    },
    workflowId: string,
    userId: string,
    nodeDefinitions: Array<{
      _id: unknown;
      fnKey: string;
      name: string;
      category: string;
      description?: string;
      inputs: Array<{ key: string; type: string; required?: boolean; description?: string }>;
      outputs: Array<{ key: string; type: string; description?: string }>;
    }>,
    sink: WorkflowChatEventSink
  ): Promise<unknown> {
    if (toolName === "get_workflow") {
      return { nodes: workflow.nodes, edges: workflow.edges };
    }

    if (toolName === "list_node_definitions") {
      const q = String(inputs.q ?? "")
        .trim()
        .toLowerCase();
      const filtered = q
        ? nodeDefinitions.filter((def) => {
            const text =
              `${def.name} ${def.fnKey} ${def.category} ${def.description ?? ""}`.toLowerCase();
            return text.includes(q);
          })
        : nodeDefinitions;
      return filtered.map((def) => ({
        _id: def._id,
        fnKey: def.fnKey,
        name: def.name,
        category: def.category,
        description: def.description,
        inputs: def.inputs.map((p) => ({
          key: p.key,
          type: p.type,
          required: p.required,
          description: p.description,
        })),
        outputs: def.outputs.map((p) => ({
          key: p.key,
          type: p.type,
          description: p.description,
        })),
      }));
    }

    const fnKey =
      nodeDefinitions.find((def) => {
        const generatedName = `tool_${def.fnKey.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
        return generatedName === toolName;
      })?.fnKey ?? toolName;

    if (!executorRegistry.hasExecutor(fnKey)) {
      throw new Error(`Unknown tool: ${toolName}`);
    }

    const executor = executorRegistry.getExecutor(fnKey);
    const context = new ExecutionContext();
    context.workflowId = workflowId;
    context.userId = userId;

    const result = await executor.execute(
      {
        id: 0,
        nodeDefinitionId: new Types.ObjectId(),
        disabled: false,
        x: 0,
        y: 0,
        w: 0,
        h: 0,
        inputs,
      } as never,
      inputs,
      context
    );

    if (fnKey === "edit.workflow") {
      sink.onWorkflowUpdated?.(String(inputs.workflowId ?? workflowId));
    }

    return result.outputs;
  }

  private buildConversation(history: IWorkflowChatMessage[]): ConverseMessage[] {
    const messages: ConverseMessage[] = [];
    for (const message of history) {
      if (message.role === "user") {
        messages.push({ role: "user", content: [{ text: message.content }] });
      } else {
        messages.push({ role: "assistant", content: [{ text: message.content }] });
      }
    }
    return messages;
  }

  private buildSystemPrompt(
    workflow: { nodes: unknown[]; edges: unknown[] },
    nodeDefinitions: Array<{
      _id: unknown;
      fnKey: string;
      name: string;
      category: string;
      description?: string;
    }>
  ): string {
    const nodes = workflow.nodes as Array<{
      id: number;
      nodeDefinitionId: unknown;
      name: string;
      x: number;
      y: number;
    }>;
    const edges = workflow.edges as Array<{
      sourceNodeId: number;
      sourceKey: string;
      targetNodeId: number;
      targetKey: string;
    }>;

    const nodesSummary = nodes
      .map((n) => {
        const def = nodeDefinitions.find((d) => String(d._id) === String(n.nodeDefinitionId));
        return `  - ID: ${n.id}, Nombre: "${n.name}", Tipo: ${def?.fnKey ?? "unknown"}, Posición: (${n.x}, ${n.y})`;
      })
      .join("\n");

    const edgesSummary = edges
      .map((e) => {
        const sourceNode = nodes.find((n) => n.id === e.sourceNodeId);
        const targetNode = nodes.find((n) => n.id === e.targetNodeId);
        return `  - ${sourceNode?.name ?? e.sourceNodeId}.${e.sourceKey} → ${targetNode?.name ?? e.targetNodeId}.${e.targetKey}`;
      })
      .join("\n");

    return [
      "Sos el asistente de Flowix para workflows. Tu trabajo es ayudar al usuario a crear y modificar workflows.",
      "",
      "TOOLS:",
      "- get_workflow: ver workflow actual",
      "- list_node_definitions: consultá acá qué nodos existen, qué hace cada uno y sus inputs/outputs. NO asumas los IDs de nodos ni sus fields sin consultar esta tool.",
      "- tool_edit_workflow: editar workflow (workflowId, nodes, edges) - nodes/edges son arrays completos",
      "- tool_list_workflows: listar workflows",
      "",
      "FLUJO: cuando el usuario pida crear/editar un workflow, primero llamá list_node_definitions para saber el nodeDefinitionId exacto de los nodos a usar, y get_workflow para ver el estado actual. Después edit_workflow.",
      "SIEMPRE respondé al usuario en texto con un resumen de lo que hiciste.",
      "",
      "FORMATO NODES para edit (ejemplo):",
      JSON.stringify(
        [
          {
            id: 1,
            nodeDefinitionId: "ID_DE_GMAIL_TRIGGER",
            name: "Gmail Trigger",
            x: 100,
            y: 100,
            w: 200,
            h: 80,
            disabled: false,
            inputs: { credentials: "gmail" },
          },
        ],
        null,
        2
      ),
      "FORMATO EDGES: { sourceNodeId: 1, sourceKey: 'from', targetNodeId: 2, targetKey: 'text' }",
      "IMPORTANTE: id es number incremental, nodeDefinitionId es el _id real de list_node_definitions, x/y son numbers, inputs es objeto.",
      "",
      "Estructura actual del workflow:",
      `- Nodos (${nodes.length}):\n${nodesSummary || "  (vacío)"}`,
      `- Conexiones (${edges.length}):\n${edgesSummary || "  (ninguna)"}`,
    ].join("\n");
  }
}

export const workflowChatService = new WorkflowChatService();
