import { HydratedDocument, Types } from "mongoose";
import { NotFoundError } from "../errors";
import { IWorkflowExecution } from "../interfaces/WorkflowExecution";
import { Workflow } from "../models/Workflow";
import { WorkflowExecution } from "../models/WorkflowExecution";

export const EXECUTION_NOT_FOUND_MESSAGE = "Execution not found";

/**
 * Fields an execution exposes about its owner. `workflowSnapshot.authorId` is
 * deliberately not part of the ownership decision: the snapshot is caller-writable
 * data copied at run time, while `triggeredBy` and the live workflow `authorId`
 * are authoritative.
 */
export interface ExecutionOwnershipFields {
  triggeredBy?: unknown;
  workflowId?: unknown;
}

/** Normalizes an ObjectId, populated document or id string to a comparable string. */
function normalizeId(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (value instanceof Types.ObjectId) {
    return value.toString();
  }
  if (typeof value === "object") {
    const nested = (value as { _id?: unknown })._id;
    if (nested !== undefined && nested !== value) {
      return normalizeId(nested);
    }
  }
  return null;
}

/** True when both values refer to the same id. `null`/`undefined` never match. */
export function idsMatch(a: unknown, b: unknown): boolean {
  const left = normalizeId(a);
  const right = normalizeId(b);
  return left !== null && right !== null && left === right;
}

/**
 * Pure ownership predicate for an execution.
 *
 * Access is granted when the execution `triggeredBy` the caller or when the
 * owning `Workflow` document's `authorId` is the caller. A deleted workflow only
 * leaves `triggeredBy` as ownership evidence, which is enough when it matches.
 */
export function isExecutionOwner(
  execution: ExecutionOwnershipFields | null | undefined,
  workflowAuthorId: unknown,
  userId: unknown
): boolean {
  if (!execution) {
    return false;
  }
  const callerId = normalizeId(userId);
  if (!callerId) {
    return false;
  }
  if (idsMatch(execution.triggeredBy, callerId)) {
    return true;
  }
  if (!execution.workflowId) {
    return false;
  }
  return idsMatch(workflowAuthorId, callerId);
}

/** Returns an ObjectId for a valid id, or `null` without touching the database. */
export function parseObjectId(value: unknown): Types.ObjectId | null {
  if (value instanceof Types.ObjectId) {
    return value;
  }
  if (typeof value === "string" && Types.ObjectId.isValid(value)) {
    return new Types.ObjectId(value);
  }
  return null;
}

export function isValidObjectId(value: unknown): boolean {
  return parseObjectId(value) !== null;
}

/**
 * Resolves an execution for a caller and enforces ownership.
 *
 * Missing, foreign and malformed ids all throw the same `NotFoundError` with the
 * same message, and malformed ids are rejected before any Mongoose query so they
 * can never surface a cast error.
 */
export async function assertExecutionAccess(
  executionId: unknown,
  userId: unknown
): Promise<HydratedDocument<IWorkflowExecution>> {
  const id = parseObjectId(executionId);
  const callerId = normalizeId(userId);
  if (!id || !callerId) {
    throw new NotFoundError(EXECUTION_NOT_FOUND_MESSAGE);
  }

  const execution = await WorkflowExecution.findById(id);
  if (!execution) {
    throw new NotFoundError(EXECUTION_NOT_FOUND_MESSAGE);
  }

  // `triggeredBy` is authoritative on its own, so a deleted workflow does not
  // revoke the triggering user's access.
  if (idsMatch(execution.triggeredBy, callerId)) {
    return execution;
  }

  if (!execution.workflowId) {
    throw new NotFoundError(EXECUTION_NOT_FOUND_MESSAGE);
  }

  const workflow = await Workflow.findById(execution.workflowId).select("authorId").lean();
  if (!isExecutionOwner(execution, workflow?.authorId, callerId)) {
    throw new NotFoundError(EXECUTION_NOT_FOUND_MESSAGE);
  }

  return execution;
}
