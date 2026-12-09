# Identidad del CRM: `crm_identity.users`

**Estado (2026-11-30):** el corte está aplicado en el **proyecto de Supabase en la nube**, que es la base de datos del CRM. `public.profiles.id` referencia `crm_identity.users(id)`, `auth.users` quedó vacío y el CRM autentica **solo** contra `crm_identity.users`: no hay modo heredado, no hay JWT y no queda ninguna tabla de cuentas en `auth`. No hay un segundo entorno del CRM: el stack local se eliminó (2026-12-03) y el CI trabaja sobre su propia instancia efímera en el runner (datos sintéticos), con el corte también aplicado.

**Local acceptance:** [API contract and isolated test results](private-identity-acceptance.md). “Preserve the account” means preserve its UUID, profile and RBAC, never read or migrate a legacy password verifier.

La identidad vive en un esquema propio que no está expuesto en la API de datos de Supabase, ni en Realtime, ni al navegador. El navegador nunca recibe un verificador ni un token: habla con `POST /api/identity/*` y lleva una cookie opaca.

## Password policy

**10–50 caracteres** con al menos una mayúscula, una minúscula, un número y un símbolo. La regla vive en un solo lugar: `passwordPolicyProblem()` en `apps/api/src/services/private-auth/password-policy.ts` (puro, sin dependencias); la API, la SPA (alias `@policy`) y el CLI del operador la usan. `passwordProblem()` en `crypto.ts` solo renderiza el mensaje para la API. El verificador es Argon2id (`m=65536,t=3,p=1`, PHC) y solo existe en `crm_identity.users`.

## Runtime configuration

The CRM needs four things, and nothing else:

| Variable | Para qué |
|---|---|
| `CRM_WEB_ORIGIN` | El origen exacto del SPA. Solo se aceptan escrituras desde ahí. |
| `CRM_IDENTITY_DATABASE_URL` | El login dedicado de la API (`crm_auth_runtime`). Nunca el DSN de migraciones ni la clave de servicio. |
| `CRM_DATABASE_CA_PEM` | La CA de confianza del PostgreSQL, cuando no es una CA pública. |
| `CRM_PRIVATE_PROVISIONING` | `enabled` para permitir altas de cuentas desde la UI. |

For self-service recovery add `CRM_SMTP_HOST`, `CRM_SMTP_USER`, `CRM_SMTP_PASSWORD` and `CRM_MAIL_FROM` (approved SMTP endpoint, implicit TLS on port 465). The deployment must run Next.js `after()` work. No email at deployment/enrollment; validate delivery in a synthetic staging inbox before real use. If SMTP is absent/fails, the public flow deliberately gives the same non-enumerating response; verified operator recovery still works. A 15-minute single-use reset token is sent in a fragment, not a session or query string. Opening it does not consume it; after URL scrubbing, reload requires reopening the original link. Successful rotation requires a fresh login.

The identity pool verifies TLS and refuses an admin URL. `CRM_DATABASE_CA_PEM` points to the CA the provider publishes (Supabase Root 2021) in the cloud, and to the self-signed certificate the CI installs in its ephemeral PostgreSQL.

## Operator access

There is no local CRM environment: the cloud project is the only database. The operator DSN is written **outside the repository** (`~/.supabase-dev/whatsapp-crm/private-operator.cloud.env`, mode 600) and the API never needs it.

```sh
set -a; . ~/.supabase-dev/whatsapp-crm/private-operator.cloud.env; set +a
pnpm --filter @crm/api exec tsx scripts/private-identity.ts enroll <uuid-del-perfil>
```

## Enrollment and recovery

An authorized operator must independently verify the account owner and existing profile UUID. Enrollment obtains the confirmed email on the server; refuses MFA, federated/SSO/anonymous, banned/deleted/unconfirmed or inactive profiles and duplicate enrollment. No Supabase password hash is read or converted. Use a NEW unique private passphrase; choose it in person or deliver through an approved independent channel, not support/chat.

```sh
pnpm --filter @crm/api exec tsx scripts/private-identity.ts enroll <existing-profile-uuid>
pnpm --filter @crm/api exec tsx scripts/private-identity.ts reset <enrolled-profile-uuid>
```

Both commands prompt twice in a non-echoing TTY, reject piped input and accept no password in arguments. Reset invalidates every private session and outstanding recovery link. Keep a separate operator audit trail (time, approved action, actor, UUID; no passwords/hashes/tokens).

**Acceptance, on hosted staging:** sign in with an enrolled synthetic profile; reload; verify `/api/me` preserves UUID/role/keys and uploads/downloads still enforce permissions. Verify wrong password, unauthorized action, suspended/deleted profile, replayed reset link, and old cookie after logout/reset are rejected. Reactivation must not revive the old session. Test a second isolated profile and operator-assisted recovery. Record results without sensitive values. Do not sign off based on mocked SQL tests or a frontend build alone.

## Backup and restore

A `public`-only backup does **not** contain the private credentials. Use `bash scripts/dev/backup-private-identity.sh [pilot|cutover]`: it creates two throwaway `postgres:15` clusters with no network, migrates the repository schema, enrolls a synthetic profile, dumps `crm_identity` definitions plus an explicit column list of durable rows (`id,email,password_hash,created_at,version,last_sign_in_at`), destroys the source, restores into the destination and proves UUID, custom role, effective permissions and the Argon2id verifier, then proves that previously active sessions and reset links are rejected and that a fresh session resolves. Session digests, reset digests and throttle rows never travel. `pilot` also models an external legacy UUID anchor; `cutover` runs the profile FK switch. It never touches an existing database, container, `.env` or hosted project.

The public backup (`apps/api/scripts/create-backup.ts`) carries only the **synthetic sample** identity, in `identity-sample.sql`, so the restore rehearsal can prove that access returns. It never carries another account's verifier.

## CI gate

`.github/workflows/ci.yml` job `private-identity` runs `scripts/ci/private-identity/run.sh` on a disposable local project with randomized ports and project id: repository migrations, dedicated runtime/operator logins, TLS for PostgreSQL and SMTP, **GoTrue stopped**, then 10 HTTP controls (anonymous, login, identity, permissions, suspension, logout, recovery request, recovery mail, reset-once, credential rotation). `gate.mjs` requires exactly one `PASS` per control, so an early exit or a skipped case fails the job. `workflow_dispatch` with `controlled_failure=private-identity` must fail; it is the proof that the gate is not decorative.

The `e2e` job uses the same identity: the ephemeral stack gets TLS and the two dedicated logins, the seed creates the synthetic accounts in `crm_identity.users`, and the Playwright suite signs in through the login page.

## Cutover and rollback

The cutover was: freeze profile changes and account creation; inventory every retained identity/profile; enroll each retained account (the enrollment reads the confirmed email from the legacy store, so it must happen **before** the accounts are deleted); verify UUID/email parity; run the manual `supabase/operator/private-profile-cutover.sql` (it locks profiles, checks both ID sets and email parity, validates the known legacy FK, and adds the private FK before dropping that one legacy FK); then delete the legacy accounts and set `CRM_PRIVATE_PROVISIONING=enabled`.

**Rollback after the cutover is not a flag.** New private-only UUIDs have no legacy auth row, and password resets do not sync. To go back: freeze writes, restore a verified consistent snapshot or reconcile identities, and only then restore the legacy FK. Validate administrator login/recovery before resuming.

Sessions use opaque 256-bit host-only HttpOnly cookies, SameSite=Strict, Secure on HTTPS, with digests only in private storage. Closing the browser does not sign out. Regular use extends the same session in both PostgreSQL and the cookie, with a 180-day inactivity limit and a database write at most once a day. No cookie survives removal of the browser's site data; logout, suspension, deletion or credential rotation still causes server-side revocation. CRM profile/permission gates still run. Mutations require the exact trusted Origin. Rate limits operate across instances by operation/account plus a fleet cap (avoid trusting caller-supplied IP headers). Add edge protection for availability: broad abuse can exhaust the shared budget. The credential service is a trusted issuer and can mint sessions. Disable HTTP body/SQL bind-parameter logging, protect backups, and monitor recovery failure/limit rates. Explicit bounded maintenance: run `pnpm --filter @crm/api exec tsx scripts/private-identity.ts prune` from an approved operator job; each call deletes up to 500 expired sessions plus 500 expired throttle buckets. Monitor backlog and repeat batches as necessary.

Rollout: apply `20261210000000_private_session_renewal.sql` through the repository migration runner before deploying the app. It adds only the private renewal function and its runtime permission. The new app works without it during a staggered rollout, but will not extend an existing window until the function is available. An expired eight-hour session is never revived; ask the user to sign in again.
