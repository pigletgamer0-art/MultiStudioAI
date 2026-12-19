# Compatibilidad MCP con Rustudio

Esta matriz se contrastó con el código fuente público de Rustudio en `rustudio-org/rustudio`, archivo `src/mcp/tools.rs` y `src/mcp/exec.rs` (rama `main`, revisión consultada el 15-12-2026).

Fuente: https://github.com/rustudio-org/rustudio/blob/main/src/mcp/tools.rs

## Mapeo de operaciones

| StudioLink | Herramientas MCP de Rustudio | Grupo |
|---|---|---|
| `get_project` | `session_info` | read |
| `get_objects` | `get_tree` (path, depth, limit, offset) | read |
| `create_part` | `create_instance` | edit |
| `create_script` | `create_instance` + `set_source`; compensación con `delete_instances` si falla la asignación de código | edit |
| `edit_script` | `set_source` | edit |
| `run_project` | `play` / `stop` | play |
| `get_errors` | `read_output` filtrado por `error` | read |
| `get_screenshot` | `screenshot` (PNG) | read |
| `create_model` | `create_instance` con clase `Model` | edit |
| `modify_lighting` | `set_properties` sobre `game.Lighting` | edit |
| `create_gui` | `create_instance` | edit |

## Grupos activos

Rustudio publica las herramientas aunque el grupo correspondiente esté desactivado en su panel MCP. En ese caso, la llamada puede ser rechazada por el propio editor. StudioLink consulta `session_info`, lee `mcp.groups` y filtra las capacidades anunciadas según los grupos activos cuando el estado está disponible. Si no puede leerlos, marca `groupsKnown=false` y el editor sigue siendo la autoridad final al ejecutar una llamada.

## Capturas

Rustudio devuelve una captura PNG como bloque MCP de imagen. StudioLink conserva el bloque de imagen para que el host MCP pueda mostrarlo; no convierte la captura en un objeto JSON ni anuncia soporte JPEG.

## Límites conocidos

- La matriz valida nombres y grupos en el código fuente, no sustituye una prueba end-to-end con una instancia de Rustudio en ejecución.
- Los parámetros se validan contra los esquemas publicados por Rustudio en la revisión consultada; un cambio futuro de la API puede requerir actualizar el adaptador.
- `create_script` crea la instancia y luego asigna su código. Si `set_source` falla, StudioLink intenta compensar la operación con `delete_instances` (`paths: [path]`). Si Rustudio no expone esa herramienta o el borrado falla, el error informa que puede quedar un objeto parcial; no se declara un rollback exitoso sin confirmación.
- Las herramientas de Rustudio deben estar habilitadas en el panel MCP. Las operaciones de escritura también requieren la aprobación local de StudioLink.
- Mobile Studio es un objetivo separado. No se reutiliza ni se presupone que su protocolo sea el de Rustudio Android.

## Prueba requerida

Antes de producción, probar con Rustudio abierto:
1. Conectar por Streamable HTTP con el token configurado.
2. Consultar `session_info` y comprobar la detección de grupos.
3. Leer árbol y propiedades de una escena desechable.
4. Crear y editar una pieza/script de prueba con aprobación explícita.
5. Ejecutar y detener Play/Run.
6. Obtener una captura PNG y comprobar que el host recibe un bloque de imagen.
7. Confirmar que un grupo desactivado no se anuncia como capacidad disponible.


## Lectura paginada del árbol

`get_objects` expone `depth` (1-12), `limit` (1-2000) y `offset` (0 o mayor). StudioLink reenvía estos campos a `get_tree`, que devuelve `next_offset` cuando hay más resultados. El cliente puede repetir la consulta con ese desplazamiento para continuar la lectura sin perder nodos por el límite de página.


La ruta de `Lighting` se especifica desde la raíz del DataModel (`game.Lighting`) para evitar depender de la resolución implícita de nombres de servicio.
