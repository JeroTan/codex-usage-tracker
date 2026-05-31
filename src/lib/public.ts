import type { Account, UsageSnapshot, UsageWindow } from "./types";

export function publicAccount(account: Account | undefined | null) {
  if (!account) return account;

  return {
    ...account,
    usage: account.usage ? publicUsage(account.usage) : undefined
  };
}

export function publicAccounts(accounts: Account[]) {
  return accounts.map((account) => publicAccount(account));
}

export function compactUsage(usage: UsageSnapshot): UsageSnapshot {
  return {
    ...usage,
    rawText: trimOptional(redactSensitiveText(usage.rawText), 1600),
    windows: usage.windows.map((window) => compactWindow(window))
  };
}

function publicUsage(usage: UsageSnapshot): UsageSnapshot {
  if (looksLikeBadCachedUsage(usage)) {
    return {
      tier: "unknown",
      email: usage.email,
      windows: [],
      fetchedAt: usage.fetchedAt,
      status: "error",
      source: "cache",
      error: "Old bad scrape cached. Click Login again or Refresh usage."
    };
  }

  const { rawText: _rawText, ...rest } = usage;
  const windows = rest.windows.filter(hasUsageValues);
  return {
    ...rest,
    windows: windows.map((window) => {
      const { rawText: _windowRawText, ...publicWindow } = window;
      return publicWindow;
    })
  };
}

function looksLikeBadCachedUsage(usage: UsageSnapshot) {
  const text = [
    usage.rawText,
    ...usage.windows.flatMap((window) => [window.rawText, window.resetAt])
  ]
    .filter(Boolean)
    .join(" ");

  return /state_after_submit|optimize_prepare_on_stream_end/i.test(text);
}

function compactWindow(window: UsageWindow): UsageWindow {
  return {
    ...window,
    rawText: trimOptional(redactSensitiveText(window.rawText), 500)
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

function trimOptional(value: string | undefined, limit: number) {
  if (!value) return value;
  return value.length > limit ? `${value.slice(0, limit)}...` : value;
}

function redactSensitiveText(value: string | undefined) {
  if (!value) return value;
  return value
    .replace(/("accessToken"\s*:\s*")[^"]+/gi, "$1<redacted>")
    .replace(/("idToken"\s*:\s*")[^"]+/gi, "$1<redacted>")
    .replace(/("refreshToken"\s*:\s*")[^"]+/gi, "$1<redacted>")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "<jwt-redacted>");
}
