import { IWorkflowNode } from "../../interfaces/WorkflowNode";
import { compileExpression } from "../expression";
import { INodeExecutor, ExecutorResult } from "./registry";

const OPERATIONS = ["push", "join", "filter", "map", "concat", "slice"];

export class ArrayOperationsExecutor implements INodeExecutor {
  async execute(_node: IWorkflowNode, inputs: Record<string, unknown>): Promise<ExecutorResult> {
    const operation = resolveOperation(inputs.operation);
    const raw = inputs.array;
    if (raw === undefined || raw === null) {
      throw new Error("array es requerido");
    }
    if (!Array.isArray(raw)) {
      throw new Error("array debe ser un array");
    }
    const array = raw;

    let result: unknown;
    switch (operation) {
      case "join": {
        const separator = String(inputs.separator ?? "");
        result = array.map((item) => String(item)).join(separator);
        break;
      }
      case "push":
        result = [...array, inputs.value];
        break;
      case "concat": {
        const other = inputs.value;
        result = Array.isArray(other) ? [...array, ...other] : [...array, other];
        break;
      }
      case "slice": {
        const start = Number(inputs.start ?? 0);
        const end =
          inputs.end === undefined || inputs.end === null || inputs.end === ""
            ? undefined
            : Number(inputs.end);
        if (!Number.isFinite(start) || (end !== undefined && !Number.isFinite(end))) {
          throw new Error("start y end deben ser números");
        }
        result = array.slice(start, end);
        break;
      }
      case "filter": {
        const expression = readExpression(inputs.expression, "filter");
        const compiled = compileExpression(expression);
        result = array.filter((item, index) => Boolean(compiled.evaluate({ item, index, array })));
        break;
      }
      case "map": {
        const expression = readExpression(inputs.expression, "map");
        const compiled = compileExpression(expression);
        result = array.map((item, index) => {
          const value = compiled.evaluate({ item, index, array });
          return value === undefined ? null : value;
        });
        break;
      }
      default:
        result = [...array, inputs.value];
    }

    return { outputs: { ...inputs, result } };
  }
}

function resolveOperation(value: unknown): string {
  if (value === undefined || value === null || value === "") {
    return "push";
  }
  const operation = String(value);
  if (!OPERATIONS.includes(operation)) {
    throw new Error(
      `Operación inválida: ${operation}. Valores permitidos: ${OPERATIONS.join(", ")}.`
    );
  }
  return operation;
}

function readExpression(value: unknown, operation: "filter" | "map"): string {
  const expression = String(value ?? "").trim();
  if (!expression) {
    throw new Error(`expression es requerido para ${operation}`);
  }
  return expression;
}
