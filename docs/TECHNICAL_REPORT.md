# SmartFile - Technical Report

## 1. Overview
SmartFile compresses, converts, OCRs and edits PDF/Word/Excel files. Users get Free, VIP (demo subscription) or Admin roles. Processing happens client-side; the server stores accounts, history and results in PostgreSQL (Neon).

## 2. Architecture
- **Frontend:** multi-page vanilla JavaScript (ES modules), responsive CSS, no build step. Libraries are bundled in `libs/` (pdf.js, pdf-lib, Tesseract.js, mammoth, SheetJS, JSZip, html2canvas, Chart.js) so the strict content-security policy can stay `self`.
- **Backend:** Node.js + Express REST API (`server/index.js`), pure validation helpers (`server/validators.js`), `pg` pool for Neon.
- **Database:** 9 normalised tables (see `docs/ERD.md`), created at startup from `schema.sql`.
- **Contract:** `docs/API.md`.

## 3. Features
Compression (low/medium/high re-encoding of embedded images), Word/Excel to PDF, PDF to Word (with OCR fallback), OCR to searchable PDF, history with filters/pagination/download/delete, dashboards (user and admin charts), VIP subscription (demo payments), feedback workflow with status transitions, admin user management and audit log.
**PDF Editor:** page organizer (drag-and-drop reorder, rotate, duplicate, delete) and text editor (change existing lines, add text, erase areas). Edits are drawn as new content over the page; the optional "flatten" mode converts edited pages to images so the original covered text is permanently removed (important for confidential edits).

## 4. Security
- Passwords hashed with bcrypt (cost 12); never returned by the API.
- JWT access tokens (30 min) plus refresh sessions stored server-side (7 days, revocable, rotated on refresh); `JWT_SECRET` is mandatory, rejected if it is the example value, and warned about if short.
- RBAC with three roles (user, vip, admin) enforced by middleware on every protected route; ownership checks on downloads and deletes; last admin cannot be removed.
- Admin creation protected by `SETUP_KEY` (constant-time comparison), limited to `MAX_SETUP_ADMINS`, bad attempts audited.
- Helmet security headers and strict CSP, CORS allow-list, rate limiting (global and stricter for auth), input validation, JSON body limit, parameterised SQL everywhere, HTML sanitising before Word rendering.
- `.env` is git-ignored; no secrets in the code. Server source, tests and docs are not served as static files.
- Known limits: demo payments only; tokens are kept in localStorage (mitigated by CSP).

## 5. Testing
`npm test` runs 32 automated tests (node:test): validation of email/password/job requests, setup key and secret checks, admin limit, page-organizer operations, PDF text-line grouping, client/server contract consistency and schema checks. The editor and pages were also exercised end to end in a headless browser (organize, edit, add, erase, flatten, history recording) with no console errors.

## 6. Deployment
Node web service on any host, health check `/api/health`, configuration through environment variables (see README). Neon-specific handling: pooled connection, SSL, startup retry for paused databases, pool error handler. Seed script for demo data.

## 7. Rubric mapping
| Criterion | Where |
|---|---|
| 1 System design & docs | `docs/ERD.md`, `docs/API.md`, `docs/WIREFRAMES.md`, this report, README with test credentials |
| 2 Frontend | responsive pages, loading/error states, charts, drag-and-drop, long home page |
| 3 Backend & DB | REST API, filtering, pagination, SQL aggregates, validation, `seed.js` |
| 4 Advanced features | client-side OCR, PDF editor, document conversion, charts, subscriptions |
| 5 Security & RBAC | section 4 |
| 6 Deployment & DevOps | README deploy section, health check, env config (CI/CD pipeline: to be added with the Git work) |
| 7 Testing, Git, defense | 32 tests; Git history and defense preparation to follow |
