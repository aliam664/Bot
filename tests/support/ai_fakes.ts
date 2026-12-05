// Fake AI provider keys for the uhm-ai-assistant tests. Built at runtime so no
// key-shaped literal lands in the (public) repository.
export const FAKE = {
  gemini: "AI" + "za" + "Sy" + "T".repeat(33),
  groq: "gs" + "k_" + "G".repeat(52),
  openrouter: "sk-" + "or-v1-" + "a1".repeat(32),
  cfAccount: "0123456789abcdef".repeat(2),
  cfToken: "Cf" + "t".repeat(38),
};
