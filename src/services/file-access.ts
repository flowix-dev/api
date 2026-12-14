import { NotFoundError } from "../errors";
import { Workflow } from "../models/Workflow";
import { Chatbot } from "../models/Chatbot";
import { Assistant } from "../models/Assistant";

const FILE_NOT_FOUND_MESSAGE = "File not found";
const OBJECT_ID_REGEX = /^[0-9a-f]{24}$/i;
const NODE_ID_REGEX = /^(0|[1-9][0-9]*)$/;
const OWNED_KINDS = new Set(["workflow-files", "chatbot-files", "assistant-files"]);

function deny(): never {
  throw new NotFoundError(FILE_NOT_FOUND_MESSAGE);
}

function hasControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function isSafeFileKey(key: unknown): key is string {
  if (typeof key !== "string" || key.length === 0 || key.length > 1024) {
    return false;
  }
  if (key.includes("\\") || hasControlChar(key)) {
    return false;
  }
  const segments = key.split("/");
  return segments.every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

async function assertLegacyAccess(segments: string[], userId: string): Promise<void> {
  const prefix = segments[0];
  const docId = segments[1];
  const hasShape =
    prefix === "workflow-files"
      ? segments.length === 3 && OBJECT_ID_REGEX.test(docId) && NODE_ID_REGEX.test(segments[2])
      : (prefix === "chatbot-files" || prefix === "assistant-files") &&
        segments.length >= 3 &&
        OBJECT_ID_REGEX.test(docId);

  if (!hasShape) {
    deny();
  }

  if (prefix === "workflow-files") {
    const owned = await Workflow.exists({ _id: docId, authorId: userId });
    if (!owned) {
      deny();
    }
    return;
  }

  if (prefix === "chatbot-files") {
    const owned = await Chatbot.exists({ _id: docId, authorId: userId });
    if (!owned) {
      deny();
    }
    return;
  }

  const owned = await Assistant.exists({ _id: docId, authorId: userId });
  if (!owned) {
    deny();
  }
}

export async function assertFileAccess(key: unknown, userId: unknown): Promise<void> {
  if (!isSafeFileKey(key) || typeof userId !== "string" || userId.length === 0) {
    deny();
  }

  const segments = key.split("/");
  if (segments[0] === "users") {
    const ownerId = segments[1];
    const kind = segments[2];
    const docId = segments[3];
    const rest = segments.slice(4);
    if (!OWNED_KINDS.has(kind) || !OBJECT_ID_REGEX.test(docId) || rest.length === 0) {
      deny();
    }
    if (ownerId !== userId) {
      deny();
    }
    return;
  }

  await assertLegacyAccess(segments, userId);
}
