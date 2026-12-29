# ADR-008: How people sign in, and how agents act for them

Date: 2026-12-24
Status: Accepted. The owner asked for a recommendation and for its implementation without a further approval round.

## Context

Owners need an account to set up a site, and buyers will need one for budgets.
XVOIS is used by people and by AI agents. An agent must be able to act for a person without ever holding that person's
password, session or email code.

## Decision

### 1. People: passwordless, with Google, an email code and passkeys

| Method | Decision | Why |
| --- | --- | --- |
| Google (OpenID Connect) | Offered first | One click, no email to wait for, and Google handles two-step sign-in |
| Email code, 6 digits | Offered next to it. Works for everybody | No dependence on Google. Also the way back in |
| Passkey | Added after the first sign-in, then the fastest way in | Cannot be phished. Best choice for confirming risky steps |
| Magic link | No | Mail scanners open links, and a link opens in the wrong browser or device |
| Email and password | No | Reuse, leaks, resets and stuffing attacks, and a reset by email is an email code anyway |
| GitHub, Microsoft, Apple | Later | A provider is one entry in `identities`. Add one when owners ask for it |

Registration and sign-in are the same step. The answer never says whether an account exists.

**A separate OAuth client for XVOIS.** It has its own secret, so a leaked secret of another product does not open it. App name and
logo belong to the cloud project, so a project that several products share shows one name to all their users. XVOIS asks only for
`openid email profile`, which are not sensitive scopes. A problem with the client stops only sign-in with Google. Email codes and
passkeys keep working.

Until the two variables of the client are set, the Google button is not shown and everything else works.

**Account takeover.** An account is found by `(provider, subject)`, never by email alone. A Google sign-in joins an existing
account with the same email only when Google is the authority for that address (`email_verified` and a `gmail.com` address or
an `hd` claim). Otherwise the person first proves the address with a code.

**Sessions.** A random 256-bit value in a `__Host-` cookie (`HttpOnly`, `Secure`, `SameSite=Lax`), stored as a hash on the
server, so it can be ended at once. 14 days without use, 60 days at most. Every device is a separate session that the person
can see and end. A new sign-in always makes a new session. Risky steps need a sign-in from the last 10 minutes.

### 2. Agents: their own identity, with a grant from a person

Signing in and being an agent are separate systems with separate credentials. A session cookie is never accepted by the agent
API, and an agent token is never accepted by the pages.

| | Person | Agent |
| --- | --- | --- |
| Identity | Account | Client: a Client ID Metadata Document URL, or an agent the person registered |
| Proof | Session cookie | Access token, 15 minutes, bound to one resource |
| Rights | Everything on the own account | The scopes and the sites of one grant |
| Ends | Sign out, or end the session | Revoke the grant, or 90 days |

- **OAuth 2.1, with XVOIS as the authorization server.** Authorization code with PKCE (S256 only) for assistants that a person
  uses. Client credentials for an agent that a person registered in the account and that runs on its own.
- **Client ID Metadata Documents**, which the MCP authorization specification of 2026-07-28 prefers. Open dynamic registration
  is deprecated there, so it is left out.
- **Refresh tokens rotate.** A second use of an old one revokes the whole grant.
- Tokens are random and stored as hashes. They are not JWTs, so revoking works at once and nothing leaks from their content.
- **Least privilege.** Scopes: `sites:read`, `sites:refresh`, `sites:pause`. A grant can be limited to chosen domains.

**What no agent can do, whatever its grant:** prove a domain, approve content or prices, put an agent live or back on, remove a
site, change the account, or grant rights. These need a person. `authorize()` in `packages/identity/src/policy.ts` is the only
place that decides this, and it refuses anything that is not listed.

An agent that buys needs more than a scope: a mandate with an amount, signed by the person. That stays as designed in
`packages/commerce`. A grant from here never allows spending.

**Audit.** Every sign-in, grant, refusal and change is recorded with who acted, for whom, on what and with which result. Tokens,
codes and message texts are never recorded. The person sees the entries of the own account.

## Built here, with libraries for the cryptography

`jose` checks Google's tokens and `@simplewebauthn/server` checks passkeys. The rest is small and uses the existing `Store`.
Hosted services (Auth0, Clerk) would add a monthly price per user and a second place for personal data, and Better Auth has no
adapter for our Firestore rules. If XVOIS later needs SAML or directory sync, a hosted service becomes the better choice. The
`identities` table then gets one more provider.

## Consequences

- XVOIS now runs an authorization server. Its scope is kept small, and it has its own attack tests.
- `XVOIS_AUTH_SECRET` protects codes. Losing it only voids open codes. Rotating it signs nobody out.
- Sign-in by code depends on email delivery. Google and passkeys keep working when email does not.

## Sources

[MCP client registration, 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration),
[Google: manage app audience](https://support.google.com/cloud/answer/15549945),
[Google: OAuth FAQ](https://support.google.com/cloud/answer/13463817).
