// app/utils/ai.server.js — one place that talks to an AI model.
//
// Provider, chosen from the environment (first match wins):
//   1. ANTHROPIC_API_KEY  -> Claude (official SDK). Model: AI_MODEL, default claude-opus-5-6.
//   2. OLLAMA_URL         -> a self-hosted Ollama server. Model: OLLAMA_MODEL, default llama3.2:1b.
//   3. nothing            -> AI is "not set up"; callers show a fallback instead of an error.
//
// These three variables are also read from the app's .env file when the process
// environment does not have them, so adding a key to .env and restarting the app is enough.

import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import Anthropic from "@anthropic-ai/sdk";

const AI_ENV_KEYS = ["ANTHROPIC_API_KEY", "AI_MODEL", "OLLAMA_URL", "OLLAMA_MODEL"];
const DEFAULT_CLAUDE_MODEL = "claude-opus-5-6";
const DEFAULT_OLLAMA_MODEL = "llama3.2:1b";
const REQUEST_TIMEOUT_MS = 90_000;

let envCache = null;
function aiEnv() {
  if (envCache) return envCache;
  let fileVars = {};
  try {
    const file = path.join(process.cwd(), ".env");
    if (fs.existsSync(file)) fileVars = dotenv.parse(fs.readFileSync(file));
  } catch (_) { /* no .env: use the process environment only */ }
  const env = {};
  for (const key of AI_ENV_KEYS) {
    const value = (process.env[key] ?? fileVars[key] ?? "").trim();
    if (value) env[key] = value;
  }
  envCache = env;
  return env;
}

/** Which provider is configured: { provider: "claude" | "ollama" | "none", model } */
export function aiStatus() {
  const env = aiEnv();
  if (env.ANTHROPIC_API_KEY) return { provider: "claude", model: env.AI_MODEL || DEFAULT_CLAUDE_MODEL };
  if (env.OLLAMA_URL) return { provider: "ollama", model: env.OLLAMA_MODEL || DEFAULT_OLLAMA_MODEL };
  return { provider: "none", model: null };
}

export function aiReady() {
  return aiStatus().provider !== "none";
}

/** Thrown for every AI failure. `code` tells the caller what to show. */
export class AiError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "AiError";
    this.code = code; // not_configured | unreachable | busy | refused | bad_output | failed
  }
}

let claudeClient = null;
function claude() {
  if (!claudeClient) {
    claudeClient = new Anthropic({
      apiKey: aiEnv().ANTHROPIC_API_KEY,
      timeout: REQUEST_TIMEOUT_MS,
      maxRetries: 2,
    });
  }
  return claudeClient;
}

// Server-side refusal fallback exists for the Opus 5 / Sonnet 5 / Fable 5 families, not for Haiku.
const supportsServerFallback = (model) => /^claude-(opus-5|sonnet-5|fable-5)/.test(model);

async function claudeJSON({ system, prompt, schema, maxTokens, model }) {
  const params = {
    model,
    max_tokens: maxTokens,
    system,
    messages: [{ role: "user", content: prompt }],
    output_config: { effort: "low", format: { type: "json_schema", schema } },
  };

  let response;
  try {
    response = supportsServerFallback(model)
      ? await claude().beta.messages.create({
          ...params,
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
        })
      : await claude().messages.create(params);
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
      console.error("[ai] Claude key rejected:", err.status);
      throw new AiError("not_configured", "The AI key was rejected.");
    }
    if (err instanceof Anthropic.RateLimitError) throw new AiError("busy", "The AI service is busy.");
    if (err instanceof Anthropic.APIConnectionError) throw new AiError("unreachable", "Could not reach the AI service.");
    if (err instanceof Anthropic.APIError) {
      console.error("[ai] Claude API error:", err.status, err.message);
      throw new AiError(err.status >= 500 ? "busy" : "failed", "The AI request failed.");
    }
    throw err;
  }

  if (response.stop_reason === "refusal") throw new AiError("refused", "The AI declined this request.");
  if (response.stop_reason !== "end_turn") {
    console.error("[ai] Claude stopped with", response.stop_reason);
    throw new AiError("bad_output", "The AI answer was incomplete.");
  }
  const text = response.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  try {
    return { data: JSON.parse(text), model: response.model, usage: response.usage };
  } catch (_) {
    throw new AiError("bad_output", "The AI answer was not valid JSON.");
  }
}

async function ollamaJSON({ system, prompt, schema, model }) {
  const base = aiEnv().OLLAMA_URL.replace(/\/+$/, "");
  let res;
  try {
    res = await fetch(`${base}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, system, prompt, stream: false, format: schema }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    console.error("[ai] Ollama unreachable:", err?.cause?.code || err?.name || err);
    throw new AiError("unreachable", "Could not reach the AI service.");
  }
  if (!res.ok) {
    console.error("[ai] Ollama HTTP", res.status);
    throw new AiError("failed", "The AI request failed.");
  }
  const body = await res.json().catch(() => null);
  try {
    return { data: JSON.parse(String(body?.response ?? "").trim()), model, usage: null };
  } catch (_) {
    throw new AiError("bad_output", "The AI answer was not valid JSON.");
  }
}

/**
 * Ask the configured model for JSON that follows `schema`.
 * Returns { data, model, usage }. Throws AiError.
 */
export async function generateJSON({ system, prompt, schema, maxTokens = 4000 }) {
  const { provider, model } = aiStatus();
  if (provider === "claude") return claudeJSON({ system, prompt, schema, maxTokens, model });
  if (provider === "ollama") return ollamaJSON({ system, prompt, schema, model });
  throw new AiError("not_configured", "AI is not set up on this server.");
}

/** A short message a merchant can act on, for each AiError code. */
export function aiErrorMessage(err) {
  switch (err?.code) {
    case "not_configured": return "AI is not available right now. Please try again later.";
    case "unreachable":
    case "busy": return "The AI service is busy. Please try again in a minute.";
    case "refused": return "The AI could not process these answers. Try a different survey or period.";
    case "bad_output": return "The AI answer was incomplete. Please try again.";
    default: return "Something went wrong with the AI request. Please try again.";
  }
}
