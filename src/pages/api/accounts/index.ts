import type { APIRoute } from "astro";
import { publicAccount, publicAccounts } from "~/lib/public";
import { createAccount, listAccounts } from "~/lib/store";

export const prerender = false;

export const GET: APIRoute = async () => {
  return Response.json({ accounts: publicAccounts(await listAccounts()) });
};

export const POST: APIRoute = async ({ request }) => {
  const body = await request.json().catch(() => ({}));
  const name = typeof body.name === "string" ? body.name : "";

  try {
    const account = await createAccount(name || undefined);
    return Response.json({ account: publicAccount(account) }, { status: 201 });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Could not create account." },
      { status: 400 }
    );
  }
};
