# AfroStream — Backend API v1

Backend for the AfroStream app: user accounts, videos, creators, VIP
subscriptions (3-day trial + manual monthly/weekly), wallet, manual
payments, support funds, withdrawals, messages and admin.

Built from the English Life Simulator server (accounts, auth, SQLite):
same stack, same auth patterns, rewritten for AfroStream.
**No AI, no paid service, no payment API.** Payments in v1 are manual.

## Stack

- Node 20 LTS + Express + SQLite (sql.js, pure JS, no native build)
- Passwords hashed with bcrypt, sessions are JWTs (30 days)
- Database: one file, `data/app.db` (created on first start, seeded automatically)

## Run it

```bash
cp .env.example .env
# Edit .env: set a long random JWT_SECRET (openssl rand -hex 32)
npm install
npm run build
npm start          # listens on http://localhost:4001
```

Node 20 is required: `export PATH=$HOME/.local/node20/bin:$PATH`.
Port **4001** (the English simulator server uses 4000 — do not reuse it).

## Endpoints

| Method | Route | Auth | What it does |
|---|---|---|---|
| GET | `/health` | — | `{"status":"ok","service":"afrostream-server","version":"1.0.0"}` |
| POST | `/auth/register` | — | email + password (≥ 8 chars) + name → 201 `{user, token}` |
| POST | `/auth/login` | — | email + password → `{user, token}`; banned account → 403 |
| GET | `/me` | ✓ | profile + creator profile (if any) |
| POST | `/auth/change-password` | ✓ | current + new password (≥ 8 chars) |
| GET/PUT | `/me/settings` | ✓ | `is_private`, `allow_messages`, `allow_comments`, `notifications`, `phone`, `bio`, `avatar_url` |
| POST/DELETE | `/me/block`, `/me/block/:userId` | ✓ | block / unblock a user |
| GET | `/me/blocked` | ✓ | blocked accounts |
| GET | `/home` | — | `{premieres, featured, creators}` (approved content only) |
| GET | `/search?q=` | — | `{videos, creators}` |
| GET | `/announcements` | — | all announcements |
| GET | `/videos?creator_id&format&access&q` | — | approved videos, with creator name, likes/comments counts |
| GET | `/videos/:id` | — | one video |
| POST | `/videos/:id/view` | — | +1 view |
| POST | `/videos/:id/share` | ✓ | +1 share |
| POST/DELETE | `/videos/:id/like` | ✓ | like / unlike |
| GET/POST | `/videos/:id/comments` | GET: —, POST: ✓ | list / add a comment |
| GET | `/videos/mine` | ✓ creator | my videos (any status) |
| POST | `/videos` | ✓ approved creator | publish (16:9 or 9:16, free/vip/premiere) — status `pending` |
| POST | `/videos/upload` | ✓ approved creator | **real video file** (multipart, field `video`, max 100 MB) → Cloudinary → video `pending` (title, description, access; format auto-detected from the video) — 503 `video_storage_not_configured` until the Cloudinary keys are set |
| GET | `/creators` | — | approved creators |
| GET | `/creators/:id` | — | creator + approved videos + `followersCount` |
| GET | `/creators/me` | ✓ | my creator profile + eligibility |
| POST | `/creators/request` | ✓ | request a creator profile (approved=0); 409 if one exists |
| POST/DELETE | `/creators/:id/follow` | ✓ | follow / unfollow |
| POST | `/vip/trial` | ✓ | 3-day free trial for a creator; 400 if already used |
| POST | `/vip/subscribe` | ✓ | monthly 1 000 FCFA / weekly 500 FCFA — creates a pending payment + `pending_payment` subscription |
| GET | `/vip/me` | ✓ | my subscriptions |
| POST | `/payments` | ✓ | record a manual payment (`vip`/`donation`/`premiere`/`support_app`) |
| GET | `/payments/me` | ✓ | my payments |
| GET | `/support` | — | `{creatorFund:{total,goal}, appFund:{total}, recent}` |
| GET | `/wallet/me` | ✓ creator | `{balance, totalEarned, totalWithdrawn, eligibility, recent}` |
| POST | `/wallet/withdraw` | ✓ creator | request a withdrawal; 400 if not eligible or amount > balance |
| GET | `/messages/conversations` | ✓ | conversations with last message |
| GET | `/messages/:userId` | ✓ | thread with a user |
| POST | `/messages` | ✓ | send — 403 if receiver closed messages, requires a follow, or blocked the sender |
| GET | `/admin/stats` | admin | users, creators, pending counts, revenue, platform balance, withdrawn |
| GET | `/admin/creators?status=` | admin | pending / approved / rejected creators |
| POST | `/admin/creators/:id/approve`, `/reject` | admin | approve sets approved=1 + verified=1 |
| GET | `/admin/videos?status=` | admin | videos by status |
| POST | `/admin/videos/:id/approve`, `/reject` | admin | moderate a video |
| GET | `/admin/payments?status=` | admin | payments by status |
| POST | `/admin/payments/:id/validate`, `/reject` | admin | validate applies the 20/80 split and activates VIP |
| GET | `/admin/withdrawals?status=` | admin | withdrawals by status |
| POST | `/admin/withdrawals/:id/approve`, `/reject`, `/paid` | admin | `paid` debits the creator ledger |
| GET/PUT | `/admin/settings` | admin | `vip_monthly_price`, `vip_weekly_price`, `commission_pct`, `trial_days` |
| POST/DELETE | `/admin/announcements`, `/admin/announcements/:id` | admin | announcements |
| GET | `/admin/users` | admin | all users |
| POST | `/admin/users/:id/ban`, `/unban` | admin | banned users cannot log in (403) |

## Money rules (cahier des charges v1)

- **VIP**: 1 000 FCFA/month or 500 FCFA/7 days. 3-day free trial, no card, stops by itself, one per account.
- **Split on every validated payment**: 20% platform / 80% creator. `support_app` goes 100% to the platform.
- **Withdrawal eligibility** (shown only in the creator's private wallet screen): verified account + 5 approved videos + 100 followers. Money stays on the balance until the creator is eligible.
- **Payments are manual**: the fan pays with Wave, Orange Money, MTN MoMo, Moov Money, Visa, Mastercard or PayPal, and sends the proof reference. The admin validates it by hand. No payment API is called, no key, no secret.

## Seed data (created automatically on first start, users table empty)

Local test accounts only — change before any real launch:

| Account | Password | Role |
|---|---|---|
| `owner@afrostream.local` | `Admin1234` | Platform owner (admin) |
| `betsaleel@afrostream.local` | `Createur1234` | Creator "Betsaleel" (approved, verified, featured) — Intro + Ép. 1 free, Ép. 2 VIP, Ép. 3 première |
| `cinova@afrostream.local` | `Createur1234` | Creator "CINOVA TV" — "L'offrande", "Le gbaka" free, "Qui est chrétien ici ?" VIP |
| `awa@afrostream.local` | `Createur1234` | Creator "Awa Cuisine" — "Attiéké poisson braisé", "Sauce graine" |

Seed users follow the creators and like some videos so counts are not zero.

## Video storage — Cloudinary (free plan)

The free Render plan has no persistent disk: a video file left on the
server would be lost at the next restart. Videos are therefore stored
on **Cloudinary (free plan, no card)**: 25 credits/month (1 credit =
1 GB storage OR 1 GB video bandwidth OR 1 000 transformations),
**100 MB max per video**. Uploads go phone → server (temp file, deleted
right after) → Cloudinary, signed server-side — the keys never leave
the server.

Setup (the account owner does this by hand — the keys are never sent
in chat):
1. Create a free account at cloudinary.com (email + password, verify
   the email).
2. Dashboard → Settings (⚙) → **API Keys**: copy `Cloud name`,
   `API Key`, `API Secret`.
3. Render dashboard → service `afrostream-server` → **Environment** →
   add `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`,
   `CLOUDINARY_API_SECRET` → **Save changes** (redeploys the service).
4. In the app: publish a video — it appears as "en attente", the admin
   approves it, then it plays on the home page.

Local test without an account: `CLOUDINARY_MOCK=true` in `.env` makes
the server simulate the upload (clearly fake `mock.cloudinary.local`
URLs, nothing is really sent) so the whole circuit can be tested.

Limits to know (honest): each video max 100 MB — a few minutes in
720p fit, a long 1080p episode does not (compress first). The 25
monthly credits are shared between storage, bandwidth and
transformations: heavy viewing drains them faster. If uploads start
failing on slow connections, the next step is direct phone → Cloudinary
upload (signed by the server) instead of going through Render.

## Deploy (later — NOT done now)

`render.yaml` is a Render Blueprint (free plan, 750 h/month, no card).
Deploy only when the owner says so. Note: the free tier has no persistent
disk, so `data/app.db` is lost on every redeploy — a real database comes
at launch.
