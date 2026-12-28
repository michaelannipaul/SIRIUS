# SIRIUS ReadyBay

**Find a ready, verified hospital device in under 3 taps.**

![Live Demo](https://img.shields.io/badge/Live_Demo-Render-128044?style=flat-square&logo=render&logoColor=white)
![Database](https://img.shields.io/badge/Database-Neon_PostgreSQL-0b4a85?style=flat-square&logo=postgresql&logoColor=white)
![Runtime](https://img.shields.io/badge/Node.js-18%2B-339933?style=flat-square&logo=node.js&logoColor=white)
![Realtime](https://img.shields.io/badge/Sync-Server--Sent_Events-f27a1d?style=flat-square)
![QR](https://img.shields.io/badge/QR-Deep--Link_SVG-08345e?style=flat-square)

---

## Live Links & Demo Access

| Resource | URL |
| :--- | :--- |
| **Live Web App** | [https://sirius-flcx.onrender.com](https://sirius-flcx.onrender.com) |
| **Printable QR Label Sheet** | [https://sirius-flcx.onrender.com/qr](https://sirius-flcx.onrender.com/qr) |
| **Health Check (DB + API)** | [https://sirius-flcx.onrender.com/api/health](https://sirius-flcx.onrender.com/api/health) |
| **Keep-Alive Ping** | [https://sirius-flcx.onrender.com/api/ping](https://sirius-flcx.onrender.com/api/ping) |

| Role | Email | Password |
| :--- | :--- | :--- |
| **Staff Nurse** (Priya Sen, Floor 1) | `priya@sirius.hospital` | `nurse123` |
| **Biomedical Technician** (Workshop) | `tech@sirius.hospital` | `tech123` |

> Tip: Open two browser windows (or a phone + laptop) signed in as **Nurse** and **Technician** to watch changes sync live without refreshing.

---

## Problem & Solution

**The problem:** Hospital nurses lose critical time hunting for mobile equipment (infusion pumps, patient monitors, wheelchairs). Even when a unit is found, staff cannot tell if it has been cleaned and calibrated — so wards hoard spare devices "just in case."

**The solution:** **SIRIUS ReadyBay** combines **dedicated ready bays** (`Floor 2` for pumps & monitors, `Floor 1` for wheelchairs), **real deep-link QR equipment tags** (`/?device=PUMP-014`), a **3-point Trust Check card**, and **real-time Nurse ↔ Biomedical synchronization**.

---

## Architecture

```mermaid
flowchart LR
  subgraph Clients["Mobile & Desktop Clients"]
    N["Nurse App\n(Find · Trust Check · QR Scan)"]
    T["Technician App\n(Queues · Calibration · Release)"]
    Q["Printable QR Sheet\n(/qr)"]
  end

  subgraph Server["Node.js + Express Server (Render)"]
    API["REST API + RBAC\n(scrypt + signed HttpOnly cookie)"]
    SSE["SSE Broadcaster\n(/api/events)"]
    QR["QR SVG Generator\n(qrcode deep-links)"]
  end

  DB[("Neon PostgreSQL\n(users · devices ·\ndevice_history · device_requests)")]

  N --> API
  T --> API
  Q --> QR
  API -->|"BEGIN / SELECT ... FOR UPDATE"| DB
  API -->|"broadcast('state')"| SSE
  SSE -->|"Live push"| N
  SSE -->|"Live push"| T
```

---

## Equipment State Machine

Every status transition is enforced **server-side** inside a PostgreSQL transaction — invalid moves (e.g., double-checkout or releasing an expired pump) are impossible from the UI or API.

```mermaid
stateDiagram-v2
  [*] --> Ready
  Ready --> In_use: Nurse scans QR to take\n(cal valid)
  In_use --> To_be_cleaned: Nurse returns\n(Soiled utility room)
  Ready --> Not_found: Nurse confirms\n"Not in bay" (2-tap)
  Not_found --> To_be_cleaned: Tech marks\n"Found it"
  To_be_cleaned --> Ready: Tech ticks both checks\n& cal valid
  Calibration_due --> To_be_cleaned: Tech records\nnew calibration
  Ready --> Calibration_due: Calibration date\nexpired
```

---

## Engineering Highlights

- **Race-Condition-Safe Checkouts:** All device mutations run inside `BEGIN ... SELECT * FROM devices WHERE id = $1 FOR UPDATE ... COMMIT`, preventing two nurses from checking out the same unit simultaneously.
- **Zero-Dependency Auth & RBAC:** Built-in Node `crypto.scrypt` salted password hashing (`timingSafeEqual`) + HMAC-signed `HttpOnly; SameSite=Lax` session cookies with strict `nurse` / `tech` route guards.
- **Real Deep-Link QR Codes:** `GET /api/devices/:id/qr.svg` encodes `${origin}/?device=${id}`. Scanning any label with a standard phone camera launches directly into that unit's live Trust Check card (preserving the target ID across login if needed).
- **Resilient Real-Time Sync (SSE):** Server-Sent Events push full state snapshots instantly to every connected client with closed-socket cleanup (`safeWrite`) and tuned keep-alive timeouts (`120s`) to prevent proxy 502 drops.
- **Clinical Safety Guards:**
  - Expired calibration blocks both **Take** and **Mark ready** until a new calibration date is recorded.
  - **Mark ready** requires both verification checkboxes (`Cleaned and disinfected`, `Works and calibration is valid`).
  - **Not in bay** requires a second confirmation tap, alerts the technician **Missing** queue, and offers the next ready device in one tap.
  - **Request one** locks itself after submission (`✓ Request sent to Technician`) to prevent duplicate requests and automatically clears when a unit of that type becomes `Ready`.
- **Accessibility & Ergonomics:** 48px+ touch targets, color + icon + text status indicators, desktop split showcase layout, and clean edge-to-edge mobile viewport with zero external CDN dependencies.

---

## API Reference

| Method | Endpoint | Role | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | Verifies API and Neon PostgreSQL connectivity |
| `GET` | `/api/ping` | Public | Instant zero-DB uptime probe |
| `GET` | `/api/devices/:id/qr.svg` | Public | Real scannable deep-link SVG QR code |
| `GET` | `/qr` | Public | Printable QR label sheet for all devices |
| `POST` | `/api/auth/login` | Public | Authenticate & issue signed session cookie |
| `POST` | `/api/auth/logout` | Any | Clear session cookie |
| `GET` | `/api/auth/me` | Any | Return current authenticated user |
| `GET` | `/api/state` | Any | Full devices, audit history & open requests snapshot |
| `GET` | `/api/events` | Any | SSE stream for live cross-device updates |
| `POST` | `/api/devices/:id/take` | `nurse` | Atomic checkout (`Ready` + valid cal → `In use`) |
| `POST` | `/api/devices/:id/return` | `nurse` | Return to `Soiled utility room` (`To be cleaned`) |
| `POST` | `/api/devices/:id/missing` | `nurse` | Mark `Ready` unit as `Not found` |
| `POST` | `/api/requests` | `nurse` | Queue urgent request for unavailable equipment type |
| `POST` | `/api/devices/:id/found` | `tech` | Move `Not found` unit to `To be cleaned` |
| `POST` | `/api/devices/:id/calibrate` | `tech` | Record new 1-year calibration date |
| `POST` | `/api/devices/:id/ready` | `tech` | Verify both checks & assign to ready bay |

---

## Project Structure

```text
readybay-app/
├── db/
│   ├── pool.js          # Neon PostgreSQL pool (SSL + local Windows DNS fallback)
│   ├── schema.sql       # Tables & indexes (users, devices, device_history, device_requests)
│   └── setup.js         # Idempotent schema creation & seed script
├── lib/
│   └── auth.js          # scrypt hashing, signed session cookies, RBAC middleware
├── public/
│   └── index.html       # Self-contained clinical UI (desktop showcase + mobile app)
├── server.js            # Express API, atomic transactions, SSE broadcaster, QR endpoints
├── .env.example         # Required environment variables template
└── package.json
```

---

## Local Setup

```powershell
# 1. Configure environment
copy .env.example .env
# Add your Neon PostgreSQL DATABASE_URL and a random SESSION_SECRET

# 2. Install dependencies & seed database
npm install
npm run db:setup

# 3. Start server
npm start
```

Open **http://localhost:3000** (and **http://localhost:3000/qr** for printable labels).

---

## Scope & Known Limits

- Uses **sample equipment data** (6 seeded devices) and **demo staff accounts** for prototype evaluation.
- Does **not** integrate with hospital SSO/LDAP, external CMMS calibration databases, SMS/push pager gateways, or indoor BLE/RFID positioning.
- In-app camera scanning uses the browser's native `BarcodeDetector` API over HTTPS, with **Simulate scan** and **typed device ID** fallbacks when camera access is unavailable.
