import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createAccount,
  deleteAccount,
  getProfilePath,
  listAccounts,
  renameAccount,
  reorderAccounts,
  saveUsage
} from "../src/lib/store";
import type { UsageSnapshot } from "../src/lib/types";

let dataDir: string;

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "codex-usage-tracker-"));
  process.env.CODEX_TRACKER_DATA_DIR = dataDir;
});

afterEach(async () => {
  delete process.env.CODEX_TRACKER_DATA_DIR;
  await fs.rm(dataDir, { recursive: true, force: true });
});

describe("account store", () => {
  it("creates and persists accounts", async () => {
    const account = await createAccount("Personal");
    const accounts = await listAccounts();

    expect(account.name).toBe("Personal");
    expect(accounts).toHaveLength(1);
    expect(accounts[0].id).toBe(account.id);
  });

  it("creates default account names", async () => {
    const first = await createAccount();
    const second = await createAccount();

    expect(first.name).toBe("Account 1");
    expect(second.name).toBe("Account 2");
  });

  it("renames accounts", async () => {
    const account = await createAccount("Work");
    const renamed = await renameAccount(account.id, "Main paid");

    expect(renamed?.name).toBe("Main paid");
    expect((await listAccounts())[0].name).toBe("Main paid");
  });

  it("reorders accounts without changing account data", async () => {
    const first = await createAccount("First");
    const second = await createAccount("Second");
    await saveUsage(first.id, {
      tier: "free",
      status: "ok",
      source: "dom",
      fetchedAt: "2026-05-28T00:00:00.000Z",
      windows: [{ kind: "single", label: "Free usage", remaining: 4, limit: 10 }]
    });

    const reordered = await reorderAccounts([second.id, first.id]);
    const stored = await listAccounts();

    expect(reordered.map((account) => account.id)).toEqual([second.id, first.id]);
    expect(stored.map((account) => account.id)).toEqual([second.id, first.id]);
    expect(stored[1]).toMatchObject({
      id: first.id,
      name: "First",
      usage: { tier: "free" }
    });
  });

  it("rejects invalid account order without changing stored order", async () => {
    const first = await createAccount("First");
    const second = await createAccount("Second");
    const unknown = "11111111-2222-4333-8444-555555555555";

    await expect(reorderAccounts([first.id])).rejects.toThrow(/every account/i);
    await expect(reorderAccounts([first.id, first.id])).rejects.toThrow(/duplicate/i);
    await expect(reorderAccounts([first.id, unknown])).rejects.toThrow(/unknown/i);

    expect((await listAccounts()).map((account) => account.id)).toEqual([first.id, second.id]);
  });

  it("keeps cached stats when refresh needs login", async () => {
    const account = await createAccount("Work");
    const okUsage: UsageSnapshot = {
      tier: "paid",
      status: "ok",
      source: "dom",
      fetchedAt: new Date().toISOString(),
      windows: [
        {
          kind: "five_hour",
          label: "5 hours",
          remaining: 7,
          limit: 25,
          rawText: "5 hours 7 / 25 remaining"
        }
      ]
    };

    await saveUsage(account.id, okUsage);
    await saveUsage(account.id, {
      tier: "unknown",
      status: "needs_login",
      source: "dom",
      fetchedAt: "2026-05-28T00:00:00.000Z",
      windows: [],
      error: "Login required."
    });

    const [stored] = await listAccounts();
    expect(stored.usage?.status).toBe("needs_login");
    expect(stored.usage?.source).toBe("cache");
    expect(stored.usage?.windows[0].remaining).toBe(7);
  });

  it("keeps cached stats when refresh errors", async () => {
    const account = await createAccount("Work");
    await saveUsage(account.id, {
      tier: "paid",
      status: "ok",
      source: "dom",
      fetchedAt: "2026-05-28T00:00:00.000Z",
      windows: [
        {
          kind: "weekly",
          label: "1 week",
          remaining: 80,
          limit: 100
        }
      ]
    });

    await saveUsage(account.id, {
      tier: "unknown",
      status: "error",
      source: "dom",
      fetchedAt: "2026-05-28T01:00:00.000Z",
      windows: [],
      error: "Cloudflare challenge shown."
    });

    const [stored] = await listAccounts();
    expect(stored.usage?.status).toBe("error");
    expect(stored.usage?.source).toBe("cache");
    expect(stored.usage?.windows[0].remaining).toBe(80);
  });

  it("does not preserve old empty ok scrapes when refresh errors", async () => {
    const account = await createAccount("Work");
    await saveUsage(account.id, {
      tier: "unknown",
      status: "ok",
      source: "dom",
      fetchedAt: "2026-05-28T00:00:00.000Z",
      windows: [{ kind: "single", label: "Usage" }]
    });

    await saveUsage(account.id, {
      tier: "unknown",
      status: "error",
      source: "dom",
      fetchedAt: "2026-05-28T01:00:00.000Z",
      windows: [],
      error: "Usage page loaded, but no usage values were visible yet."
    });

    const [stored] = await listAccounts();
    expect(stored.usage?.status).toBe("error");
    expect(stored.usage?.windows).toHaveLength(0);
  });

  it("removes account and stored profile", async () => {
    const account = await createAccount("Backup");
    await fs.mkdir(getProfilePath(account.id), { recursive: true });
    await fs.writeFile(path.join(getProfilePath(account.id), "cookie"), "x", "utf8");

    expect(await deleteAccount(account.id)).toBe(true);
    expect(await listAccounts()).toHaveLength(0);
    await expect(fs.stat(getProfilePath(account.id))).rejects.toMatchObject({
      code: "ENOENT"
    });
  });

  it("recovers accounts when a browser profile still exists", async () => {
    const profileId = "11111111-2222-4333-8444-555555555555";
    await fs.mkdir(getProfilePath(profileId), { recursive: true });

    const accounts = await listAccounts();

    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({
      id: profileId,
      name: "Recovered Account 1"
    });
  });
});
