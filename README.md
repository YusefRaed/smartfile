---
title: SmartFile
sdk: docker
app_port: 7860
---

# SmartFile

SmartFile is a web app for working with documents: **compress** PDF/Word/Excel (3 levels), **convert** Word to PDF, Excel to PDF, JPG to PDF and PDF to Word, **OCR** scanned PDFs (English, Arabic, German), and a **PDF Editor** (organize pages, edit/add/erase text). Document processing runs in the browser; the Express backend handles authentication, roles, history and the PostgreSQL (Neon) database.

Pages: Home, Dashboard, Operations, PDF Editor, History, VIP, Feedback, Admin (admins only).

## Run locally

1. Install Node.js 20 or newer.
2. Copy `.env.example` to `.env` and fill in:
   - `DATABASE_URL`: your Neon connection string (Neon Console > Connect, pooled string).
   - `JWT_SECRET`: long random value (`openssl rand -base64 48`).
   - `SETUP_KEY`: a private key that protects the admin setup page.
3. `npm install`
4. `npm start`, then open http://localhost:3000

Tables and the VIP plans are created automatically on startup.

## Creating admins (setup key)

Open `/setup.html`, enter the `SETUP_KEY` from `.env`, an email and a password. Up to `MAX_SETUP_ADMINS` (default 2) admins can be created this way, then the page locks. Admins can promote more admins in **Admin > Users**. Without `SETUP_KEY` the setup page is disabled.

## Demo / test credentials

`npm run seed` creates demo data (refuses to run in production unless `SEED_DEMO=true`):

| Role | Email | Password |
|------|-------|----------|
| Admin | admin@smartfile.demo | Demo12345 |
| VIP | vip@smartfile.demo | Demo12345 |
| Free user | user@smartfile.demo | Demo12345 |

Change the password with `SEED_PASSWORD`. Delete the demo accounts before a real launch.

## Tests

`npm test` runs the automated suite (`node:test`, no database needed): validation rules, secret/setup-key checks, page-organizer logic, PDF text-line grouping, client/server contract and schema checks.

## Deploy (Render, Railway, Fly, etc.)

Deploy as a Node web service: build `npm install`, start `npm start`, health check path `/api/health`. Set `DATABASE_URL`, `JWT_SECRET`, `SETUP_KEY`, `NODE_ENV=production` and `CORS_ORIGIN` (your site URL) in the host's environment variables. Never commit `.env`. HTTPS is provided by the host.

Neon note: free Neon databases pause when idle. The server retries the first connection and survives dropped idle connections, so the first request after a pause can just be slow.

## Project layout

```
server/        Express API, schema.sql, validators.js, seed.js
js/            browser modules (processing, pdfTools, pageOps, pages/*)
css/style.css  styles
libs/          bundled pdf.js, pdf-lib, Tesseract, mammoth, xlsx, JSZip, Chart.js
tests/         automated tests
docs/          ERD, API contract, wireframes, technical report
```

## Documentation

- [docs/ERD.md](docs/ERD.md) database design
- [docs/API.md](docs/API.md) API contract
- [docs/WIREFRAMES.md](docs/WIREFRAMES.md) page layouts
- [docs/TECHNICAL_REPORT.md](docs/TECHNICAL_REPORT.md) architecture, security, testing, rubric mapping


## History rules

| Plan | Files kept | How long |
|---|---|---|
| Free | last 2 files | deleted automatically after 48 hours |
| VIP / Admin | last 50 files | until replaced by newer ones |

The rules live in `server/limits.js` (server) and `js/config.js` (browser); `tests/history.test.js` checks that they agree. The server removes expired files of free users at start-up and every 10 minutes, and also refuses to download them after 48 hours. Failed attempts are only listed for 48 hours.
