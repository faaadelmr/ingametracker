import {
  checkRateLimit,
  CORS_HEADERS,
  getClientIp,
  getServiceClient,
  isValidIsoTimestamp,
  isValidUuid,
  jsonResponse,
  readJsonBodyCapped,
  verifyDevice,
} from "../_shared/auth.ts";

const MAX_BODY_BYTES = 256 * 1024; // 256 KB cap per sync request
const MAX_ROWS_PER_BATCH = 200;
const MAX_SESSIONS_PER_ACCOUNT = 50_000;
const MAX_BENCHMARKS_PER_ACCOUNT = 10_000;

function dbErrorResponse(context: string, err: { code?: string; message?: string }): Response {
  console.error(`[sync] ${context}:`, err.code, err.message);
  if (err.code === "42501") {
    return jsonResponse({ error: "Ownership violation" }, 403);
  }
  if (err.code === "P0001") {
    return jsonResponse({ error: "Account quota exceeded" }, 403);
  }
  return jsonResponse({ error: "Internal sync error" }, 500);
}

function clampOpt(val: unknown, min: number, max: number): number | null {
  if (typeof val !== "number" || !Number.isFinite(val)) return null;
  if (val < min || val > max) return null;
  return val;
}

function storeKey(source: string, sourceId: string | null): string | null {
  if (!sourceId || source === "manual") return null;
  const trimmed = sourceId.trim();
  if (!trimmed) return null;
  return `${source.toLowerCase()}::${trimmed}`;
}

function isNewerIso(candidate: string, existing: string | null): boolean {
  if (!existing) return true;
  const a = Date.parse(candidate);
  const b = Date.parse(existing);
  if (Number.isFinite(a) && Number.isFinite(b)) {
    return a > b;
  }
  return candidate > existing;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const supabase = getServiceClient();
  const ip = getClientIp(req);
  const allowed = await checkRateLimit(supabase, "sync", ip, 120, 3600);
  if (!allowed) return jsonResponse({ error: "Rate limit exceeded" }, 429);

  const auth = await verifyDevice(supabase, req);
  if (!auth) return jsonResponse({ error: "Unauthorized" }, 401);

  const parsedBody = await readJsonBodyCapped(req, MAX_BODY_BYTES);
  if (!parsedBody.ok) return parsedBody.response;
  const body = parsedBody.data;

  const shouldDownload = body.download !== false;
  const profiles = Array.isArray(body.hardwareProfiles)
    ? (body.hardwareProfiles.slice(0, MAX_ROWS_PER_BATCH) as Record<string, unknown>[])
    : [];
  const games = Array.isArray(body.games)
    ? (body.games.slice(0, MAX_ROWS_PER_BATCH) as Record<string, unknown>[])
    : [];
  const sessions = Array.isArray(body.sessions)
    ? (body.sessions.slice(0, MAX_ROWS_PER_BATCH) as Record<string, unknown>[])
    : [];
  const benchmarks = Array.isArray(body.benchmarks)
    ? (body.benchmarks.slice(0, MAX_ROWS_PER_BATCH) as Record<string, unknown>[])
    : [];
  const gameIdentities = Array.isArray(body.gameIdentities)
    ? (body.gameIdentities.slice(0, MAX_ROWS_PER_BATCH) as Record<string, unknown>[])
    : [];
  const profileIdentities = Array.isArray(body.profileIdentities)
    ? (body.profileIdentities.slice(0, MAX_ROWS_PER_BATCH) as Record<string, unknown>[])
    : [];

  // Load existing profiles for this account so identical hardware fingerprints across two PCs
  // reuse the existing profile ID instead of colliding on unique (account_id, fingerprint).
  const { data: existingProfiles, error: loadProfErr } = await supabase
    .from("hardware_profiles")
    .select("id, fingerprint")
    .eq("account_id", auth.accountId);
  if (loadProfErr) return dbErrorResponse("load hardware_profiles", loadProfErr);

  const fpToProfileId = new Map<string, string>();
  const ownedProfileIds = new Set<string>();
  for (const ep of existingProfiles ?? []) {
    fpToProfileId.set(ep.fingerprint, ep.id);
    ownedProfileIds.add(ep.id);
  }

  const profileIdRemap = new Map<string, string>();
  for (const pi of profileIdentities) {
    if (!isValidUuid(pi.id)) continue;
    const fp = String(pi.fingerprint ?? "").trim().slice(0, 128);
    if (!fp) continue;
    const canonicalId = fpToProfileId.get(fp);
    if (canonicalId && canonicalId !== pi.id) {
      profileIdRemap.set(pi.id, canonicalId);
    }
  }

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
        first_seen: isValidIsoTimestamp(p.firstSeen) ? p.firstSeen : new Date().toISOString(),
      });
    }

    if (newProfileRows.length > 0) {
      const { error: profErr } = await supabase
        .from("hardware_profiles")
        .upsert(newProfileRows, { onConflict: "id", ignoreDuplicates: true });
      if (profErr) return dbErrorResponse("upsert hardware_profiles", profErr);
    }
  }

  // Load existing games for this account so identical store games (source + source_id)
  // scanned independently on two PCs remap to one canonical game ID instead of duplicating.
  const { data: existingGames, error: loadGamesErr } = await supabase
    .from("games")
    .select("id, source, source_id, updated_at, cover_url")
    .eq("account_id", auth.accountId);
  if (loadGamesErr) return dbErrorResponse("load games", loadGamesErr);

  const ownedGameIds = new Set<string>();
  const storeToGame = new Map<string, { id: string; updatedAt: string | null; coverUrl: string | null }>();
  for (const eg of existingGames ?? []) {
    ownedGameIds.add(eg.id as string);
    const sk = storeKey(String(eg.source ?? ""), eg.source_id ? String(eg.source_id) : null);
    if (sk) {
      storeToGame.set(sk, {
        id: eg.id as string,
        updatedAt: eg.updated_at ? String(eg.updated_at) : null,
        coverUrl: eg.cover_url ? String(eg.cover_url) : null,
      });
    }
  }

  const gameIdRemap = new Map<string, string>();
  // Pre-seed remap from stateless `gameIdentities` so multi-batch and incremental child uploads
  // from secondary PCs resolve to the canonical server game ID even when `games` is empty.
  for (const gi of gameIdentities) {
    if (!isValidUuid(gi.id)) continue;
    const source = String(gi.source ?? "").slice(0, 32);
    const sourceId = gi.sourceId ? String(gi.sourceId).slice(0, 256) : null;
    const sk = storeKey(source, sourceId);
    if (!sk) continue;
    const canonical = storeToGame.get(sk);
    if (canonical && canonical.id !== gi.id) {
      gameIdRemap.set(gi.id, canonical.id);
    }
  }

  if (games.length > 0) {
    const upsertRows: Record<string, unknown>[] = [];
    for (const g of games) {
      if (!isValidUuid(g.id)) continue;
      const source = String(g.source ?? "manual").slice(0, 32);
      const sourceId = g.sourceId ? String(g.sourceId).slice(0, 256) : null;
      const updatedAt = isValidIsoTimestamp(g.updatedAt)
        ? g.updatedAt.trim()
        : new Date().toISOString();
      const completedAt = isValidIsoTimestamp(g.completedAt) ? g.completedAt.trim() : null;
      const coverUrl = g.coverUrl ? String(g.coverUrl).slice(0, 512) : null;

      const sk = storeKey(source, sourceId);
      const existingByStore = sk ? storeToGame.get(sk) : undefined;

      if (existingByStore && existingByStore.id !== g.id) {
        gameIdRemap.set(g.id, existingByStore.id);
        // Merge newer flags/metadata onto the canonical remote row
        if (isNewerIso(updatedAt, existingByStore.updatedAt)) {
          upsertRows.push({
            id: existingByStore.id,
            account_id: auth.accountId,
            source,
            source_id: sourceId,
            name: String(g.name ?? "").slice(0, 200),
            install_size: clampOpt(g.installSize, 0, 1e14) ?? 0,
            is_favorite: Boolean(g.isFavorite),
            is_hidden: Boolean(g.isHidden),
            is_completed: Boolean(g.isCompleted),
            completed_at: completedAt,
            cover_url: coverUrl ?? existingByStore.coverUrl,
            updated_at: updatedAt,
          });
          existingByStore.updatedAt = updatedAt;
          if (coverUrl) existingByStore.coverUrl = coverUrl;
        }
        continue;
      }

      ownedGameIds.add(g.id);
      if (sk) {
        storeToGame.set(sk, { id: g.id, updatedAt, coverUrl });
      }
      upsertRows.push({
        id: g.id,
        account_id: auth.accountId,
        source,
        source_id: sourceId,
        name: String(g.name ?? "").slice(0, 200),
        install_size: clampOpt(g.installSize, 0, 1e14) ?? 0,
        is_favorite: Boolean(g.isFavorite),
        is_hidden: Boolean(g.isHidden),
        is_completed: Boolean(g.isCompleted),
        completed_at: completedAt,
        cover_url: coverUrl,
        updated_at: updatedAt,
      });
    }

    // Deduplicate upsertRows by id within the same batch before sending to Postgres
    const dedupedById = new Map<string, Record<string, unknown>>();
    for (const row of upsertRows) {
      dedupedById.set(row.id as string, row);
    }
    const finalGameRows = Array.from(dedupedById.values());

    if (finalGameRows.length > 0) {
      const { error: gamesErr } = await supabase
        .from("games")
        .upsert(finalGameRows, { onConflict: "id" });
      if (gamesErr) return dbErrorResponse("upsert games", gamesErr);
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

    const rows = sessions
      .filter((s) =>
        isValidUuid(s.id) &&
        isValidUuid(s.gameId) &&
        isValidIsoTimestamp(s.startedAt) &&
        isValidIsoTimestamp(s.endedAt)
      )
      .map((s) => {
        const rawGameId = s.gameId as string;
        const mappedGameId = gameIdRemap.get(rawGameId) ?? rawGameId;
        if (!ownedGameIds.has(mappedGameId)) return null;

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
          game_id: mappedGameId,
          device_id: auth.deviceId,
          hardware_profile_id: profileId,
          started_at: (s.startedAt as string).trim(),
          ended_at: (s.endedAt as string).trim(),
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
          cpu_power_avg: clampOpt(s.cpuPowerAvg, 0, 2000),
          gpu_power_avg: clampOpt(s.gpuPowerAvg, 0, 2000),
          ram_max: clampOpt(s.ramMax, 0, 4194304),
          game_ram_max: clampOpt(s.gameRamMax, 0, 4194304),
          vram_max: clampOpt(s.vramMax, 0, 524288),
          resolution: s.resolution ? String(s.resolution).slice(0, 32) : null,
          refresh_hz: clampOpt(s.refreshHz, 1, 1000),
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);

    if (rows.length > 0) {
      const { error: sessErr } = await supabase
        .from("sessions")
        .upsert(rows, { onConflict: "id", ignoreDuplicates: true });
      if (sessErr) return dbErrorResponse("upsert sessions", sessErr);
    }
  }

  if (benchmarks.length > 0) {
    const { count: currentBenchCount } = await supabase
      .from("benchmarks")
      .select("id", { count: "exact", head: true })
      .eq("account_id", auth.accountId);

    if ((currentBenchCount ?? 0) >= MAX_BENCHMARKS_PER_ACCOUNT) {
      return jsonResponse({ error: "Account benchmark quota exceeded" }, 403);
    }

    const rows = benchmarks
      .filter((b) =>
        isValidUuid(b.id) &&
        isValidUuid(b.gameId) &&
        isValidIsoTimestamp(b.startedAt)
      )
      .map((b) => {
        const rawGameId = b.gameId as string;
        const mappedGameId = gameIdRemap.get(rawGameId) ?? rawGameId;
        if (!ownedGameIds.has(mappedGameId)) return null;

        return {
          id: b.id as string,
          account_id: auth.accountId,
          game_id: mappedGameId,
          device_id: auth.deviceId,
          game_name: String(b.gameName ?? "").slice(0, 200),
          started_at: (b.startedAt as string).trim(),
          duration_s: clampOpt(b.durationS, 1, 86400) ?? 60,
          graphics_api: b.graphicsApi ? String(b.graphicsApi).slice(0, 32) : null,
          resolution: b.resolution ? String(b.resolution).slice(0, 32) : null,
          cpu_name: b.cpuName ? String(b.cpuName).slice(0, 160) : null,
          gpu_name: b.gpuName ? String(b.gpuName).slice(0, 160) : null,
          fps_avg: clampOpt(b.fpsAvg, 0, 2000),
          fps_min: clampOpt(b.fpsMin, 0, 2000),
          fps_max: clampOpt(b.fpsMax, 0, 2000),
          fps_low1: clampOpt(b.fpsLow1, 0, 2000),
          fps_low01: clampOpt(b.fpsLow01, 0, 2000),
          frametime_avg_ms: clampOpt(b.frametimeAvgMs, 0, 10000),
          cpu_temp_avg: clampOpt(b.cpuTempAvg, -20, 150),
          cpu_temp_max: clampOpt(b.cpuTempMax, -20, 150),
          gpu_temp_avg: clampOpt(b.gpuTempAvg, -20, 150),
          gpu_temp_max: clampOpt(b.gpuTempMax, -20, 150),
          cpu_power_avg: clampOpt(b.cpuPowerAvg, 0, 2000),
          gpu_power_avg: clampOpt(b.gpuPowerAvg, 0, 2000),
          vram_max_mb: clampOpt(b.vramMaxMb, 0, 524288),
          game_ram_max_mb: clampOpt(b.gameRamMaxMb, 0, 4194304),
          sys_ram_max_mb: clampOpt(b.sysRamMaxMb, 0, 4194304),
          framegen_tech: b.framegenTech ? String(b.framegenTech).slice(0, 32) : null,
          base_fps_avg: clampOpt(b.baseFpsAvg, 0, 2000),
          lsfg_resolution: b.lsfgResolution ? String(b.lsfgResolution).slice(0, 32) : null,
          label: b.label ? String(b.label).trim().slice(0, 80) || null : null,
          samples_json:
            typeof b.samplesJson === "string" && b.samplesJson.length > 0 && b.samplesJson.length <= 96000
              ? b.samplesJson
              : null,
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);

    if (rows.length > 0) {
      const { error: benchErr } = await supabase
        .from("benchmarks")
        .upsert(rows, { onConflict: "id", ignoreDuplicates: true });
      if (benchErr) return dbErrorResponse("upsert benchmarks", benchErr);

      // Propagate label updates for existing benchmarks strictly owned by this account
      for (const r of rows) {
        if (r.label !== undefined) {
          const { error: lblErr } = await supabase
            .from("benchmarks")
            .update({ label: r.label })
            .eq("id", r.id)
            .eq("account_id", auth.accountId);
          if (lblErr) return dbErrorResponse("update benchmark label", lblErr);
        }
      }
    }
  }

  const serverTime = new Date().toISOString();
  await supabase
    .from("sync_accounts")
    .update({ last_active_at: serverTime })
    .eq("id", auth.accountId);

  if (!shouldDownload) {
    return jsonResponse({
      serverTime,
      hardwareProfiles: [],
      games: [],
      sessions: [],
      benchmarks: [],
    });
  }

  // Return remote dataset for merging on this PC
  const [remProfiles, remGames, remSessions, remBenchmarks] = await Promise.all([
    supabase.from("hardware_profiles").select("*").eq("account_id", auth.accountId),
    supabase.from("games").select("*").eq("account_id", auth.accountId),
    supabase
      .from("sessions")
      .select("*")
      .eq("account_id", auth.accountId)
      .order("started_at", { ascending: false })
      .limit(5000),
    supabase
      .from("benchmarks")
      .select("*")
      .eq("account_id", auth.accountId)
      .order("started_at", { ascending: false })
      .limit(1000),
  ]);

  if (remProfiles.error || remGames.error || remSessions.error || remBenchmarks.error) {
    return jsonResponse({ error: "Failed to read synced records" }, 500);
  }

  return jsonResponse({
    serverTime,
    hardwareProfiles: remProfiles.data ?? [],
    games: remGames.data ?? [],
    sessions: remSessions.data ?? [],
    benchmarks: remBenchmarks.data ?? [],
  });
});
