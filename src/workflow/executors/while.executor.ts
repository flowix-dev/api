import { IWorkflowNode } from "../../interfaces/WorkflowNode";
import { INodeExecutor, ExecutorResult } from "./registry";
import { ExecutionContext } from "../execution/ExecutionContext";

export class WhileExecutor implements INodeExecutor {
  async execute(
    _node: IWorkflowNode,
    inputs: Record<string, unknown>,
    _context?: ExecutionContext
  ): Promise<ExecutorResult> {
    const condition = Boolean(inputs.condition);

    return {
      outputs: {
        condition,
        shouldContinue: condition,
      },
      skipEdges: condition ? ["false"] : ["true"],
    };
  }
}
