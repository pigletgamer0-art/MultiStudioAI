# StudioLink Security Baseline

## Trust boundaries

- ChatGPT/MCP host is an untrusted request origin.
- StudioLink MCP validates every tool input but does not grant editor permissions by itself.
- The local Bridge Agent is bound to IPv4 loopback only.
- Rustudio remains responsible for its own MCP token, tool groups and write confirmations.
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

This version does not yet implement the complete approval UX. Until it exists, do not use it on valuable or collaborative production places.

## Network restrictions

- Bridge Agent must remain on `127.0.0.1`.
- MCP-to-Bridge client rejects non-loopback URLs.
- Do not port-forward the Bridge port.
- Remote access must be implemented as a separately authenticated outbound tunnel with per-device credentials, origin validation, rate limits and revocation.

## Data handling

Audit events should record operation ID, editor ID, tool name, timestamp, result code and duration. Avoid storing source code, secrets, Roblox cookies or unnecessary project contents by default.
