# CRM identity: contract and local acceptance

**A new private password authenticates the same CRM profile.** The legacy password and its verifier are not migration inputs. Enroll eligible users by existing UUID with the operator CLI in a trusted terminal. Database and Storage still belong to Supabase; the private browser session does not.

**State (2026-11-30):** the cutover is applied in the hosted Supabase project, which is the CRM database. `public.profiles.id` references `crm_identity.users(id)`, `auth.users` is empty and the CRM authenticates only against `crm_identity.users` — there is no legacy mode, no JWT and no `Authorization: Bearer`. The disposable local stack carries the same cutover for CI and integration runs.

## HTTP contract

The browser includes cookies and sends JSON for mutations. The API requires the configured web origin; do not send credentials in URLs. Session cookies are host-only and HttpOnly, `SameSite=Strict`, `Secure` over HTTPS. Normal use renews a live session before its 180-day inactivity limit; access and permissions are checked on the server. The isolated HTTP suite ensures a still-valid legacy window renews, while an expired or signed-out session never does.

| Action | Request | Result |
|---|---|---|
| Sign in | `POST /api/identity/login` — email, password | `204` with a session cookie. Incorrect credentials: `401`. No fallback of any kind. |
| Load identity | `GET /api/me` — session cookie | `200`: `data.id`, email, profile, `role_key`, resolved permissions. No session: `401`. |
| Sign out | `POST /api/identity/logout` — `{}` and cookie | `204`; invalidates the server session and expires the cookie. |
| Request recovery | `POST /api/identity/forgot` — email | `202` for eligible and unknown valid addresses alike; the response does not indicate delivery. The API, not GoTrue, sends the email. |
| Complete recovery | `POST /api/identity/reset` — token, new password | `204`; invalidates other sessions. The link lasts 15 minutes and carries its token in a URL fragment. Invalid or reused link: `400`. Sign in again with the new password. |
| Provision a private profile | `POST /api/users` — email, password, optional display name and role key | `201` after the profile FK cutover and explicit provisioning enablement. Requires `admin.createUser`; a non-default role also requires `admin.assignRole`. |
| Edit an account | `PATCH /api/users/:id` — profile/role/suspension changes | Field-specific RBAC. Suspending an account invalidates its sessions; reactivation does not revive them. |

Enrollment, provisioning and password reset apply the existing Argon2id and the **10–50 character** policy (uppercase, lowercase, digit and symbol). See the [operator guide](private-identity.md) for eligibility checks, role separation, secrets handling and cutover prerequisites.

## What was verified locally

The rehearsal used a **new, disposable Supabase project**, not the persistent development or restore stacks. There was one synthetic, confirmed email identity before enrollment, no personal data and no legacy verifier read. The private API used a dedicated database login with certificate verification; recovery used a separate TLS-enabled Mailpit sink.

| Check | Observed result |
|---|---|
| Clean migrations and repeat run | 29 applied; all 29 skipped on the second run. The database assertions in `supabase/ci/private-runtime.sql` passed and rolled back their fixture. |
| Enrollment and parity | The existing TTY command enrolled the synthetic profile. Cutover ran only with complete parity in that isolated fixture. `/api/me` returned the original UUID, admin role and effective permissions. |
| Admin and RBAC | Admin created a private support user (`201`) and edited its name (`200`). Support could not open the admin directory (`403`). One legacy row remained; two CRM identities matched two profiles after provisioning. |
| Session invalidation | Suspended account denied. After reactivation the old cookie still received `401`. Logout and successful password reset each invalidated the tested pre-existing session. |
| Recovery | Known and unknown addresses received the same `202` body. Mailpit received the eligible account's message over TLS. Reset returned `204` once; replay returned `400`. The old password received `401`; the new one succeeded. |
| Browser with GoTrue stopped | Chromium requested recovery, opened the delivered link in a fresh tab, displayed the new-password form and removed the fragment. Reset returned `204`; the browser signed in with the new password and retained its session on reload. |
| Same-tab recovery | Navigating to the link while the sent-confirmation page is open now shows the new-password form without reloading the document, and the fragment is removed. The token is only sent when saving. |
| Cutover in the development stack | `supabase/operator/private-profile-cutover.sql` applied with complete parity (15 profiles, 15 private accounts, 0 without credential, 0 email mismatch). The FK now points to `crm_identity.users`; `auth.users` was emptied afterwards and the 96 tickets, 178 conversations and 15 profiles stayed intact. |
| Real sign-in after the cutover | `POST /api/identity/login` with the enrolled account returned `204` with an `HttpOnly` cookie, and `GET /api/me` returned the same UUID, `role_key=admin` and 34 permissions. |
| Password policy | 10–50 characters with at least one uppercase, one lowercase, one digit and one symbol, enforced in `passwordProblem()` and covered by `password-policy.test.ts`. |
| Unit and type checks | API: 486 unit tests; web: 107; both TypeScript checks passed; oxlint exits 0. |
| CI gate | `private-identity` job: disposable local stack, 29 migrations, GoTrue stopped, TLS SMTP, 10/10 HTTP controls. The `controlled_failure=private-identity` run fails with `FAIL identity` and exit 1. |
| Backup and restore | `scripts/dev/backup-private-identity.sh cutover` and `… pilot`: UUID, custom role, permissions and the Argon2id verifier survive the restore; previously active sessions and reset links are rejected; dedicated privileges hold on the destination. |

The SQL fixture temporarily assumes `crm_credential_writer`. In a disposable CLI stack the ordinary migration login may not be able to `SET ROLE` to that group. Run **the fixture only** from an authorized isolated fixture administrator; do not give superuser or enrollment privileges to the application runtime. Local PostgreSQL may start with TLS off, and an ordinary local mail catcher may not offer implicit TLS on port 465. Configure TLS on the test services and trust the test certificates; do not disable certificate validation in the application.

## Release boundary

This is evidence for the private **application** path and for the cutover **in the hosted project that now serves as the CRM database**. It is not proof of hosted email delivery (no `CRM_SMTP_*` is configured yet). An existing `public`-only backup is not a private identity backup: the verified path is `scripts/dev/backup-private-identity.sh`, which dumps `crm_identity` definitions and an explicit column list of durable rows (including the verifier), never session digests or reset tokens. The hosted project was not modified and remains read-only. Verify the protected backup/restore of private accounts and rollback data, parity of every retained identity and a hosted staging run before any cutover in a shared environment.
