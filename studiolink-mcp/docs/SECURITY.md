# StudioLink Security Baseline

## Trust boundaries

- ChatGPT/MCP host is an untrusted request origin.
- StudioLink MCP validates every tool input but does not grant editor permissions by itself.
- The local Bridge Agent is bound to IPv4 loopback only.
- Rustudio remains responsible for its own MCP token and tool groups. StudioLink additionally requires one local terminal approval per write/playtest operation.
- Rustudio's configured MCP URL is restricted to HTTP loopback; embedded credentials, query strings, fragments, and redirects are rejected to prevent forwarding its bearer token to another host.
- Mobile Studio must implement its own permission checks before it can announce write tools.

## Credentials

- `STUDIOLINK_BRIDGE_TOKEN` must contain at least 32 characters and be shared only between the local MCP process and Bridge Agent.
- `RUSTUDIO_MCP_TOKEN` is a separate credential. Never reuse the Bridge token.
- Do not commit real credentials, Roblox cookies, API keys or session tokens.
- Do not log Authorization headers or request bodies containing script source.

## Operations requiring explicit approval

Before production, the editor adapter must obtain an explicit approval for:
- Replacing an existing script's source.
- Creating or modifying project instances.
- Changing Lighting or GUI hierarchy.
- Starting or stopping a play session.
- Running any Luau source or command.
- Replacing, opening or saving a project over existing work.

The current approval UX is terminal-only: the operator must type exactly `YES` for each operation. Non-interactive execution is denied. There is no graphical approval interface yet. Do not use it on valuable or collaborative production places until end-to-end editor tests and recovery procedures are complete.

## Network restrictions

- Bridge Agent must remain on `127.0.0.1`.
- MCP-to-Bridge client rejects non-loopback URLs.
- Do not port-forward the Bridge port.
- Remote access must be implemented as a separately authenticated outbound tunnel with per-device credentials, origin validation, rate limits and revocation.

## Data handling

Audit events should record operation ID, editor ID, tool name, timestamp, result code and duration. Avoid storing source code, secrets, Roblox cookies or unnecessary project contents by default.

## Mobile Studio native MCP prototype

- The experimental client requires an explicitly configured, verified `MOBILE_STUDIO_MCP_URL`; no default port is assumed because the APK's actual port has not been recovered.
- It accepts only HTTP loopback at the exact `/mcp` path, without URL-embedded credentials, query parameters, or fragments.
- It does not follow redirects, does not expose write-capable tools through its read-only method, and is not yet connected to the Bridge capability surface.
- The native endpoint must remain disabled until the APK's protocol version, port, token lifecycle, schemas, and live handshake are verified.
