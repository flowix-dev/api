import mongoose, { HydratedDocument } from "mongoose";
import { IWorkflow } from "../../interfaces/Workflow";
import { IWorkflowEdge } from "../../interfaces/WorkflowEdge";
import { INodeExecution, IWorkflowExecution } from "../../interfaces/WorkflowExecution";
import { WorkflowExecution } from "../../models/WorkflowExecution";
import { Workflow } from "../../models/Workflow";
import { NodeDefinition } from "../../models/NodeDefinition";
import { ExecutionContext, UploadedFile } from "./ExecutionContext";
import { DependencyGraph } from "./DependencyGraph";
import { NodeExecutor } from "./NodeExecutor";
import { InputResolver } from "./InputResolver";
import { WorkflowEventEmitter, IWorkflowEventEmitter } from "./WorkflowEventEmitter";
import { NotFoundError } from "../../errors";
import { isValidObjectId } from "../../services/execution-access";

export const MAX_WHILE_ITERATIONS = 100;

export interface RunOptions {
  maxConcurrentNodes?: number;
  uploadedFile?: UploadedFile | null;
  puterToken?: string | null;
  triggerData?: unknown;
  childInputs?: Record<string, unknown> | null;
  maxWhileIterations?: number;
}

/**
 * Options for a user-facing run. `expectedOwnerId` is the id the caller already
 * proved access for; the runner filters the graph lookup by it instead of
 * re-fetching by id unchecked.
 */
export interface OwnedRunOptions extends RunOptions {
  expectedOwnerId: string;
}

const DEFAULT_OPTIONS: Required<RunOptions> = {
  maxConcurrentNodes: 10,
  uploadedFile: null,
  puterToken: null,
  triggerData: null,
  childInputs: null,
  maxWhileIterations: MAX_WHILE_ITERATIONS,
};

export class WorkflowRunner {
  private readonly eventEmitter: IWorkflowEventEmitter = new WorkflowEventEmitter();
  private readonly inputResolver = new InputResolver();
  private readonly nodeExecutor = new NodeExecutor(this.inputResolver, this.eventEmitter);
  private readonly runningContexts = new Map<string, ExecutionContext>();

  get events(): IWorkflowEventEmitter {
    return this.eventEmitter;
  }

  cancelExecution(executionId: string): boolean {
    const context = this.runningContexts.get(executionId);
    if (!context) {
      return false;
    }
    context.halt();
    return true;
  }

  /**
   * Loads the graph only when it belongs to `expectedOwnerId`. No unchecked
   * `Workflow.findById` on the run path: a foreign or missing id is reported as
   * not found before any execution document or node side effect.
   */
  private async loadOwnedWorkflow(
    workflowId: string,
    expectedOwnerId: string
  ): Promise<HydratedDocument<IWorkflow>> {
    if (!expectedOwnerId || !isValidObjectId(workflowId)) {
      throw new NotFoundError(`Workflow not found: ${workflowId}`);
    }

    const workflow = await Workflow.findOne({ _id: workflowId, authorId: expectedOwnerId });
    if (!workflow) {
      throw new NotFoundError(`Workflow not found: ${workflowId}`);
    }

    return workflow;
  }

  async runWorkflow(
    workflowId: string,
    triggeredBy: string,
    options: OwnedRunOptions
  ): Promise<IWorkflowExecution> {
    const { expectedOwnerId, ...runOptions } = options;
    const opts: Required<RunOptions> = { ...DEFAULT_OPTIONS, ...runOptions };

    const workflow = await this.loadOwnedWorkflow(workflowId, expectedOwnerId);

    const execution = await WorkflowExecution.create({
      workflowId: workflow._id,
      triggeredBy,
      triggerType: "manual",
      status: "running",
      startedAt: new Date(),
      workflowSnapshot: {
        name: workflow.name,
        authorId: workflow.authorId,
        nodes: workflow.nodes,
        edges: workflow.edges,
      },
      nodeExecutions: [],
    });

    const executionId = execution._id.toString();

    this.eventEmitter.emit("workflow.started", {
      executionId,
      workflowId,
    });

    this.executeAsync(workflow, execution, opts).catch((error) => {
      console.error(`Workflow execution ${executionId} failed:`, error);
    });

    return execution;
  }

  async runWorkflowAndWait(
    workflowId: string,
    triggeredBy: string,
    options: OwnedRunOptions
  ): Promise<IWorkflowExecution> {
    const { expectedOwnerId, ...runOptions } = options;
    const opts: Required<RunOptions> = { ...DEFAULT_OPTIONS, ...runOptions };

    const workflow = await this.loadOwnedWorkflow(workflowId, expectedOwnerId);

    const execution = await WorkflowExecution.create({
      workflowId: workflow._id,
      triggeredBy,
      triggerType: "child",
      status: "running",
      startedAt: new Date(),
      workflowSnapshot: {
        name: workflow.name,
        authorId: workflow.authorId,
        nodes: workflow.nodes,
        edges: workflow.edges,
      },
      nodeExecutions: [],
    });

    this.eventEmitter.emit("workflow.started", {
      executionId: execution._id.toString(),
      workflowId,
    });

    await this.executeAsync(workflow, execution, opts);

    const refreshed = await WorkflowExecution.findById(execution._id);
    if (!refreshed) {
      throw new Error(`Execution not found: ${execution._id}`);
    }
    return refreshed;
  }

  private async persistResolvedInputs(
    workflow: HydratedDocument<IWorkflow>,
    nodeExecutions: INodeExecution[]
  ): Promise<void> {
    const inputsById = new Map<number, Record<string, unknown>>();
    for (const nodeExec of nodeExecutions) {
      if (nodeExec.inputData) {
        inputsById.set(nodeExec.nodeId, nodeExec.inputData as Record<string, unknown>);
      }
    }
    if (inputsById.size === 0) {
      return;
    }

    // Reuse the document already loaded through the owner-scoped lookup. No
    // `Workflow.findById` here: the run path must never reload the graph
    // unchecked.
    const nodes = workflow.nodes.map((node) =>
      inputsById.has(node.id) ? { ...node, inputs: inputsById.get(node.id)! } : node
    );
    workflow.nodes = nodes as typeof workflow.nodes;
    await workflow.save();
  }

  private async executeAsync(
    workflow: HydratedDocument<IWorkflow>,
    execution: IWorkflowExecution,
    opts: Required<RunOptions>
  ): Promise<void> {
    const executionId = execution._id.toString();
    const context = new ExecutionContext();
    context.workflowId = execution.workflowId.toString();
    context.userId = execution.triggeredBy.toString();
    context.executionId = executionId;
    context.uploadedFile = opts.uploadedFile ?? null;
    context.puterToken = opts.puterToken ?? null;
    context.triggerData = opts.triggerData ?? null;
    context.childInputs = opts.childInputs ?? null;
    this.runningContexts.set(executionId, context);

    const graph = new DependencyGraph(workflow.nodes, workflow.edges);
    const nodeExecutions: INodeExecution[] = [];
    const semaphore = createSemaphore(opts.maxConcurrentNodes);

    const definitions = await NodeDefinition.find({
      _id: mongoose.trusted({ $in: workflow.nodes.map((node) => node.nodeDefinitionId) }),
    });
    const activationModeByNode = new Map<number, "all" | "any">();
    const fnKeyByNode = new Map<number, string>();
    for (const node of workflow.nodes) {
      const definition = definitions.find(
        (def) => def._id.toString() === node.nodeDefinitionId.toString()
      );
      activationModeByNode.set(node.id, definition?.activationMode === "any" ? "any" : "all");
      fnKeyByNode.set(node.id, definition?.fnKey ?? "");
    }

    const protectorIdByNode = new Map<number, number>();
    for (const node of workflow.nodes) {
      if (fnKeyByNode.get(node.id) !== "try.catch") {
        continue;
      }
      const graphNode = graph.getNode(node.id);
      if (!graphNode) {
        continue;
      }
      const tryStart = new Set<number>();
      const catchStart = new Set<number>();
      for (const edge of graphNode.outgoingEdges) {
        if (edge.sourceKey === "try") {
          tryStart.add(edge.targetNodeId);
        } else if (edge.sourceKey === "catch") {
          catchStart.add(edge.targetNodeId);
        }
      }
      const tryReachable = new Set<number>();
      for (const startId of tryStart) {
        tryReachable.add(startId);
        for (const reachableId of reachableAll(graph, startId)) {
          tryReachable.add(reachableId);
        }
      }
      const catchReachable = new Set<number>();
      for (const startId of catchStart) {
        catchReachable.add(startId);
        for (const reachableId of reachableAll(graph, startId)) {
          catchReachable.add(reachableId);
        }
      }
      for (const protectedId of tryReachable) {
        if (catchReachable.has(protectedId)) {
          continue;
        }
        protectorIdByNode.set(protectedId, node.id);
      }
    }

    try {
      const queue: number[] = [...graph.entryNodeIds];
      const processed = new Set<number>();
      const queued = new Set<number>();
      const abortedProtectors = new Set<number>();

      const enqueue = (nodeId: number) => {
        if (processed.has(nodeId) || queued.has(nodeId)) {
          return;
        }
        queued.add(nodeId);
        queue.push(nodeId);
      };

      const activateEdge = (edge: IWorkflowEdge) => {
        const child = graph.getNode(edge.targetNodeId);
        if (!child) {
          return;
        }
        if (activationModeByNode.get(edge.targetNodeId) === "any") {
          child.remainingDependencies = 0;
          enqueue(edge.targetNodeId);
        } else {
          child.remainingDependencies--;
          if (child.remainingDependencies <= 0) {
            enqueue(edge.targetNodeId);
          }
        }
      };

      const whileIterations = new Map<number, number>();
      const maxWhileIterations = resolveMaxWhileIterations(opts.maxWhileIterations);

      const handleProtectedFailure = (
        failedNodeId: number,
        failedExec: INodeExecution,
        protectorId: number | undefined
      ): void => {
        if (protectorId === undefined) {
          return;
        }
        abortedProtectors.add(protectorId);
        context.markCaught(failedNodeId);
        const protectorGraphNode = graph.getNode(protectorId);
        if (!protectorGraphNode) {
          return;
        }
        const currentOutputs = context.outputs.get(protectorId) ?? {};
        context.setOutput(protectorId, {
          ...currentOutputs,
          catch: failedExec.error ?? "Unknown error",
        });
        for (const edge of protectorGraphNode.outgoingEdges) {
          if (edge.sourceKey === "catch") {
            activateEdge(edge);
          }
        }
      };

      const getLoopBody = (whileId: number): Set<number> => {
        const whileNode = graph.getNode(whileId);
        if (!whileNode) return new Set<number>();

        const body = new Set<number>();

        const collectUpstream = (startId: number): Set<number> => {
          const res = new Set<number>([startId]);
          const stack = [startId];
          const seen = new Set<number>([startId]);
          while (stack.length) {
            const cur = stack.pop()!;
            const gn = graph.getNode(cur);
            if (!gn) continue;
            for (const e of gn.incomingEdges) {
              if (seen.has(e.sourceNodeId)) continue;
              seen.add(e.sourceNodeId);
              res.add(e.sourceNodeId);
              stack.push(e.sourceNodeId);
            }
          }
          return res;
        };

        const collectDownstream = (startId: number): Set<number> => {
          const res = new Set<number>([startId]);
          const stack = [startId];
          const seen = new Set<number>([startId]);
          while (stack.length) {
            const cur = stack.pop()!;
            const gn = graph.getNode(cur);
            if (!gn) continue;
            for (const e of gn.outgoingEdges) {
              if (e.targetNodeId === whileId) continue;
              if (seen.has(e.targetNodeId)) continue;
              seen.add(e.targetNodeId);
              res.add(e.targetNodeId);
              stack.push(e.targetNodeId);
            }
          }
          return res;
        };

        for (const e of whileNode.incomingEdges) {
          collectUpstream(e.sourceNodeId).forEach((n) => body.add(n));
        }
        for (const e of whileNode.outgoingEdges) {
          if (e.sourceKey === "true") {
            collectDownstream(e.targetNodeId).forEach((n) => body.add(n));
          }
        }

        return body;
      };

      const resetDependencies = (bodyIds: Set<number>) => {
        for (const gn of graph.nodesById.values()) {
          if (bodyIds.has(gn.node.id)) {
            let count = 0;
            for (const e of gn.incomingEdges) {
              if (bodyIds.has(e.sourceNodeId)) {
                count++;
              }
            }
            gn.remainingDependencies = count;
          }
        }
      };

      while (queue.length > 0) {
        const batch = queue.splice(0);

        await Promise.all(
          batch.map(async (nodeId) => {
            const fnKey = fnKeyByNode.get(nodeId);
            const isWhile = fnKey === "while";
            if (!isWhile) {
              if (processed.has(nodeId)) return;
              processed.add(nodeId);
            }
            queued.delete(nodeId);

            await semaphore.acquire();
            try {
              const graphNode = graph.getNode(nodeId);
              if (!graphNode) return;

              const protectorId = protectorIdByNode.get(nodeId);
              if (protectorId !== undefined && abortedProtectors.has(protectorId)) {
                nodeExecutions.push({
                  nodeId,
                  nodeName: graphNode.node.name,
                  status: "skipped",
                });
                return;
              }

              const nodeExec = await this.nodeExecutor.executeNode(graphNode, context, executionId);
              nodeExecutions.push(nodeExec);
              WorkflowExecution.findByIdAndUpdate(executionId, {
                $set: { nodeExecutions: [...nodeExecutions] },
              }).catch(() => {});

              if (nodeExec.status === "completed" || nodeExec.status === "skipped") {
                if (isWhile) {
                  const outputs = nodeExec.outputData as Record<string, unknown> | undefined;
                  const shouldContinue = outputs?.condition === true;
                  if (!shouldContinue) {
                    whileIterations.delete(nodeId);
                    for (const edge of graphNode.outgoingEdges) {
                      if (edge.sourceKey === "false") {
                        activateEdge(edge);
                      }
                    }
                  } else {
                    const iterations = whileIterations.get(nodeId) ?? 0;
                    if (iterations >= maxWhileIterations) {
                      const message = failWhileNodeExecution(nodeExec, nodeId, maxWhileIterations);
                      context.markFailed(nodeId);
                      this.eventEmitter.emit("node.failed", {
                        executionId,
                        nodeId,
                        nodeName: graphNode.node.name,
                        error: message,
                      });
                      handleProtectedFailure(nodeId, nodeExec, protectorId);
                    } else {
                      whileIterations.set(nodeId, iterations + 1);
                      const bodyNodes = getLoopBody(nodeId);
                      for (const bid of bodyNodes) {
                        processed.delete(bid);
                        queued.delete(bid);
                      }
                      resetDependencies(bodyNodes);
                      for (const bid of bodyNodes) {
                        enqueue(bid);
                      }
                      enqueue(nodeId);
                    }
                  }
                } else {
                  for (const edge of graphNode.outgoingEdges) {
                    if (context.isOutputInactive(nodeId, edge.sourceKey)) {
                      continue;
                    }
                    activateEdge(edge);
                  }
                }
              } else if (nodeExec.status === "failed") {
                handleProtectedFailure(nodeId, nodeExec, protectorId);
              }
            } finally {
              semaphore.release();
            }
          })
        );

        if (context.isHalted) {
          break;
        }
      }

      let finalStatus: string = "completed";
      for (const failedId of context.failed) {
        if (!context.isCaught(failedId)) {
          finalStatus = "failed";
          break;
        }
      }
      const completedAt = new Date();
      const duration = completedAt.getTime() - execution.startedAt.getTime();

      await this.persistResolvedInputs(workflow, nodeExecutions);

      const hasHaltValue = context.isHalted && context.haltValue !== undefined;
      await WorkflowExecution.findByIdAndUpdate(executionId, {
        $set: {
          status: finalStatus,
          completedAt,
          duration,
          error: finalStatus === "failed" ? "One or more nodes failed" : undefined,
          nodeExecutions,
          ...(hasHaltValue ? { outputData: context.haltValue } : {}),
        },
      });

      if (finalStatus === "completed") {
        this.eventEmitter.emit("workflow.completed", {
          executionId,
          duration,
        });
      } else {
        this.eventEmitter.emit("workflow.failed", {
          executionId,
          duration,
          error: "One or more nodes failed",
        });
      }
    } catch (error) {
      const completedAt = new Date();
      const duration = completedAt.getTime() - execution.startedAt.getTime();
      const errorMessage = error instanceof Error ? error.message : "Unknown error";

      await WorkflowExecution.findByIdAndUpdate(executionId, {
        $set: {
          status: "failed",
          completedAt,
          duration,
          error: errorMessage,
          nodeExecutions,
        },
      });

      this.eventEmitter.emit("workflow.failed", {
        executionId,
        duration,
        error: errorMessage,
      });
    } finally {
      this.runningContexts.delete(executionId);
    }
  }
}

function resolveMaxWhileIterations(value: unknown): number {
  if (typeof value === "number" && Number.isInteger(value) && value >= 1) {
    return value;
  }
  return MAX_WHILE_ITERATIONS;
}

function failWhileNodeExecution(nodeExec: INodeExecution, nodeId: number, limit: number): string {
  const message = `While loop exceeded the maximum of ${limit} iterations (node ${nodeId})`;
  const completedAt = new Date();
  nodeExec.status = "failed";
  nodeExec.error = message;
  nodeExec.completedAt = completedAt;
  if (nodeExec.startedAt) {
    nodeExec.duration = completedAt.getTime() - nodeExec.startedAt.getTime();
  }
  return message;
}

function createSemaphore(limit: number) {
  let available = limit;
  const queue: Array<() => void> = [];

  return {
    acquire(): Promise<void> {
      if (available > 0) {
        available--;
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        queue.push(resolve);
      });
    },
    release(): void {
      const next = queue.shift();
      if (next) {
        next();
      } else {
        available++;
      }
    },
  };
}

function reachableAll(graph: DependencyGraph, startId: number): Set<number> {
  const result = new Set<number>();
  const visited = new Set<number>([startId]);
  const stack = [startId];

  while (stack.length > 0) {
    const currentId = stack.pop()!;
    const graphNode = graph.getNode(currentId);
    if (!graphNode) {
      continue;
    }
    for (const edge of graphNode.outgoingEdges) {
      if (visited.has(edge.targetNodeId)) {
        continue;
      }
      visited.add(edge.targetNodeId);
      result.add(edge.targetNodeId);
      stack.push(edge.targetNodeId);
    }
  }

  return result;
}
