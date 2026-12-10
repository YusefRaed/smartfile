# Database design (PostgreSQL / Neon)

Nine normalised tables (3NF). Schema: `server/schema.sql`, applied automatically at startup.

```mermaid
erDiagram
  users ||--o{ subscriptions : has
  plans ||--o{ subscriptions : "is bought as"
  users ||--o{ payments : makes
  subscriptions ||--o{ payments : "paid by"
  users ||--o{ uploaded_files : uploads
  users ||--o{ jobs : runs
  uploaded_files ||--o{ jobs : "input of"
  users ||--o{ feedback : writes
  users ||--o{ audit_logs : "acts in"
  users ||--o{ auth_sessions : "signs in with"

  users { bigint id PK
    varchar email UK
    text password_hash
    varchar role "user | vip | admin"
    boolean is_active
    timestamptz created_at
    timestamptz last_login_at }
  plans { bigint id PK
    varchar code UK
    varchar name
    int price_cents
    int duration_days
    boolean is_active }
  subscriptions { bigint id PK
    bigint user_id FK
    bigint plan_id FK
    varchar status "active | cancelled | expired"
    timestamptz started_at
    timestamptz expires_at }
  payments { bigint id PK
    bigint user_id FK
    bigint subscription_id FK
    int amount_cents
    varchar status
    varchar provider }
  uploaded_files { bigint id PK
    bigint user_id FK
    varchar original_name
    varchar format
    bigint size_bytes }
  jobs { bigint id PK
    bigint user_id FK
    bigint uploaded_file_id FK
    varchar operation
    jsonb options
    varchar status "processing | completed | failed"
    bytea output_data
    boolean file_available }
  feedback { bigint id PK
    bigint user_id FK
    varchar category
    varchar message
    varchar status "open | in_progress | resolved"
    bigint resolved_by_id FK }
  audit_logs { bigint id PK
    bigint actor_id FK
    varchar action
    varchar target_type
    bigint target_id }
  auth_sessions { bigint id PK
    bigint user_id FK
    varchar refresh_jti UK
    timestamptz expires_at
    timestamptz revoked_at }
```

Design notes: foreign keys enforce integrity (cascade deletes for a user's own files, jobs, feedback and sessions); CHECK constraints restrict roles and statuses; indexes on `jobs(user_id, created_at DESC)`, `subscriptions(user_id, expires_at DESC)` and `auth_sessions(user_id)` support the history, VIP check and session lookups; `options` is JSONB because each operation has different settings.
