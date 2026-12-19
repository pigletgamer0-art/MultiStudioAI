--!strict
-- StudioLink MCP - Roblox Studio companion plugin
-- Diagnostic connector only: it verifies the local Bridge and displays editor capabilities.
-- It does not execute scripts or modify the place.

local HttpService = game:GetService("HttpService")
local toolbar = plugin:CreateToolbar("StudioLink MCP")
local toggle = toolbar:CreateButton("Open StudioLink", "Connect to the local StudioLink Bridge", "")
toggle.ClickableWhenViewportHidden = true

local widgetInfo = DockWidgetPluginGuiInfo.new(
    Enum.InitialDockState.Right, false, false, 360, 420, 300, 320
)
local widget = plugin:CreateDockWidgetPluginGui("StudioLinkMCPWidget", widgetInfo)
widget.Title = "StudioLink MCP"

local root = Instance.new("Frame")
root.Name = "Root"
root.Size = UDim2.fromScale(1, 1)
root.BackgroundColor3 = Color3.fromRGB(29, 31, 36)
root.BorderSizePixel = 0
root.Parent = widget

local function label(text, y, height)
    local item = Instance.new("TextLabel")
    item.BackgroundTransparency = 1
    item.Position = UDim2.fromOffset(12, y)
    item.Size = UDim2.new(1, -24, 0, height or 24)
    item.Font = Enum.Font.Gotham
    item.TextSize = 13
    item.TextColor3 = Color3.fromRGB(230, 232, 238)
    item.TextXAlignment = Enum.TextXAlignment.Left
    item.TextWrapped = true
    item.Text = text
    item.Parent = root
    return item
end

local function textbox(name, y, placeholder, initial, isSecret)
    local box = Instance.new("TextBox")
    box.Name = name
    box.Position = UDim2.fromOffset(12, y)
    box.Size = UDim2.new(1, -24, 0, 32)
    box.BackgroundColor3 = Color3.fromRGB(43, 46, 53)
    box.BorderSizePixel = 0
    box.ClearTextOnFocus = false
    box.Font = Enum.Font.Code
    box.TextSize = 12
    box.TextColor3 = Color3.fromRGB(245, 245, 245)
    box.PlaceholderColor3 = Color3.fromRGB(155, 160, 170)
    box.PlaceholderText = placeholder
    box.Text = initial or ""
    box.TextXAlignment = Enum.TextXAlignment.Left
    box.Parent = root
    Instance.new("UICorner", box).CornerRadius = UDim.new(0, 5)
    if isSecret then
        box.Text = ""
        box.PlaceholderText = "Bearer token (mínimo 32 caracteres)"
    end
    return box
end

label("Bridge URL (solo loopback)", 12, 20)
local urlBox = textbox("BridgeUrl", 36, "http://127.0.0.1:44756", plugin:GetSetting("BridgeUrl") or "http://127.0.0.1:44756")
label("Token local del Bridge", 76, 20)
local tokenBox = textbox("BridgeToken", 100, "Token local", "", true)

local connect = Instance.new("TextButton")
connect.Name = "Connect"
connect.Position = UDim2.fromOffset(12, 144)
connect.Size = UDim2.new(1, -24, 0, 34)
connect.BackgroundColor3 = Color3.fromRGB(42, 110, 190)
connect.BorderSizePixel = 0
connect.Font = Enum.Font.GothamSemibold
connect.TextSize = 13
connect.TextColor3 = Color3.new(1, 1, 1)
connect.Text = "Comprobar conexión"
connect.Parent = root
Instance.new("UICorner", connect).CornerRadius = UDim.new(0, 5)

local status = label("Estado: desconectado", 188, 36)
status.TextColor3 = Color3.fromRGB(245, 195, 90)
local capabilities = label("Capacidades: aún no consultadas", 230, 160)
capabilities.TextYAlignment = Enum.TextYAlignment.Top
capabilities.Font = Enum.Font.Code
capabilities.TextSize = 11

local function validLoopback(raw)
    local host = string.match(raw, "^http://([^/:]+):?%d*/?$")
    return host == "127.0.0.1" or host == "localhost" or host == "[::1]"
end

local busy = false
connect.Activated:Connect(function()
    if busy then return end
    busy = true
    connect.Text = "Comprobando..."
    status.Text = "Estado: validando configuración local..."
    capabilities.Text = ""
    local base = string.gsub(urlBox.Text, "/+$", "")
    local token = tokenBox.Text
    if not validLoopback(base) then
        status.Text = "Error: solo se permite HTTP en 127.0.0.1, localhost o ::1."
        busy = false
        connect.Text = "Comprobar conexión"
        return
    end
    if #token < 32 then
        status.Text = "Error: el token debe tener al menos 32 caracteres."
        busy = false
        connect.Text = "Comprobar conexión"
        return
    end

    local ok, result = pcall(function()
        return HttpService:RequestAsync({
            Url = base .. "/v1/capabilities",
            Method = "GET",
            Headers = {
                ["Authorization"] = "Bearer " .. token,
                ["Accept"] = "application/json"
            }
        })
    end)

    if not ok then
        status.Text = "Sin conexión: " .. tostring(result)
    elseif not result.Success then
        status.Text = "Bridge respondió HTTP " .. tostring(result.StatusCode)
    else
        local decodedOk, data = pcall(function()
            return HttpService:JSONDecode(result.Body)
        end)
        if not decodedOk or type(data) ~= "table" or type(data.editors) ~= "table" then
            status.Text = "Error: respuesta de capacidades no válida."
        else
            plugin:SetSetting("BridgeUrl", base)
            -- The token is intentionally not persisted by this plugin.
            local lines = {"Bridge conectado. Capacidades anunciadas:"}
            for _, editor in ipairs(data.editors) do
                local tools = type(editor.tools) == "table" and table.concat(editor.tools, ", ") or "(ninguna)"
                table.insert(lines, string.format(
                    "%s | conectado=%s | versión=%s\nHerramientas: %s",
                    tostring(editor.editor), tostring(editor.connected), tostring(editor.version), tools
                ))
            end
            status.Text = "Estado: Bridge accesible. Este plugin está en modo diagnóstico."
            capabilities.Text = table.concat(lines, "\n\n")
        end
    end
    tokenBox.Text = ""
    busy = false
    connect.Text = "Comprobar conexión"
end)

toggle.Click:Connect(function()
    widget.Enabled = not widget.Enabled
end)
