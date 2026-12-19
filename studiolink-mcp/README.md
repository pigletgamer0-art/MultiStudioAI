# StudioLink MCP

Base de implementación del servidor MCP para conectar ChatGPT con editores Roblox mediante adaptadores independientes.

## Estado de esta entrega

- Servidor MCP TypeScript con SDK oficial v2 y transporte stdio.
- Once herramientas MCP registradas con esquemas Zod.
- Bridge Agent HTTP local, autenticado con token obligatorio y limitado a loopback; su factory `createBridgeServer` admite dependencias inyectables para pruebas y no abre sockets al importarse.
- Adaptador Rustudio cliente MCP contrastado con los nombres y esquemas de herramientas publicados en el código fuente oficial.
- `get_objects` admite paginación (`limit` y `offset`) y reenvía esos parámetros a `get_tree` para evitar lecturas truncadas sin posibilidad de continuar.
- Detección de grupos MCP activos de Rustudio mediante `session_info` y filtrado de capacidades.
- Capturas PNG de Rustudio conservadas como bloques de imagen MCP.
- Cliente nativo MCP de Mobile Studio aislado y experimental: valida URL loopback, token, negociación JSON-RPC y catálogo anunciado; todavía no está conectado al Bridge ni se anuncia como editor disponible.
- Las operaciones de escritura y playtest quedan bloqueadas por defecto en el servidor MCP.
- El Bridge valida de nuevo los argumentos, limita la frecuencia y registra metadatos de auditoría sin guardar código fuente ni argumentos completos.
- Cada operación de escritura/playtest requiere una aprobación individual en la terminal local: se debe escribir exactamente `YES`; si no hay TTY, se deniega.
- `modify_lighting` usa la ruta completa `game.Lighting` para resolver el servicio desde el DataModel.
- `create_script` intenta borrar la instancia recién creada con `delete_instances` si falla la asignación de código; si el editor no admite el borrado o este falla, devuelve un error explícito indicando que hay que inspeccionar el árbol.

**No se ha ejecutado todavía una prueba end-to-end contra un Rustudio abierto.** No se debe considerar listo para producción.

## Instalar

```bash
cd studiolink-mcp
npm install
npm run typecheck
npm run build
npm test
```

Configura tokens de al menos 32 caracteres en los procesos correspondientes:

```bash
export STUDIOLINK_BRIDGE_TOKEN="TOKEN_ALEATORIO_LARGO_DE_AL_MENOS_32_CARACTERES"
export RUSTUDIO_MCP_URL="http://127.0.0.1:44755/mcp"
export RUSTUDIO_MCP_TOKEN="TOKEN_CONFIGURADO_EN_RUSTUDIO"
```

Inicia el Bridge y luego el servidor MCP. Importar `src/bridge-agent.ts` desde las pruebas no inicia el servicio; el listener se crea únicamente al ejecutar el archivo directamente:

```bash
npm run dev:bridge
npm run dev
```

## Política de escritura

Lecturas: `get_project`, `get_objects`, `get_errors`, `get_screenshot`.

Escrituras/playtest: bloqueadas por defecto. Para habilitarlas de forma consciente en el proceso MCP:

```bash
export STUDIOLINK_ALLOW_WRITES=true
```

Además, el Bridge solicita confirmación local para cada operación de escritura y deniega la acción si no hay una terminal interactiva. La confirmación es una barrera adicional, no sustituye copias de seguridad ni pruebas en proyectos desechables.

## Seguridad del Bridge

- Solo escucha en `127.0.0.1`; token Bearer obligatorio y comparación en tiempo constante.
- Valida editor, herramienta y argumentos otra vez en el propio Bridge.
- Límite de cuerpo HTTP de 256 KiB y limitación de frecuencia (60 solicitudes/minuto por defecto).
- Timeouts HTTP explícitos para cabeceras, recepción de solicitudes y conexiones keep-alive; máximo de 100 solicitudes por socket.
- El endpoint de llamadas exige `Content-Type: application/json`; las respuestas no se intentan escribir sobre conexiones ya cerradas.
- El Bridge rechaza cuerpos JSON que no sean objetos, IDs de solicitud fuera del formato permitido y argumentos que no sean objetos; además, `bridge-agent.integration.test.ts` ejercita el flujo HTTP real con adaptadores simulados, aprobación y auditoría inyectadas.
- El Bridge rechaza IDs de solicitud repetidos durante una ventana de 10 minutos mediante una caché en memoria acotada; esta protección evita reintentos duplicados dentro del proceso, pero no es un registro idempotente persistente entre reinicios.
- El endpoint de capacidades captura fallos del adaptador Rustudio y devuelve `EDITOR_UNAVAILABLE` con HTTP 502 sin filtrar detalles internos ni dejar una promesa rechazada sin manejar.
- Registro JSONL en `.studiolink-audit.jsonl` con hora, ID, editor, herramienta, resultado, código de error y duración. No almacena el código fuente ni argumentos completos.
- Antes de despachar una escritura, el evento de aprobación se escribe y se solicita sincronización del archivo (`sync`); si falla, la operación no se envía al editor.
- El archivo de auditoría se abre en modo append, se fuerzan permisos `0600` incluso si ya existía y se sincroniza el registro antes del despacho. La garantía final de persistencia depende del sistema de archivos y del sistema operativo.
- Cada escritura/playtest requiere confirmación local exacta `YES`; las ejecuciones no interactivas se deniegan.
- No exponer el Bridge a Internet ni reenviar su puerto.

## Variables

- `STUDIOLINK_BRIDGE_URL`: predeterminado `http://127.0.0.1:44756`; solo loopback.
- `STUDIOLINK_BRIDGE_PORT`: predeterminado `44756`.
- `STUDIOLINK_BRIDGE_TOKEN`: obligatorio, mínimo 32 caracteres.
- `STUDIOLINK_ALLOW_WRITES`: solo el valor exacto `true` habilita escrituras/playtest.
- `STUDIOLINK_AUDIT_PATH`: archivo JSONL de auditoría; predeterminado `.studiolink-audit.jsonl`.
- `STUDIOLINK_RATE_LIMIT_PER_MINUTE`: 1-600; predeterminado 60.
- `RUSTUDIO_MCP_URL`: endpoint MCP de Rustudio.
- `RUSTUDIO_MCP_TOKEN`: token opcional configurado en Rustudio.
- `RUSTUDIO_MCP_TOOL_TIMEOUT_MS`: límite por llamada de herramienta MCP en milisegundos; acepta 1.000-300.000 y usa 30.000 por defecto. Un timeout se informa como fallo y StudioLink no reintenta automáticamente operaciones de escritura.
- `MOBILE_STUDIO_MCP_URL`: obligatorio para probar el cliente nativo experimental; debe usar el puerto real mostrado por la APK y terminar en `/mcp`. No se establece un puerto predeterminado porque el número real aún no está verificado.
- `MOBILE_STUDIO_MCP_TOKEN`: token Bearer independiente de al menos 32 caracteres para el cliente nativo experimental de Mobile Studio.
- Si la asignación de código de un script agota el tiempo de espera, el resultado en el editor se considera indeterminado: StudioLink no ejecuta rollback automático porque la solicitud original podría seguir completándose. Inspecciona el árbol del proyecto antes de volver a intentarlo.
- Si el cliente HTTP cancela la solicitud o se desconecta, el Bridge evita iniciar el despacho si la desconexión ocurre mientras se espera la auditoría de aprobación y propaga `AbortSignal` si la llamada MCP ya comenzó. La auditoría distingue `client-disconnected-before-dispatch` de `client-disconnected-unknown`; en este último caso, la cancelación de transporte no demuestra que una escritura iniciada se haya revertido. Comprueba el estado del editor antes de repetirla.

## Plugin companion de Roblox Studio

Se añadió un plugin diagnóstico para Roblox Studio en [plugin/](plugin/). Permite comprobar el Bridge local y consultar las capacidades anunciadas. **No es todavía el adaptador de ejecución del editor**: el Bridge aún no dispone del canal RPC/cola de trabajos para enviar operaciones MCP al lugar abierto en Roblox Studio. El plugin no ejecuta Luau ni modifica el proyecto.

## Compatibilidad de editores

- [Evaluación Mobile Studio](docs/MOBILE_STUDIO_COMPATIBILITY.md): documenta el protocolo ZeroScript observado, el catálogo disponible y los bloqueos antes de implementar el adaptador.
- [Compatibilidad Rustudio](docs/RUSTUDIO_COMPATIBILITY.md): matriz de mapeo y límites del adaptador.

## Compatibilidad Rustudio

La matriz de mapeo y los límites de compatibilidad están en [docs/RUSTUDIO_COMPATIBILITY.md](docs/RUSTUDIO_COMPATIBILITY.md). Los nombres de herramientas se contrastaron con el repositorio oficial `rustudio-org/rustudio`; aún falta validar la comunicación contra una instancia en ejecución.

## Pendiente antes de producción

1. Verificar en CI el refactor del servidor HTTP y las nuevas pruebas de integración; no considerar el cambio validado hasta que auditoría, typecheck, build y tests terminen correctamente.
2. Pruebas end-to-end con Rustudio real y confirmación de esquemas de herramientas en una instancia abierta.
3. Revisar la experiencia de aprobación local y añadir una interfaz de aprobación gestionada si el host de despliegue no dispone de TTY.
4. Recuperar y verificar el puerto, los esquemas y la negociación del servidor MCP nativo de Mobile Studio; después integrar el cliente experimental en el Bridge y probarlo contra la APK real.
5. Transporte remoto seguro Streamable HTTP/OAuth, si se necesita acceso cloud.
6. Pruebas de concurrencia, rotación de logs y manejo de capturas binarias.
7. Añadir y versionar un `package-lock.json` para instalaciones reproducibles.

La arquitectura actual es local stdio + HTTP loopback. No se presenta como una conexión cloud ya operativa.
