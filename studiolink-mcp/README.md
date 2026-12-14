# StudioLink MCP

Base de implementación del servidor MCP para conectar ChatGPT con editores Roblox mediante adaptadores independientes.

## Estado de esta entrega

- Servidor MCP TypeScript con SDK oficial v2 y transporte stdio.
- Once herramientas MCP registradas con esquemas Zod.
- Herramienta `studiolink_status` para consultar capacidades reales y política de escritura.
- Bridge Agent HTTP local, autenticado con token obligatorio y limitado a loopback.
- Adaptador Rustudio que se conecta como cliente MCP al servidor integrado de Rustudio.
- Adaptador Mobile Studio declarado desconectado; no anuncia capacidades inexistentes.
- El adaptador consulta las herramientas de Rustudio y anuncia solo operaciones cuya herramienta subyacente está disponible.
- Las herramientas de lectura están habilitadas por defecto; las modificaciones y el playtest quedan bloqueados salvo habilitación local explícita.

**No se ha ejecutado todavía una prueba end-to-end contra un Rustudio abierto.** El cliente y el enrutamiento ya están en el repositorio, pero se deben validar negociación, parámetros y resultados en una instalación real. Mobile Studio requiere una integración adicional dentro de una base fuente modificable.

## Requisitos

- Node.js 20 o superior.
- npm.
- Rustudio con su servidor MCP activado.
- Un host MCP que pueda iniciar un proceso local mediante stdio.

## Instalar

```bash
cd studiolink-mcp
npm install
npm run typecheck
npm run build
npm test
```

Genera un token aleatorio de al menos 32 caracteres y configúralo en ambos procesos:

```bash
export STUDIOLINK_BRIDGE_TOKEN="REEMPLAZAR_POR_UN_TOKEN_ALEATORIO_LARGO"
export RUSTUDIO_MCP_URL="http://127.0.0.1:44755/mcp"
export RUSTUDIO_MCP_TOKEN="TOKEN_CONFIGURADO_EN_RUSTUDIO"
```

Inicia primero el Bridge Agent:

```bash
npm run dev:bridge
```

En otra terminal, configura el mismo `STUDIOLINK_BRIDGE_TOKEN` y arranca el servidor MCP:

```bash
npm run dev
```

## Política de escritura

Por seguridad, `get_project`, `get_objects`, `get_errors` y `get_screenshot` son operaciones de lectura y están habilitadas por defecto. Crear o modificar objetos/scripts, cambiar Lighting y ejecutar/detener playtest se bloquea por defecto.

Solo después de revisar el proyecto y aceptar ese riesgo, habilita explícitamente en el proceso MCP:

```bash
export STUDIOLINK_ALLOW_WRITES=true
```

Esta bandera es una barrera local de configuración, no una confirmación interactiva por operación. No habilites escrituras en proyectos importantes hasta completar pruebas end-to-end y una capa de aprobación por acción.

## Herramientas

`studiolink_status`, `get_project`, `get_objects`, `create_part`, `create_script`, `edit_script`, `run_project`, `get_errors`, `get_screenshot`, `create_model`, `modify_lighting`, `create_gui`.

Las capacidades se consultan antes de cada operación. Una herramienta no anunciada por un editor se rechaza antes de enviar la operación.

## Validación

- Rutas limitadas a rutas de instancias Roblox con puntos; se rechazan rutas de archivos, segmentos vacíos y traversal.
- Propiedades de Lighting limitadas a una allowlist explícita y tipos numéricos, booleanos o Color3.
- Dimensiones de piezas estrictamente positivas.
- Código fuente limitado a 100 KB por solicitud.

## Configuración

- `STUDIOLINK_BRIDGE_URL`: URL del Bridge. Predeterminado: `http://127.0.0.1:44756`. Solo hosts loopback.
- `STUDIOLINK_BRIDGE_PORT`: puerto del agente. Predeterminado: `44756`.
- `STUDIOLINK_BRIDGE_TOKEN`: obligatorio, mínimo 32 caracteres; debe coincidir en ambos procesos.
- `STUDIOLINK_ALLOW_WRITES`: solo el valor exacto `true` habilita operaciones de escritura y playtest; predeterminado bloqueado.
- `RUSTUDIO_MCP_URL`: endpoint MCP de Rustudio. Predeterminado: `http://127.0.0.1:44755/mcp`.
- `RUSTUDIO_MCP_TOKEN`: token Bearer configurado en Rustudio, si está activado.

## Arquitectura

```text
ChatGPT / MCP Host
        | MCP stdio
        v
StudioLink MCP (TypeScript)
        | HTTP loopback + Bearer token
        v
Studio Bridge Agent
        +---- Rustudio Adapter (cliente MCP hacia el servidor MCP de Rustudio)
        +---- Mobile Studio Adapter (por desarrollar)
```

El servidor central no sustituye el MCP nativo de Rustudio. El adaptador Rustudio actúa como cliente del servidor existente y normaliza capacidades y operaciones. Mobile Studio tendrá un adaptador propio, condicionado a disponer de una base fuente modificable.

## Seguridad y límites actuales

- El Bridge escucha exclusivamente en `127.0.0.1`.
- Token obligatorio y comparación de credenciales en tiempo constante.
- El cliente MCP rechaza URLs del Bridge fuera de loopback.
- Límite de cuerpo HTTP de 256 KiB.
- Allowlist dinámica de herramientas anunciadas por Rustudio.
- Validación de entrada mediante Zod en la capa MCP.
- No se envían credenciales Roblox al servidor MCP.
- La bandera de escritura es una protección básica; falta aprobación interactiva por operación, auditoría persistente y rate limiting.
- No exponer el Bridge en Internet ni reenviar el puerto del router.

## Pendiente antes de producción

1. Prueba de compilación y negociación MCP con Rustudio real.
2. Confirmación de operaciones de escritura, scripts, playtest y captura.
3. Aprobaciones por acción, auditoría persistente y rate limiting.
4. Adaptador Mobile Studio dentro de una base fuente modificable.
5. Pruebas de integración y end-to-end en CI.
6. Servidor remoto Streamable HTTP/OAuth cuando la gestión de sesiones esté definida.
7. Resolver y verificar los avisos de seguridad de dependencias antes de producción.

## Decisión de SDK

Se utiliza la línea v2 del SDK TypeScript: `@modelcontextprotocol/server` y `@modelcontextprotocol/client`. El primer servidor MCP es local stdio. El transporte remoto se incorporará después, sin fingir que un servicio en la nube puede alcanzar por sí solo un editor local.
