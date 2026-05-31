import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAccount, listAccounts } from "../src/lib/store";
import { PATCH } from "../src/pages/api/accounts/order";

let dataDir: string;

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "codex-usage-tracker-"));
  process.env.CODEX_TRACKER_DATA_DIR = dataDir;
});

afterEach(async () => {
  delete process.env.CODEX_TRACKER_DATA_DIR;
  await fs.rm(dataDir, { recursive: true, force: true });
});

describe("account order API", () => {
  it("saves reordered accounts", async () => {
    const first = await createAccount("First");
    const second = await createAccount("Second");

    const response = await PATCH({
      request: jsonRequest({ ids: [second.id, first.id] })
    } as never);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.accounts.map((account: { id: string }) => account.id)).toEqual([
      second.id,
      first.id
    ]);
    expect((await listAccounts()).map((account) => account.id)).toEqual([second.id, first.id]);
  });

  it("rejects invalid order without changing stored order", async () => {
    const first = await createAccount("First");
    const second = await createAccount("Second");

    const response = await PATCH({
      request: jsonRequest({ ids: [first.id, first.id] })
    } as never);

    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/duplicate/i);
    expect((await listAccounts()).map((account) => account.id)).toEqual([first.id, second.id]);
  });
});

function jsonRequest(body: unknown) {
  return new Request("http://localhost/api/accounts/order", {
    method: "PATCH",
    body: JSON.stringify(body)
  });
}
