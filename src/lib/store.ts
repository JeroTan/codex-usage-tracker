import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { compactUsage } from "./public";
import type { Account, AccountsFile, UsageSnapshot } from "./types";

let queue = Promise.resolve();

export function getDataDir() {
  return process.env.CODEX_TRACKER_DATA_DIR ?? path.join(process.cwd(), ".local-data");
}

export function getProfilesDir() {
  return path.join(getDataDir(), "profiles");
}

export function getProfilePath(accountId: string) {
  return path.join(getProfilesDir(), accountId);
}

export async function listAccounts() {
  return recoverOrphanProfiles();
}

export async function getAccount(id: string) {
  const accounts = await recoverOrphanProfiles();
  return accounts.find((account) => account.id === id);
}

export async function createAccount(name?: string) {
  return updateAccounts((accounts) => {
    const cleanName = name?.trim() || nextAccountName(accounts);
    const now = new Date().toISOString();
    const account: Account = {
      id: randomUUID(),
      name: cleanName,
      createdAt: now,
      updatedAt: now
    };
    accounts.push(account);
    return account;
  });
}

export async function deleteAccount(id: string) {
  const deleted = await updateAccounts((accounts) => {
    const index = accounts.findIndex((account) => account.id === id);
    if (index === -1) return false;
    accounts.splice(index, 1);
    return true;
  });

  if (deleted) {
    await fs.rm(getProfilePath(id), { recursive: true, force: true });
  }

  return deleted;
}

export async function renameAccount(id: string, name: string) {
  return updateAccounts((accounts) => {
    const account = accounts.find((item) => item.id === id);
    const cleanName = name.trim();

    if (!account) return undefined;
    if (!cleanName) throw new Error("Account name required.");
    if (cleanName.length > 80) throw new Error("Account name must be 80 characters or fewer.");

    account.name = cleanName;
    account.updatedAt = new Date().toISOString();
    return account;
  });
}

export async function reorderAccounts(ids: string[]) {
  return updateAccounts((accounts) => {
    if (!Array.isArray(ids)) throw new Error("Account order required.");
    if (ids.length !== accounts.length) {
      throw new Error("Account order must include every account.");
    }

    const accountsById = new Map(accounts.map((account) => [account.id, account]));
    const seenIds = new Set<string>();

    for (const id of ids) {
      if (typeof id !== "string" || !accountsById.has(id)) {
        throw new Error("Account order contains unknown account.");
      }
      if (seenIds.has(id)) throw new Error("Account order contains duplicate account.");
      seenIds.add(id);
    }

    accounts.splice(
      0,
      accounts.length,
      ...ids.map((id) => accountsById.get(id)!)
    );

    return accounts;
  });
}

export async function saveUsage(id: string, usage: UsageSnapshot) {
  return updateAccounts((accounts) => {
    const account = accounts.find((item) => item.id === id);
    if (!account) return undefined;

    const previous = account.usage;
    const safeUsage = compactUsage(usage);
    const nextUsage =
      usage.status !== "ok" && previous && hasUsageValues(previous)
        ? {
            ...previous,
            status: usage.status,
            error: usage.error,
            fetchedAt: usage.fetchedAt,
            source: "cache" as const
          }
        : safeUsage;

    account.usage = nextUsage;
    account.updatedAt = new Date().toISOString();
    return account;
  });
}

export async function markLoggedIn(id: string) {
  return updateAccounts((accounts) => {
    const account = accounts.find((item) => item.id === id);
    if (!account) return undefined;
    account.lastLoginAt = new Date().toISOString();
    account.updatedAt = account.lastLoginAt;
    return account;
  });
}

async function readAccounts(): Promise<Account[]> {
  await ensureDataDir();
  try {
    const contents = await fs.readFile(getAccountsPath(), "utf8");
    const parsed = JSON.parse(contents) as AccountsFile;
    return Array.isArray(parsed.accounts) ? parsed.accounts : [];
  } catch (error) {
    if (isNotFound(error)) return [];
    throw error;
  }
}

async function updateAccounts<T>(mutator: (accounts: Account[]) => T | Promise<T>) {
  const run = queue.then(async () => {
    const accounts = await readAccounts();
    const result = await mutator(accounts);
    await writeAccounts(accounts);
    return result;
  });
  queue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

async function recoverOrphanProfiles() {
  return updateAccounts(async (accounts) => {
    const profileIds = await listProfileIds();
    const existingIds = new Set(accounts.map((account) => account.id));
    const orphanIds = profileIds.filter((id) => !existingIds.has(id));

    for (const id of orphanIds) {
      const now = new Date().toISOString();
      accounts.push({
        id,
        name: nextRecoveredAccountName(accounts),
        createdAt: now,
        updatedAt: now
      });
    }

    return accounts;
  });
}

async function listProfileIds() {
  await ensureDataDir();
  const entries = await fs.readdir(getProfilesDir(), { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

async function writeAccounts(accounts: Account[]) {
  await ensureDataDir();
  const data: AccountsFile = { version: 1, accounts };
  const target = getAccountsPath();
  const temp = `${target}.tmp`;
  await fs.writeFile(temp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  await fs.rename(temp, target);
}

async function ensureDataDir() {
  await fs.mkdir(getProfilesDir(), { recursive: true });
}

function getAccountsPath() {
  return path.join(getDataDir(), "accounts.json");
}

function nextAccountName(accounts: Account[]) {
  const usedNames = new Set(accounts.map((account) => account.name));
  for (let index = 1; index < accounts.length + 1000; index += 1) {
    const name = `Account ${index}`;
    if (!usedNames.has(name)) return name;
  }
  return `Account ${Date.now()}`;
}

function nextRecoveredAccountName(accounts: Account[]) {
  const usedNames = new Set(accounts.map((account) => account.name));
  for (let index = 1; index < accounts.length + 1000; index += 1) {
    const name = `Recovered Account ${index}`;
    if (!usedNames.has(name)) return name;
  }
  return `Recovered Account ${Date.now()}`;
}

function hasUsageValues(usage: UsageSnapshot) {
  return usage.windows.some((window) => {
    return (
      window.percentRemaining !== undefined ||
      window.remaining !== undefined ||
      window.limit !== undefined ||
      window.used !== undefined
    );
  });
}

function isNotFound(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}
