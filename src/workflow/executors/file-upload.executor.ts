import { randomUUID } from "node:crypto";
import { IWorkflowNode } from "../../interfaces/WorkflowNode";
import { INodeExecutor, ExecutorResult } from "./registry";
import { ExecutionContext } from "../execution/ExecutionContext";
import { ensureWorkflowFilesBucket, putWorkflowFile } from "../../utils/fileStorage";
import { buildWorkflowFileKey } from "../../utils/fileKeys";
import { getApiBaseUrl } from "../../utils/apiBaseUrl";
import { API_PREFIX } from "../../api-prefix";

export class FileUploadExecutor implements INodeExecutor {
  async execute(
    node: IWorkflowNode,
    _inputs: Record<string, unknown>,
    context?: ExecutionContext
  ): Promise<ExecutorResult> {
    if (!context?.uploadedFile) {
      throw new Error("No se proporcionó un archivo. Subí un archivo al ejecutar el workflow.");
    }

    const file = context.uploadedFile;
    const safeName = file.originalname.replace(/[^\w.\- ]/g, "_");
    const key = buildWorkflowFileKey(
      context.userId,
      context.workflowId,
      node.id,
      `${randomUUID()}-${safeName}`
    );
    const url = `${getApiBaseUrl()}${API_PREFIX}/workflows/files/${key}`;

    await ensureWorkflowFilesBucket();
    context.uploadedFiles.set(node.id, file);
    await putWorkflowFile(key, file.buffer, file.mimetype, {
      originalname: safeName,
    });

    return {
      outputs: {
        url,
        key,
        name: safeName,
        size: file.size,
        type: file.mimetype,
      },
    };
  }
}
