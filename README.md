# SpendFlow – Simple Voice-Based Company Expense Tracker

## Phase 1: Project Setup & MongoDB Connection

### Structure
- `client/` — React + Vite frontend
- `server/` — Node.js + Express + Mongoose backend

### Environment Setup
1. Copy `server/.env.example` to `server/.env` and fill in your `MONGODB_URI` (MongoDB Atlas), `JWT_SECRET`, and `GEMINI_API_KEY`. The URI database path selects the database; if omitted, the server uses `spendflow`.
2. Copy `client/.env.example` to `client/.env` if you want to customize `VITE_API_URL`.

### Payment Proofs
- Employees may attach an optional PDF, JPG/JPEG, PNG, or WEBP proof (up to 10 MB per expense) while reviewing extracted expenses. Proof files are stored outside the frontend's public directory and can be accessed only through authenticated employee/admin routes.
- After approval and its audit/budget updates commit, the proof file and its metadata are removed. A background retry worker processes approved proofs if storage cleanup temporarily fails. Rejected proofs remain available under the configured retention policy.
- Keep `server/uploads/payment-proofs` on persistent storage when deploying the server.

### Commands
- Install dependencies:
  - `npm --prefix server install`
  - `npm --prefix client install`
- Run backend dev server: `npm run dev:server`
- Run frontend dev server: `npm run dev:client`
- Check MongoDB connection: `npm run check:db`
- Run server tests: `npm run test:server`
- Build frontend: `npm run build:client`
