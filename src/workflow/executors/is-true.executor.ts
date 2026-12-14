import { IWorkflowNode } from "../../interfaces/WorkflowNode";
import { INodeExecutor, ExecutorResult } from "./registry";

export class IsTrueExecutor implements INodeExecutor {
  async execute(_node: IWorkflowNode, inputs: Record<string, unknown>): Promise<ExecutorResult> {
    const value1 = inputs.value1;
    const value2 = inputs.value2;
    const operation = String(inputs.operation ?? "=");

    let result: boolean;
    switch (operation) {
      case "=":
        result = value1 === value2;
        break;
      case ">":
        result = Number(value1) > Number(value2);
        break;
      case "<":
        result = Number(value1) < Number(value2);
        break;
      case ">=":
        result = Number(value1) >= Number(value2);
        break;
      case "<=":
        result = Number(value1) <= Number(value2);
        break;
      case "!=":
        result = value1 !== value2;
        break;
      default:
        result = Boolean(value1);
    }

    return {
      outputs: {
        result,
      },
    };
  }
}

export class GateExecutor implements INodeExecutor {
  async execute(_node: IWorkflowNode, inputs: Record<string, unknown>): Promise<ExecutorResult> {
    return {
      outputs: {
        value: inputs.value ?? null,
      },
    };
  }
}
