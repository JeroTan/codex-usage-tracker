import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import * as tar from "tar";
import { getDataDir, getProfilesDir, listAccounts } from "./store";
import type { Account, AccountsFile } from "./types";

const FORMAT_ID = "codex-usage-tracker-state";
const FORMAT_VERSION = 1;
const MANIFEST_FILE = "manifest.json";
const ACCOUNTS_FILE = "accounts.json";
const PROFILES_DIR = "profiles";
const BACKUPS_DIR = "backups";

const VOLATILE_FILE_NAMES = new Set([
  "devtoolsactiveport",
  "lockfile",
  "singletoncookie",
  "singletonlock",
  "singletonsocket"
]);

const VOLATILE_DIR_NAMES = new Set([
  "browsermetrics",
  "cache",
  "code cache",
  "crashpad",
  "dawncache",
  "gpucache",
  "grshadercache",
  "shadercache"
]);

export interface StateArchiveManifest {
  formatId: typeof FORMAT_ID;
  version: typeof FORMAT_VERSION;
  createdAt: string;
  appVersion: string;
  accountCount: number;
}

export interface ImportSummary {
  accountsImported: number;
  backupCreated: string;
}

export async function exportStateArchive(): Promise<Buffer> {
  const exportRoot = await fs.mkdtemp(path.join(os.tmpdir(), "codex-usage-export-"));
  const archivePath = path.join(os.tmpdir(), `codex-usage-${Date.now()}.tcdx`);

  try {
    const accounts = await listAccounts();
    const manifest: StateArchiveManifest = {
      formatId: FORMAT_ID,
      version: FORMAT_VERSION,
      createdAt: new Date().toISOString(),
      appVersion: await readAppVersion(),
      accountCount: accounts.length
    };

    await fs.writeFile(
      path.join(exportRoot, MANIFEST_FILE),
      `${JSON.stringify(manifest, null, 2)}\n`,
      "utf8"
    );
    await fs.writeFile(
      path.join(exportRoot, ACCOUNTS_FILE),
      `${JSON.stringify({ version: 1, accounts } satisfies AccountsFile, null, 2)}\n`,
      "utf8"
    );

    await copyProfilesForExport(path.join(exportRoot, PROFILES_DIR));

    await tar.c(
      {
        cwd: exportRoot,
        file: archivePath,
        gzip: true,
        portable: true
      },
      [MANIFEST_FILE, ACCOUNTS_FILE, PROFILES_DIR]
    );

    return await fs.readFile(archivePath);
  } finally {
    await fs.rm(exportRoot, { recursive: true, force: true });
    await fs.rm(archivePath, { force: true });
  }
}

export async function importStateArchive(archive: Buffer): Promise<ImportSummary> {
  const importRoot = await fs.mkdtemp(path.join(os.tmpdir(), "codex-usage-import-"));
  const archivePath = path.join(importRoot, "state.tcdx");
  const extractRoot = path.join(importRoot, "extract");

  try {
    await fs.mkdir(extractRoot, { recursive: true });
    await fs.writeFile(archivePath, archive);

    let validationError: Error | undefined;
    await tar.x({
      cwd: extractRoot,
      file: archivePath,
      gzip: true,
      preservePaths: false,
      filter(entryPath, entry) {
        if (validationError) return false;

        try {
          validateArchivePath(entryPath);
        } catch (error) {
          validationError = error instanceof Error ? error : new Error("Archive contains invalid paths.");
          return false;
        }

        if ("type" in entry && (entry.type === "SymbolicLink" || entry.type === "Link")) {
          validationError = new Error("Archive contains unsupported link entries.");
          return false;
        }

        return true;
      }
    });

    if (validationError) {
      throw validationError;
    }

    const manifest = await readManifest(extractRoot);
    const accountsFile = await readAccountsFile(extractRoot);
    validateManifest(manifest, accountsFile.accounts.length);
    validateAccountsFile(accountsFile);
    await validateExtractedProfiles(extractRoot, accountsFile.accounts);

    const backupCreated = await backupCurrentState();
    await replaceCurrentState(extractRoot, accountsFile);

    return {
      accountsImported: accountsFile.accounts.length,
      backupCreated
    };
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : "Could not import state archive.");
  } finally {
    await fs.rm(importRoot, { recursive: true, force: true });
  }
}

export function stateExportFilename(date = new Date()) {
  const stamp = date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "")
    .replace("T", "-")
    .slice(0, 13);
  return `codex-usage-tracker-${stamp}.tcdx`;
}

async function copyProfilesForExport(targetProfilesDir: string) {
  const sourceProfilesDir = getProfilesDir();
  await fs.mkdir(targetProfilesDir, { recursive: true });

  if (!(await exists(sourceProfilesDir))) return;

  await fs.cp(sourceProfilesDir, targetProfilesDir, {
    recursive: true,
    force: true,
    filter: (source) => !isVolatileProfilePath(source, sourceProfilesDir)
  });
}

function isVolatileProfilePath(source: string, sourceProfilesDir: string) {
  const relative = path.relative(sourceProfilesDir, source);
  if (!relative) return false;
  const segments = relative.split(path.sep).map((segment) => segment.toLowerCase());
  const base = segments.at(-1) ?? "";
  return (
    VOLATILE_FILE_NAMES.has(base) ||
    VOLATILE_DIR_NAMES.has(base) ||
    base.includes("cache") ||
    segments.some((segment) => VOLATILE_DIR_NAMES.has(segment))
  );
}

async function readManifest(extractRoot: string) {
  const manifest = await readJson<StateArchiveManifest>(path.join(extractRoot, MANIFEST_FILE));
  if (!manifest || typeof manifest !== "object") {
    throw new Error("Archive manifest missing.");
  }
  return manifest;
}

async function readAccountsFile(extractRoot: string) {
  const accountsFile = await readJson<AccountsFile>(path.join(extractRoot, ACCOUNTS_FILE));
  if (!accountsFile || typeof accountsFile !== "object") {
    throw new Error("Archive accounts file missing.");
  }
  return accountsFile;
}

function validateManifest(manifest: StateArchiveManifest, accountCount: number) {
  if (manifest.formatId !== FORMAT_ID) {
    throw new Error("Invalid .tcdx archive format.");
  }
  if (manifest.version !== FORMAT_VERSION) {
    throw new Error("Unsupported .tcdx archive version.");
  }
  if (manifest.accountCount !== accountCount) {
    throw new Error("Archive account count mismatch.");
  }
}

function validateAccountsFile(accountsFile: AccountsFile) {
  if (accountsFile.version !== 1 || !Array.isArray(accountsFile.accounts)) {
    throw new Error("Invalid accounts file.");
  }

  const seenIds = new Set<string>();
  for (const account of accountsFile.accounts) {
    validateAccount(account);
    if (seenIds.has(account.id)) throw new Error("Archive contains duplicate account ids.");
    seenIds.add(account.id);
  }
}

function validateAccount(account: Account) {
  if (!account || typeof account !== "object") throw new Error("Invalid account.");
  if (!isSafeId(account.id)) throw new Error("Invalid account id.");
  if (typeof account.name !== "string" || !account.name.trim()) {
    throw new Error("Invalid account name.");
  }
  if (account.name.length > 80) throw new Error("Invalid account name.");
  if (typeof account.createdAt !== "string" || typeof account.updatedAt !== "string") {
    throw new Error("Invalid account timestamps.");
  }
  if (account.lastLoginAt !== undefined && typeof account.lastLoginAt !== "string") {
    throw new Error("Invalid account login timestamp.");
  }
}

async function validateExtractedProfiles(extractRoot: string, accounts: Account[]) {
  const profilesDir = path.join(extractRoot, PROFILES_DIR);
  const accountIds = new Set(accounts.map((account) => account.id));

  await fs.mkdir(profilesDir, { recursive: true });
  await assertNoLinks(profilesDir);

  const entries = await fs.readdir(profilesDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) throw new Error("Invalid profile entry.");
    if (!isSafeId(entry.name)) throw new Error("Invalid profile id.");
    if (!accountIds.has(entry.name)) throw new Error("Archive contains profile without account.");
  }
}

async function assertNoLinks(root: string) {
  const entries = await fs.readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(root, entry.name);
    if (entry.isSymbolicLink()) throw new Error("Archive contains unsupported link entries.");
    if (entry.isDirectory()) await assertNoLinks(fullPath);
  }
}

async function backupCurrentState() {
  const dataDir = getDataDir();
  const backupRoot = path.join(dataDir, BACKUPS_DIR, `pre-import-${fileTimestamp()}`);
  await fs.mkdir(backupRoot, { recursive: true });

  const accountsPath = path.join(dataDir, ACCOUNTS_FILE);
  const profilesDir = getProfilesDir();

  if (await exists(accountsPath)) {
    await fs.copyFile(accountsPath, path.join(backupRoot, ACCOUNTS_FILE));
  }
  if (await exists(profilesDir)) {
    await fs.cp(profilesDir, path.join(backupRoot, PROFILES_DIR), { recursive: true, force: true });
  } else {
    await fs.mkdir(path.join(backupRoot, PROFILES_DIR), { recursive: true });
  }

  return backupRoot;
}

async function replaceCurrentState(extractRoot: string, accountsFile: AccountsFile) {
  const dataDir = getDataDir();
  const importedProfilesDir = path.join(extractRoot, PROFILES_DIR);
  const targetAccountsPath = path.join(dataDir, ACCOUNTS_FILE);
  const targetAccountsTemp = `${targetAccountsPath}.tmp`;

  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(
    targetAccountsTemp,
    `${JSON.stringify(accountsFile, null, 2)}\n`,
    "utf8"
  );
  await fs.rename(targetAccountsTemp, targetAccountsPath);

  await fs.rm(getProfilesDir(), { recursive: true, force: true });
  await fs.mkdir(getProfilesDir(), { recursive: true });
  if (await exists(importedProfilesDir)) {
    await fs.cp(importedProfilesDir, getProfilesDir(), { recursive: true, force: true });
  }
}

function validateArchivePath(entryPath: string) {
  if (!entryPath || entryPath.includes("\0")) throw new Error("Archive contains invalid paths.");
  if (entryPath.startsWith("/") || entryPath.startsWith("\\")) {
    throw new Error("Archive contains unsafe paths.");
  }
  if (/^[a-zA-Z]:[\\/]/.test(entryPath)) throw new Error("Archive contains unsafe paths.");

  const normalized = path.posix.normalize(entryPath.replace(/\\/g, "/"));
  if (normalized === "." || normalized.startsWith("../") || normalized.includes("/../")) {
    throw new Error("Archive contains unsafe paths.");
  }

  const topLevel = normalized.split("/")[0];
  if (![MANIFEST_FILE, ACCOUNTS_FILE, PROFILES_DIR].includes(topLevel)) {
    throw new Error("Archive contains unknown files.");
  }
}

function isSafeId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-fA-F-]{36}$/.test(value);
}

async function readJson<T>(filePath: string): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8")) as T;
  } catch {
    throw new Error(`Invalid ${path.basename(filePath)}.`);
  }
}

async function readAppVersion() {
  try {
    const packageJson = JSON.parse(
      await fs.readFile(path.join(process.cwd(), "package.json"), "utf8")
    ) as { version?: string };
    return packageJson.version ?? "unknown";
  } catch {
    return "unknown";
  }
}

function fileTimestamp(date = new Date()) {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "")
    .replace("T", "-");
}

async function exists(target: string) {
  return fs
    .stat(target)
    .then(() => true)
    .catch(() => false);
}
