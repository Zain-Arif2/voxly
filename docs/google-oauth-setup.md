# Google OAuth desktop setup

## Google Cloud project

1. Create or select a Google Cloud project.
2. Enable the Google Calendar API and Gmail API.
3. Configure the OAuth consent screen.
4. Create an OAuth 2.0 Client ID with application type **Desktop app**.
5. Copy the desktop client ID to `GOOGLE_OAUTH_CLIENT_ID`.
6. Add `GOOGLE_OAUTH_CLIENT_SECRET` only if Google provides it for the selected credential type.

Add these values to the main-process `.env`:

```text
GOOGLE_OAUTH_CLIENT_ID=...
GOOGLE_OAUTH_CLIENT_SECRET=...
```

## Requested scopes

Google sign-in requests only:

- `openid`
- `email`
- `profile`

The separate **Meetings → Connections** integration requests:

- `calendar.readonly`
- `gmail.readonly`
- `gmail.compose`

Voxly never requests Gmail send scope and never calls APIs that modify or delete calendar events.

## Token security

- Sign-in and integration OAuth flows use PKCE and a temporary localhost callback.
- Google sign-in refresh/access tokens are encrypted with Electron `safeStorage` and stored in the `auth_sessions` table in `voxly.db`.
- Calendar/Gmail integration tokens are separately encrypted with Electron `safeStorage` in the Voxly user-data directory.
- The renderer receives connection status only, not tokens or credentials.
- Sign-out removes the encrypted SQLite session and attempts Google token revocation. A failed revocation is reported separately from local sign-out.
- Disconnecting Calendar/Gmail revokes and removes its encrypted token file.
- The explicitly labeled **Local preview** option does not create a cloud identity or send credentials to a server.

## Manual verification

1. Select **Continue with Google** on Voxly's login screen, approve the native confirmation, and complete sign-in in the browser.
2. Verify the returned account is displayed, then restart Voxly and confirm the encrypted session is restored.
3. Sign out and confirm local session removal; the UI reports if remote token revocation could not be confirmed.
4. Open **Meetings → Connections**, select **Connect Google**, and approve the separate Calendar/Gmail scopes.
5. In **Meetings → Calendar**, load Google events and verify event links. Confirm no Calendar write actions are available.
6. In **Meetings → Connections**, load thread metadata, select a thread, and explicitly read its plain-text body.
7. Create a reply draft and verify it remains a draft rather than a sent email.
8. Disconnect the Calendar/Gmail integration and confirm the encrypted integration token file is removed.
