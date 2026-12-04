# dsh-codex-connect

Adds a guarded OpenAI Codex OAuth connector to DSH model settings.

## Platform note

The OAuth callback is bound to `127.0.0.1:1455` on the DSH Host. Desktop can complete this flow. The Web client keeps the connector visible and explains that remote Web login is unavailable; it does not expose a token or callback relay.
