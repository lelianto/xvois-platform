# Run your own copy

The website runs anywhere Node.js runs. `scripts/deploy-web.sh` deploys it to Google Cloud Run, which is how xvois.com runs.
`.env.example` lists every setting with a comment, and the server says at the start which parts are off.

## On one computer

```bash
npm install
npm run build:web
XVOIS_STORE=sqlite XVOIS_SQLITE_PATH=./.xvois-data/xvois.sqlite \
XVOIS_PUBLIC_URL=http://localhost:3000 \
XVOIS_AUTH_SECRET=$(openssl rand -base64 48) \
XVOIS_SELLER_MASTER_KEY=$(openssl rand -base64 32) \
XVOIS_MAIL_DIR=./.xvois-data/mail \
  npm run start -w @xvois/web
```

Sign-in codes then arrive as files in `.xvois-data/mail`. Keep both secrets: with another master key every seller gets another
signing key, and older quotes stop verifying.

## In production

| Part | Settings | Without it |
| --- | --- | --- |
| Storage | `XVOIS_STORE=firestore`, `XVOIS_FIRESTORE_DATABASE` | The server does not start on Cloud Run |
| Address | `XVOIS_PUBLIC_URL` | Cookies and sign-in belong to https://xvois.com |
| Sign-in | `XVOIS_AUTH_SECRET`, `XVOIS_MAIL_API_URL`, `XVOIS_MAIL_API_KEY`, `XVOIS_MAIL_FROM` | Nobody can sign in with a code |
| Google sign-in | `XVOIS_GOOGLE_CLIENT_ID`, `XVOIS_GOOGLE_CLIENT_SECRET` | The button is hidden |
| Seller keys | `XVOIS_SELLER_MASTER_KEY` | Sellers cannot sign quotes |
| Daily check | `XVOIS_JOB_TOKEN`, and a job that calls `POST /api/internal/daily` every 10 minutes for two hours a day | Changed prices stay until an owner refreshes |
| Operator | `XVOIS_OPERATOR_TOKEN`, `XVOIS_OPERATOR_EMAIL` | Nobody can stop a harmful agent |
| Deals | `XVOIS_DEALS=true` | Price requests are off. Read the note below first |
| Model for answers | `XVOIS_AGENT_MODEL=true` and a provider key | Agents answer with a word search |
| Web search | `XVOIS_WEB_SEARCH=true` and a search key | The search finds only sellers with an agent |
| Voice | `XVOIS_VOIS_CHAT`, `XVOIS_VOICE_ENABLED`, `XVOIS_VOICE_PROJECT` | The mascot is hidden or uses fixed rules |

Put secrets in a secret manager, never in the image or the repository. Every part that costs money has its own budget, and stops at it.

**Deals hold the contact of a buyer for 90 days.** Before you turn them on, change `apps/web/components/privacy-page.tsx` to name you
and the services you use.

## Deploy to Cloud Run

`scripts/deploy-web.sh` builds a revision without traffic. Test it at its own address, then send traffic to it:

```bash
scripts/deploy-web.sh
scripts/deploy-web.sh --promote REVISION
scripts/deploy-web.sh --rollback REVISION
```

The script stops and names each required setting that is missing. The secrets it expects are listed at its top. `deploy/keys` holds
the public keys of xvois.com, so replace them with yours. `deploy/sellers/README.md` explains sellers without an account.

## Look after it

- `GET /api/health` says whether the store works. Watch it.
- Errors are one line of JSON with `severity: ERROR`. The log holds no codes, tokens or addresses.
- To stop a seller's agent, send `{"action":"stop","reason":"..."}` with the operator token to `POST /api/internal/sites/<domain>`.
  `allow` takes it back. `hide` and `show` do the same for a website whose owner wants to stay out of the search.
