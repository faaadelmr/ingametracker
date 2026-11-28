import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

// 31-character unambiguous alphabet (excludes 0/O, 1/I/L)
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, x-igt-device-id, x-igt-device-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

export function getServiceClient(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  return createClient(url, serviceKey, { auth: { persistSession: false } });
}

export function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value.trim());
}

export function isValidIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length < 10 || trimmed.length > 64) return false;
  return Number.isFinite(Date.parse(trimmed));
}

/**
 * Streams and parses a JSON object body while strictly enforcing a byte cap BEFORE allocating
 * unbounded memory (prevents OOM DoS on Edge Function isolates).
 */
export async function readJsonBodyCapped(
  req: Request,
  maxBytes: number,
): Promise<
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; response: Response }
> {
  const clHeader = req.headers.get("content-length");
  if (clHeader !== null) {
    const parsedLen = Number(clHeader);
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      return { ok: false, response: jsonResponse({ error: "Payload too large" }, 413) };
    }
  }

  if (!req.body) {
    return { ok: false, response: jsonResponse({ error: "Invalid JSON payload" }, 400) };
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, response: jsonResponse({ error: "Payload too large" }, 413) };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, response: jsonResponse({ error: "Failed to read request body" }, 400) };
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const text = new TextDecoder().decode(combined);
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, response: jsonResponse({ error: "Invalid JSON payload" }, 400) };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, response: jsonResponse({ error: "Invalid JSON payload" }, 400) };
  }
}

export function normalizeSyncCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/**
 * Generates an unbiased 8-character sync code using rejection sampling.
 */
export function generateSyncCode(): string {
  const maxValid = 256 - (256 % CODE_ALPHABET.length); // 248 for length 31
  const buf = new Uint8Array(16);
  let out = "";
  while (out.length < 8) {
    crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length && out.length < 8; i++) {
      if (buf[i] < maxValid) {
        out += CODE_ALPHABET[buf[i] % CODE_ALPHABET.length];
      }
    }
  }
  return `${out.slice(0, 4)}-${out.slice(4, 8)}`;
}

export function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

export async function sha256Hex(input: string): Promise<string> {
  const pepper = Deno.env.get("IGT_CODE_PEPPER")?.trim();
  if (!pepper || pepper.length < 8) {
    throw new Error("Server misconfiguration: IGT_CODE_PEPPER must be set");
  }
  const data = new TextEncoder().encode(`${pepper}:${input}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function getClientIp(req: Request): string {
  // Prefer edge-injected headers (Cloudflare / Supabase reverse proxy) over raw client XFF
  const candidate =
    req.headers.get("cf-connecting-ip") ||
    req.headers.get("x-real-ip") ||
    req.headers.get("x-forwarded-for")?.split(",").at(-1) ||
    "unknown";
  return candidate.trim().slice(0, 64) || "unknown";
}

export async function checkRateLimit(
  supabase: SupabaseClient,
  bucket: string,
  ip: string,
  maxRequests: number,
  windowSeconds: number,
): Promise<boolean> {
  const key = `${bucket}:${ip}`;
  const now = new Date();

  // Opportunistically prune stale rate-limit rows older than 24 hours (~5% of requests)
  if (Math.random() < 0.05) {
    const cutoff = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
    supabase.from("rate_limits").delete().lt("window_start", cutoff).then(() => {});
  }

  // Atomic Postgres RPC (zero read-modify-write race condition under concurrency)
  const { data: rpcAllowed, error: rpcErr } = await supabase.rpc("check_rate_limit", {
    p_key: key,
    p_max_requests: maxRequests,
    p_window_seconds: windowSeconds,
  });
  if (!rpcErr && typeof rpcAllowed === "boolean") {
    return rpcAllowed;
  }

  // Safe fallback if Edge Function is deployed slightly before migration runs
  const { data } = await supabase
    .from("rate_limits")
    .select("count, window_start")
    .eq("key", key)
    .maybeSingle();

  if (!data) {
    await supabase.from("rate_limits").insert({ key, count: 1, window_start: now.toISOString() });
    return true;
  }

  const windowStart = new Date(data.window_start);
  const elapsedSec = (now.getTime() - windowStart.getTime()) / 1000;
  if (elapsedSec > windowSeconds) {
    await supabase
      .from("rate_limits")
      .update({ count: 1, window_start: now.toISOString() })
      .eq("key", key);
    return true;
  }

  if (data.count >= maxRequests) {
    return false;
  }

  await supabase
    .from("rate_limits")
    .update({ count: data.count + 1 })
    .eq("key", key);
  return true;
}

const LAST_SEEN_THROTTLE_MS = 5 * 60 * 1000;

export async function verifyDevice(
  supabase: SupabaseClient,
  req: Request,
): Promise<{ accountId: string; deviceId: string } | null> {
  const deviceId = req.headers.get("x-igt-device-id")?.trim();
  const deviceSecret = req.headers.get("x-igt-device-secret")?.trim();
  if (!isValidUuid(deviceId) || !deviceSecret || deviceSecret.length < 16) return null;

  const secretHash = await sha256Hex(deviceSecret);
  const { data } = await supabase
    .from("devices")
    .select("id, account_id, secret_hash, last_seen")
    .eq("id", deviceId)
    .maybeSingle();

  if (!data || !timingSafeEqual(data.secret_hash, secretHash)) return null;

  const lastSeenMs = data.last_seen ? Date.parse(data.last_seen) : NaN;
  if (!Number.isFinite(lastSeenMs) || Date.now() - lastSeenMs > LAST_SEEN_THROTTLE_MS) {
    await supabase
      .from("devices")
      .update({ last_seen: new Date().toISOString() })
      .eq("id", deviceId)
      .eq("account_id", data.account_id);
  }

  return { accountId: data.account_id, deviceId: data.id };
}
