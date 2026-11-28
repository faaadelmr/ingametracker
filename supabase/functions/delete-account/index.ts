import {
  checkRateLimit,
  CORS_HEADERS,
  getClientIp,
  getServiceClient,
  jsonResponse,
  verifyDevice,
} from "../_shared/auth.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const supabase = getServiceClient();
  const ip = getClientIp(req);
  const allowed = await checkRateLimit(supabase, "delete", ip, 5, 3600);
  if (!allowed) return jsonResponse({ error: "Rate limit exceeded" }, 429);

  const auth = await verifyDevice(supabase, req);
  if (!auth) return jsonResponse({ error: "Unauthorized" }, 401);

  const { error } = await supabase.from("sync_accounts").delete().eq("id", auth.accountId);
  if (error) {
    console.error("[delete-account] delete failed:", error.code, error.message);
    return jsonResponse({ error: "Failed to delete sync account" }, 500);
  }

  return jsonResponse({ deleted: true });
});
