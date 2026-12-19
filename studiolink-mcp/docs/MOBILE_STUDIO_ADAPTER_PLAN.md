# Mobile Studio adapter implementation plan

## Integration boundary

The supplied ZeroScript plugin is an HTTP client. It polls a local service at `127.0.0.1:17614`; it is not itself an MCP server and does not expose an MCP endpoint. StudioLink must not pretend that the plugin's outbound `/pair`, `/poll`, and `/result` requests are an API for submitting jobs from StudioLink.

## Proposed adapter layers

1. **MobileStudioTransport** — a typed client for the APK's local HTTP service, isolated from the MCP tool layer.
2. **MobileStudioProtocol** — pairing/session state, tool catalogue discovery, job submission, result correlation, timeout and cancellation.
3. **MobileStudioAdapter** — maps StudioLink's normalized tool names to the app's eight advertised operations.
4. **Capability reporting** — advertises only operations verified by the active app version and a successful handshake.

## Mapping policy

- Read operations should use the narrowest available tool: `get_studio_state`, `search_game_tree`, `inspect_instance`, `script_read`, `script_grep`, and `get_console_output`.
- `edit_script` may map to `multi_edit` only after validating every path and edit shape.
- Structured creation and Lighting changes must not be mapped to arbitrary `execute_luau` source generation until a safe Luau serializer, strict property allowlists, bounded payload sizes, and approval checks exist.
- `run_project` and `get_screenshot` remain unsupported unless the APK advertises verified operations for them.

## Required server-side facts before coding the transport

The plugin source confirms its client-side polling and result envelopes, but does not disclose how an external caller creates a job. Obtain the APK source/decompiled app implementation or a documented API for:

- listener bind address and port;
- job submission route and exact JSON schema;
- queue capacity, job ordering and acknowledgement semantics;
- result retention and correlation behavior;
- pairing-code generation, expiry and token revocation;
- whether requests from another process on the device are permitted.

Do not guess a `/submit`, `/enqueue`, or other route. Do not send arbitrary test jobs to a user's live project.

## Security requirements

- Keep the service loopback-only unless a separately reviewed authenticated transport is implemented.
- Never log pairing codes, bearer tokens, or full token-bearing URLs.
- Keep write operations disabled by default and require local approval.
- Enforce request/result size limits, per-job deadlines, and bounded in-flight work.
- Treat all app/plugin responses as untrusted input; validate job IDs, operation names, and argument schemas.
- Do not expose `execute_luau` as an unrestricted public MCP tool.

## Acceptance tests

1. Pair with a disposable test app instance and verify token handling.
2. Submit a harmless read-only state query through the documented server-side API.
3. Verify one job is delivered once and the matching result is correlated to the request ID.
4. Test timeout, disconnect, expired token, malformed JSON, oversized response, and duplicate result.
5. Verify a write operation is rejected unless local approval is granted.
6. Confirm the adapter reports unsupported operations rather than silently substituting a different behavior.


## Revised priority: native MCP endpoint first

The supplied APK contains a separate native MCP server. DEX string-table evidence identifies:

- HTTP path `/mcp`;
- MCP/JSON-RPC method strings `initialize`, `tools/list`, and `tools/call`;
- Bearer-token authorization (the server's missing/invalid-token error mentions a bearer token);
- native tool names `get_tree`, `get_selection`, `get_script`, `get_output`, `get_properties`, `run_luau`, and `set_script`.

Therefore, prioritize a **NativeMobileMcpTransport** over the ZeroScript job-queue transport. It should be an independent adapter that speaks the exact HTTP/MCP contract after method-level verification. Keep ZeroScript as a separate fallback integration path; never merge the two protocols.

### Native MCP transport implementation gates

Before implementation is considered production-ready, recover or verify from the app's method bodies or a controlled test instance:

1. Actual numeric default port and how the app chooses a free/configured port.
2. HTTP method and content type for `/mcp`.
3. Exact JSON-RPC request and response envelopes, including `initialize` and initialized notification behavior.
4. Whether the endpoint uses a session identifier and how it is retained/expired.
5. Exact tool input schemas and response content formats for all seven observed tools.
6. Whether LAN mode binds to `0.0.0.0`, its default state, and origin validation rules.
7. Token generation, rotation, revocation, and storage behavior.

### Initial safe capability mapping

- Read-only candidates: `get_tree`, `get_selection`, `get_script`, `get_output`, `get_properties`.
- Write-capable operations: `set_script` and `run_luau`; these must remain disabled by default in StudioLink and require explicit local approval.
- Never expose `run_luau` as unrestricted code execution through an untrusted remote caller.
- Use `tools/list` at runtime and validate the advertised schemas; the DEX names alone are not sufficient to publish tools as supported.

The APK's native endpoint may allow StudioLink to call Mobile Studio directly. This remains a promising integration path, not yet a verified live connection.


## Native client prototype implemented

A guarded experimental client now exists at `src/mobile-mcp-client.ts`, with focused tests in `src/mobile-mcp-client.test.ts`.

Implemented safeguards and behavior:

- Requires a bearer token of at least 32 characters.
- Allows HTTP only to loopback hosts; LAN/Wi-Fi endpoints are rejected until the APK's network security is reviewed.
- Implements JSON-RPC `initialize`, `notifications/initialized`, `tools/list`, and `tools/call` request flows.
- Validates JSON-RPC response IDs and rejects malformed tool catalogues.
- Checks the live advertised tool catalogue before calling a tool.
- Handles authentication rejection, HTTP failures, unsupported response framing, and timeouts with typed errors.
- Does not log or include bearer tokens in error messages.

This is an isolated transport prototype. It is intentionally not wired into the Bridge capability list yet: the exact APK method bodies, protocol version, HTTP response framing, port selection, and live tool schemas remain unverified. The current implementation assumes standard Streamable HTTP JSON responses and protocol version `2025-03-26`; if the APK differs, adapt only after confirming its actual contract. It validates the negotiated protocol metadata and propagates the optional `Mcp-Session-Id` plus the negotiated `MCP-Protocol-Version` on subsequent requests. Tests cover protocol mismatch, malformed JSON-RPC envelopes, authentication rejection, tool allow-listing, and session-header propagation. These behaviors are client-side protocol safeguards, not proof that the APK implements these headers or that a live session has succeeded. It is not counted as a completed Mobile Studio integration.
