import type { APIRoute } from "astro";
import { publicAccount } from "~/lib/public";
import { deleteAccount, renameAccount } from "~/lib/store";

export const prerender = false;

export const PATCH: APIRoute = async ({ params, request }) => {
  const id = params.id;
  if (!id) return Response.json({ error: "Account id required." }, { status: 400 });

  const body = await request.json().catch(() => ({}));
  const name = typeof body.name === "string" ? body.name : "";

  try {
    const account = await renameAccount(id, name);
    if (!account) return Response.json({ error: "Account not found." }, { status: 404 });
    return Response.json({ account: publicAccount(account) });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Could not rename account." },
      { status: 400 }
    );
  }
};

export const DELETE: APIRoute = async ({ params }) => {
  const id = params.id;
  if (!id) return Response.json({ error: "Account id required." }, { status: 400 });

  const deleted = await deleteAccount(id);
  if (!deleted) return Response.json({ error: "Account not found." }, { status: 404 });

  return Response.json({ ok: true });
};
