# Mobile Studio compatibility assessment

## Evidence inspected

This assessment is based on the user's previously supplied Mobile Studio / ZeroScript package in the ChatGPT file library:

- `ZeroScriptMobile.lua` and its packaged `.rbxmx` plugin.
- `tools.json`, the tool catalogue shipped with that package.
- `LEEME.txt`, which describes the package's expected app/plugin pairing.

This is evidence for the ZeroScript Mobile integration path. It is **not** evidence that every Mobile Studio build exposes the same API.

## Observed transport contract

The plugin source establishes the following client-side behavior:

- HTTP base URL defaults to `http://127.0.0.1:17614`.
- Pairing polls `GET /pair?code=<six-digit-code>` and expects a JSON response containing a non-empty `token`.
- Once paired, the plugin polls `GET /poll?token=<token>&info=<url-encoded-json>`.
- The plugin submits completed work through the `/result` route. The exact server-side validation, queue semantics, and response guarantees are not available in the supplied package.
- The token is persisted through the plugin setting `zs_token`.
- The plugin uses Roblox `HttpService` and Lua 5.2-compatible syntax.

The supplied README states that the app must provide the local service on the same device/environment. The plugin alone does not create that HTTP server.

## Observed tool catalogue

The supplied `tools.json` advertises these eight app-side operations:

| Tool | Purpose | Inputs observed |
|---|---|---|
| `get_studio_state` | Place, DataModel, selection and play state | none |
| `execute_luau` | Execute Lua in plugin context | `code` |
| `search_game_tree` | Search/print instance tree | `path`, `max_depth`, `class_name`, `name`, `limit` |
| `inspect_instance` | Inspect one instance | `path` |
| `script_read` | Read script source | `path`, `start_line`, `end_line` |
| `script_grep` | Search script source text | `pattern`, `path`, `case_sensitive` |
| `multi_edit` | Apply script edits | `edits` |
| `get_console_output` | Read captured console output | `limit` |

These operations do not match StudioLink's current eleven normalized operations one-to-one. In particular, the Mobile package has general `execute_luau` and `multi_edit` capabilities, while StudioLink currently exposes narrower typed operations.

## Compatibility mapping proposal (not implemented)

| StudioLink operation | Mobile operation | Status |
|---|---|---|
| `get_project` | `get_studio_state` | Candidate mapping |
| `get_objects` | `search_game_tree` | Candidate mapping; semantics differ |
| `edit_script` | `multi_edit` | Candidate mapping; needs strict path/source validation |
| `get_errors` | `get_console_output` | Candidate mapping; console is broader than errors |
| `create_part` | `execute_luau` | Possible only through generated Luau; not implemented |
| `create_script` | `execute_luau` | Possible only through generated Luau; not implemented |
| `create_model` | `execute_luau` | Possible only through generated Luau; not implemented |
| `modify_lighting` | `execute_luau` | Possible only through generated Luau; not implemented |
| `create_gui` | `execute_luau` | Possible only through generated Luau; not implemented |
| `run_project` | No confirmed equivalent in catalogue | Unsupported pending evidence |
| `get_screenshot` | No confirmed equivalent in catalogue | Unsupported pending evidence |

The use of `execute_luau` for structured edits would require a dedicated, escaped Luau code generator, strict validation, and explicit user approval. It must not be implemented by interpolating untrusted strings into executable source.

## Plugin wire format confirmed from the supplied Lua source

The plugin source makes the client-side wire format more precise:

- Pairing: `GET /pair?code=<six digits>`; it polls every 2 seconds for up to 150 attempts and accepts a JSON object with a non-empty `token`.
- Polling: `GET /poll?token=<url-encoded token>&info=<url-encoded JSON>`. The observed `info` JSON currently contains `{ "place": "<game.Name>" }`.
- A poll response is expected to be JSON. If it contains `job`, the plugin dispatches that job asynchronously.
- Job shape consumed by the plugin: `{ "id": <identifier>, "op": <tool name>, "args": <tool arguments> }`.
- Result: `POST /result?token=<url-encoded token>` with JSON `{ "id": id, "ok": boolean, "text": string-or-null, "error": string-or-null }`.
- Successful and failed output strings are truncated by the plugin to 60,000 characters.
- The polling loop waits approximately 50 ms between successful iterations; connection failures use exponential backoff up to 10 seconds.
- A 401 response causes the plugin to clear its saved token and restart pairing.
- The plugin stores the token in `plugin:SetSetting("zs_token", token)`.

Important boundary: these are the requests the plugin sends and the response fields it consumes. They do **not** establish the app server's job-submission API, queue behavior, token issuance implementation, or whether these paths are exposed to another local process. Those still require APK/server-source inspection or a controlled live test.

## Blocking unknowns

Before implementing a production adapter, obtain and verify:

1. The APK's actual server implementation for port `17614`, including `/pair`, `/poll`, and `/result` request/response schemas.
2. Whether the app binds only to loopback and how StudioLink can reach it on-device.
3. Job acknowledgement, timeout, retry, duplicate-delivery, and cancellation semantics.
4. Authentication/token lifetime, pairing-code expiry, and whether tokens can be revoked.
5. The exact payload envelope for every one of the eight tools.
6. Whether screenshot capture and play/stop controls exist outside the supplied catalogue.
7. A real pairing and read-only end-to-end test against the target APK and Mobile Studio version.

## Additional client-side security and reliability findings

The inspected plugin implementation has several behaviors the app-side adapter must account for:

- The six-digit pairing code is generated inside the plugin using Lua's `math.randomseed(os.time() + os.clock()*1000)`. It is therefore not a cryptographically secure secret. The app must enforce short expiry, strict attempt throttling, one-time use, and server-generated high-entropy bearer tokens. The pairing code must not be treated as the long-term credential.
- The plugin persists the bearer token in plugin settings. A disconnect or plugin reinstall may not reliably revoke the app-side token; revocation must be implemented by the server.
- The plugin runs each received job through `spawnFn`, so multiple jobs may execute concurrently if the server returns them on successive polls. The adapter should impose a bounded in-flight limit and must not assume strict serial execution.
- The plugin clears its stored token only after a polling request reports a 401. Other HTTP failures use exponential backoff and preserve the token.
- The plugin accepts the job operation name and arguments from the server response, then dispatches through its local tool table. The app must validate requested operation names and argument schemas before queueing jobs.
- The transport uses plain HTTP to loopback. Do not change this to a LAN-wide bind or expose it through a tunnel without a separate authenticated, encrypted design.

These observations are based on client code. They do not prove the APK server currently implements the required mitigations.

## Current decision

StudioLink correctly continues to report Mobile Studio as disconnected and not integrated. The supplied plugin/catalogue is sufficient to design a separate adapter, but not to claim a working connection or to safely implement the queue client. Do not reuse Rustudio's MCP transport for this protocol.


## APK inspection update (2026-12-18)

The uploaded `mobilestudio_ver2-0(2).apk` (34,368,663 bytes) was inspected as an APK archive. Its DEX bytecode contains an app-native implementation named `com.exampletest.mobilestudiotest.ai.McpServer` and a `StudioTools` implementation. This is separate from the ZeroScript plugin's `/pair`, `/poll`, and `/result` protocol described above.

### What the APK evidence confirms

- The app contains a native MCP server that uses Java `ServerSocket` / `Socket`.
- The server exposes an HTTP path string `/mcp`, and contains MCP method names `tools/list` and `tools/call`.
- DEX strings include a loopback URL pattern restricted to `localhost` or `127.0.0.1`, plus a Wi-Fi connection option described as allowing devices to connect using a token.
- The app has an MCP server start/stop lifecycle and dynamically selected port references (`DEFAULT_PORT`, `wantPort`, `getLocalPort`, `getPort`).
- DEX strings also identify a local server implementation and source labels `McpServer.kt` and `StudioTools.kt`.

### What remains unverified

This archive-level inspection does not recover the full Kotlin method bodies or establish the exact port, bind address for every mode, authentication header/query format, MCP protocol version, session lifecycle, supported tool schemas, or whether Wi-Fi mode is enabled by default. No request has been sent to the user's app, and no live connection has been tested.

### Architecture decision

Treat the APK's native MCP endpoint as a potentially direct Mobile Studio integration path. Before writing a transport, extract/decompile the `McpServer` and `StudioTools` classes (or obtain their source) and verify the runtime settings and exact wire contract. Do not conflate this native `/mcp` endpoint with the separate ZeroScript plugin bridge. Keep remote/LAN access disabled unless token handling, network binding, and transport security are verified.


### Deeper DEX string inspection: native MCP contract clues

A targeted inspection of the APK's DEX string tables provides stronger evidence than the initial archive scan:

- The native server's HTTP path is `/mcp`.
- It contains JSON-RPC/MCP method strings `initialize`, `tools/list`, and `tools/call`, plus `protocolVersion`.
- The server contains an authorization check with the error text `missing or wrong bearer token`; the observed header name is `authorization`. The intended client configuration text explicitly instructs using an `Authorization: Bearer <token>` header.
- The DEX contains `0.0.0.0` and a LAN/Wi-Fi access option. This indicates a network-bind capability exists in the app; it does not prove that the listener is currently bound to that address in the user's running configuration.
- The app contains an origin-validation failure string (`origin not allowed`) and loopback checks (`isLoopback` / `isLoopbackAddress`). Origin and bind policy must be checked in the actual implementation, not inferred from the UI text.
- Tool-name strings found in the native server include: `get_tree`, `get_selection`, `get_script`, `get_output`, `get_properties`, `run_luau`, and `set_script`.
- The native server has a `DEFAULT_PORT` constant and a configurable `wantPort`, but the numeric default could not be reliably recovered from string-table inspection alone.

These are DEX string-table observations, not a complete decompilation. They establish the likely endpoint, authentication scheme, and initial tool names, but not HTTP method details, JSON-RPC envelopes, protocol-version negotiation, response framing, port number, or complete input schemas. Do not store or publish the actual bearer token. Obtain it from the app's own MCP settings at runtime and keep it in a local secret store.
