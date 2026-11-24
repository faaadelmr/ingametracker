import {
  checkRateLimit,
  CORS_HEADERS,
  generateSyncCode,
  getClientIp,
  getServiceClient,
  jsonResponse,
  normalizeSyncCode,
  sha256Hex,
  verifyDevice,
} from "../_shared/auth.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const supabase = getServiceClient();
  const ip = getClientIp(req);
  const allowed = await checkRateLimit(supabase, "rotate", ip, 5, 3600);
  if (!allowed) return jsonResponse({ error: "Rate limit exceeded" }, 429);

  const auth = await verifyDevice(supabase, req);
  if (!auth) return jsonResponse({ error: "Unauthorized" }, 401);

  for (let attempt = 0; attempt < 5; attempt++) {
    const syncCode = generateSyncCode();
    const codeHash = await sha256Hex(normalizeSyncCode(syncCode));
    const { error } = await supabase
      .from("sync_accounts")
      .update({ code_hash: codeHash })
      .eq("id", auth.accountId);
    if (!error) {
      return jsonResponse({ syncCode });
    }
  }

  return jsonResponse({ error: "Failed to rotate sync code" }, 500);
});
