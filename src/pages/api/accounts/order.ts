import type { APIRoute } from "astro";
import { publicAccounts } from "~/lib/public";
import { reorderAccounts } from "~/lib/store";

export const prerender = false;

export const PATCH: APIRoute = async ({ request }) => {
  const body = await request.json().catch(() => ({}));
  const ids = Array.isArray(body.ids) ? body.ids : undefined;

  try {
    const accounts = await reorderAccounts(ids ?? []);
    return Response.json({ accounts: publicAccounts(accounts) });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Could not save account order." },
      { status: 400 }
    );
  }
};
