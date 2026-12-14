import { Types } from "mongoose";
import { ExecutionStatus, NodeExecutionStatus, TriggerType } from "../types/ExecutionStatus";
import { IWorkflow } from "./Workflow";

export interface INodeExecution {
  nodeId: number;
  nodeName?: string;
  status: NodeExecutionStatus;
  startedAt?: Date;
  completedAt?: Date;
  duration?: number;
  inputData?: unknown;
  outputData?: unknown;
  error?: string;
  retryCount?: number;
}

export interface IWebhookWait {
  nodeId: number;
  url: string;
  expiresAt: Date;
}

export interface IWorkflowExecution {
  _id: Types.ObjectId;
  workflowId: Types.ObjectId;
  triggeredBy: Types.ObjectId;
  triggerType: TriggerType;
  status: ExecutionStatus;
  startedAt: Date;
  completedAt?: Date;
  duration?: number;
  error?: string;
  outputData?: unknown;
  webhookWait?: IWebhookWait;
  nodeExecutions: INodeExecution[];
  workflowSnapshot: Pick<IWorkflow, "name" | "authorId" | "nodes" | "edges">;
  createdAt: Date;
  updatedAt: Date;
}
