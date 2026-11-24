import {
  checkRateLimit,
  CORS_HEADERS,
  generateSyncCode,
  getClientIp,
  getServiceClient,
  isValidUuid,
  jsonResponse,
  normalizeSyncCode,
  sha256Hex,
} from "../_shared/auth.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const supabase = getServiceClient();
  const ip = getClientIp(req);

  // Max 3 new sync accounts per hour per IP
  const allowed = await checkRateLimit(supabase, "register", ip, 3, 3600);
  if (!allowed) return jsonResponse({ error: "Rate limit exceeded" }, 429);

  const body = await req.json().catch(() => null);
  const deviceId = typeof body?.deviceId === "string" ? body.deviceId.trim() : "";
  const deviceName = typeof body?.deviceName === "string" ? body.deviceName.slice(0, 80) : "Windows PC";
  if (!isValidUuid(deviceId)) {
    return jsonResponse({ error: "Invalid or missing deviceId" }, 400);
  }

  // Reject if this deviceId is already registered (prevents hijacking an existing device)
  const { data: existingDevice } = await supabase
    .from("devices")
    .select("id")
    .eq("id", deviceId)
    .maybeSingle();
  if (existingDevice) {
    return jsonResponse({ error: "Device is already registered" }, 409);
  }

  // Generate unique 8-char sync code
  let syncCode = "";
  let accountId = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    syncCode = generateSyncCode();
    const codeHash = await sha256Hex(normalizeSyncCode(syncCode));
    const { data, error } = await supabase
      .from("sync_accounts")
      .insert({ code_hash: codeHash })
      .select("id")
      .single();
    if (!error && data) {
      accountId = data.id;
      break;
    }
  }
  if (!accountId) return jsonResponse({ error: "Failed to allocate sync code" }, 500);

  const deviceSecret = crypto.randomUUID() + "-" + crypto.randomUUID();
  const secretHash = await sha256Hex(deviceSecret);

  // Use INSERT (never UPSERT) so concurrent duplicate deviceId cannot hijack another account
  const { error: devErr } = await supabase.from("devices").insert({
    id: deviceId,
    account_id: accountId,
    secret_hash: secretHash,
    name: deviceName,
    last_seen: new Date().toISOString(),
  });
  if (devErr) {
    await supabase.from("sync_accounts").delete().eq("id", accountId);
    const status = devErr.code === "23505" ? 409 : 500;
    return jsonResponse({ error: devErr.message }, status);
  }

  return jsonResponse({ accountId, syncCode, deviceSecret });
});
