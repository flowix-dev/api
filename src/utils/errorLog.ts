export function logServerError(handler: string, error: unknown): void {
  if (error instanceof Error) {
    const stack = error.stack ? `\n${error.stack}` : "";
    console.error(`[${handler}] ${error.name}: ${error.message}${stack}`);
    return;
  }
  console.error(`[${handler}] ${String(error)}`);
}
