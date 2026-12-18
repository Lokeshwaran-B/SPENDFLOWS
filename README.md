# SpendFlow – Voice-Based Company Expense Tracker

## Project Structure
- `api/index.js` — Vercel Serverless Function entry point for `/api/*` (reuses the cached MongoDB Atlas connection and Express app; does not call `app.listen()`).
- `client/` — React 18 + Vite 6 + React Router frontend (`client/dist/`).
- `server/` — Node.js + Express + Mongoose backend (`server/src/index.js` for local dev, `server/src/app.js` for Express app factory).
- `vercel.json` — Vercel build, API rewrite (`/api/(.*)` → `/api/index.js`), and SPA fallback (`/(.*)` → `/index.html`).

## Environment Setup
1. Copy `server/.env.example` to `server/.env` and fill in `MONGODB_URI`, `JWT_SECRET`, and `GEMINI_API_KEY`. The URI database path selects the database (defaults to `spendflow` if omitted).
2. Copy `client/.env.example` to `client/.env` only if you want to override `VITE_API_URL` (leave empty for Vite proxy locally and same-origin `/api` on Vercel).
3. See root `.env.example` for the full list of Vercel production environment variables.

## Temporary Media Retention Policy
- **Audio recordings:** Uploaded temporarily to `server/uploads/temp` (local) or Vercel Blob (`temp-audio/`, when `BLOB_READ_WRITE_TOKEN` is set), sent to Google Gemini for transcription & extraction, and **automatically deleted immediately after extraction succeeds** (`AUDIO_RETENTION_POLICY=delete_after_extract`). Failed transcriptions keep the temporary audio only until retry succeeds.
- **Payment proofs:** Mandatory PDF, JPG/JPEG, PNG, or WEBP proof (amount verified against the expense via Gemini) is stored temporarily in `server/uploads/payment-proofs` (local) or private Vercel Blob (`payment-proofs/`) and served strictly through authenticated employee/admin routes. **When an admin approves the expense, the payment proof file and its storage reference are automatically deleted.**

## Local Commands
- Install all workspace dependencies: `npm install`
- Run backend dev server: `npm run dev:server`
- Run frontend dev server: `npm run dev:client`
- Check MongoDB connection: `npm run check:db`
- Seed/update admin user from `server/.env`: `npm run seed:admin`
- Run server tests: `npm run test:server`
- Build frontend: `npm run build:client`

## Deploying to Vercel
1. Push your repository to GitHub (`.env` and `uploads/` are gitignored).
2. Import the repository in **Vercel** (keep Root Directory as `./` — `vercel.json` builds `client/dist` and routes `/api/*` to `api/index.js`).
3. Create a **Vercel Blob** store in **Vercel → Storage → Create Database → Blob** and link it to the project (sets `BLOB_READ_WRITE_TOKEN` automatically).
4. In **Vercel → Project Settings → Environment Variables**, add:
   - `MONGODB_URI`, `JWT_SECRET`, `JWT_EXPIRES_IN=7d`
   - `GEMINI_API_KEY`, `GEMINI_MODEL=gemini-2.5-flash`, `GEMINI_TIMEOUT_MS=60000`
   - `AUDIO_RETENTION_POLICY=delete_after_extract`
   - `BLOB_ACCESS=private` (or `public` if your Blob store is public)
   - `CLIENT_URL` (your `https://<project>.vercel.app` URL)
5. In **MongoDB Atlas → Network Access**, allow Vercel serverless connections, and ensure the admin user has been seeded via `npm run seed:admin`.
6. Deploy and verify `GET https://<your-domain>/api/health`.
