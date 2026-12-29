import { quoteAction, requestQuote } from "./bridge-actions.js";

const protocol = "nsdeploy-actions-v1";
const parent = window.parent;

if (parent !== window) {
  const ready = () => parent.postMessage({ protocol, type: "ready" }, "*");
  const timer = setInterval(ready, 250);
  const close = () => clearInterval(timer);
  window.addEventListener("pagehide", close, { once: true });

  function connect(event) {
    if (
      event.source !== parent ||
      !/^https?:\/\//.test(event.origin) ||
      event.data?.protocol !== protocol ||
      event.data?.type !== "connect" ||
      event.ports.length !== 1
    ) return;
    window.removeEventListener("message", connect);
    close();
    const [port] = event.ports;
    const seen = new Set();
    let busy = false;
    port.onmessage = async ({ data }) => {
      if (!Number.isSafeInteger(data?.id)) return;
      const { id } = data;
      if (data.type === "catalog") {
        port.postMessage({ id, ok: true, value: [quoteAction] });
        return;
      }
      if (
        data.type !== "execute" || data.name !== quoteAction.name || busy ||
        typeof data.requestId !== "string" || !data.requestId || data.requestId.length > 200 ||
        seen.has(data.requestId) || seen.size >= 100
      ) {
        port.postMessage({ id, ok: false, error: "This action request is not available." });
        return;
      }
      seen.add(data.requestId);
      busy = true;
      try {
        const value = await requestQuote(data.args);
        port.postMessage({ id, ok: true, value });
      } catch (error) {
        port.postMessage({ id, ok: false, error: error instanceof Error ? error.message : "The quote could not be read." });
      } finally {
        busy = false;
      }
    };
    window.addEventListener("pagehide", () => port.close(), { once: true });
  }

  window.addEventListener("message", connect);
  ready();
}
