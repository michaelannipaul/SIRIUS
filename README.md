# SIRIUS ReadyBay (Full-Stack Real-World App)

Production-style full-stack version of **SIRIUS ReadyBay**:
- **Frontend:** Vanilla HTML/CSS/JS mobile-first app with login, trust check card, real-time status indicator, optional real QR camera scanning (`BarcodeDetector`) + simulated scan + typed ID fallback.
- **Backend:** Node.js + Express with atomic PostgreSQL transactions (`SELECT ... FOR UPDATE`), strict role-based auth (`scrypt` password hashing + signed `HttpOnly` cookies), and **Server-Sent Events (SSE)** for real-time updates across different phones/browsers.
- **Database:** **Neon PostgreSQL** (any PostgreSQL 14+ works).

> **Zero external paid API keys required.** Only a **Neon PostgreSQL** `DATABASE_URL` and a random `SESSION_SECRET`.

---

## 1. Setup Neon PostgreSQL

1. Go to [https://console.neon.tech](https://console.neon.tech) and create a free project.
2. Copy your **Connection string** (e.g. `postgresql://...@ep-xxx.aws.neon.tech/neondb?sslmode=require`).

## 2. Configure `.env`

```powershell
cd readybay-app
copy .env.example .env
```

Edit `.env` and set:
- `DATABASE_URL` → your Neon connection string
- `SESSION_SECRET` → any long random string (generate with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`)

## 3. Install, seed database & run

```powershell
npm install
npm run db:setup
npm start
```

Open **http://localhost:3000**.

## Demo accounts (created by `npm run db:setup`)

| Role | Email | Password |
| --- | --- | --- |
| Nurse (Priya Sen, Floor 1) | `priya@sirius.hospital` | `nurse123` |
| Biomedical technician (Workshop) | `tech@sirius.hospital` | `tech123` |

Open two different browsers (or your phone on HTTPS/LAN) signed in as Nurse and Technician — updates push in real time via SSE.
