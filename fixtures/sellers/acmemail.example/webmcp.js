// XVOIS WebMCP scaffold. Tool calls accept an AbortSignal via options.signal.
(function (root) {
  "use strict";
  var TOOLS = [{"name":"read_id","description":"Read the public content of AcmeMail | API Email Transaksional Indonesia (https://acmemail.example/id) and answer questions about it.","inputSchema":{"type":"object","properties":{"topic":{"type":"string","description":"What the visitor wants to know."}},"required":["topic"]},"capabilityId":"read_id","kind":"read_page"},{"name":"read_id_pricing","description":"Read the public content of Harga API Email Transaksional | AcmeMail (https://acmemail.example/id/pricing) and answer questions about it.","inputSchema":{"type":"object","properties":{"topic":{"type":"string","description":"What the visitor wants to know."}},"required":["topic"]},"capabilityId":"read_id_pricing","kind":"read_page"},{"name":"read_pricing","description":"Read the public content of Pricing | AcmeMail (https://acmemail.example/pricing) and answer questions about it.","inputSchema":{"type":"object","properties":{"topic":{"type":"string","description":"What the visitor wants to know."}},"required":["topic"]},"capabilityId":"read_pricing","kind":"read_page"},{"name":"read_site_overview","description":"Read the public content of AcmeMail | Transactional email API for your app and answer questions about it.","inputSchema":{"type":"object","properties":{"topic":{"type":"string","description":"What the visitor wants to know."}},"required":["topic"]},"capabilityId":"read_site_overview","kind":"read_page"}];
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
