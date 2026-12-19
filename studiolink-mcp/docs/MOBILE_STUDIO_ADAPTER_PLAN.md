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
