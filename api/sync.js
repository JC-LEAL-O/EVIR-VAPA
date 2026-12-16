// Vercel Serverless Function — Conector Oficial Neon PostgreSQL + Control de Acceso por Rol (EVIR Estación VAPA)
// Roles autorizados:
//   • ID 3630691 -> ADMINISTRADOR (Control total + BBDD + Eliminación/Restauración)
//   • ID 4224225 -> USUARIO (Acceso operativo/consulta sujeto a política definida por Administrador)

const crypto = require("crypto");

const AUTHORIZED_USERS = {
  "3630691": {
    id: "3630691",
    role: "ADMIN",
    name: "Juan Carlos Leal (JC)",
    saltedHash: "e29203e05d0cad669154237621e07ee6cf3cdc76b9c72d186271c4a83b12092e"
  },
  "4224225": {
    id: "4224225",
    role: "USER",
    name: "Usuario EVIR (4224225)",
    saltedHash: "52f1ab4d973b897a58b889dfac3f99bb50eeda896054f74cb4619c35877334f2"
  }
};

function sha256Hex(str) {
  return crypto.createHash("sha256").update(String(str), "utf8").digest("hex");
}

function getSigningSecret(connUrl) {
  return sha256Hex("EVIR_VAPA_TOKEN_SECRET_2026::" + (process.env.EVIR_AUTH_SECRET || connUrl || "VAPA_LOCAL"));
}

function verifyUserPassword(userId, password) {
  const cleanId = String(userId || "").trim();
  const pwd = String(password || "").trim();
  const profile = AUTHORIZED_USERS[cleanId];
  if (!profile || !pwd) return null;

  // Permite sobreescribir contraseña vía variable de entorno en Vercel (EVIR_APP_PASSWORD) si se requiere a futuro
  if (process.env.EVIR_APP_PASSWORD) {
    const okEnv = crypto.timingSafeEqual(
      Buffer.from(sha256Hex(pwd)),
      Buffer.from(sha256Hex(process.env.EVIR_APP_PASSWORD.trim()))
    );
    return okEnv ? profile : null;
  }

  const candidateHash = sha256Hex(`EVIR_SALT_VAPA:${cleanId}:${pwd}`);
  const ok = crypto.timingSafeEqual(
    Buffer.from(candidateHash, "hex"),
    Buffer.from(profile.saltedHash, "hex")
  );
  return ok ? profile : null;
}

function issueAuthToken(profile, secret) {
  const exp = Date.now() + 12 * 60 * 60 * 1000; // 12 horas
  const payload = `${profile.id}.${profile.role}.${exp}`;
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  return { token: `${payload}.${sig}`, expiresAt: exp };
}

function verifyAuthToken(tokenStr, secret) {
  if (!tokenStr || typeof tokenStr !== "string") return null;
  const parts = tokenStr.trim().split(".");
  if (parts.length !== 4) return null;
  const [uid, role, expStr, sig] = parts;
  const profile = AUTHORIZED_USERS[uid];
  if (!profile || profile.role !== role) return null;
  const exp = Number(expStr);
  if (!exp || isNaN(exp) || Date.now() > exp) return null;

  const expectedSig = crypto.createHmac("sha256", secret).update(`${uid}.${role}.${expStr}`).digest("hex");
  if (sig.length !== expectedSig.length) return null;
  const valid = crypto.timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(expectedSig, "hex"));
  return valid ? { id: uid, role: profile.role, name: profile.name, exp } : null;
}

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
        const r = await sqlTag(queryText, params);
        return Array.isArray(r) ? r : (r && Array.isArray(r.rows) ? r.rows : []);
      };
    }
  } catch (_) {
    // Fallback automático por HTTP directo al endpoint /sql de Neon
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
  audit_log: "AUDIT_LOG",
  access_policy: "ACCESS_POLICY"
};

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Evir-Token");
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  const t0 = Date.now();
  const { url: connUrl, envVar } = findNeonConnectionString();
  const signingSecret = getSigningSecret(connUrl);

  // Endpoint de Inicio de Sesión (POST action === "login") — funciona incluso antes de verificar BD
  if (req.method === "POST") {
    const parsedBody = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    if (parsedBody.action === "login") {
      const profile = verifyUserPassword(parsedBody.userId, parsedBody.password);
      if (!profile) {
        return res.status(401).json({
          ok: false,
          code: "INVALID_CREDENTIALS",
          error: "ID de usuario o contraseña incorrectos."
        });
      }
      const { token, expiresAt } = issueAuthToken(profile, signingSecret);
      return res.status(200).json({
        ok: true,
        action: "login",
        token,
        expiresAt,
        user: {
          id: profile.id,
          role: profile.role,
          name: profile.name
        }
      });
    }
  }

  // Verificar token firmado en toda consulta de lectura/escritura hacia Neon
  const rawToken = req.headers["x-evir-token"] || "";
  const session = verifyAuthToken(String(rawToken), signingSecret);
  if (!session) {
    return res.status(401).json({
      ok: false,
      code: "AUTH_REQUIRED",
      error: "Sesión no iniciada o expirada. Ingresa nuevamente con tu ID y contraseña."
    });
  }

  if (!connUrl) {
    return res.status(503).json({
      ok: false,
      code: "MISSING_DATABASE_URL",
      error: "No se encontró DATABASE_URL ni POSTGRES_URL en las variables de entorno de Vercel. Verifica que Neon esté conectado en Vercel → Storage."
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
          authenticatedUser: session,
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
        authenticatedUser: session,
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
      const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
      const action = String(body.action || "sync_bundle");
      const auditor = `${session.name} [ID ${session.id}]`;

      // Protección estricta de servidor: solo ADMINISTRADOR (3630691) puede borrar jornadas o reiniciar la base
      if ((action === "reset_all" || action === "delete_days") && session.role !== "ADMIN") {
        return res.status(403).json({
          ok: false,
          code: "ADMIN_REQUIRED",
          error: "Permiso denegado: solo el Administrador (ID 3630691) puede eliminar jornadas o reiniciar la base de datos."
        });
      }

      // Si el Administrador configuró al rol USUARIO en modo SOLO_LECTURA, bloquear escrituras para USER
      if (session.role !== "ADMIN") {
        const polRows = await query(`SELECT payload FROM evir_config_state WHERE state_key = 'access_policy'`);
        if (polRows.length > 0) {
          let pol = polRows[0].payload;
          if (typeof pol === "string") { try { pol = JSON.parse(pol); } catch (_) {} }
          if (pol && pol.userMode === "READ_ONLY") {
            return res.status(403).json({
              ok: false,
              code: "READ_ONLY_ROLE",
              error: "Tu perfil de Usuario (ID 4224225) se encuentra en modo Solo Lectura y Exportación."
            });
          }
        }
      }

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

      if (body.config && typeof body.config === "object") {
        for (const [dbKey, jsProp] of Object.entries(CONFIG_KEYS_MAP)) {
          // Solo ADMIN puede modificar maestros de couriers, vehicles o access_policy
          if (session.role !== "ADMIN" && (dbKey === "couriers" || dbKey === "vehicles" || dbKey === "access_policy")) {
            continue;
          }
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
