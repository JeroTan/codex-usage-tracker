import type { APIRoute } from "astro";
import { publicAccount } from "~/lib/public";
import { fetchUsageForAccount } from "~/lib/scraper";
import { getAccount, saveUsage } from "~/lib/store";

export const prerender = false;

export const POST: APIRoute = async ({ params }) => {
  const id = params.id;
  if (!id) return Response.json({ error: "Account id required." }, { status: 400 });

  const account = await getAccount(id);
  if (!account) return Response.json({ error: "Account not found." }, { status: 404 });

  const usage = await fetchUsageForAccount(account, { mode: "refresh", visible: true });
  await saveUsage(id, usage);

  return Response.json({ account: publicAccount(await getAccount(id)) });
};
