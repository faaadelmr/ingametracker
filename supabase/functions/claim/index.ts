import {
  checkRateLimit,
  CORS_HEADERS,
  getClientIp,
  getServiceClient,
  isValidUuid,
  jsonResponse,
  normalizeSyncCode,
  readJsonBodyCapped,
  sha256Hex,
} from "../_shared/auth.ts";

const MAX_DEVICES_PER_ACCOUNT = 5;
const MAX_BODY_BYTES = 4 * 1024;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const supabase = getServiceClient();
  const ip = getClientIp(req);

  // Strict rate limit: 5 attempts per 15 minutes per IP
  const allowed = await checkRateLimit(supabase, "claim", ip, 5, 900);
  if (!allowed) return jsonResponse({ error: "Too many attempts. Try again in 15 minutes." }, 429);

  const parsedBody = await readJsonBodyCapped(req, MAX_BODY_BYTES);
  if (!parsedBody.ok) return parsedBody.response;
  const body = parsedBody.data;
  const rawCode = typeof body.syncCode === "string" ? body.syncCode : "";
  const deviceId = typeof body.deviceId === "string" ? body.deviceId.trim() : "";
  const deviceName = typeof body.deviceName === "string" ? body.deviceName.slice(0, 80) : "Windows PC";

  const normCode = normalizeSyncCode(rawCode);
  if (normCode.length !== 8 || !isValidUuid(deviceId)) {
    return jsonResponse({ error: "Invalid sync code or deviceId format" }, 400);
  }

  const codeHash = await sha256Hex(normCode);
  const { data: account } = await supabase
    .from("sync_accounts")
    .select("id")
    .eq("code_hash", codeHash)
    .maybeSingle();

  if (!account) {
    return jsonResponse({ error: "Invalid sync code" }, 404);
  }

  // Check if this deviceId already exists
  const { data: existingDevice } = await supabase
    .from("devices")
    .select("id, account_id")
    .eq("id", deviceId)
    .maybeSingle();

  if (existingDevice && existingDevice.account_id !== account.id) {
    return jsonResponse({ error: "Device is already linked to another account" }, 409);
  }

  const deviceSecret = crypto.randomUUID() + "-" + crypto.randomUUID();
  const secretHash = await sha256Hex(deviceSecret);
  const nowIso = new Date().toISOString();

  if (existingDevice) {
    // Re-claiming on the same account rotates this device's secret safely
    const { error: updErr } = await supabase
      .from("devices")
      .update({
        secret_hash: secretHash,
        name: deviceName,
        last_seen: nowIso,
      })
      .eq("id", deviceId)
      .eq("account_id", account.id);
    if (updErr) {
      console.error("[claim] update device failed:", updErr.code, updErr.message);
      return jsonResponse({ error: "Failed to update device credentials" }, 500);
    }
  } else {
    const { count } = await supabase
      .from("devices")
      .select("id", { count: "exact", head: true })
      .eq("account_id", account.id);

    if ((count ?? 0) >= MAX_DEVICES_PER_ACCOUNT) {
      return jsonResponse({ error: "Device limit reached for this sync account" }, 403);
    }

    const { error: insErr } = await supabase.from("devices").insert({
      id: deviceId,
      account_id: account.id,
      secret_hash: secretHash,
      name: deviceName,
      last_seen: nowIso,
    });
    if (insErr) {
      console.error("[claim] insert device failed:", insErr.code, insErr.message);
      if (insErr.code === "23505") {
        return jsonResponse({ error: "Device is already linked to another account" }, 409);
      }
      if (insErr.code === "P0001") {
        return jsonResponse({ error: "Device limit reached for this sync account" }, 403);
      }
      return jsonResponse({ error: "Failed to link device" }, 500);
    }
  }

  return jsonResponse({ accountId: account.id, deviceSecret });
});
