import type { APIRoute } from "astro";
import { publicAccounts } from "~/lib/public";
import { fetchUsageForAccount } from "~/lib/scraper";
import { listAccounts, saveUsage } from "~/lib/store";

export const prerender = false;

export const POST: APIRoute = async () => {
  const accounts = await listAccounts();

  for (const account of accounts) {
    const usage = await fetchUsageForAccount(account, { mode: "refresh" });
    await saveUsage(account.id, usage);
  }

  return Response.json({ accounts: publicAccounts(await listAccounts()) });
};
