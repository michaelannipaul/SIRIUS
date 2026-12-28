require("dotenv").config();
const path = require("path");
const express = require("express");
const QRCode = require("qrcode");
const pool = require("./db/pool");
const {
  verifyPassword,
  createSessionToken,
  setSessionCookie,
  clearSessionCookie,
  getSessionUser,
  requireAuth,
  requireRole
} = require("./lib/auth");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const ALLOWED_TYPES = new Set(["Infusion pump", "Patient monitor", "Wheelchair"]);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

app.use(express.json({ limit: "64kb" }));
app.use(express.static(path.join(__dirname, "public")));

// ---------- Helpers ----------
function formatDateLabel(isoDate) {
  if (!isoDate) return "";
  const d = new Date(isoDate);
  if (isNaN(d.getTime())) return String(isoDate);
  return `${String(d.getDate()).padStart(2, "0")} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

function formatTimestamp(ts) {
  const d = new Date(ts);
  if (isNaN(d.getTime())) return "";
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes()
  ).padStart(2, "0")}`;
}

function isCalibrationExpired(row) {
  if (row.calibration_not_needed || !row.calibration_due) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const due = new Date(row.calibration_due);
  return due < today;
}

function readyBayFor(type) {
  return type === "Wheelchair" ? "Floor 1 ready bay" : "Floor 2 ready bay";
}

function readyFloorFor(type) {
  return type === "Wheelchair" ? 1 : 2;
}

function mapDevice(row, historyRows) {
  const expired = isCalibrationExpired(row);
  let calibration = "not needed";
  if (!row.calibration_not_needed && row.calibration_due) {
    const label = formatDateLabel(row.calibration_due);
    calibration = expired ? `expired ${label}` : label;
  }
  const status = expired && row.status === "Ready" ? "Calibration due" : row.status;
  return {
    id: row.id,
    type: row.type,
    status,
    location: row.location,
    floor: row.floor,
    calibration,
    calibrationExpired: expired,
    cleaned: row.cleaned_label,
    heldByUserId: row.held_by_user_id,
    heldBy: row.held_by_name,
    lastExpectedLocation: row.last_expected_location,
    history: (historyRows || []).map((h) => ({
      action: h.action,
      actor: h.actor_name,
      time: formatTimestamp(h.created_at)
    }))
  };
}

async function fetchSnapshot(clientOrPool) {
  const q = clientOrPool || pool;
  const [devicesRes, historyRes, reqRes] = await Promise.all([
    q.query(`SELECT * FROM devices ORDER BY id ASC`),
    q.query(`SELECT device_id, action, actor_name, created_at FROM device_history ORDER BY created_at DESC, id DESC`),
    q.query(`SELECT id, type, requested_by_name, created_at FROM device_requests WHERE status = 'open' ORDER BY created_at DESC`)
  ]);

  const histByDevice = new Map();
  for (const h of historyRes.rows) {
    if (!histByDevice.has(h.device_id)) histByDevice.set(h.device_id, []);
    const list = histByDevice.get(h.device_id);
    if (list.length < 30) list.push(h);
  }

  return {
    devices: devicesRes.rows.map((row) => mapDevice(row, histByDevice.get(row.id))),
    requests: reqRes.rows.map((r) => ({
      id: r.id,
      type: r.type,
      requestedBy: r.requested_by_name,
      time: formatTimestamp(r.created_at)
    }))
  };
}

// ---------- Real-time SSE (safe against dropped sockets) ----------
const sseClients = new Set();

function safeWrite(res, chunk) {
  if (!res || res.writableEnded || res.destroyed) {
    sseClients.delete(res);
    return;
  }
  try {
    res.write(chunk);
  } catch {
    sseClients.delete(res);
  }
}

function broadcast(eventName, payload) {
  const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    safeWrite(res, data);
  }
}

setInterval(() => {
  for (const res of sseClients) {
    safeWrite(res, ": ping\n\n");
  }
}, 25000);

app.get("/api/events", requireAuth, (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();
  sseClients.add(res);
  safeWrite(res, `event: connected\ndata: {"ok":true}\n\n`);
  const cleanup = () => sseClients.delete(res);
  req.on("close", cleanup);
  res.on("close", cleanup);
  res.on("error", cleanup);
});

// ---------- Health ----------
app.get("/api/ping", (_req, res) => {
  res.json({ ok: true, uptime: Math.round(process.uptime()) });
});

app.get("/api/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true, db: "connected" });
  } catch (err) {
    res.status(503).json({ ok: false, error: err.message });
  }
});

// ---------- Auth ----------
app.get("/api/auth/me", (req, res) => {
  const user = getSessionUser(req);
  if (!user) return res.status(401).json({ user: null });
  return res.json({ user: { id: user.id, email: user.email, name: user.name, role: user.role, department: user.department } });
});

app.post("/api/auth/login", async (req, res) => {
  try {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    if (!email || !password) {
      return res.status(400).json({ error: "Email and password are required." });
    }
    const result = await pool.query(`SELECT * FROM users WHERE LOWER(email) = $1 LIMIT 1`, [email]);
    const user = result.rows[0];
    if (!user || !verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ error: "Invalid email or password." });
    }
    const token = createSessionToken(user);
    setSessionCookie(res, token);
    return res.json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        department: user.department
      }
    });
  } catch (err) {
    console.error("[ReadyBay] Login error:", err);
    return res.status(500).json({ error: "Unable to sign in right now." });
  }
});

app.post("/api/auth/logout", (_req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

// ---------- Data ----------
app.get("/api/state", requireAuth, async (_req, res) => {
  try {
    const snap = await fetchSnapshot();
    res.json(snap);
  } catch (err) {
    console.error("[ReadyBay] State error:", err);
    res.status(500).json({ error: "Database error loading state." });
  }
});

// Transaction helper for atomic transitions (prevents race conditions between phones)
async function withDeviceTx(deviceId, res, handler) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const locked = await client.query(`SELECT * FROM devices WHERE id = $1 FOR UPDATE`, [deviceId]);
    if (locked.rowCount === 0) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: `Device ${deviceId} not found.` });
      return;
    }
    const outcome = await handler(client, locked.rows[0]);
    if (outcome?.error) {
      await client.query("ROLLBACK");
      res.status(outcome.status || 409).json({ error: outcome.error });
      return;
    }
    await client.query("COMMIT");
    const snap = await fetchSnapshot();
    broadcast("state", snap);
    res.json({ ...snap, message: outcome?.message || null });
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("[ReadyBay] Transition error:", err);
    res.status(500).json({ error: "Database transaction failed." });
  } finally {
    client.release();
  }
}

// ---------- Nurse Actions ----------
app.post("/api/devices/:id/take", requireAuth, requireRole("nurse"), async (req, res) => {
  await withDeviceTx(req.params.id, res, async (client, row) => {
    if (isCalibrationExpired(row)) {
      return { status: 409, error: "Calibration expired. Cannot take until Biomedical records a new calibration." };
    }
    if (row.status !== "Ready") {
      return { status: 409, error: `${row.id} is not Ready (currently ${row.status}).` };
    }
    await client.query(
      `UPDATE devices
       SET status = 'In use', held_by_user_id = $2, held_by_name = $3,
           location = $4, floor = 1, updated_at = NOW()
       WHERE id = $1`,
      [row.id, req.user.id, req.user.name, `${req.user.department} (${req.user.name})`]
    );
    await client.query(
      `INSERT INTO device_history (device_id, action, actor_name, actor_user_id) VALUES ($1,$2,$3,$4)`,
      [row.id, `Checked out by ${req.user.name} (QR scan)`, req.user.name, req.user.id]
    );
    return { message: `You have ${row.id}. Status is now In use.` };
  });
});

app.post("/api/devices/:id/return", requireAuth, requireRole("nurse"), async (req, res) => {
  await withDeviceTx(req.params.id, res, async (client, row) => {
    if (row.status !== "In use" || row.held_by_user_id !== req.user.id) {
      return { status: 409, error: `You do not currently hold ${row.id}.` };
    }
    await client.query(
      `UPDATE devices
       SET status = 'To be cleaned', held_by_user_id = NULL, held_by_name = NULL,
           location = 'Soiled utility room', floor = 1, cleaned_at = NULL,
           cleaned_label = 'Not yet', last_expected_location = 'Soiled utility room',
           updated_at = NOW()
       WHERE id = $1`,
      [row.id]
    );
    await client.query(
      `INSERT INTO device_history (device_id, action, actor_name, actor_user_id) VALUES ($1,$2,$3,$4)`,
      [row.id, "Returned to Soiled utility room", req.user.name, req.user.id]
    );
    const othersRes = await client.query(
      `SELECT COUNT(*)::int AS cnt FROM devices
       WHERE id <> $1 AND type = $2 AND status = 'Ready'
         AND (calibration_not_needed = TRUE OR calibration_due >= CURRENT_DATE)`,
      [row.id, row.type]
    );
    const others = othersRes.rows[0].cnt;
    const verb = others === 1 ? "is" : "are";
    const unit = others === 1 ? row.type.toLowerCase() : `${row.type.toLowerCase()}s`;
    return { message: `Returned ${row.id} to Soiled utility room. ${others} other ${unit} ${verb} still ready.` };
  });
});

app.post("/api/devices/:id/missing", requireAuth, requireRole("nurse"), async (req, res) => {
  await withDeviceTx(req.params.id, res, async (client, row) => {
    if (row.status !== "Ready") {
      return { status: 409, error: "Only Ready devices can be reported missing from a bay." };
    }
    await client.query(
      `UPDATE devices
       SET last_expected_location = location,
           status = 'Not found',
           held_by_user_id = NULL,
           held_by_name = NULL,
           location = $2,
           updated_at = NOW()
       WHERE id = $1`,
      [row.id, `Not found (expected: ${row.location})`]
    );
    await client.query(
      `INSERT INTO device_history (device_id, action, actor_name, actor_user_id) VALUES ($1,$2,$3,$4)`,
      [row.id, `Reported not in bay (last seen: ${row.location})`, req.user.name, req.user.id]
    );
    return { message: `${row.id} marked Not found and sent to Technician queue.` };
  });
});

app.post("/api/requests", requireAuth, requireRole("nurse"), async (req, res) => {
  try {
    const type = String(req.body?.type || "");
    if (!ALLOWED_TYPES.has(type)) {
      return res.status(400).json({ error: "Invalid equipment type." });
    }
    const existing = await pool.query(
      `SELECT id FROM device_requests WHERE type = $1 AND status = 'open' LIMIT 1`,
      [type]
    );
    if (existing.rowCount === 0) {
      await pool.query(
        `INSERT INTO device_requests (type, requested_by_user_id, requested_by_name)
         VALUES ($1,$2,$3)`,
        [type, req.user.id, `${req.user.name} (${req.user.department})`]
      );
    }
    const snap = await fetchSnapshot();
    broadcast("state", snap);
    res.json({ ...snap, message: `Requested ${type}. Added to the Technician queue.` });
  } catch (err) {
    console.error("[ReadyBay] Request error:", err);
    res.status(500).json({ error: "Unable to create request." });
  }
});

// ---------- Technician Actions ----------
app.post("/api/devices/:id/found", requireAuth, requireRole("tech"), async (req, res) => {
  await withDeviceTx(req.params.id, res, async (client, row) => {
    if (row.status !== "Not found") {
      return { status: 409, error: `${row.id} is not currently marked Not found.` };
    }
    await client.query(
      `UPDATE devices
       SET status = 'To be cleaned', location = 'Workshop', floor = 0,
           cleaned_at = NULL, cleaned_label = 'Not yet',
           last_expected_location = 'Workshop', updated_at = NOW()
       WHERE id = $1`,
      [row.id]
    );
    await client.query(
      `INSERT INTO device_history (device_id, action, actor_name, actor_user_id) VALUES ($1,$2,$3,$4)`,
      [row.id, "Found and sent to Workshop for checking", req.user.name, req.user.id]
    );
    return { message: `${row.id} moved to To clean.` };
  });
});

app.post("/api/devices/:id/calibrate", requireAuth, requireRole("tech"), async (req, res) => {
  await withDeviceTx(req.params.id, res, async (client, row) => {
    if (!isCalibrationExpired(row)) {
      return { status: 409, error: `${row.id} does not have an expired calibration.` };
    }
    const next = new Date();
    next.setFullYear(next.getFullYear() + 1);
    const iso = next.toISOString().slice(0, 10);
    const label = formatDateLabel(iso);
    const nextStatus = row.status === "Calibration due" ? "To be cleaned" : row.status;

    await client.query(
      `UPDATE devices
       SET calibration_due = $2, calibration_not_needed = FALSE,
           status = $3, updated_at = NOW()
       WHERE id = $1`,
      [row.id, iso, nextStatus]
    );
    await client.query(
      `INSERT INTO device_history (device_id, action, actor_name, actor_user_id) VALUES ($1,$2,$3,$4)`,
      [row.id, `New calibration recorded (valid to ${label})`, req.user.name, req.user.id]
    );
    return { message: `Calibration recorded for ${row.id} (valid to ${label}).` };
  });
});

app.post("/api/devices/:id/ready", requireAuth, requireRole("tech"), async (req, res) => {
  const { cleaned, works } = req.body || {};
  if (!cleaned || !works) {
    return res.status(400).json({ error: "Both checks must be confirmed before marking Ready." });
  }
  await withDeviceTx(req.params.id, res, async (client, row) => {
    if (isCalibrationExpired(row)) {
      return { status: 409, error: "Calibration expired. Record a new calibration first." };
    }
    if (row.status !== "To be cleaned" && row.status !== "Calibration due") {
      return { status: 409, error: `${row.id} cannot be marked Ready from ${row.status}.` };
    }
    const bay = readyBayFor(row.type);
    const floor = readyFloorFor(row.type);
    const now = new Date();
    const cleanedLabel = formatTimestamp(now);

    await client.query(
      `UPDATE devices
       SET status = 'Ready', location = $2, floor = $3,
           last_expected_location = $2, cleaned_at = NOW(),
           cleaned_label = $4, held_by_user_id = NULL, held_by_name = NULL,
           updated_at = NOW()
       WHERE id = $1`,
      [row.id, bay, floor, cleanedLabel]
    );
    await client.query(
      `INSERT INTO device_history (device_id, action, actor_name, actor_user_id) VALUES ($1,$2,$3,$4)`,
      [row.id, `Cleaned, checked, and marked Ready in ${bay}`, req.user.name, req.user.id]
    );
    const cleared = await client.query(
      `UPDATE device_requests
       SET status = 'fulfilled', fulfilled_at = NOW()
       WHERE type = $1 AND status = 'open'`,
      [row.type]
    );
    const extra = cleared.rowCount > 0 ? " (nurse request cleared)" : "";
    return { message: `${row.id} is Ready in ${bay}${extra}.` };
  });
});

// ---------- Real QR Codes (deep-link URLs to the device) ----------
function getBaseUrl(req) {
  if (process.env.APP_BASE_URL) {
    return process.env.APP_BASE_URL.replace(/\/+$/, "");
  }
  const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "https").split(",")[0].trim();
  const host = String(req.headers["x-forwarded-host"] || req.get("host") || "sirius-flcx.onrender.com").split(",")[0].trim();
  return `${proto}://${host}`;
}

app.get("/api/devices/:id/qr.svg", async (req, res) => {
  try {
    const id = String(req.params.id || "").trim().toUpperCase();
    if (!/^[A-Z0-9-]{3,20}$/.test(id)) {
      return res.status(400).send("Invalid device ID");
    }
    const targetUrl = `${getBaseUrl(req)}/?device=${encodeURIComponent(id)}`;
    const svg = await QRCode.toString(targetUrl, {
      type: "svg",
      errorCorrectionLevel: "M",
      margin: 2,
      color: { dark: "#083b66", light: "#ffffff" }
    });
    res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=300");
    return res.send(svg);
  } catch (err) {
    console.error("[ReadyBay] QR generation error:", err);
    return res.status(500).send("Failed to generate QR code");
  }
});

app.get("/qr", async (_req, res) => {
  try {
    const result = await pool.query(`SELECT id, type, location FROM devices ORDER BY id ASC`);
    const cards = result.rows
      .map(
        (d) => `
      <div class="label-card">
        <div class="label-head">SIRIUS ReadyBay</div>
        <img class="qr-img" src="/api/devices/${encodeURIComponent(d.id)}/qr.svg" alt="QR code for ${d.id}" />
        <div class="label-id">${d.id}</div>
        <div class="label-meta">${d.type}</div>
        <div class="label-bay">${d.location}</div>
      </div>`
      )
      .join("");

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>SIRIUS ReadyBay — Printable QR Labels</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 20px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
      background: #eef2f6;
      color: #142230;
    }
    .topbar {
      max-width: 960px;
      margin: 0 auto 20px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    h1 { margin: 0; font-size: 1.35rem; color: #083b66; }
    p { margin: 4px 0 0; font-size: 0.9rem; color: #506173; }
    .actions { display: flex; gap: 8px; }
    .btn {
      appearance: none;
      border: 1.5px solid #0b4f8a;
      background: #0b4f8a;
      color: #ffffff;
      font-weight: 700;
      font-size: 0.9rem;
      padding: 10px 16px;
      border-radius: 10px;
      cursor: pointer;
      text-decoration: none;
    }
    .btn-outline { background: #ffffff; color: #0b4f8a; }
    .grid {
      max-width: 960px;
      margin: 0 auto;
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
      gap: 16px;
    }
    .label-card {
      background: #ffffff;
      border: 2px solid #083b66;
      border-radius: 14px;
      padding: 16px;
      text-align: center;
      break-inside: avoid;
    }
    .label-head {
      font-size: 0.72rem;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #f27d24;
      margin-bottom: 8px;
    }
    .qr-img {
      width: 168px;
      height: 168px;
      display: block;
      margin: 0 auto 10px;
    }
    .label-id { font-size: 1.25rem; font-weight: 900; color: #083b66; }
    .label-meta { font-size: 0.85rem; color: #506173; margin-top: 2px; }
    .label-bay { font-size: 0.78rem; font-weight: 700; color: #158046; margin-top: 4px; }
    @media print {
      body { background: #ffffff; padding: 8px; }
      .topbar { display: none; }
      .grid { grid-template-columns: repeat(3, 1fr); gap: 10px; }
      .label-card { border-width: 1.5px; padding: 12px; }
    }
  </style>
</head>
<body>
  <div class="topbar">
    <div>
      <h1>SIRIUS ReadyBay — Equipment QR Labels</h1>
      <p>Real scannable QR codes. Print these or scan directly off this screen with your phone.</p>
    </div>
    <div class="actions">
      <a class="btn btn-outline" href="/">Back to app</a>
      <button class="btn" onclick="window.print()">Print labels</button>
    </div>
  </div>
  <div class="grid">${cards}</div>
</body>
</html>`);
  } catch (err) {
    console.error("[ReadyBay] QR sheet error:", err);
    return res.status(500).send("Unable to load QR sheet");
  }
});

// SPA fallback
app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

const server = app.listen(PORT, "0.0.0.0", () => {
  console.log(`[ReadyBay] Full-stack server running on 0.0.0.0:${PORT}`);
});

// Match Render/Cloudflare proxy keep-alive settings to prevent random 502s
server.keepAliveTimeout = 120000;
server.headersTimeout = 120000;

process.on("unhandledRejection", (err) => {
  console.error("[ReadyBay] Unhandled rejection:", err && err.message ? err.message : err);
});

process.on("uncaughtException", (err) => {
  console.error("[ReadyBay] Uncaught exception:", err && err.message ? err.message : err);
});
