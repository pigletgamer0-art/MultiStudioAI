# StudioLink MCP

Base de implementación del servidor MCP para conectar ChatGPT con editores Roblox mediante adaptadores independientes.

## Estado de esta entrega

- Servidor MCP TypeScript con SDK oficial v2 y transporte stdio.
- Once herramientas MCP registradas con esquemas Zod.
- Herramienta `studiolink_status` para consultar capacidades reales.
- Cliente HTTP del Bridge con timeout, errores tipados y comprobación de capacidades antes de llamar.
- Contratos compartidos para editores, capacidades, solicitudes y respuestas.

**Todavía no hay un Bridge Agent ni un adaptador Mobile Studio ejecutables en este commit.** Las herramientas no simulan operaciones: responden con `BRIDGE_UNAVAILABLE` hasta que el agente local exista y un editor anuncie capacidades.

## Requisitos

- Node.js 20 o superior.
- npm.
- Un host MCP que pueda iniciar un proceso local mediante stdio.

## Instalar y comprobar tipos

```bash
cd studiolink-mcp
npm install
npm run typecheck
npm run build
npm start
```

El proceso usa stdout exclusivamente para MCP. Los mensajes de diagnóstico van a stderr.

## Configuración

- `STUDIOLINK_BRIDGE_URL`: URL del Bridge local. Predeterminado: `http://127.0.0.1:44756`.
- `STUDIOLINK_BRIDGE_TOKEN`: token opcional para autenticar al servidor contra el Bridge. En producción debe ser obligatorio y almacenarse fuera del repositorio.

## Herramientas registradas

`studiolink_status`, `get_project`, `get_objects`, `create_part`, `create_script`, `edit_script`, `run_project`, `get_errors`, `get_screenshot`, `create_model`, `modify_lighting`, `create_gui`.

Las capacidades se consultan en cada operación. Una herramienta no anunciada por un editor se rechaza antes de enviar la operación.

## Arquitectura

```text
ChatGPT / MCP Host
        |
        | MCP stdio
        v
StudioLink MCP (TypeScript)
        |
        | HTTP loopback + Bearer token
        v
Studio Bridge Agent
        |
        +---- Rustudio Adapter (cliente MCP hacia el servidor MCP de Rustudio)
        |
        +---- Mobile Studio Adapter (integración propia por desarrollar)
```

El servidor MCP central no pretende sustituir el MCP nativo de Rustudio. El adaptador Rustudio actuará como cliente del servidor MCP existente y normalizará las capacidades. Mobile Studio tendrá un adaptador propio, condicionado a poder modificar su código fuente.

## Seguridad

- Loopback por defecto; no exponer el Bridge a Internet.
- Token independiente y aleatorio para cada instalación.
- Allowlist de herramientas anunciadas por cada editor.
- Validación de entrada mediante Zod.
- El adaptador debe exigir confirmación explícita para reemplazos de scripts, cambios destructivos y ejecución.
- Nunca enviar credenciales Roblox al servidor MCP.
- Registrar actor, editor, herramienta, resultado y timestamp sin registrar secretos ni contenido sensible de scripts.

## Pendiente antes de producción

1. Implementar Bridge Agent local y autenticación obligatoria.
2. Implementar adaptador Rustudio mediante el SDK MCP cliente y comprobar negociación de protocolo.
3. Implementar adaptador Mobile Studio dentro de una base fuente modificable.
4. Añadir confirmaciones, auditoría persistente, límites de tamaño y rate limiting.
5. Añadir pruebas de integración con editores reales.
6. Añadir servidor remoto Streamable HTTP/OAuth solo cuando la topología de sesiones esté definida.
7. Ejecutar CI, revisión de dependencias y pruebas end-to-end.

## Decisión de SDK

Se utiliza la línea v2 del SDK TypeScript, separada en `@modelcontextprotocol/server` y `@modelcontextprotocol/client`. La implementación actual es un servidor local stdio inicial; el transporte remoto se incorporará después, sin fingir que Vercel puede alcanzar un editor local por sí solo.
