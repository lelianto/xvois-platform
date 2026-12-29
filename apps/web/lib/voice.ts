export const VOICE_SECONDS = 12;
export const VOICE_INPUT_RATE = 16_000;
export const VOICE_OUTPUT_RATE = 24_000;

export function voiceConfig(env: NodeJS.ProcessEnv) {
  const project = env.XVOIS_VOICE_PROJECT?.trim();
  if (env.XVOIS_VOICE_ENABLED !== "true" || !project || env.AI_DISABLED?.toLowerCase() === "true") return undefined;
  return {
    project,
    location: env.XVOIS_VOICE_LOCATION?.trim() || "us-central1",
    model: env.XVOIS_VOICE_MODEL?.trim() || "gemini-live-2.5-flash-native-audio",
    /** Vois talks back and forth. The older model above fits the single questions on seller pages. */
    conversationModel: env.XVOIS_VOIS_MODEL?.trim() || "gemini-3.8-live",
  };
}

/** Whether DeepSeek reads what buyers say to Vois. Without it, fixed rules do. */
export function voisChatOn(env: NodeJS.ProcessEnv) {
  return Boolean(env.DEEPSEEK_API_KEY?.trim()) && env.AI_DISABLED?.toLowerCase() !== "true";
}
