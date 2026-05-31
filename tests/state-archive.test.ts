import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import * as tar from "tar";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  exportStateArchive,
  importStateArchive,
  stateExportFilename
} from "../src/lib/state-archive";
import {
  createAccount,
  deleteAccount,
  getProfilePath,
  listAccounts
} from "../src/lib/store";

let dataDir: string;

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "codex-usage-tracker-"));
  process.env.CODEX_TRACKER_DATA_DIR = dataDir;
});

afterEach(async () => {
  delete process.env.CODEX_TRACKER_DATA_DIR;
  await fs.rm(dataDir, { recursive: true, force: true });
});

describe("state archive", () => {
  it("exports manifest, accounts, profiles, and excludes volatile browser files", async () => {
    const account = await createAccount("Saved");
    await fs.mkdir(path.join(getProfilePath(account.id), "Default"), { recursive: true });
    await fs.writeFile(path.join(getProfilePath(account.id), "Cookies"), "cookie", "utf8");
    await fs.writeFile(path.join(getProfilePath(account.id), "SingletonLock"), "lock", "utf8");
    await fs.mkdir(path.join(getProfilePath(account.id), "GPUCache"), { recursive: true });
    await fs.writeFile(path.join(getProfilePath(account.id), "GPUCache", "blob"), "x", "utf8");

    const archive = await exportStateArchive();
    const extractDir = await extractArchive(archive);

    const manifest = JSON.parse(await fs.readFile(path.join(extractDir, "manifest.json"), "utf8"));
    const accounts = JSON.parse(await fs.readFile(path.join(extractDir, "accounts.json"), "utf8"));

    expect(manifest).toMatchObject({
      formatId: "codex-usage-tracker-state",
      version: 1,
      accountCount: 1
    });
    expect(accounts.accounts[0]).toMatchObject({ id: account.id, name: "Saved" });
    await expect(
      fs.readFile(path.join(extractDir, "profiles", account.id, "Cookies"), "utf8")
    ).resolves.toBe("cookie");
    await expect(
      fs.stat(path.join(extractDir, "profiles", account.id, "SingletonLock"))
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      fs.stat(path.join(extractDir, "profiles", account.id, "GPUCache"))
    ).rejects.toMatchObject({ code: "ENOENT" });

    await fs.rm(extractDir, { recursive: true, force: true });
  });

  it("imports as full replacement and creates backup", async () => {
    const saved = await createAccount("Saved");
    await fs.mkdir(getProfilePath(saved.id), { recursive: true });
    await fs.writeFile(path.join(getProfilePath(saved.id), "Cookies"), "cookie", "utf8");
    const archive = await exportStateArchive();

    await deleteAccount(saved.id);
    await createAccount("Current");

    const summary = await importStateArchive(archive);
    const accounts = await listAccounts();

    expect(summary.accountsImported).toBe(1);
    expect(summary.backupCreated).toContain("pre-import-");
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({ id: saved.id, name: "Saved" });
    await expect(
      fs.readFile(path.join(getProfilePath(saved.id), "Cookies"), "utf8")
    ).resolves.toBe("cookie");
    await expect(
      fs.stat(path.join(summary.backupCreated, "accounts.json"))
    ).resolves.toBeTruthy();
  });

  it("rejects corrupt archives without altering state", async () => {
    const account = await createAccount("Keep");

    await expect(importStateArchive(Buffer.from("not a tar"))).rejects.toThrow();

    expect((await listAccounts())[0].id).toBe(account.id);
  });

  it("rejects missing manifest, wrong version, and unsafe paths", async () => {
    const account = await createAccount("Keep");

    await expect(importStateArchive(await makeArchive({ manifest: false }))).rejects.toThrow(
      /manifest/i
    );
    await expect(importStateArchive(await makeArchive({ version: 999 }))).rejects.toThrow(
      /version/i
    );
    await expect(importStateArchive(await makeArchive({ prefix: "../bad" }))).rejects.toThrow(
      /unsafe paths/i
    );

    expect((await listAccounts())[0].id).toBe(account.id);
  });

  it("creates stable .tcdx export filenames", () => {
    expect(stateExportFilename(new Date("2026-05-31T07:08:09.000Z"))).toBe(
      "codex-usage-tracker-20260531-0708.tcdx"
    );
  });
});

async function extractArchive(archive: Buffer) {
  const extractDir = await fs.mkdtemp(path.join(os.tmpdir(), "codex-usage-extract-"));
  const archivePath = path.join(extractDir, "state.tcdx");
  await fs.writeFile(archivePath, archive);
  await tar.x({ cwd: extractDir, file: archivePath, gzip: true });
  return extractDir;
}

async function makeArchive({
  manifest = true,
  version = 1,
  prefix
}: {
  manifest?: boolean;
  version?: number;
  prefix?: string;
}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codex-usage-fixture-"));
  const archivePath = path.join(root, "fixture.tcdx");
  const files = ["accounts.json", "profiles"];

  await fs.writeFile(
    path.join(root, "accounts.json"),
    `${JSON.stringify({ version: 1, accounts: [] }, null, 2)}\n`,
    "utf8"
  );
  await fs.mkdir(path.join(root, "profiles"));

  if (manifest) {
    files.unshift("manifest.json");
    await fs.writeFile(
      path.join(root, "manifest.json"),
      `${JSON.stringify(
        {
          formatId: "codex-usage-tracker-state",
          version,
          createdAt: new Date().toISOString(),
          appVersion: "test",
          accountCount: 0
        },
        null,
        2
      )}\n`,
      "utf8"
    );
  }

  await tar.c({ cwd: root, file: archivePath, gzip: true, prefix }, files);
  const archive = await fs.readFile(archivePath);
  await fs.rm(root, { recursive: true, force: true });
  return archive;
}
