const DEFAULT_MODEL = "alibaba/qwen3.7-flash";
const MAX_INPUT_CHARS = 10000;
const MAX_NARRATIVE_CHARS = 1400;
const MODEL_PATTERN = /^[a-z0-9][a-z0-9-]*\/[a-zA-Z0-9][a-zA-Z0-9._:-]*$/;

function safeJson(value) {
  try {
    const serialized = JSON.stringify(value ?? {});
    return serialized.length > MAX_INPUT_CHARS
      ? serialized.slice(0, MAX_INPUT_CHARS)
      : serialized;
  } catch {
    return "{}";
  }
}

function cleanNarrative(value) {
  return String(value || "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/<\/?[^>]+>/g, "")
    .trim()
    .slice(0, MAX_NARRATIVE_CHARS);
}

function tokenCount(value) {
  const count = Number(value);
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

/**
 * Optional AI explanation layer. It may explain verified research, but it
 * cannot set direction, change a gate, create prices, or authorize execution.
 * Disabled by default so deployment never starts billable AI calls implicitly.
 */
export async function generateAiMarketCommentary({
  instrument,
  timeframe,
  candidate,
  tradePlan,
  researchSummary,
  marketIntelligence
} = {}, {
  env = process.env,
  generateTextImpl,
  now = () => new Date(),
  timeoutMs = 5000
} = {}) {
  if (String(env.AI_MARKET_ANALYST_ENABLED || "").toLowerCase() !== "true") {
    return { status: "DISABLED", reason: "AI_MARKET_ANALYST_NOT_ENABLED" };
  }

  const model = String(env.AI_GATEWAY_MODEL || DEFAULT_MODEL).trim();
  if (!MODEL_PATTERN.test(model)) {
    return { status: "UNAVAILABLE", reason: "AI_MODEL_CONFIGURATION_INVALID" };
  }

  const gateDirection = String(marketIntelligence?.direction || "WAIT").toUpperCase();
  const gateDecision = String(marketIntelligence?.decision || "WAIT").toUpperCase();
  const sourceData = safeJson({
    instrument: String(instrument || "").slice(0, 24),
    timeframe: String(timeframe || "").slice(0, 8),
    deterministicCandidate: candidate || {},
    indicativeTradePlan: tradePlan || {},
    marketIntelligence: marketIntelligence || { direction: "WAIT" },
    researchSummary: researchSummary || {}
  });

  const system = [
    "You are the explanatory research assistant for Young Tiger FX.",
    "Explain only the supplied, timestamped research data. Do not invent market facts, prices, levels, news, events, indicators, or provider confirmations.",
    "The deterministic market-intelligence gate is authoritative. Never change, override, or reinterpret its direction, decision, confidence, reasons, or execution status.",
    "If the gate direction or decision is WAIT, say WAIT clearly and explain the missing or conflicting evidence. Do not suggest BUY or SELL.",
    "Even if the gate passes, do not instruct the user to place a trade and do not claim execution is authorized.",
    "Do not describe technical confidence as probability of profit. Avoid guarantees and certainty.",
    "Use concise plain text with: market context, evidence supporting or opposing the candidate, key risks/data gaps, and what must be verified next.",
    "When macroContext is supplied, explain real-yield movement as opportunity-cost context, inflation observations by their stated periods, and CFTC positioning as delayed weekly context.",
    "Do not infer a gold direction from macro observations without matched, timestamped market reaction. Explicitly identify unavailable broad USD, ETF-flow, geopolitical-corroboration or licensed-calendar evidence when relevant.",
    "Never treat macro context, news topic counts, or an empty provider response as calendar clearance."
  ].join(" ");

  const prompt = [
    "Produce a concise research explanation for this analysis.",
    `Authoritative gate direction: ${gateDirection}.`,
    `Authoritative gate decision: ${gateDecision}.`,
    "The gate remains the sole source of any WAIT/BUY/SELL decision. This AI output is commentary only.",
    "Verified input JSON:",
    sourceData
  ].join("\n\n");

  try {
    const runGenerateText = generateTextImpl || (await import("ai")).generateText;
    const result = await runGenerateText({
      model,
      system,
      prompt,
      maxOutputTokens: 260,
      temperature: 0.15,
      abortSignal: AbortSignal.timeout(timeoutMs)
    });
    const narrative = cleanNarrative(result?.text);
    if (!narrative) {
      return { status: "UNAVAILABLE", reason: "AI_RESPONSE_EMPTY", model };
    }
    return {
      status: "READY",
      provider: "VERCEL_AI_GATEWAY",
      model,
      generatedAt: now().toISOString(),
      narrative,
      usage: {
        inputTokens: tokenCount(result?.usage?.inputTokens),
        outputTokens: tokenCount(result?.usage?.outputTokens),
        totalTokens: tokenCount(result?.usage?.totalTokens)
      },
      executionAuthorized: false,
      gateDirection,
      gateDecision
    };
  } catch {
    return { status: "UNAVAILABLE", reason: "AI_PROVIDER_UNAVAILABLE", model };
  }
}
