# dsh-codex-connect

Adds a guarded OpenAI Codex OAuth connector to DSH model settings.

## Platform note

- **Desktop:** retains browser OAuth with the callback bound to `127.0.0.1:1455` on the DSH Host.
- **Web (including remote hosts):** uses the built-in Codex device-code flow. Click **登录 OpenAI**, open the official verification link, and enter the displayed one-time code. Keep the DSH dialog open; it automatically detects authorization and enables the provider.

Device-code login must be enabled in your ChatGPT security settings or allowed by your workspace administrator. An older Harness without this login method must be upgraded; the plugin will not silently fall back to an unreachable localhost callback.

Authorization runs on the Host through the existing credential store. The browser receives only the official verification URL, short user code, and login status—not access/refresh tokens, a PKCE verifier, or a callback relay. The API is registered only through the authenticated, owner-only Connection exact-route registry for Desktop and Web profiles.

## Verification

Run `npm test` for Desktop regression and Web device-login, cancellation, timeout, route-safety, and UI tests. These use test doubles and do not sign in to a real account.
