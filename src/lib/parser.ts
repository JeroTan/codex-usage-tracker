import type {
  UsageSnapshot,
  UsageSource,
  UsageTier,
  UsageWindow,
  UsageWindowKind
} from "./types";

const NUMBER = String.raw`(\d+(?:,\d{3})*(?:\.\d+)?)`;
const REMAINING_WORDS = String.raw`(?:remaining|left|available|natitira|nalalabi)`;
const USED_WORDS = String.raw`(?:used|spent|ginamit)`;
const RESET_WORDS = String.raw`(?:resets?|reset|renews?|refreshes?|magre[-\s]?reset|nagre[-\s]?reset|ire[-\s]?reset)`;
const USAGE_WORDS = String.raw`(?:usage|limit|paggamit)`;
const FIVE_HOUR_WORDS = String.raw`(?:5\s*[- ]?(?:h(?:ours?)?|hour|oras)|five\s+hours?)`;
const WEEKLY_WORDS = String.raw`(?:1\s*[- ]?week|weekly|week|7\s*[- ]?days?|lingguhan(?:g)?|linggo)`;
const CREDIT_WORDS = String.raw`(?:credits?|credit|mga\s+credit)`;

const WINDOW_PATTERNS: Array<{
  kind: UsageWindowKind;
  label: string;
  regex: RegExp;
}> = [
  {
    kind: "five_hour",
    label: "5 hours",
    regex: new RegExp(
      String.raw`\b${FIVE_HOUR_WORDS}\b(?:.{0,80}\b${USAGE_WORDS}\b)?`,
      "i"
    )
  },
  {
    kind: "weekly",
    label: "1 week",
    regex: new RegExp(
      String.raw`\b${WEEKLY_WORDS}\b(?:.{0,80}\b${USAGE_WORDS}\b)?`,
      "i"
    )
  },
  {
    kind: "credits",
    label: "Credits remaining",
    regex: new RegExp(
      String.raw`\b${CREDIT_WORDS}\b(?:.{0,80}\b${REMAINING_WORDS}\b)?`,
      "i"
    )
  }
];

export function parseUsageText(
  text: string,
  source: UsageSource = "dom"
): UsageSnapshot {
  const rawText = normalizeText(text);
  const fetchedAt = new Date().toISOString();

  if (!rawText) {
    return errorSnapshot("No page text found.", fetchedAt, source, rawText);
  }

  if (looksLikeAntiBotPage(rawText)) {
    return errorSnapshot(
      "Cloudflare challenge shown. Click Login again to pass it in browser, then refresh.",
      fetchedAt,
      source,
      rawText
    );
  }

  if (looksLikeLoginPage(rawText)) {
    return {
      tier: "unknown",
      windows: [],
      fetchedAt,
      status: "needs_login",
      source,
      error: "Login required.",
      rawText
    };
  }

  const planName = detectPlan(rawText);
  const tier = detectTier(rawText, planName);
  const email = extractEmail(rawText);
  const windows = extractWindows(rawText, tier).filter(hasUsageValues);

  if (!windows.length) {
    return errorSnapshot(
      "Usage page loaded, but no usage values were visible yet.",
      fetchedAt,
      source,
      rawText
    );
  }

  return {
    tier,
    planName,
    email,
    windows,
    fetchedAt,
    status: "ok",
    source,
    rawText
  };
}

export function parseUsageJson(value: unknown, source: UsageSource = "network") {
  return parseUsageText(jsonToSearchText(value), source);
}

export function looksLikeUsagePayload(text: string) {
  const normalized = normalizeText(text);
  return (
    !looksLikeAntiBotPage(normalized) &&
    new RegExp(
      [
        "codex analytics",
        "shared agentic usage limit",
        "pinagsasaluhang limit sa paggamit ng agentic",
        String.raw`${FIVE_HOUR_WORDS}.{0,80}${USAGE_WORDS}`,
        String.raw`${WEEKLY_WORDS}.{0,80}${USAGE_WORDS}`,
        String.raw`${CREDIT_WORDS}.{0,80}${REMAINING_WORDS}`,
        String.raw`codex usage.{0,240}(?:${REMAINING_WORDS}|${RESET_WORDS}|limit)`,
        String.raw`codex.{0,240}(?:${REMAINING_WORDS}|${RESET_WORDS}|limit sa paggamit)`
      ].join("|"),
      "i"
    ).test(normalized) &&
    !looksLikeLoginPage(normalized)
  );
}

export function looksLikeAntiBotPage(text: string) {
  const normalized = normalizeText(text);
  return /cloudflare|cf_chl|challenge-platform|enable javascript and cookies|security check|checking your browser|verify you are human|verification successful\.?\s+waiting for chatgpt\.com to respond/i.test(
    normalized
  );
}

export function looksLikeLoginPage(text: string) {
  const normalized = normalizeText(text);
  const loginSignals =
    /(log in|login|sign in|sign up|continue with google|continue with microsoft|get responses tailored to you)/i;
  const usageSignals = new RegExp(
    String.raw`(?:codex usage|usage limit|limit sa paggamit|${REMAINING_WORDS}|${RESET_WORDS}|${CREDIT_WORDS})`,
    "i"
  );
  return loginSignals.test(normalized) && !usageSignals.test(normalized);
}

function extractWindows(text: string, tier: UsageTier): UsageWindow[] {
  const compact = text.replace(/\s+/g, " ");
  const windows: UsageWindow[] = [];
  const matches = findWindowMatches(compact);

  for (const [index, match] of matches.entries()) {
    const next = matches[index + 1];
    const start = match.index;
    const end = Math.min(compact.length, next ? next.index : match.index + 360);
    const segment = compact.slice(start, end);
    windows.push(buildWindow(match.kind, match.label, segment));
  }

  if (!windows.length) {
    windows.push(buildWindow("single", tier === "free" ? "Free usage" : "Usage", compact));
  }

  return dedupeWindows(windows);
}

function findWindowMatches(text: string) {
  return WINDOW_PATTERNS.flatMap((pattern) => {
    const match = text.match(pattern.regex);
    if (!match || match.index === undefined) return [];
    return [
      {
        kind: pattern.kind,
        label: pattern.label,
        index: match.index,
        text: match[0]
      }
    ];
  }).sort((a, b) => a.index - b.index);
}

function buildWindow(
  kind: UsageWindowKind,
  label: string,
  rawText: string
): UsageWindow {
  const numbers = extractUsageNumbers(rawText);
  return {
    kind,
    label,
    remaining: numbers.remaining,
    percentRemaining: numbers.percentRemaining,
    limit: numbers.limit,
    used: numbers.used,
    resetAt: extractReset(rawText),
    rawText: rawText.trim()
  };
}

function hasUsageValues(window: UsageWindow) {
  return (
    window.percentRemaining !== undefined ||
    window.remaining !== undefined ||
    window.limit !== undefined ||
    window.used !== undefined
  );
}

function extractUsageNumbers(text: string) {
  const percent = text.match(new RegExp(`${NUMBER}\\s*%\\s*${REMAINING_WORDS}`, "i"));
  if (percent) {
    return { percentRemaining: toNumber(percent[1]) };
  }

  const patterns = [
    new RegExp(`${NUMBER}\\s*${REMAINING_WORDS}\\s*(?:of|/)\\s*${NUMBER}`, "i"),
    new RegExp(`${NUMBER}\\s*(?:/|of)\\s*${NUMBER}\\s*${REMAINING_WORDS}?`, "i"),
    new RegExp(`${NUMBER}\\s*${USED_WORDS}\\s*(?:of|/)\\s*${NUMBER}`, "i"),
    new RegExp(`${NUMBER}\\s*(?:messages?|tasks?|credits?|credit)\\s*${REMAINING_WORDS}`, "i"),
    new RegExp(`${REMAINING_WORDS}\\s*${NUMBER}`, "i")
  ];

  const remainingFirst = text.match(patterns[0]);
  if (remainingFirst) {
    return {
      remaining: toNumber(remainingFirst[1]),
      limit: toNumber(remainingFirst[2])
    };
  }

  const slash = text.match(patterns[1]);
  if (slash) {
    const before = text.slice(Math.max(0, (slash.index ?? 0) - 60), slash.index);
    const first = toNumber(slash[1]);
    const second = toNumber(slash[2]);
    if (new RegExp(USED_WORDS, "i").test(before)) {
      return { used: first, limit: second, remaining: second - first };
    }
    return { remaining: first, limit: second };
  }

  const used = text.match(patterns[2]);
  if (used) {
    const usedValue = toNumber(used[1]);
    const limit = toNumber(used[2]);
    return { used: usedValue, limit, remaining: Math.max(0, limit - usedValue) };
  }

  const remainingWithUnit = text.match(patterns[3]);
  if (remainingWithUnit) return { remaining: toNumber(remainingWithUnit[1]) };

  const remainingAfterLabel = text.match(patterns[4]);
  if (remainingAfterLabel) return { remaining: toNumber(remainingAfterLabel[1]) };

  return {};
}

function extractEmail(text: string) {
  return text.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/i)?.[0];
}

function extractReset(text: string) {
  const match = text.match(
    new RegExp(`${RESET_WORDS}\\s*(?:at|on|in|sa)?\\s*([^.;|\\n]{1,120})`, "i")
  );
  if (!match) return undefined;
  return cleanResetValue(match[1]);
}

function dedupeWindows(windows: UsageWindow[]) {
  const seen = new Set<UsageWindowKind>();
  return windows.filter((window) => {
    if (seen.has(window.kind)) return false;
    seen.add(window.kind);
    return true;
  });
}

function detectTier(text: string, planName?: string): UsageTier {
  if (planName && !/^free$/i.test(planName)) return "paid";
  if (/\b(plus|pro|go|team|business|enterprise|edu|paid|credit)\b/i.test(text)) {
    return "paid";
  }
  if (/\b(free)\b/i.test(text)) return "free";
  if (WINDOW_PATTERNS.some((pattern) => pattern.kind !== "weekly" && pattern.regex.test(text))) {
    return "paid";
  }
  return "unknown";
}

function detectPlan(text: string) {
  const plans = ["Enterprise", "Business", "Team", "Pro", "Plus", "Go", "Edu", "Free"];
  const plan = plans.find((candidate) => {
    return new RegExp(`\\b(?:ChatGPT\\s+|planType\\s+)?${candidate}\\b`, "i").test(text);
  });
  return plan;
}

function cleanResetValue(value: string) {
  let cleaned = value.replace(/\s+/g, " ").trim();
  const stop = cleaned.search(
    new RegExp(
      String.raw`\b(?:${FIVE_HOUR_WORDS}|${WEEKLY_WORDS}|${CREDIT_WORDS}|usage details|detalye ng paggamit|personal usage|personal na paggamit|product activity|aktibidad ng produkto|daily|plugins?|mga plugin|skills?|code review)\b`,
      "i"
    )
  );
  if (stop > 0) cleaned = cleaned.slice(0, stop).trim();
  return cleaned || undefined;
}

function normalizeText(text: string) {
  return text
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function toNumber(value: string) {
  return Number(value.replace(/,/g, ""));
}

function errorSnapshot(
  error: string,
  fetchedAt: string,
  source: UsageSource,
  rawText: string
): UsageSnapshot {
  return {
    tier: "unknown",
    windows: [],
    fetchedAt,
    status: "error",
    source,
    error,
    rawText
  };
}

function jsonToSearchText(value: unknown): string {
  const chunks: string[] = [];

  function visit(node: unknown, key = "") {
    if (node === null || node === undefined) return;
    if (typeof node === "string" || typeof node === "number") {
      chunks.push(`${key} ${String(node)}`);
      return;
    }
    if (typeof node === "boolean") {
      chunks.push(`${key} ${node ? "true" : "false"}`);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item) => visit(item, key));
      return;
    }
    if (typeof node === "object") {
      for (const [childKey, childValue] of Object.entries(node)) {
        visit(childValue, childKey);
      }
    }
  }

  visit(value);
  return chunks.join("\n");
}
