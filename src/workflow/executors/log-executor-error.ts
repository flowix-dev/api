import { ExecutionContext } from "../execution/ExecutionContext";

export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message || error.name;
  }
  try {
    return String(error);
  } catch {
    return "Unknown error";
  }
}

function errorDetail(error: unknown): string {
  if (error instanceof Error && error.message) {
    return `${error.name}: ${error.message}`;
  }
  return errorMessage(error);
}

export function contextualError(prefix: string, error: unknown): Error {
  const wrapped = new Error(`${prefix}: ${errorMessage(error)}`) as Error & { cause?: unknown };
  wrapped.cause = error;
  return wrapped;
}

export function logExecutorError(
  scope: string,
  operation: string,
  context: ExecutionContext | undefined,
  error: unknown
): void {
  const parts = [`[${scope}] ${operation} failed`];
  if (context?.executionId) parts.push(`executionId=${context.executionId}`);
  if (context?.workflowId) parts.push(`workflowId=${context.workflowId}`);
  console.error(`${parts.join(" ")}: ${errorDetail(error)}`);
}
