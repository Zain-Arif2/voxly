# Voxly implementation audit

## Authentication

- Google sign-in uses an OpenID Connect PKCE flow with a localhost callback and requires user confirmation.
- Access and refresh tokens are encrypted with Electron `safeStorage` and persisted in `voxly.db`; session restoration refreshes expiring tokens.
- Sign-out removes the local encrypted session and reports whether remote token revocation was confirmed.
- The email-based **Local preview** is a clearly labeled device-only fallback, not a cloud account.
- Calendar/Gmail integration OAuth is separate from Google sign-in and requests provider scopes only when the user connects it.

## Billing

- The Plans screen is explicitly a local preview.
- Personal is marked as a free local-preview plan.
- Plus is marked as coming soon with billing not configured.
- No payment provider or charge is implemented.

## Integrations

- MCP servers are real stdio clients.
- Official Filesystem is restricted to `docs/mcp-sandbox`, Official Time uses `uvx`, and Official Slack is available when its bot credentials are configured.
- Google Calendar is read-only.
- Meetings → Calendar displays explicitly loaded Google Calendar events and join links.
- Gmail supports metadata listing, selected plain-text thread reading, and draft creation only.
- Calendar events cannot be created, modified, or deleted.
- Gmail messages cannot be sent by Voxly.

## Naming and routes

- No Lemon name or branding remains in Voxly source and documentation.
- The routed screens match implemented Electron views.
- There are no placeholder payment handlers.
