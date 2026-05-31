export const USAGE_URL =
  "https://chatgpt.com/codex/cloud/settings/analytics?credits_modal=true#usage";
export const LOGIN_URL = "https://chatgpt.com/auth/login";

export type UsageTier = "free" | "paid" | "unknown";
export type UsageWindowKind = "single" | "five_hour" | "weekly" | "credits";
export type UsageStatus = "ok" | "needs_login" | "error";
export type UsageSource = "network" | "dom" | "cache";

export interface UsageWindow {
  kind: UsageWindowKind;
  label: string;
  remaining?: number;
  percentRemaining?: number;
  limit?: number;
  used?: number;
  resetAt?: string;
  rawText?: string;
}

export interface UsageSnapshot {
  tier: UsageTier;
  planName?: string;
  email?: string;
  windows: UsageWindow[];
  fetchedAt: string;
  status: UsageStatus;
  source: UsageSource;
  error?: string;
  rawText?: string;
}

export interface Account {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string;
  usage?: UsageSnapshot;
}

export interface AccountsFile {
  version: 1;
  accounts: Account[];
}
