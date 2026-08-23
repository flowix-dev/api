import { IWorkflowNode } from "../../interfaces/WorkflowNode";
import { INodeExecutor, ExecutorResult } from "./registry";
import { ExecutionContext } from "../execution/ExecutionContext";

export class SetVariableExecutor implements INodeExecutor {
  async execute(
    _node: IWorkflowNode,
    inputs: Record<string, unknown>,
    context?: ExecutionContext
  ): Promise<ExecutorResult> {
    const key = String(inputs.variable ?? "").trim();
    if (!key) {
      throw new Error("variable es requerido");
    }

    let value = inputs.value ?? null;
    const type = String(inputs.type ?? "string");

    if (value !== null) {
      if (type === "number") {
        value = Number(value);
      } else if (type === "boolean") {
        value = Boolean(value);
      } else if (type === "object") {
        if (typeof value === "string") {
          try {
            value = JSON.parse(value);
          } catch {
            throw new Error("value no es un JSON válido");
          }
        }
      }
    }

    context?.variables.set(key, value);
    return {
      outputs: {
        key,
        value,
      },
    };
  }
}

export class GetVariableExecutor implements INodeExecutor {
  async execute(
    _node: IWorkflowNode,
    inputs: Record<string, unknown>,
    context?: ExecutionContext
  ): Promise<ExecutorResult> {
    const key = String(inputs.variable ?? "").trim();
    if (!key) {
      throw new Error("variable es requerido");
    }
    const value = context?.variables.get(key) ?? null;
    return {
      outputs: {
        value,
      },
    };
  }
}
