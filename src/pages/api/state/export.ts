import type { APIRoute } from "astro";
import { exportStateArchive, stateExportFilename } from "~/lib/state-archive";

export const prerender = false;

export const GET: APIRoute = async () => {
  const archive = await exportStateArchive();
  const filename = stateExportFilename();

  return new Response(new Uint8Array(archive), {
    headers: {
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Content-Type": "application/octet-stream"
    }
  });
};
