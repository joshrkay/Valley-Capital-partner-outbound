# Gmail: connecting a mailbox and pressing Send (phase B2)

A signed-in principal connects their own Gmail on the **Mail** page (`/mail`). The connection can only send (scope `gmail.send`); it cannot read mail. Once connected, the principal whose sender it is can press **Send email** on one approved email draft on the Approvals page (`/drafts`, under "Ready to send"), confirm, and one real email goes out from their Gmail. Nothing else sends: approving never sends, and no job, schedule, command or page load sends. `cli.mjs` and the worker do not import `src/gmailsend.mjs`.

**Sending ships OFF.** `config.json` has `sending.enabled: false`. With it off, every Send button is shown disabled with "Sending is switched off". With sending on and the kill switch on it says "The kill switch is on", and when the kill switch cannot be read it says "The kill switch could not be checked" and counts as paused. The decision itself lives in `src/sendgate.mjs`, a small module that cannot send; the pages read it from there. **Switching on is a separate reviewed change to `config.json`**, made by the owner together with `test/gmailsend.test.mjs` and after counsel has read the email section of `docs/outbound-plan.md`. Nothing in this phase changes that file.

## What the owner does, in order

1. **Apply the migration** `supabase/migrations/20261211120000_mail_connections.sql` (the owner applies migrations; nothing here does). It adds two tables that no signed-in user can read or write directly, and seven narrow functions the web app calls as the signed-in principal. Until it is applied, and until the settings below exist, every page says "Gmail connection is not set up yet" and nothing else breaks.
2. **Create the Google OAuth client** in the Google Cloud console (a project of the firm's):
   - APIs and services, **Enable** the *Gmail API*.
   - **OAuth consent screen**: app name and support email; add the scopes `openid`, `.../auth/userinfo.email` (shown as "email") and `https://www.googleapis.com/auth/gmail.send`. Add no other Gmail scope: the app asks for exactly these three and refuses a connection that reports more.
   - **Credentials, Create credentials, OAuth client ID**, type **Web application**. Under **Authorized redirect URIs** add exactly `https://<the app's address>/mail/google/callback`. No other URI.
   - Copy the client ID and the client secret into Vercel (next section). Never into the repository, a chat, or a log.
3. **Set these environment variables on Vercel** (names only; values are never committed):

   | Name | What |
   |---|---|
   | `GOOGLE_CLIENT_ID` | the OAuth client ID |
   | `GOOGLE_CLIENT_SECRET` | the OAuth client secret |
   | `MAIL_REDIRECT_URI` | `https://<the app's address>/mail/google/callback`: must be **https** and the path must be exactly `/mail/google/callback`, or the app treats Gmail as not set up. It is the only address the app ever gives Google; it is never taken from the request. **Connecting therefore works only on the deployment this address points to** (not on a preview deployment, unless that one has its own address registered and set). |
   | `MAIL_TOKEN_KEY` | the base64 of exactly 32 random bytes, for example from `openssl rand -base64 32`. Encrypts every stored refresh token (AES-256-GCM). Losing it means everyone connects again. |

   Optional, for rotating the key (three lines): (1) keep the old key as `MAIL_TOKEN_KEY_V1` (the number is the old key's version; the first key is version 1); (2) put the new key in `MAIL_TOKEN_KEY` and set `MAIL_TOKEN_KEY_VERSION=2`; (3) rows sealed under the old key still open, and new connections use the new key; remove `MAIL_TOKEN_KEY_V1` only when everyone has connected again, after which a row it sealed is treated as "connect again".
4. A principal's sign-in address must be the **mailbox of exactly one sender** on the Senders page (the same rule the send engine uses). The Google account they connect must have that address.

## Google console notes (according to Google's documentation, not tested here)

- A **Google Workspace** account's OAuth app can be marked **Internal**, which limits it to the Workspace's own users and skips Google's app verification.
- An **External** app left in **Testing** has its sign-in (refresh token) expire after **7 days**, so principals would have to connect again weekly. Publish it, or use Internal, to avoid that. Publishing an External app that uses the `gmail.send` scope may require Google's verification.
- Revoking a refresh token at Google can end the whole grant, including a connection that was already working. A failed reconnection attempt revokes the token it just received. So when the failed attempt was with the principal's own Google account, the app also wipes the stored connection and says "Gmail is now disconnected. Connect again." When it was a different Google account, the earlier connection is left as it was, and the principal is told so. When Google issued no token, nothing changes. (The Google behaviour behind this is according to Google's documentation, not tested here.)

## How a send runs, and what the limits are

1. The principal presses **Send email**; the page asks "This sends one real email now, from your Gmail, to the person named above." They press **Yes, send it now**.
2. The server action calls the send engine with the draft's ids and the principal, never a clock or a timeout. The engine checks everything, asks for an access token (a call to Google that aborts after 8 seconds), writes the "sending" marker with a deadline (30 seconds of posting), posts once, and records the result.
3. **Time limit.** The drafts page, the Mail page and the callback set `maxDuration = 60` seconds. 60 is valid on every Vercel plan. A server action used on a page runs under that page's limit (Next.js documentation for `maxDuration`, version 16 as installed). The budget: up to 8 s for the token, a short claim write, at most 30 s for the post, and a short record write.
4. **If the platform ends the function mid-send**, the draft stays marked "sending" (or the send is unrecorded). The principal opens Gmail's **Sent** folder and presses **It was sent** or **It was not sent**. The engine refuses to settle a send that may still be running (it says to wait a minute) until its deadline and a 30-second margin have passed, then settles it. A draft is never sent twice by this.
5. The same two buttons settle a draft whose outcome is not known (Gmail did not answer, or answered with a server error).

## Where things are kept

- The refresh token: `public.mail_connections`, encrypted, with its IV, tag and key version; the principal's email is bound in as additional authenticated data. The access token is never stored.
- The sign-in attempt (state, PKCE verifier, nonce): `public.mail_oauth_states`, one per principal, valid 10 minutes, spent on first use. Only the SHA-256 of the state is stored.
- Neither table has a policy or any grant to the web roles. The web app, which does not hold the service key, reaches them only through the seven `mail_*` functions.
