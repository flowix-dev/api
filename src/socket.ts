import { Server as HttpServer } from "http";
import { Server, Socket } from "socket.io";
import { verifyAccessToken, isValidTokenPayload, TokenPayload } from "./utils/jwt";
import { loadActiveAccessPayload } from "./middleware/auth";
import { IWorkflowEventEmitter } from "./workflow/execution/WorkflowEventEmitter";
import { assertExecutionAccess, EXECUTION_NOT_FOUND_MESSAGE } from "./services/execution-access";

const CORS_ORIGIN = process.env.CORS_ORIGIN || "http://localhost:3000";

let io: Server | null = null;

interface AuthenticatedSocket extends Socket {
  userId: string;
}

/** Minimal socket surface the execution subscription needs, so it can be tested. */
export interface ExecutionSubscriptionSocket {
  userId: string;
  join: (room: string) => unknown;
  emit: (event: string, payload: unknown) => unknown;
}

function roomForExecution(executionId: unknown): string {
  return `execution:${typeof executionId === "string" ? executionId : String(executionId)}`;
}

/**
 * Joins the caller to `execution:<id>` only after the shared ownership helper
 * confirms access. A foreign, missing or malformed id joins nothing and emits a
 * generic `execution:error` to that socket; every rejection is caught so it can
 * never become an unhandled rejection.
 */
export async function subscribeToExecution(
  socket: ExecutionSubscriptionSocket,
  executionId: unknown
): Promise<void> {
  const room = roomForExecution(executionId);
  try {
    await assertExecutionAccess(executionId, socket.userId);
    await socket.join(room);
  } catch {
    socket.emit("execution:error", {
      executionId: typeof executionId === "string" ? executionId : String(executionId),
      message: EXECUTION_NOT_FOUND_MESSAGE,
    });
  }
}

function readAccessTokenFromCookie(cookieHeader?: string): string | undefined {
  if (!cookieHeader) return undefined;
  const match = cookieHeader.match(/(?:^|;\s*)accessToken=([^;]+)/);
  return match?.[1];
}

export async function authenticateSocketToken(token: string): Promise<TokenPayload> {
  try {
    const payload = verifyAccessToken(token);
    if (!isValidTokenPayload(payload)) {
      throw new Error("Invalid or expired token");
    }
    const active = await loadActiveAccessPayload(payload);
    if (!active) {
      throw new Error("Invalid or expired token");
    }
    return active;
  } catch {
    throw new Error("Invalid or expired token");
  }
}

export function createSocketServer(httpServer: HttpServer): Server {
  io = new Server(httpServer, {
    cors: { origin: CORS_ORIGIN, credentials: true },
  });

  io.use((socket: Socket, next) => {
    const token =
      socket.handshake.auth?.token ||
      socket.handshake.query?.token ||
      readAccessTokenFromCookie(socket.handshake.headers.cookie);
    if (!token) {
      return next(new Error("Authentication required"));
    }
    authenticateSocketToken(token as string)
      .then((payload) => {
        (socket as AuthenticatedSocket).userId = payload.userId;
        next();
      })
      .catch(() => {
        next(new Error("Invalid or expired token"));
      });
  });

  io.on("connection", (socket: Socket) => {
    socket.on("subscribe:execution", (executionId: string) => {
      void subscribeToExecution(
        socket as unknown as ExecutionSubscriptionSocket,
        executionId
      ).catch(() => {});
    });

    socket.on("unsubscribe:execution", (executionId: string) => {
      socket.leave(`execution:${executionId}`);
    });
  });

  return io;
}

export function getIO(): Server {
  if (!io) throw new Error("Socket.io not initialized");
  return io;
}

export function wireWorkflowEvents(events: IWorkflowEventEmitter): void {
  events.on("workflow.started", (payload) => {
    io?.to(`execution:${payload.executionId}`).emit("workflow.started", payload);
  });

  events.on("workflow.completed", (payload) => {
    io?.to(`execution:${payload.executionId}`).emit("workflow.completed", payload);
  });

  events.on("workflow.failed", (payload) => {
    io?.to(`execution:${payload.executionId}`).emit("workflow.failed", payload);
  });

  events.on("node.started", (payload) => {
    io?.to(`execution:${payload.executionId}`).emit("node.started", payload);
  });

  events.on("node.completed", (payload) => {
    io?.to(`execution:${payload.executionId}`).emit("node.completed", payload);
  });

  events.on("node.failed", (payload) => {
    io?.to(`execution:${payload.executionId}`).emit("node.failed", payload);
  });

  events.on("node.skipped", (payload) => {
    io?.to(`execution:${payload.executionId}`).emit("node.skipped", payload);
  });
}
