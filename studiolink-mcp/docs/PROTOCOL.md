# StudioLink Bridge Protocol v0.1

## Principios

1. El editor es la autoridad sobre sus capacidades disponibles.
2. Una capacidad no anunciada nunca se invoca.
3. Cada solicitud tiene un UUID y un timeout.
4. Las respuestas usan el mismo ID de solicitud.
5. El agente local escucha solo en loopback.
6. El token de Bridge es obligatorio en producción.
7. Las operaciones sensibles requieren aprobación en el adaptador, cerca del editor.

## HTTP local

- `GET /health` — estado del proceso.
- `GET /v1/capabilities` — lista de editores conectados y herramientas verificadas.
- `POST /v1/tools/call` — ejecuta una herramienta previamente anunciada.

Todas las rutas excepto health requieren `Authorization: Bearer <bridge-token>` en producción. Se recomienda proteger también health para evitar filtración de metadatos.

## Capacidades

```json
{
  "editors": [
    {
      "editor": "rustudio",
      "version": "0.0.0",
      "platform": "desktop",
      "connected": true,
      "tools": ["get_project", "get_objects"]
    },
    {
      "editor": "mobile-studio",
      "version": "0.0.0",
      "platform": "android",
      "connected": false,
      "tools": []
    }
  ]
}
```

Los nombres de herramientas del ejemplo son ilustrativos; solo se deben anunciar tras una prueba de integración.

## Solicitud

```json
{
  "id": "UUID",
  "type": "tool.call",
  "editor": "rustudio",
  "tool": "get_project",
  "arguments": { "editor": "rustudio" },
  "requestedAt": "2026-12-14T00:00:00.000Z"
}
```

## Respuesta correcta

```json
{
  "id": "UUID",
  "ok": true,
  "data": { "name": "Example place" },
  "completedAt": "2026-12-14T00:00:01.000Z"
}
```

## Respuesta de error

```json
{
  "id": "UUID",
  "ok": false,
  "error": {
    "code": "EDITOR_DISCONNECTED",
    "message": "No hay un editor conectado",
    "retryable": true
  },
  "completedAt": "2026-12-14T00:00:01.000Z"
}
```

## Errores normalizados

- `BRIDGE_UNAVAILABLE`
- `EDITOR_DISCONNECTED`
- `TOOL_UNSUPPORTED`
- `PERMISSION_DENIED`
- `CONFIRMATION_REQUIRED`
- `INVALID_ARGUMENTS`
- `EDITOR_TIMEOUT`
- `EDITOR_ERROR`

## Compatibilidad

La versión del protocolo se negocia mediante capacidades y versión de adaptador. Los clientes deben tolerar campos opcionales desconocidos y rechazar versiones mayores incompatibles.
