import type { APIRoute } from "astro";
import { publicAccount } from "~/lib/public";
import { fetchUsageForAccount } from "~/lib/scraper";
import { createAccount, getAccount, markLoggedIn, saveUsage } from "~/lib/store";

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  const body = await request.json().catch(() => ({}));
  const name = typeof body.name === "string" ? body.name : undefined;
  const account = await createAccount(name);

  const usage = await fetchUsageForAccount(account, { mode: "login" });
  await saveUsage(account.id, usage);
  if (usage.status === "ok") await markLoggedIn(account.id);

  return Response.json({ account: publicAccount(await getAccount(account.id)) }, { status: 201 });
};
