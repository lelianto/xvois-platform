import type { DealTerms } from "@xvois/onboarding/contract";
import { AgentError, isRecord } from "./network";
import type { PageTool } from "./run";

export interface DealRequest extends DealTerms {
  seller: string;
  offerId: string;
}

export interface SellerToolsOptions {
  /** Must ask the person. Null means no. The contact comes from the person and never from the model. */
  askVisitor: (request: DealRequest) => Promise<{ contact: string } | null>;
  fetchImpl?: typeof fetch;
}

const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/;
const TOKEN = /^[\w-]{1,100}\.[\w-]{1,100}$/;
const MAX_QUANTITY = 80_000;
const MAX_SELLERS = 50;

const invalid = (message: string) => new AgentError("INVALID_INPUT", message);
const failed = (message: string) => new AgentError("TOOL_FAILED", message);

const SELLER = { type: "string", description: "The domain of the seller, from find_sellers.", maxLength: 253 };
const schema = (properties: Record<string, unknown>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const TERMS = schema({
  seller: SELLER,
  offerId: { type: "string", description: "From `deals` of list_seller_offers.", maxLength: 64 },
  quantity: { type: "integer", minimum: 1, maximum: MAX_QUANTITY },
  payment: { type: "string", enum: ["monthly", "yearly"], description: "yearly is a year in advance." },
});

function onlyKnown(args: Record<string, unknown>, names: readonly string[]): void {
  const extra = Object.keys(args).find((name) => !names.includes(name));
  if (extra) throw invalid(`"${extra.slice(0, 40)}" is not a field of this tool.`);
}

function sellerOf({ seller }: Record<string, unknown>): string {
  const domain = typeof seller === "string" ? seller.trim().toLowerCase() : "";
  if (!HOST.test(domain)) throw invalid("Give the domain of a seller from find_sellers.");
  return domain;
}

function termsOf(args: Record<string, unknown>): DealRequest {
  onlyKnown(args, Object.keys(TERMS.properties));
  const { offerId, quantity, payment } = args;
  if (typeof offerId !== "string" || !offerId || offerId.length > 64) throw invalid("Give an offerId from list_seller_offers.");
  if (typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
    throw invalid(`quantity is a whole number from 1 to ${MAX_QUANTITY}.`);
  }
  if (payment !== "monthly" && payment !== "yearly") throw invalid('payment is "monthly" or "yearly".');
  return { seller: sellerOf(args), offerId, quantity, payment };
}

/** Tools with which the agent of this page talks to the agents of sellers, over A2A 1.0. */
export function createSellerTools(options: SellerToolsOptions): Record<string, PageTool> {
  const request = async (path: string, init?: RequestInit): Promise<unknown> => {
    try {
      const response = await (options.fetchImpl ?? fetch)(path, {
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
        ...init,
      });
      return await response.json();
    } catch {
      throw failed("The seller's agent did not answer. Try again later.");
    }
  };

  /** One message to the agent of one seller, as any other agent would send it. */
  async function ask(seller: string, data: Record<string, unknown>): Promise<Record<string, unknown>> {
    const answer = await request(`/agents/${encodeURIComponent(seller)}/a2a`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "A2A-Version": "1.0" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: crypto.randomUUID(),
        method: "SendMessage",
        params: { message: { messageId: crypto.randomUUID(), role: "ROLE_USER", parts: [{ data }] } },
      }),
    });
    const result = isRecord(answer) && isRecord(answer.result) ? answer.result : undefined;
    const message = isRecord(result?.message) ? result.message : undefined;
    const parts = Array.isArray(message?.parts) ? message.parts : [];
    const found = parts.find((part): part is { data: Record<string, unknown> } => isRecord(part) && isRecord(part.data));
    if (found) return found.data;
    const problem = isRecord(answer) && isRecord(answer.error) ? answer.error.message : undefined;
    throw failed(typeof problem === "string" ? problem.slice(0, 300) : "The seller's agent gave no answer that this page can read.");
  }

  const tools: Record<string, PageTool> = {
    find_sellers: {
      description: "Lists the sellers whose agents can be asked for prices.",
      parameters: schema({}),
      run: async () => {
        const found = await request("/agents");
        const agents = isRecord(found) && Array.isArray(found.agents) ? found.agents.filter(isRecord).slice(0, MAX_SELLERS) : [];
        const sellers = agents.map(({ domain, name }) => ({ seller: domain, name }));
        return {
          content: JSON.stringify({ sellers }),
          summary: `Looked for sellers: found ${sellers.length}`,
        };
      },
    },
    list_seller_offers: {
      description:
        "Asks the agent of one seller for its offers. `deals` are those with a price for a quantity or for a year in advance: use price_deal for them.",
      parameters: schema({ seller: SELLER }),
      run: async (args) => {
        onlyKnown(args, ["seller"]);
        const seller = sellerOf(args);
        const data = await ask(seller, { action: "list_offers" });
        return { content: JSON.stringify(data), summary: `Asked the agent of ${seller} for its offers` };
      },
    },
    price_deal: {
      description:
        "Asks the agent of a seller for the price of a quantity, paid monthly or a year in advance. Stores nothing. Amounts are in the smallest unit of the currency: 1500 with USD is 15.00. `better` lists what the buyer can commit to for a lower price. The same terms always give the same price, so asking again does not help. Without `price`, only the seller can answer: use request_deal.",
      parameters: TERMS,
      run: async (args) => {
        const { seller, ...terms } = termsOf(args);
        const data = await ask(seller, { action: "price_deal", ...terms });
        return { content: JSON.stringify(data), summary: `Asked the agent of ${seller} for a price` };
      },
    },
    request_deal: {
      description:
        "Sends a request for a deal to a seller, after price_deal and only when the visitor wants it. The page asks the visitor to confirm and for a contact, so never ask for a contact yourself. It is not an order: the visitor agrees on the page of the deal.",
      parameters: TERMS,
      run: async (args) => {
        const terms = termsOf(args);
        const { seller, offerId, quantity, payment } = terms;
        const answer = await options.askVisitor(terms);
        if (!answer) throw new AgentError("DECLINED", "You said no. Nothing was sent.");
        const { token, deal } = await ask(seller, { action: "request_deal", offerId, quantity, payment, contact: answer.contact });
        // The address is built here, so an answer can never lead to another website. The model does not get the secret.
        if (typeof token !== "string" || !TOKEN.test(token)) throw failed("The seller's agent gave no address for this deal.");
        return {
          content: JSON.stringify({
            sent: true,
            agreed: false,
            next: "The visitor opens the deal with the button below your answer.",
            status: isRecord(deal) ? deal.status : undefined,
          }),
          summary: `Sent your request to ${seller}`,
          link: { href: `/deals/${encodeURIComponent(token)}`, label: "Open your deal" },
        };
      },
    },
  };
  return tools;
}
