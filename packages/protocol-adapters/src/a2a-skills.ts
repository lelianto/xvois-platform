import type { CapabilityDefinition } from "@xvois/compiler";
import { redactText } from "@xvois/shared";
import { z } from "zod";
import { A2A_ERROR, isA2aRunnable, type A2aMessage, type A2aTask } from "./a2a.js";
import { A2aRpcError, defineA2aAction, taskNotFound, type A2aActionSet, type A2aCall } from "./a2a-server.js";

export interface A2aSkillInvokeInput {
  capabilityId: string;
  args: Record<string, unknown>;
  signal?: AbortSignal;
}

export interface A2aSkillInvocationResult {
  ok: boolean;
  answer?: string;
  sourceUrl?: string;
  error?: { code: string; message: string };
}

export type A2aSkillInvoker = (input: A2aSkillInvokeInput) => Promise<A2aSkillInvocationResult>;

export interface A2aSkillActionsOptions {
  bundle: { capabilities: CapabilityDefinition[]; heldBack: CapabilityDefinition[] };
  invoke: A2aSkillInvoker;
  now?: () => string;
  idGenerator?: () => string;
  /** Finished tasks kept in memory. The oldest go first. Default 200. */
  maxTasks?: number;
}

function keepNewest(map: Map<string, unknown>, limit: number): void {
  for (const key of map.keys()) {
    if (map.size <= limit) return;
    map.delete(key);
  }
}

/**
 * Actions for a bundle's published read skills: `{ "action": "<skill id>", "arguments": { ... } }`.
 * Each call gives a finished task. Tasks live in process memory. A repeated `messageId` returns the
 * first task and does not run the skill again.
 */
export function createSkillActions(options: A2aSkillActionsOptions): A2aActionSet {
  const now = options.now ?? (() => new Date().toISOString());
  const nextId = options.idGenerator ?? (() => crypto.randomUUID());
  const maxTasks = options.maxTasks ?? 200;
  const tasks = new Map<string, A2aTask>();
  const runs = new Map<string, { content: string; task: Promise<A2aTask> }>();

  async function run(capability: CapabilityDefinition, args: Record<string, unknown>, call: A2aCall): Promise<A2aTask> {
    let outcome: A2aSkillInvocationResult;
    try {
      outcome = await options.invoke({ capabilityId: capability.id, args, ...(call.signal ? { signal: call.signal } : {}) });
    } catch (error) {
      outcome = {
        ok: false,
        error: { code: "A2A_INVOCATION_FAILED", message: error instanceof Error ? error.message : "Skill invocation failed." },
      };
    }
    const id = nextId();
    const contextId = call.contextId ?? crypto.randomUUID();
    const answer = outcome.answer ?? "";
    const error = {
      code: outcome.error?.code ?? "A2A_ERROR",
      message: redactText(outcome.error?.message ?? "Skill invocation failed."),
    };
    const message: A2aMessage = {
      messageId: `${id}-status`,
      role: "ROLE_AGENT",
      taskId: id,
      contextId,
      parts: [{ text: outcome.ok ? `${capability.name}: done.` : `${error.code}: ${error.message}`, mediaType: "text/plain" }],
    };
    const task: A2aTask = {
      id,
      contextId,
      status: { state: outcome.ok ? "TASK_STATE_COMPLETED" : "TASK_STATE_FAILED", timestamp: now(), message },
      ...(outcome.ok
        ? { artifacts: [{ artifactId: "answer", name: capability.name, parts: [{ text: answer, mediaType: "text/plain" }] }] }
        : {}),
      metadata: {
        xvois: {
          capabilityId: capability.id,
          ...(outcome.sourceUrl ? { sourceUrl: outcome.sourceUrl } : {}),
          ...(outcome.ok ? {} : { error }),
        },
      },
    };
    tasks.set(id, task);
    keepNewest(tasks, maxTasks);
    return task;
  }

  async function getTask(id: string): Promise<A2aTask> {
    const task = tasks.get(id);
    if (!task) throw taskNotFound();
    return task;
  }

  return {
    actions: options.bundle.capabilities.filter(isA2aRunnable).map((capability) =>
      defineA2aAction({
        id: capability.id,
        name: capability.name,
        description: capability.description,
        tags: [capability.source.adapter, capability.invocation.kind],
        input: z.strictObject({ arguments: z.record(z.string(), z.unknown()).default({}) }),
        async run(input, call) {
          const content = JSON.stringify([capability.id, input.arguments, call.contextId]);
          const earlier = runs.get(call.messageId);
          if (earlier) {
            if (earlier.content === content) return { task: await earlier.task };
            throw new A2aRpcError(A2A_ERROR.invalidParams, "This messageId was already used for other content.", "MESSAGE_ID_REUSED");
          }
          const task = run(capability, input.arguments, call);
          runs.set(call.messageId, { content, task });
          keepNewest(runs, maxTasks);
          return { task: await task };
        },
      }),
    ),
    getTask,
    async cancelTask(id) {
      const task = await getTask(id);
      throw new A2aRpcError(A2A_ERROR.taskNotCancelable, `The task already ended in ${task.status.state}.`, "TASK_NOT_CANCELABLE");
    },
    explainUnknown(id) {
      if (options.bundle.heldBack.some((item) => item.id === id)) {
        return `Skill "${id}" is held back for owner review and cannot run.`;
      }
      const published = options.bundle.capabilities.find((item) => item.id === id);
      return published ? `Skill "${id}" uses unsupported kind "${published.invocation.kind}".` : undefined;
    },
  };
}
