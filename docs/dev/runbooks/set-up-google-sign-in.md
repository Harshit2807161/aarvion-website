# Set up "Continue with Google"

For the owner. It takes about 20 minutes in the Google Cloud console, then two values in Vercel.
Until both values are set, the site hides the button and its addresses answer 404, so nothing
breaks while you do this. Checked against Google's help pages on 2026-12-19; Google renames console
menus from time to time, so if a name below has moved, look for the same words nearby.

What customers get: on the sign-in page, the dialog and the checkout, "Continue with Google" next
to the email code. We ask Google only for the person's name, email address and Google account id
(`openid email profile`): never their contacts, files or photo, and we store no Google password or
token.

## 0. Before you start (developer)

On each database the site uses (each Preview, then `aarvion_prod`), run `pnpm db:indexes --check`,
then `pnpm db:indexes`. It creates `users.googleSub_unique`, which stops one Google account opening
two store accounts. Do this **before** step 7.

## 1. Create the project

1. Sign in to <https://console.cloud.google.com> with the Google account that should own this
   (ideally a shared company account, not one person's).
2. Top bar, project picker, **New project**. Name: `Aarvion store`. Create, then select it.

## 2. Branding (the consent screen)

Menu **Google Auth Platform**, then **Branding** (on first use, **Get started**).

| Field                 | Enter                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------ |
| App name              | `Aarvion Pharmaceuticals`                                                                  |
| User support email    | your Google account's address, or a Google Group you manage                               |
| App logo              | leave empty for now (a logo needs Google's review before it shows; see step 6)             |
| Application home page | `https://aarvionpharmaceuticals.com`                                                       |
| Privacy policy link   | `https://aarvionpharmaceuticals.com/legal/privacy`                                         |
| Terms of service link | `https://aarvionpharmaceuticals.com/legal/terms`                                           |
| Authorized domains    | `aarvionpharmaceuticals.com`                                                               |
| Developer contact     | an inbox someone reads: Google sends notices about the project there                       |

Google may ask you to prove you own the domain (Search Console, a DNS TXT record at your
registrar). Do it: the home page must be on a domain you have verified.

## 3. Audience

**Google Auth Platform**, **Audience**:

- **User type: External** (customers use their own Google accounts).
- **Publishing status:** it starts in **Testing**, where only the Google accounts you add under
  **Test users** (up to 100) can sign in. Add your own personal Gmail and one or two others to try
  it. Staff accounts cannot use Google at all: they keep the email code.
- When it works on the live site, press **Publish app** to move to **In production**. The three
  things we ask for (name, email, account id) are basic sign-in information, so Google does not
  review the app for them; until the branding is verified (step 6), Google's screen shows your
  domain name instead of "Aarvion Pharmaceuticals".

## 4. Data access

**Google Auth Platform**, **Data access**, **Add or remove scopes**: tick only `openid`,
`.../auth/userinfo.email` and `.../auth/userinfo.profile`. Add nothing else.

## 5. The client (the two values)

**Google Auth Platform**, **Clients**, **Create client**:

- Application type: **Web application**. Name: `Aarvion store (production)`.
- **Authorized JavaScript origins:** `https://aarvionpharmaceuticals.com`. (The site sends people
  to Google from the server, so this list is not strictly needed; adding it does no harm.)
- **Authorized redirect URIs:** exactly
  `https://aarvionpharmaceuticals.com/api/auth/google/callback`
  This must be the production `APP_URL` followed by `/api/auth/google/callback`, letter for
  letter. If `APP_URL` is ever `https://www.aarvionpharmaceuticals.com`, the address here must have
  the `www.` too, or Google answers `redirect_uri_mismatch`.
- **Create.** Google shows the **Client ID** (ends in `.apps.googleusercontent.com`) and the
  **Client secret**. **Copy the secret now**: Google shows it only once. Do not email or paste it in
  chat; put it straight into Vercel (step 7).

Changes to the redirect list can take from 5 minutes to a few hours to work.

## 6. (Later) Verify the branding

To show "Aarvion Pharmaceuticals" and a logo on Google's screen, upload the square logo
(120 x 120 px, under 1 MB) under **Branding** and submit it for verification from the
**Verification Center**. Not needed to launch.

## 7. Put the values in Vercel

**Not before the store's pages show "Continue with Google" and the account page shows the Google
connection with Disconnect** (the sign-in pages change; see the handoff). Until then leave both
values unset.

Vercel, the project, **Settings**, **Environment Variables**, scope **Production** only:

| Name                   | Value                                       |
| ---------------------- | ------------------------------------------- |
| `GOOGLE_CLIENT_ID`     | the Client ID                               |
| `GOOGLE_CLIENT_SECRET` | the Client secret (mark it **Sensitive**)   |

Set **both or neither**: one without the other fails the production build with a message naming
the missing one. Redeploy. The button appears; sign in with a test user to check, then publish
(step 3).

**Previews:** leave both unset and set `GOOGLE_SIGN_IN_FAKE=1` in the Preview scope instead. It
offers a test Google page (`/dev/google`) that never talks to Google; it is refused in production.
Real Google cannot be used on Previews, whose addresses change with every deploy.

## 8. Trying the real Google on a laptop (optional, developers)

Make a second client, `Aarvion store (local)`, with JavaScript origin `http://localhost:3000` and
redirect URI `http://localhost:3000/api/auth/google/callback`, and put its two values in
`.env.local` with `APP_URL=http://localhost:3000`. Never use the production client locally.
Usually `GOOGLE_SIGN_IN_FAKE=1` is enough.

## If something goes wrong

| What you see                                        | Why                                                               |
| --------------------------------------------------- | ----------------------------------------------------------------- |
| Google says `redirect_uri_mismatch`                 | the redirect URI in step 5 is not `APP_URL` + `/api/auth/google/callback` exactly |
| Google says "access blocked" or the app is in testing | the person is not a test user: add them, or publish (step 3)    |
| Our sign-in page says Google sign-in did not work   | the secret is wrong, or Google was down; the server log has `google sign-in failed` with an error name |
| No button at all                                    | a value is missing in that scope, or `APP_URL` is unset           |
| A staff member is turned away                       | by design: staff sign in with the email code only                 |

To change the secret: [rotate-a-secret.md](rotate-a-secret.md) (create a new secret on the same
client, update Vercel, redeploy, then delete the old secret in Google).
