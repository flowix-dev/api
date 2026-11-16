import { Types } from "mongoose";
import { IWorkflowNode } from "../../interfaces/WorkflowNode";
import { IWorkflowEdge } from "../../interfaces/WorkflowEdge";
import { INodeExecutor, ExecutorResult } from "./registry";
import { ExecutionContext } from "../execution/ExecutionContext";
import { Workflow } from "../../models/Workflow";
import { NodeDefinition } from "../../models/NodeDefinition";

export class EditWorkflowExecutor implements INodeExecutor {
  async execute(
    _node: IWorkflowNode,
    inputs: Record<string, unknown>,
    context?: ExecutionContext
  ): Promise<ExecutorResult> {
    if (!context?.userId) {
      throw new Error("No se pudo resolver el usuario");
    }

    const rawWorkflowId = String(inputs.workflowId ?? "").trim();
    if (!rawWorkflowId) {
      throw new Error("workflowId es requerido");
    }

    const workflow = await Workflow.findOne({
      _id: rawWorkflowId,
      authorId: context.userId,
    });

    if (!workflow) {
      throw new Error(`No se encontró el workflow "${rawWorkflowId}" para este usuario`);
    }

    const update: Record<string, unknown> = {};

    if (inputs.name !== undefined) {
      const name = String(inputs.name ?? "").trim();
      if (name) {
        update.name = name;
      }
    }

    if (inputs.nodes !== undefined) {
      let nodes = inputs.nodes;
      if (typeof nodes === "string") {
        try {
          nodes = JSON.parse(nodes);
        } catch {
          throw new Error("nodes debe ser un JSON válido");
        }
      }
      if (!Array.isArray(nodes)) {
        throw new Error("nodes debe ser un array");
      }
      update.nodes = await normalizeNodes(nodes as Record<string, unknown>[]);
    }

    if (inputs.edges !== undefined) {
      let edges = inputs.edges;
      if (typeof edges === "string") {
        try {
          edges = JSON.parse(edges);
        } catch {
          throw new Error("edges debe ser un JSON válido");
        }
      }
      if (!Array.isArray(edges)) {
        throw new Error("edges debe ser un array");
      }
      update.edges = normalizeEdges(edges as Record<string, unknown>[]);
    }

    if (Object.keys(update).length === 0) {
      throw new Error("Al menos uno de name, nodes o edges debe ser proporcionado");
    }

    const updated = await Workflow.findOneAndUpdate(
      { _id: rawWorkflowId, authorId: context.userId },
      { $set: update },
      { returnDocument: "after" }
    );

    if (!updated) {
      throw new Error("No se pudo actualizar el workflow");
    }

    const frontendUrl = process.env.FRONTEND_URL || "http://localhost:3000";

    return {
      outputs: {
        id: updated._id.toString(),
        url: `${frontendUrl}/workflows/${updated._id.toString()}`,
        name: updated.name,
        nodeCount: updated.nodes.length,
        edgeCount: updated.edges.length,
      },
    };
  }
}

async function normalizeNodes(rawNodes: Record<string, unknown>[]): Promise<IWorkflowNode[]> {
  const defs = await NodeDefinition.find().lean();
  const byName = new Map(defs.map((d) => [d.name.toLowerCase(), d]));
  const byTitle = new Map<string, (typeof defs)[number]>();
  for (const def of defs) {
    for (const title of [def.title?.en, def.title?.es]) {
      if (title) byTitle.set(title.toLowerCase(), def);
    }
  }
  const byFnKey = new Map(defs.map((d) => [d.fnKey.toLowerCase(), d]));
  return rawNodes.map((n, idx) => {
    const rawId = n.id as string | number | undefined;
    let id: number;
    if (typeof rawId === "number") id = rawId;
    else if (typeof rawId === "string" && /^\d+$/.test(rawId)) id = parseInt(rawId, 10);
    else id = idx + 1;
    let nodeDefinitionId = String(n.nodeDefinitionId ?? "");
    if (!Types.ObjectId.isValid(nodeDefinitionId)) {
      const key = String(n.nodeDefinitionId ?? n.type ?? "").toLowerCase();
      const found = byName.get(key) ?? byTitle.get(key) ?? byFnKey.get(key);
      if (found) nodeDefinitionId = found._id.toString();
    }
    let x = typeof n.x === "number" ? n.x : 100 + idx * 220;
    let y = typeof n.y === "number" ? n.y : 100 + idx * 80;
    if (Array.isArray(n.position) && n.position.length >= 2) {
      x = Number(n.position[0]) || x;
      y = Number(n.position[1]) || y;
    }
    return {
      id,
      nodeDefinitionId: nodeDefinitionId as unknown as typeof n.nodeDefinitionId,
      name: String(n.name ?? n.type ?? `Node ${id}`),
      disabled: false,
      x,
      y,
      w: (n.w as number) ?? 200,
      h: (n.h as number) ?? 80,
      inputs: (n.inputs as Record<string, unknown>) ?? {},
    } as unknown as IWorkflowNode;
  });
}

function normalizeEdges(rawEdges: Record<string, unknown>[]): IWorkflowEdge[] {
  return rawEdges.map((e) => ({
    sourceNodeId: Number(e.sourceNodeId ?? e.source ?? 0),
    sourceKey: String(e.sourceKey ?? e.source ?? "default"),
    targetNodeId: Number(e.targetNodeId ?? e.target ?? 0),
    targetKey: String(e.targetKey ?? e.target ?? "default"),
  })) as unknown as IWorkflowEdge[];
}
