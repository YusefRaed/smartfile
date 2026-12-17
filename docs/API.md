# API contract

Base path `/api`. JSON in and out. Protected routes need `Authorization: Bearer <access token>`. Errors always look like `{ "error": "message" }`.
Status codes: 200 OK, 201 Created, 400 validation, 401 not signed in, 403 forbidden, 404 not found, 409 conflict, 410 gone, 413 too large, 429 rate limited, 500 server error, 503 setup disabled.
Rate limits: 300 requests/min per IP for `/api`, 30 per 15 min for `/api/auth`.

## Auth
| Method & path | Auth | Body | Success |
|---|---|---|---|
| POST `/auth/register` | none | `{email, password}` (8+ chars, letter + number) | 201 `{user, tokens:{access, refresh}}`; 409 email exists |
| POST `/auth/login` | none | `{email, password}` | 200 `{user, tokens}`; 401 wrong credentials; 403 disabled |
| POST `/auth/refresh` | none | `{refresh}` | 200 `{tokens}` (old refresh session revoked) |
| POST `/auth/logout` | user | `{refresh}` | 200 `{ok:true}` |
| GET `/auth/me` | user | - | 200 `{user, limits:{max_mb, history_limit, history_hours, ocr_pages}, subscription}` |
| GET `/auth/admin-count` | none | - | 200 `{count, max, setup_enabled}` |
| POST `/auth/setup-admin` | setup key | `{setup_key, email, password}` | 201 `{user}`; 403 bad key or locked; 503 no SETUP_KEY |

## Billing (demo payments)
| Method & path | Auth | Notes |
|---|---|---|
| GET `/plans` | none | active plans |
| GET `/billing` | user | `{subscription, payments}` |
| POST `/billing/checkout` | user | `{code:"monthly"|"yearly"}` -> `{subscription, role}` |
| POST `/billing/cancel` | user | VIP stays until expiry |

## Jobs (history)
| Method & path | Auth | Notes |
|---|---|---|
| POST `/jobs` | user | `{file_name, format, size_bytes, operation, options, output_base64, output_format, download_name, error_message}`. Operations: `compress` (options.level low/medium/high), `word_to_pdf`, `excel_to_pdf`, `jpg_to_pdf`, `pdf_to_word`, `ocr` (options.language eng/ara/deu/eng+ara/eng+deu), `organize_pdf`, `edit_pdf`. 413 over 10 MB (free) / 25 MB (VIP, admin); 429 over 120/hour |
| GET `/jobs` | user | query: `q, operation, status, date_from, date_to, sort(newest/oldest/largest/smallest), page, perPage(<=50)` -> `{items, total, page, perPage, totalPages}`. Free users see their last 5 |
| GET `/jobs/:id/download` | owner | file bytes with `Content-Disposition`; 410 when expired |
| DELETE `/jobs/:id` | owner | removes the job and its file |

## Feedback
| Method & path | Auth | Notes |
|---|---|---|
| POST `/feedback` | user | `{category: bug/conversion/account/vip/other, message(10-2000)}`; max 5 per hour |
| GET `/admin/feedback` | admin | filters `q, category, status, sort, page` |
| PATCH `/admin/feedback/:id` | admin | `{status?, admin_note?}` with allowed transitions |
| DELETE `/admin/feedback/:id` | admin | |

## Admin
| Method & path | Auth | Notes |
|---|---|---|
| GET `/admin/users` | admin | filters `q, role, active, page` |
| PATCH `/admin/users/:id` | admin | `{role: user/admin, is_active}`; cannot edit self; last admin protected |
| GET `/admin/audit` | admin | filter `q`, 15 per page |
| GET `/stats/user` | user | totals, by operation, last 14 days |
| GET `/stats/admin` | admin | SQL aggregates for the dashboard |
| GET `/health` | none | `{ok:true, database:"connected"}` |
