# Roblox Studio companion plugin

This folder contains the first Roblox Studio companion for StudioLink MCP.

## Files
- `StudioLinkMCP.plugin.lua`: readable Luau source.
- `StudioLinkMCP.rbxmx`: importable Roblox XML model. Open it in Studio, inspect the Script, then use **Save to Roblox** / plugin packaging to create a local `.rbxm` or install it as a local plugin.

## Current scope (diagnostic connector)
- Creates a Studio toolbar button and dockable widget.
- Accepts only an HTTP loopback Bridge URL.
- Requires a Bridge bearer token of at least 32 characters.
- Calls the existing authenticated `GET /v1/capabilities` endpoint and displays the reported editors/tools.
- Does not persist the token, execute Luau, or mutate the place.

## Important integration boundary
This is a real companion/diagnostic plugin, not yet a full editor adapter. The current Bridge only dispatches editor calls to the Rustudio MCP adapter and explicitly reports Mobile Studio as disconnected. It has no Roblox Studio plugin job queue or RPC route. Therefore this plugin intentionally does not advertise Roblox Studio as connected and does not pretend that MCP tool calls can already reach the open place.

## Setup
1. Start the StudioLink Bridge with a token of at least 32 characters.
2. In Roblox Studio, enable **Allow HTTP Requests** in Game Settings > Security for the place where you are testing.
3. Import `StudioLinkMCP.rbxmx` into Studio and inspect the Script before enabling it.
4. Run the plugin, enter `http://127.0.0.1:44756` (or your configured local port) and the Bridge token, then select **Comprobar conexión**.
5. Keep the Bridge bound to loopback. Do not expose its port to a LAN or the Internet.

The plugin clears the token field after each attempt and does not save the token in plugin settings. Studio's HTTP request permission and local environment policies may still prevent loopback access; verify on the target machine.
