import type { AgentBundle, CapabilityDefinition } from "@xvois/compiler";
import { XvoisError } from "@xvois/shared";

export interface WebMcpToolDescriptor {
  name: string;
  description: string;
  inputSchema: unknown;
  capabilityId: string;
  kind: "read_page" | "api_read";
  exposedTo?: string[];
}

export interface WebMcpManifest {
  schemaVersion: string;
  tools: WebMcpToolDescriptor[];
}

export interface WebMcpBuildOptions {
  exposedTo?: string[];
}

export interface WebMcpCallOptions {
  signal?: AbortSignal;
}

export type WebMcpExecute = (tool: WebMcpToolDescriptor, args: Record<string, unknown>, options: WebMcpCallOptions) => Promise<unknown>;

export interface WebMcpRegisteredTool {
  name: string;
  description: string;
  inputSchema: unknown;
  exposedTo?: string[];
  execute: (args: unknown, options?: WebMcpCallOptions) => Promise<unknown>;
}

export interface WebMcpModelContext {
  registerTool(tool: WebMcpRegisteredTool): (() => void) | undefined;
  unregisterTool?(name: string): void;
}

export interface CreateWebMcpRuntimeOptions {
  context?: WebMcpModelContext | null;
  bundle: AgentBundle | { capabilities: CapabilityDefinition[] };
  execute: WebMcpExecute;
  exposedTo?: string[];
}

export interface WebMcpRuntime {
  readonly registered: string[];
  dispose(): void;
}

function isWebMcpRunnable(capability: CapabilityDefinition): boolean {
  if (capability.invocation.kind !== "read_page" && capability.invocation.kind !== "api_read") return false;
  if (capability.riskLevel !== "low") return false;
  return !capability.permissions.some((permission) => permission.requiresApproval);
}

/** Builds WebMCP tool descriptors for published low-risk read capabilities. */
export function buildWebMcpTools(
  bundle: AgentBundle | { capabilities: CapabilityDefinition[] },
  options: WebMcpBuildOptions = {},
): WebMcpToolDescriptor[] {
  return bundle.capabilities.filter(isWebMcpRunnable).map((capability) => ({
    name: capability.id,
    description: capability.description,
    inputSchema: capability.inputSchema,
    capabilityId: capability.id,
    kind: capability.invocation.kind as "read_page" | "api_read",
    ...(options.exposedTo && options.exposedTo.length > 0 ? { exposedTo: [...options.exposedTo] } : {}),
  }));
}

export function buildWebMcpManifest(
  bundle: AgentBundle | { capabilities: CapabilityDefinition[] },
  options: WebMcpBuildOptions = {},
): WebMcpManifest {
  return { schemaVersion: "1", tools: buildWebMcpTools(bundle, options) };
}

/** Registers WebMCP tools into a browser model context and forwards AbortSignal cancellation. */
export function createWebMcpRuntime(options: CreateWebMcpRuntimeOptions): WebMcpRuntime {
  const descriptors = buildWebMcpTools(options.bundle, options.exposedTo ? { exposedTo: options.exposedTo } : {});
  const context = options.context ?? undefined;
  if (!context || typeof context.registerTool !== "function") {
    return { registered: [], dispose: () => undefined };
  }
  const names: string[] = [];
  const disposers: Array<() => void> = [];
  let disposed = false;

  for (const tool of descriptors) {
    const execute = async (args: unknown, callOptions?: WebMcpCallOptions): Promise<unknown> => {
      if (callOptions?.signal?.aborted) {
        throw new XvoisError("REQUEST_CANCELLED", `Tool call "${tool.name}" was cancelled.`);
      }
      const parsedArgs = args === undefined ? {} : args;
      if (typeof parsedArgs !== "object" || parsedArgs === null || Array.isArray(parsedArgs)) {
        throw new XvoisError("INVALID_ARGUMENTS", `Tool "${tool.name}" arguments must be an object.`);
      }
      const result = await options.execute(tool, parsedArgs as Record<string, unknown>, {
        ...(callOptions?.signal ? { signal: callOptions.signal } : {}),
      });
      if (callOptions?.signal?.aborted) {
        throw new XvoisError("REQUEST_CANCELLED", `Tool call "${tool.name}" was cancelled.`);
      }
      return result;
    };
    const registration: WebMcpRegisteredTool = {
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      ...(tool.exposedTo ? { exposedTo: tool.exposedTo } : {}),
      execute,
    };
    const disposer = context.registerTool(registration);
    names.push(tool.name);
    if (typeof disposer === "function") disposers.push(disposer);
  }

  return {
    get registered() {
      return [...names];
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const disposer of disposers) {
        try {
          disposer();
        } catch {
          // Best-effort cleanup for one tool must not skip the remaining registrations.
        }
      }
      if (context.unregisterTool) {
        for (const name of names) {
          try {
            context.unregisterTool(name);
          } catch {
            // Best-effort cleanup; ignore unregister failures.
          }
        }
      }
      names.length = 0;
    },
  };
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/** Emits a self-contained browser scaffold that registers the bundle's WebMCP tools. */
export function emitWebMcpScaffold(
  bundle: AgentBundle | { capabilities: CapabilityDefinition[] },
  options: WebMcpBuildOptions = {},
): string {
  const tools = buildWebMcpTools(bundle, options);
  return `// XVOIS WebMCP scaffold. Tool calls accept an AbortSignal via options.signal.
(function (root) {
  "use strict";
  var TOOLS = ${safeJsonForScript(tools)};
  function register(context, handlers) {
    if (!context || typeof context.registerTool !== "function") {
      throw new Error("WebMCP modelContext.registerTool is not available in this browser.");
    }
    var disposers = [];
    var cleanup = [];
    function dispose() {
      for (var d = 0; d < disposers.length; d += 1) {
        try { disposers[d](); } catch (error) { /* ignore cleanup errors */ }
      }
      if (typeof context.unregisterTool === "function") {
        for (var c = 0; c < cleanup.length; c += 1) {
          try { context.unregisterTool(cleanup[c]); } catch (error) { /* ignore cleanup errors */ }
        }
      }
    }
    TOOLS.forEach(function (tool) {
      var descriptor = {
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema
      };
      if (tool.exposedTo && tool.exposedTo.length > 0) descriptor.exposedTo = tool.exposedTo;
      descriptor.execute = async function (args, options) {
        var handler = handlers && handlers[tool.name];
        if (typeof handler !== "function") {
          throw new Error("No handler registered for " + tool.name + ".");
        }
        var input = args === undefined ? {} : args;
        if (typeof input !== "object" || input === null || Array.isArray(input)) {
          throw new Error("Tool arguments must be an object.");
        }
        var signal = options && options.signal;
        if (signal && signal.aborted) {
          throw new Error("Tool call was cancelled.");
        }
        return handler(input, signal ? { signal: signal } : {});
      };
      cleanup.push(tool.name);
      var disposer = context.registerTool(descriptor);
      if (typeof disposer === "function") disposers.push(disposer);
    });
    return dispose;
  }
  root.XvoisWebMcp = { schemaVersion: "1", tools: TOOLS, register: register };
})(typeof globalThis !== "undefined" ? globalThis : this);
`;
}
