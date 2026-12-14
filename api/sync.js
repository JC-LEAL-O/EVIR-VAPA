// Vercel Serverless Function — Conector Oficial Neon PostgreSQL para EVIR Estación VAPA
// Tablas auto-administradas en Neon:
//   1) evir_jornadas     (1 fila por fecha YYYY-MM-DD con sus eventos EVIR y conteo)
//   2) evir_config_state (couriers, vehicles, diario_ov, viatico_ov, holidays, audit_log)

function findNeonConnectionString() {
  const direct =
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.NEON_DATABASE_URL ||
    process.env.DATABASE_URL_UNPOOLED ||
    process.env.POSTGRES_URL_NON_POOLING;
  if (direct && /^postgres(?:ql)?:\/\//i.test(direct.trim())) {
    return { url: direct.trim(), envVar: "DATABASE_URL / POSTGRES_URL" };
  }
  // Buscar variables con prefijo personalizado creadas por la integración de Neon en Vercel
  for (const [k, v] of Object.entries(process.env || {})) {
    if (
      typeof v === "string" &&
      /(DATABASE_URL|POSTGRES_URL)$/i.test(k) &&
      /^postgres(?:ql)?:\/\//i.test(v.trim())
    ) {
      return { url: v.trim(), envVar: k };
    }
  }
  return { url: "", envVar: "" };
}

function maskHostInfo(connUrl) {
  try {
    const u = new URL(connUrl);
    return {
      host: u.hostname || "neon.tech",
      database: (u.pathname || "/neondb").replace(/^\//, "") || "neondb"
    };
  } catch (_) {
    return { host: "neon-postgres", database: "neondb" };
  }
}

// Ejecutor SQL compatible con @neondatabase/serverless y con fallback nativo HTTP Fetch de Neon (/sql)
async function createSqlRunner(connUrl) {
  try {
    const mod = await import("@neondatabase/serverless");
    if (mod && typeof mod.neon === "function") {
      const sqlTag = mod.neon(connUrl);
      return async function runQuery(queryText, params = []) {
        if (typeof sqlTag.query === "function") {
          const r = await sqlTag.query(queryText, params);
          return Array.isArray(r) ? r : (r && Array.isArray(r.rows) ? r.rows : []);
        }
        // En @neondatabase/serverless >=0.9, sql(query, params) permite consultas parametrizadas directas
        const r = await sqlTag(queryText, params);
        return Array.isArray(r) ? r : (r && Array.isArray(r.rows) ? r.rows : []);
      };
    }
  } catch (_) {
    // Fallback automático por HTTP directo al endpoint /sql de Neon si node_modules fue omitido en Vercel Settings
  }

  const parsed = new URL(connUrl);
  const endpoint = `https://${parsed.hostname}/sql`;
  return async function runHttpQuery(queryText, params = []) {
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Neon-Connection-String": connUrl
      },
      body: JSON.stringify({ query: queryText, params })
    });
    if (!resp.ok) {
      const errTxt = await resp.text();
      throw new Error(`Neon HTTP ${resp.status}: ${errTxt.slice(0, 280)}`);
    }
    const data = await resp.json();
    return Array.isArray(data.rows) ? data.rows : [];
  };
}

let schemaReadyPromise = null;
async function ensureNeonSchema(query) {
  if (!schemaReadyPromise) {
    schemaReadyPromise = (async () => {
      await query(`
        CREATE TABLE IF NOT EXISTS evir_jornadas (
          day_iso VARCHAR(10) PRIMARY KEY,
          events_count INTEGER NOT NULL DEFAULT 0,
          events_json JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_by TEXT
        )
      `);
      await query(`
        CREATE TABLE IF NOT EXISTS evir_config_state (
          state_key VARCHAR(64) PRIMARY KEY,
          payload JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_by TEXT
        )
      `);
    })().catch(err => {
      schemaReadyPromise = null;
      throw err;
    });
  }
  return schemaReadyPromise;
}

const CONFIG_KEYS_MAP = {
  couriers: "COURIERS",
  vehicles: "VEHICLES",
  diario_ov: "DIARIO_OV",
  viatico_ov: "VIATICO_OV",
  holidays: "HOLIDAYS_DB",
  audit_log: "AUDIT_LOG"
};

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  const t0 = Date.now();
  const { url: connUrl, envVar } = findNeonConnectionString();
  if (!connUrl) {
    return res.status(503).json({
      ok: false,
      code: "MISSING_DATABASE_URL",
      error: "No se encontró DATABASE_URL ni POSTGRES_URL en las variables de entorno de Vercel. Verifica que la base Neon esté conectada al proyecto en Vercel → Storage y realiza un Redeploy."
    });
  }

  const info = maskHostInfo(connUrl);

  try {
    const query = await createSqlRunner(connUrl);
    await ensureNeonSchema(query);

    // ------------------------------------------------------------------------
    // GET: Diagnóstico en vivo (?mode=health) o Descarga completa (?mode=pull)
    // ------------------------------------------------------------------------
    if (req.method === "GET") {
      const mode = String((req.query && req.query.mode) || "pull").toLowerCase();

      if (mode === "health") {
        const metaRows = await query(`SELECT version() AS pg_version, current_database() AS db_name, NOW() AS server_time`);
        const statsRows = await query(`
          SELECT
            COUNT(*)::int AS days_count,
            COALESCE(SUM(events_count), 0)::int AS total_events,
            MIN(day_iso) AS min_day,
            MAX(day_iso) AS max_day,
            MAX(updated_at) AS last_day_update
          FROM evir_jornadas
        `);
        const cfgRows = await query(`
          SELECT state_key, updated_at, updated_by
          FROM evir_config_state
          ORDER BY state_key
        `);

        const st = statsRows[0] || {};
        const mt = metaRows[0] || {};
        return res.status(200).json({
          ok: true,
          mode: "health",
          latencyMs: Date.now() - t0,
          envVarUsed: envVar,
          host: info.host,
          database: mt.db_name || info.database,
          pgVersion: String(mt.pg_version || "PostgreSQL (Neon)").split(",")[0],
          serverTime: mt.server_time,
          daysCount: Number(st.days_count || 0),
          totalEvents: Number(st.total_events || 0),
          minDay: st.min_day || null,
          maxDay: st.max_day || null,
          lastDayUpdate: st.last_day_update || null,
          configModules: cfgRows.map(r => ({
            key: r.state_key,
            updatedAt: r.updated_at,
            updatedBy: r.updated_by
          }))
        });
      }

      // mode === "pull": devolver todas las jornadas y configuraciones almacenadas en Neon
      const dayRows = await query(`
        SELECT day_iso, events_json, updated_at, updated_by
        FROM evir_jornadas
        ORDER BY day_iso ASC
      `);
      const cfgRows = await query(`
        SELECT state_key, payload, updated_at, updated_by
        FROM evir_config_state
      `);

      const DAYS_DB = {};
      let latestTs = 0;
      dayRows.forEach(r => {
        if (r.day_iso && Array.isArray(r.events_json)) {
          DAYS_DB[r.day_iso] = r.events_json;
        } else if (r.day_iso && typeof r.events_json === "string") {
          try { DAYS_DB[r.day_iso] = JSON.parse(r.events_json); } catch (_) {}
        }
        const ms = r.updated_at ? new Date(r.updated_at).getTime() : 0;
        if (ms > latestTs) latestTs = ms;
      });

      const stateOut = {};
      cfgRows.forEach(r => {
        const prop = CONFIG_KEYS_MAP[r.state_key];
        if (prop) {
          let val = r.payload;
          if (typeof val === "string") {
            try { val = JSON.parse(val); } catch (_) {}
          }
          stateOut[prop] = val;
        }
        const ms = r.updated_at ? new Date(r.updated_at).getTime() : 0;
        if (ms > latestTs) latestTs = ms;
      });

      return res.status(200).json({
        ok: true,
        mode: "pull",
        latencyMs: Date.now() - t0,
        host: info.host,
        database: info.database,
        daysCount: Object.keys(DAYS_DB).length,
        latestUpdatedAtMs: latestTs,
        DAYS_DB,
        ...stateOut
      });
    }

    // ------------------------------------------------------------------------
    // POST: Guardar jornadas, configuración, eliminar días o resetear
    // ------------------------------------------------------------------------
    if (req.method === "POST") {
      const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
      const action = String(body.action || "sync_bundle");
      const auditor = String(body.auditor || "Sistema EVIR VAPA").slice(0, 120);

      let upsertedDays = 0;
      let upsertedConfigs = 0;
      let deletedDays = 0;

      if (action === "reset_all") {
        await query(`DELETE FROM evir_jornadas`);
        await query(`DELETE FROM evir_config_state`);
        return res.status(200).json({
          ok: true,
          action: "reset_all",
          latencyMs: Date.now() - t0
        });
      }

      if (action === "delete_days" && Array.isArray(body.days)) {
        for (const d of body.days) {
          if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)) {
            await query(`DELETE FROM evir_jornadas WHERE day_iso = $1`, [d]);
            deletedDays++;
          }
        }
      }

      // Guardar días enviados en body.daysMap (objeto { "YYYY-MM-DD": [...] })
      if (body.daysMap && typeof body.daysMap === "object") {
        for (const [dayIso, evList] of Object.entries(body.daysMap)) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(dayIso) || !Array.isArray(evList)) continue;
          await query(
            `INSERT INTO evir_jornadas (day_iso, events_count, events_json, updated_at, updated_by)
             VALUES ($1, $2, $3::jsonb, NOW(), $4)
             ON CONFLICT (day_iso) DO UPDATE SET
               events_count = EXCLUDED.events_count,
               events_json  = EXCLUDED.events_json,
               updated_at   = NOW(),
               updated_by   = EXCLUDED.updated_by`,
            [dayIso, evList.length, JSON.stringify(evList), auditor]
          );
          upsertedDays++;
        }
      }

      // Guardar entidades de configuración enviadas en body.config
      if (body.config && typeof body.config === "object") {
        for (const [dbKey, jsProp] of Object.entries(CONFIG_KEYS_MAP)) {
          if (body.config[jsProp] !== undefined && body.config[jsProp] !== null) {
            await query(
              `INSERT INTO evir_config_state (state_key, payload, updated_at, updated_by)
               VALUES ($1, $2::jsonb, NOW(), $3)
               ON CONFLICT (state_key) DO UPDATE SET
                 payload    = EXCLUDED.payload,
                 updated_at = NOW(),
                 updated_by = EXCLUDED.updated_by`,
              [dbKey, JSON.stringify(body.config[jsProp]), auditor]
            );
            upsertedConfigs++;
          }
        }
      }

      // Consultar totales reales tras la escritura para confirmación verificable al usuario
      const totRes = await query(`
        SELECT COUNT(*)::int AS days_count, COALESCE(SUM(events_count), 0)::int AS total_events, MIN(day_iso) AS min_day, MAX(day_iso) AS max_day
        FROM evir_jornadas
      `);
      const st = totRes[0] || {};

      return res.status(200).json({
        ok: true,
        action,
        latencyMs: Date.now() - t0,
        host: info.host,
        database: info.database,
        upsertedDays,
        upsertedConfigs,
        deletedDays,
        neonTotals: {
          daysCount: Number(st.days_count || 0),
          totalEvents: Number(st.total_events || 0),
          minDay: st.min_day || null,
          maxDay: st.max_day || null
        }
      });
    }

    return res.status(405).json({ ok: false, error: "Método HTTP no permitido." });
  } catch (err) {
    console.error("Neon Sync Error:", err);
    return res.status(500).json({
      ok: false,
      code: "NEON_SQL_ERROR",
      host: info.host,
      error: err && err.message ? err.message : String(err)
    });
  }
};
