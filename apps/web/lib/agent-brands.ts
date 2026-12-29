/**
 * The AI products that go around XVOIS on the home page. This is the only list, so a change here changes every picture.
 *
 * Every file in `public/brand/agents` is the owner's own, unchanged: never recolour or redraw one. OpenAI, Anthropic, Google,
 * GitHub and Vercel ask for written permission before their logo is used, and the owner of XVOIS chose to show them without it
 * (28 December 2026). When an owner objects, delete the line here and its file.
 */
export interface AgentBrand {
  name: string;
  src: string;
  /** As the sign is drawn, in pixels. Each one gets the size that makes them all look equally big in their circle. */
  width: number;
  height: number;
  /** The file also has the name to the right of the sign. Only the sign shows. */
  named?: boolean;
  /** Where the file comes from. */
  from: string;
}

const brand = (name: string, file: string, width: number, height: number, from: string): AgentBrand => ({
  name,
  src: `/brand/agents/${file}.svg`,
  width,
  height,
  from: `https://${from}`,
});

// These two files have a wide empty edge.
const CHATGPT = brand("ChatGPT", "chatgpt", 38, 38, "openai.com/brand");
const ELEVENLABS = brand("ElevenLabs", "elevenlabs", 50, 50, "elevenlabs.io/brand");
const CLAUDE = brand("Claude", "claude", 20, 20, "claude.ai");
const GEMINI = brand("Gemini", "gemini", 22, 22, "gemini.google.com");
const HUGGING_FACE = brand("Hugging Face", "huggingface", 24, 24, "huggingface.co/brand");
const OPENROUTER = brand("OpenRouter", "openrouter", 20, 14, "openrouter.ai/brand");

/** The outer ring. A phone shows only these. */
export const OUTER_BRANDS: readonly AgentBrand[] = [
  CHATGPT,
  GEMINI,
  CLAUDE,
  brand("Copilot", "copilot", 22, 18, "github.com/features/copilot"),
  OPENROUTER,
  HUGGING_FACE,
  { ...brand("DeepSeek", "deepseek", 24, 18, "github.com/deepseek-ai/DeepSeek-V2"), named: true },
  brand("Mistral", "mistral", 22, 22, "mistral.ai"),
];

/** The inner ring, on larger screens. */
export const INNER_BRANDS: readonly AgentBrand[] = [
  brand("Perplexity", "perplexity", 18, 18, "www.perplexity.ai/hub/brand"),
  brand("v0", "v0", 22, 10, "vercel.com/geist/brands"),
  ELEVENLABS,
  brand("Grok", "grok", 18, 18, "grok.com"),
  brand("n8n", "n8n", 25, 10, "guidelines.n8n.design/logo"),
  { ...brand("Qwen", "qwen", 20, 20, "qwen.ai"), named: true },
];

/** The small picture at the end of the page. */
export const FEW_BRANDS: readonly AgentBrand[] = [CHATGPT, HUGGING_FACE, CLAUDE, OPENROUTER, GEMINI, ELEVENLABS];
