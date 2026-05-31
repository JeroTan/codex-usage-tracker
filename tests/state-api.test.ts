import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as exportState } from "../src/pages/api/state/export";
import { POST as importState } from "../src/pages/api/state/import";
import { createAccount, getProfilePath, listAccounts } from "../src/lib/store";

let dataDir: string;

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "codex-usage-tracker-"));
  process.env.CODEX_TRACKER_DATA_DIR = dataDir;
});

afterEach(async () => {
  delete process.env.CODEX_TRACKER_DATA_DIR;
  await fs.rm(dataDir, { recursive: true, force: true });
});

describe("state API", () => {
  it("exports .tcdx attachment", async () => {
    const account = await createAccount("Export me");
    await fs.mkdir(getProfilePath(account.id), { recursive: true });
    await fs.writeFile(path.join(getProfilePath(account.id), "Cookies"), "cookie", "utf8");

    const response = await exportState({} as never);

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(response.headers.get("Content-Disposition")).toMatch(
      /^attachment; filename="codex-usage-tracker-\d{8}-\d{4}\.tcdx"$/
    );
    expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
  });

  it("imports valid .tcdx and returns reloadable accounts", async () => {
    const account = await createAccount("Saved");
    await fs.mkdir(getProfilePath(account.id), { recursive: true });
    await fs.writeFile(path.join(getProfilePath(account.id), "Cookies"), "cookie", "utf8");
    const exported = await exportState({} as never);
    const archive = await exported.arrayBuffer();

    await fs.rm(dataDir, { recursive: true, force: true });
    await createAccount("Current");

    const response = await importState({
      request: multipartRequest(new File([new Uint8Array(archive)], "state.tcdx"))
    } as never);
    const payload = await response.json();

    expect(response.status, JSON.stringify(payload)).toBe(200);
    expect(payload.summary.accountsImported).toBe(1);
    expect(payload.accounts).toHaveLength(1);
    expect(payload.accounts[0]).toMatchObject({ id: account.id, name: "Saved" });
    await expect(
      fs.readFile(path.join(getProfilePath(account.id), "Cookies"), "utf8")
    ).resolves.toBe("cookie");
  });

  it("rejects invalid imports without altering current state", async () => {
    const account = await createAccount("Keep");

    const response = await importState({
      request: multipartRequest(new File(["nope"], "broken.tcdx"))
    } as never);

    expect(response.status).toBe(400);
    expect((await response.json()).error).toBeTruthy();
    expect((await listAccounts())[0]).toMatchObject({ id: account.id, name: "Keep" });
  });
});

function multipartRequest(file: Blob) {
  const formData = new FormData();
  formData.append("file", file, "state.tcdx");
  return { formData: async () => formData } as Request;
}
