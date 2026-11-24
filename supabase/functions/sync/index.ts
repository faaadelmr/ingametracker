import {
  checkRateLimit,
  CORS_HEADERS,
  getClientIp,
  getServiceClient,
  isValidUuid,
  jsonResponse,
  verifyDevice,
} from "../_shared/auth.ts";

const MAX_BODY_BYTES = 256 * 1024; // 256 KB cap per sync request
const MAX_ROWS_PER_BATCH = 200;
const MAX_SESSIONS_PER_ACCOUNT = 50_000;

function clampOpt(val: unknown, min: number, max: number): number | null {
  if (typeof val !== "number" || !Number.isFinite(val)) return null;
  if (val < min || val > max) return null;
  return val;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const supabase = getServiceClient();
  const ip = getClientIp(req);
  const allowed = await checkRateLimit(supabase, "sync", ip, 60, 3600);
  if (!allowed) return jsonResponse({ error: "Rate limit exceeded" }, 429);

  const auth = await verifyDevice(supabase, req);
  if (!auth) return jsonResponse({ error: "Unauthorized" }, 401);

  const rawText = await req.text();
  if (rawText.length > MAX_BODY_BYTES) {
    return jsonResponse({ error: "Payload too large" }, 413);
  }

  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== "object") {
      return jsonResponse({ error: "Invalid JSON payload" }, 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "Invalid JSON payload" }, 400);
  }

  const profiles = Array.isArray(body.hardwareProfiles)
    ? (body.hardwareProfiles.slice(0, MAX_ROWS_PER_BATCH) as Record<string, unknown>[])
    : [];
  const games = Array.isArray(body.games)
    ? (body.games.slice(0, MAX_ROWS_PER_BATCH) as Record<string, unknown>[])
    : [];
  const sessions = Array.isArray(body.sessions)
    ? (body.sessions.slice(0, MAX_ROWS_PER_BATCH) as Record<string, unknown>[])
    : [];

  // Load existing profiles for this account so identical hardware fingerprints across two PCs
  // reuse the existing profile ID instead of colliding on unique (account_id, fingerprint).
  const { data: existingProfiles, error: loadProfErr } = await supabase
    .from("hardware_profiles")
    .select("id, fingerprint")
    .eq("account_id", auth.accountId);
  if (loadProfErr) return jsonResponse({ error: loadProfErr.message }, 500);

  const fpToProfileId = new Map<string, string>();
  const ownedProfileIds = new Set<string>();
  for (const ep of existingProfiles ?? []) {
    fpToProfileId.set(ep.fingerprint, ep.id);
    ownedProfileIds.add(ep.id);
  }

  const profileIdRemap = new Map<string, string>();
  if (profiles.length > 0) {
    const newProfileRows: Record<string, unknown>[] = [];
    for (const p of profiles) {
      if (!isValidUuid(p.id)) continue;
      const fp = String(p.fingerprint ?? "").trim().slice(0, 128);
      if (!fp) continue;
      const existingId = fpToProfileId.get(fp);
      if (existingId) {
        profileIdRemap.set(p.id, existingId);
        continue;
      }
      fpToProfileId.set(fp, p.id);
      ownedProfileIds.add(p.id);
      newProfileRows.push({
        id: p.id,
        account_id: auth.accountId,
        device_id: auth.deviceId,
        cpu_name: String(p.cpuName ?? "").slice(0, 160),
        cpu_cores: clampOpt(p.cpuCores, 1, 512),
        cpu_threads: clampOpt(p.cpuThreads, 1, 1024),
        gpu_name: String(p.gpuName ?? "").slice(0, 160),
        gpu_vendor: p.gpuVendor ? String(p.gpuVendor).slice(0, 40) : null,
        gpu_vram_mb: clampOpt(p.gpuVramMb, 0, 524288),
        gpu_driver: p.gpuDriver ? String(p.gpuDriver).slice(0, 80) : null,
        ram_total_mb: clampOpt(p.ramTotalMb, 0, 4194304),
        ram_speed_mhz: clampOpt(p.ramSpeedMhz, 0, 20000),
        os_build: p.osBuild ? String(p.osBuild).slice(0, 120) : null,
        fingerprint: fp,
        first_seen: p.firstSeen,
      });
    }

    if (newProfileRows.length > 0) {
      // Postgres BEFORE UPDATE trigger blocks any cross-account id hijacking (42501)
      const { error: profErr } = await supabase
        .from("hardware_profiles")
        .upsert(newProfileRows, { onConflict: "id", ignoreDuplicates: true });
      if (profErr) {
        const status = profErr.code === "42501" ? 403 : 500;
        return jsonResponse({ error: profErr.message }, status);
      }
    }
  }

  if (games.length > 0) {
    const rows = games
      .filter((g) => isValidUuid(g.id))
      .map((g) => ({
        id: g.id as string,
        account_id: auth.accountId,
        source: String(g.source ?? "manual").slice(0, 32),
        source_id: g.sourceId ? String(g.sourceId).slice(0, 256) : null,
        name: String(g.name ?? "").slice(0, 200),
        install_size: clampOpt(g.installSize, 0, 1e14) ?? 0,
        is_favorite: Boolean(g.isFavorite),
        is_hidden: Boolean(g.isHidden),
        cover_url: g.coverUrl ? String(g.coverUrl).slice(0, 512) : null,
        updated_at: g.updatedAt ?? new Date().toISOString(),
      }));

    if (rows.length > 0) {
      const { error: gamesErr } = await supabase
        .from("games")
        .upsert(rows, { onConflict: "id" });
      if (gamesErr) {
        const status = gamesErr.code === "42501" ? 403 : 500;
        return jsonResponse({ error: gamesErr.message }, status);
      }
    }
  }

  if (sessions.length > 0) {
    const { count: currentSessionCount } = await supabase
      .from("sessions")
      .select("id", { count: "exact", head: true })
      .eq("account_id", auth.accountId);

    if ((currentSessionCount ?? 0) >= MAX_SESSIONS_PER_ACCOUNT) {
      return jsonResponse({ error: "Account session quota exceeded" }, 403);
    }

    // Verify all referenced game_ids actually belong to this account
    const { data: ownedGames } = await supabase
      .from("games")
      .select("id")
      .eq("account_id", auth.accountId);
    const ownedGameIds = new Set((ownedGames ?? []).map((g) => g.id as string));

    const rows = sessions
      .filter((s) => isValidUuid(s.id) && isValidUuid(s.gameId) && ownedGameIds.has(s.gameId as string))
      .map((s) => {
        let profileId: string | null = null;
        if (isValidUuid(s.hardwareProfileId)) {
          const mapped = profileIdRemap.get(s.hardwareProfileId) ?? s.hardwareProfileId;
          if (ownedProfileIds.has(mapped)) {
            profileId = mapped;
          }
        }
        return {
          id: s.id as string,
          account_id: auth.accountId,
          game_id: s.gameId as string,
          device_id: auth.deviceId,
          hardware_profile_id: profileId,
          started_at: s.startedAt,
          ended_at: s.endedAt,
          duration_s: clampOpt(s.durationS, 60, 86400 * 14) ?? 60,
          active_s: clampOpt(s.activeS, 0, 86400 * 14) ?? 0,
          fps_avg: clampOpt(s.fpsAvg, 0, 2000),
          fps_min: clampOpt(s.fpsMin, 0, 2000),
          fps_max: clampOpt(s.fpsMax, 0, 2000),
          fps_low1: clampOpt(s.fpsLow1, 0, 2000),
          fps_low01: clampOpt(s.fpsLow01, 0, 2000),
          cpu_avg: clampOpt(s.cpuAvg, 0, 100),
          cpu_max: clampOpt(s.cpuMax, 0, 100),
          gpu_avg: clampOpt(s.gpuAvg, 0, 100),
          gpu_max: clampOpt(s.gpuMax, 0, 100),
          cpu_temp_max: clampOpt(s.cpuTempMax, -20, 150),
          gpu_temp_max: clampOpt(s.gpuTempMax, -20, 150),
          ram_max: clampOpt(s.ramMax, 0, 4194304),
          game_ram_max: clampOpt(s.gameRamMax, 0, 4194304),
          vram_max: clampOpt(s.vramMax, 0, 524288),
          resolution: s.resolution ? String(s.resolution).slice(0, 32) : null,
          refresh_hz: clampOpt(s.refreshHz, 1, 1000),
        };
      });

    if (rows.length > 0) {
      // Sessions are append-only; ignoreDuplicates prevents overwriting any existing session
      const { error: sessErr } = await supabase
        .from("sessions")
        .upsert(rows, { onConflict: "id", ignoreDuplicates: true });
      if (sessErr) {
        const status = sessErr.code === "42501" ? 403 : 500;
        return jsonResponse({ error: sessErr.message }, status);
      }
    }
  }

  await supabase
    .from("sync_accounts")
    .update({ last_active_at: new Date().toISOString() })
    .eq("id", auth.accountId);

  // Return full remote dataset for merging on this PC
  const [remProfiles, remGames, remSessions] = await Promise.all([
    supabase.from("hardware_profiles").select("*").eq("account_id", auth.accountId),
    supabase.from("games").select("*").eq("account_id", auth.accountId),
    supabase
      .from("sessions")
      .select("*")
      .eq("account_id", auth.accountId)
      .order("started_at", { ascending: false })
      .limit(2000),
  ]);

  if (remProfiles.error || remGames.error || remSessions.error) {
    return jsonResponse({ error: "Failed to read synced records" }, 500);
  }

  return jsonResponse({
    serverTime: new Date().toISOString(),
    hardwareProfiles: remProfiles.data ?? [],
    games: remGames.data ?? [],
    sessions: remSessions.data ?? [],
  });
});
