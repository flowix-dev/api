const INVALID_FILENAME_CHARS = /[^A-Za-z0-9._ -]/g;

function requireOwnerId(ownerId: string): string {
  if (!ownerId || ownerId.trim().length === 0) {
    throw new Error("File owner is required");
  }
  return ownerId;
}

function sanitizeFileName(fileName: string): string {
  return fileName.replace(INVALID_FILENAME_CHARS, "_");
}

export function buildWorkflowFileKey(
  ownerId: string,
  workflowId: string,
  nodeId: number,
  fileName: string
): string {
  return `users/${requireOwnerId(ownerId)}/workflow-files/${workflowId}/${nodeId}/${sanitizeFileName(fileName)}`;
}

export function buildChatbotFileKey(ownerId: string, chatbotId: string, fileName: string): string {
  return `users/${requireOwnerId(ownerId)}/chatbot-files/${chatbotId}/${sanitizeFileName(fileName)}`;
}

export function buildAssistantFileKey(
  ownerId: string,
  assistantId: string,
  fileName: string
): string {
  return `users/${requireOwnerId(ownerId)}/assistant-files/${assistantId}/${sanitizeFileName(fileName)}`;
}
