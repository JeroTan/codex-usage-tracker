import type { APIRoute } from "astro";
import { publicAccounts } from "~/lib/public";
import { importStateArchive } from "~/lib/state-archive";
import { listAccounts } from "~/lib/store";

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  const formData = await request.formData().catch(() => undefined);
  const file = formData?.get("file");

  if (!isUploadFile(file)) {
    return Response.json({ error: ".tcdx file required." }, { status: 400 });
  }

  try {
    const summary = await importStateArchive(Buffer.from(await file.arrayBuffer()));
    return Response.json({
      summary,
      accounts: publicAccounts(await listAccounts())
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Could not import state." },
      { status: 400 }
    );
  }
};

function isUploadFile(value: FormDataEntryValue | null | undefined): value is File {
  return typeof value === "object" && value !== null && typeof value.arrayBuffer === "function";
}
