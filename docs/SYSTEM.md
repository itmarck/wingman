# Wingman: definición del sistema

Documento de trabajo para definir los conceptos base antes de seguir implementando. Cada tema tiene un estado:

- **Abierto**: en debate, sin propuesta clara.
- **Propuesto**: hay una propuesta, falta validarla.
- **Aceptado**: la dirección está confirmada, pero los detalles pueden variar en el futuro o cambiar por decisiones de otros temas.
- **Decidido**: conclusión acordada, escrita en «Conclusión».
- **Implementado**: decidido y ya funciona en el código; los detalles se siguen ajustando con el uso.

Las ideas sin caso real todavía están en el tema 23. Ya hay datos reales en producción, así que los cambios de esquema van siempre en migraciones nuevas. Al cerrar los temas, se revisa el documento completo para comprobar que todo encaja.

---

## 1. Objetivo y principios

**Estado:** Aceptado

Wingman es una bitácora personal con base de datos propia y el sistema central para todo lo personal. Guarda tareas, notas puntuales (diario) y colecciones de datos (películas, lugares, recetas, finanzas, hábitos). No guarda archivos: fotos y documentos viven en Google y aquí solo se guarda su URL. Corre en Railway con PostgreSQL. El cliente principal es un launcher Android en Flutter, y lo acompaña un panel administrativo web simple.

Principios:

1. **Simple para un solo mantenedor.** Cada concepto debe justificar su costo.
2. **Mío, no genérico.** El sistema decide como yo decidiría: catálogos y criterios pensados para mi uso, pero escritos de forma general.
3. **Clasificar en lugar de generar.** JEV interpreta el texto con preguntas cerradas y el código solo hace mecánica: fechas, recurrencia, orden. No se agregan reglas por palabras clave y ningún LLM generativo decide ni escribe dentro del sistema. La excepción es `chrono-node`, porque JEV no puede devolver una fecha.
4. **Mis datos son míos.** El texto original se conserva tal cual, se puede exportar y se respalda.
5. **Un solo patrón para todo.** Lo que pasó o pensé es una nota; lo que hay que hacer, una tarea; varias cosas con la misma forma, Records de una Collection; lo que agrupa, un área o un proyecto; una pregunta sobre los datos, una consulta. Un tema nuevo es una Collection nueva, no código nuevo.
6. **Pocas cosas a la vista.** El launcher muestra unas pocas tareas elegidas, nunca la lista completa como vista principal.
7. **Nada se borra.** Todo se archiva, incluidos los links. No hay historial de ediciones. La única excepción es quitar un campo extra de una Collection, que borra sus valores en los Records; el panel lo advierte al quitarlo y en el botón de guardar, sin bloquear.
8. **Corregir es capturar de nuevo.** El texto no se edita y una Entry no se convierte en otra cosa: si algo quedó mal escrito o con el tipo equivocado, se captura de nuevo y se archiva lo anterior.
9. **JEV nunca bloquea.** La captura se guarda primero; si JEV no responde, queda pendiente y se reintenta.

**Conclusión:** objetivo y principios aceptados. Se revisan si una decisión de otro tema los afecta o si falta aclarar algún objetivo.

---

## 2. Bases técnicas

**Estado:** Implementado

- **Un vencimiento sin hora es al final del día.** Toda fecha de vencimiento (`dueAt`) que llega sin hora, por la API, el panel, el texto o un Record, se guarda a las 23:59:59 del día local. Las fechas de lo que pasó (`occurredAt`) se guardan al inicio del día.
- **Guardar hechos, no estados.** Se guarda «cuándo se terminó» (`finishedAt`) en lugar de `status = done`. El estado se deduce de esa fecha, así que no hay dos datos que puedan contradecirse.
- **Texto original intacto.** Lo que escribes no se reescribe ni se edita; no hay columna de texto editado.
- **No hay envíos duplicados.** El launcher manda una `submissionKey` por captura. Si reintenta por falta de red, el servidor reconoce el envío y no lo duplica. Esto permite que el launcher funcione offline.
- **Ninguna llamada externa dentro de una transacción.** Primero se guarda, luego se clasifica fuera de la base y al final se publica el resultado de golpe.
- **Un solo proceso de fondo (Processor)** junto al servidor HTTP, sin colas ni workers aparte.
- **JEV solo elige entre opciones cerradas.** Nunca inventa valores.
- **Archivos fuera del sistema:** solo se guardan URLs.
- **Identificadores:** todas las tablas de contenido usan UUID v7, generado por Postgres con `DEFAULT uuidv7()`. Son únicos en todo el sistema, lo que permite que `links` apunte a cualquier tabla (tema 10), y como empiezan con la fecha de creación, salen ordenados en el tiempo. Los registros técnicos que nadie referencia, como la telemetría, pueden usar un `bigint` autoincremental.
- **Idioma:** los nombres del sistema van en inglés siempre que se pueda: código, tablas, Collections con sus `definitions` y campos, instrucciones de JEV y comentarios internos. Lo que el usuario escribe en las Entries se guarda y se envía a JEV en el idioma en que lo escribió, normalmente español, sin traducir. Una comparación de octubre de 2026 (18 pares de frases en español e inglés) mostró concordancia alta entre idiomas, pero no justificó un traductor ni demostró que un idioma sea mejor.

**Conclusión:** se mantienen tal cual.

---

## 3. Primitivos: Entries y Collections

**Estado:** Implementado

El sistema tiene dos conceptos base, cada uno con su propia tabla:

- **Entries:** la bitácora. Son elementos con comportamiento: se clasifican, aparecen en vistas, se completan y generan avisos.
- **Collections:** almacenamiento. Son listas de cosas sin comportamiento propio. Cada Collection tiene **Records**.

```text
entries      (id, kind, title, text, area, parentId?, occurredAt?, plannedFor?, dueAt?, finishedAt?, repeatEvery?, repeatUnit?, repeatFrom?, previousId?, archivedAt?, ...)
collections  (id, name, area?, projectId?, definitions, fields, visible, archivedAt?, ...)
records      (id, collectionId → collections.id, title, ...columnas generales, values?, ...)
```

### Entries y sus kinds

Todo lo que se registra en la bitácora es una Entry de algún tipo (`kind`). El tipo lo decide el usuario al registrar o, si no lo indica, JEV al clasificar (tema 11). Una vez decidido es definitivo.

| Kind | Qué es | Quién lo crea |
| --- | --- | --- |
| `note` | Texto libre: idea, reflexión, dato puntual. | Launcher. |
| `task` | Acción por hacer. | Launcher. |
| `project` | Objetivo importante que agrupa Entries (tema 20). | Panel. |

- Un kind no está limitado al texto: puede requerir otros datos para registrarse, como fechas o valores.
- `entries` tiene columnas de hechos que solo se llenan cuando aplican (tema 9). Reglas `CHECK` por kind evitan combinaciones sin sentido; por ejemplo, solo `task` y `project` pueden tener `finishedAt`.
- Agregar un kind = un valor nuevo de `kind`, más columnas solo si trae hechos nuevos. Si trae muchos datos propios, recién entonces se le crea una tabla de extensión.

### Collections y Records

- Una Collection define su nombre, su área opcional y `definitions`: un texto por columna general que explica qué significa en esa Collection. Por ejemplo, en `Movies` `subtitle` significa «Director». Es solo referencial: da contexto al sistema y **no cambia la API**, que siempre devuelve las mismas propiedades para todos los Records.
- Un Record pertenece a una Collection (`collectionId`, con llave foránea real) y usa las columnas generales (tema 9).
- En la primera versión, las Collections y sus Records se crean desde el panel administrativo. Más adelante, el launcher podrá mostrarlos y crear Records.

### Criterio para un kind nuevo vs. una Collection

Un kind nuevo solo se justifica si necesita **comportamiento**: estados, vistas propias, avisos o integración. Si solo guarda datos, es una Collection.

| Candidato | ¿Kind o Collection? |
| --- | --- |
| Movies, series, anime, places, phrases, recipes, games | Collection |
| Personas, hábitos, finanzas, reels | Collection, si hace falta |
| Tarea que se repite | Tarea con regla de repetición (tema 21) |
| Consulta guardada | Tabla propia (tema 22) |
| Project | Kind (tema 20) |
| Event | Kind (con Calendar, futuro) |
| Acción de hardware (macropad) | Kind o mecanismo aparte (futuro) |

**Conclusión:** Entries (bitácora con comportamiento) y Collections con sus Records (solo almacenamiento) son conceptos y tablas separados.

---

## 4. Diario (Journal)

**Estado:** Implementado

El diario no es una tabla: es una **vista calculada** de Entries y Records por fecha. Hay muchas notas sueltas, días sin nada y días con muchas.

- Usa `occurredAt`, es decir, cuándo pasó algo; si no se indica, se toma `createdAt`.
- Mezcla tipos: notas del día, tareas completadas ese día y Records con `occurredAt` ese día (por ejemplo, «vi tal película»).
- La misma fuente sirve para otras vistas: por semana, por área, «hace un año» o reportes.

**Conclusión:** el diario es una vista calculada por fecha, sin tabla propia.

---

## 5. Áreas

**Estado:** Implementado

Son **fijas en código**, pensadas para mi uso pero escritas de forma general. Sirven sobre todo para **filtrar y hacer reportes**. Cada área abarca algo claro sin superponerse con otra.

| Área | Significado |
| --- | --- |
| `employment` | Empleo. |
| `freelance` | Trabajo independiente para clientes. |
| `venture` | Iniciativas propias. |
| `wellbeing` | Salud y cuidado personal. |
| `maintenance` | Hogar, compras, finanzas y trámites. |
| `social` | Relaciones, familia y comunidad. |
| `entertainment` | Ocio. |

- Cada Entry tiene una sola área, la de su propósito principal. JEV siempre elige una; la confianza se guarda para diagnóstico y el área se puede corregir.
- Las Collections tienen área opcional: una Collection transversal (por ejemplo, `Bookmarks`) no tiene área. Los Records no guardan área: usan la de su Collection.
- Las descripciones (`criteria`) que recibe JEV se escriben con cuidado y con ejemplos propios (tema 6).

**Conclusión:** siete áreas fijas en código, sin superposición entre ellas.

---

## 6. Clasificación personalizable

**Estado:** Implementado

JEV no aprende ni tiene memoria: solo se personaliza con lo que se le envía en cada llamada (`state`, `instructions` y `criteria`). Por eso toda la personalización vive en Wingman.

### Preguntas puntuales por Entry

Un **catálogo de preguntas en código** es la base. A cada Entry se le hacen varias preguntas puntuales sobre cosas del sistema o cosas que el sistema puede hacer (tema 7), todas en una sola llamada. Cada respuesta se guarda como un atributo de la Entry, y juntas la definen con precisión. Después, las vistas filtran con esos atributos de forma determinista (tema 8).

- Cada pregunta define a qué kinds aplica, sus instrucciones, sus opciones (fijas o tomadas de datos, por ejemplo los proyectos abiertos) y su umbral de confianza.
- Si la respuesta supera el umbral, se aplica; si no, el atributo queda vacío (`NULL`). La excepción es el área, que siempre se asigna.
- Cada atributo guarda **por qué** se asignó (preferencias enviadas, respuesta de JEV y probabilidades), y eso se puede ver en el panel.

### Preferencias en lenguaje natural

Son la única forma de personalizar las decisiones: textos cortos como «AWS courses belong to employment» o «Todo lo de la tienda X es del proyecto Y».

- Se guardan en la base y se editan solo desde el panel.
- Se separan por kind: a JEV solo se envían las del kind de la Entry que se clasifica, en `state` y separadas del texto capturado. A una captura sin kind se le envían las de nota y las de tarea.
- Al corregir el área o el proyecto de una Entry, el panel ofrece guardar la corrección como preferencia.
- El texto de una Entry nunca se convierte en preferencia.

### Backlog

- **Reglas deterministas:** condiciones estructuradas aplicadas antes de JEV, con resultado garantizado y sin costo. Se descartan por ahora porque se superponen con las preferencias. Volverían solo si una preferencia en lenguaje natural no resulta lo bastante confiable para un caso concreto.
- **Correcciones como evidencia:** guardar correcciones para medir el acierto o proponer preferencias. Se evaluará si el beneficio justifica la complejidad.

**Conclusión:** catálogo de preguntas en código más preferencias en lenguaje natural por kind, editadas desde el panel.

---

## 7. Qué decide JEV

**Estado:** Aceptado

| Primitiva | Responde |
| --- | --- |
| Choice | ¿Cuál de estas opciones? |
| Score | ¿Qué nivel en una escala ordenada? |
| Noul | ¿Es verdad esto? (0–1) |

Todas las preguntas de una llamada se evalúan en paralelo. El costo (unos $0.042 por millón de tokens de entrada; la salida es gratis) es de pocos dólares al año, así que el dinero no es la restricción. La restricción es que **cada pregunta debe cambiar algo** (una vista, un filtro, un orden o un aviso).

Candidatas, en una lista todavía abierta que puede cambiar al definir otros temas:

| Pregunta | Primitiva | Aplica a | Uso |
| --- | --- | --- | --- |
| Área | Choice | Entries | Filtros y reportes. |
| Proyecto | Choice entre proyectos abiertos, o ninguno (`NULL`) | Entries | Agrupar por proyecto (tema 20). |
| Destino (tarea o nota) | Choice | Capturas sin kind | Fija el kind (tema 11). |
| Intervalo de repetición | Choice entre intervalos cerrados, o ninguno | `task` | Regla de repetición (tema 21). |
| Origen de la repetición | Choice | `task` con intervalo | Regla de repetición (tema 21). |
| Día del mes | Choice entre los días escritos solos en el texto, o ninguno | `task` sin fecha | Fecha de «el 25» (tema 14). |
| ¿Ya está hecha / es pasada? | Noul | `task` | Evita tareas que solo eran un registro. |
| Contexto (casa, PC, fuera, teléfono) | Choice | `task` | Filtra la lista «ahora». |
| Esfuerzo | Score | `task` | Muestra tareas cortas si hay poco tiempo. |
| Importancia | Score | `task` | Ordena la lista «ahora». |
| Ánimo / energía | Score | `note` | Reportes del diario. |
| ¿Es igual a esta otra tarea? | Noul | `task` | Detecta duplicados. |
| Relevancia para una búsqueda | Score | Resultados | Reordena la búsqueda. |

- Las preguntas dependientes de otra respuesta van en una segunda llamada.
- Límite de JEV (`jev-1.13.0`): 64k tokens por solicitud (estado más todas las preguntas) y 32k por pregunta (estado más una pregunta). Una solicitud más larga se rechaza, no se recorta. Una captura con el texto máximo de 20 000 caracteres y unos diez proyectos queda muy por debajo.
- Umbrales iniciales: destino 0.5 («en la duda, tarea»), intervalo 0.9 y origen 0.7. Pendiente: medir el acierto con capturas reales antes de ajustarlos.
- Pruebas exploratorias de noviembre de 2026, con frases sintéticas en español escritas por quien diseñó las preguntas (miden que el enfoque funciona, no su acierto real): destino 31/32 correctas, con tareas ≥ 0.90 y notas ≤ 0.25 de probabilidad de tarea, y el único fallo en una sola palabra («leche»); intervalo 52/52 en dos rondas iguales; origen 22/26, con los fallos en frases diarias donde no cambia el resultado. Una pregunta previa «¿pide repetir?» (Noul) fue peor que preguntar el intervalo con «ninguno» como opción y se descartó.

**Conclusión:** JEV responde un catálogo de preguntas puntuales por Entry. El área y el proyecto están confirmados; el resto de la lista sigue abierta. Ya están implementadas área, proyecto, contexto, esfuerzo e importancia. Destino, intervalo y origen están decididos (temas 11 y 21).

---

## 8. Tareas: mostrar pocas y las correctas

**Estado:** Implementado

El launcher no muestra todas las tareas pendientes, sino unas pocas elegidas según el momento.

- **JEV y los demás modelos trabajan al capturar:** clasifican todo lo que pueden con la mayor cantidad de datos posible (tema 7).
- **Las vistas son deterministas:** al abrir el launcher no se llama a JEV. Una función en código calcula la lista a partir de los atributos guardados. Es instantánea, gratis y explicable.
- **Factores del puntaje** (pesos ajustables en código):

  | Factor | Efecto |
  | --- | --- |
  | Vencimiento (`dueAt`) cercano o vencido | Sube fuerte. |
  | Planificada para hoy (`plannedFor`) | Sube. |
  | Área acorde al momento | Por ejemplo, `employment` en horario laboral entre semana. |
  | Contexto | Sube si coincide con el momento. |
  | Esfuerzo | Baja si podría no alcanzar el tiempo disponible. |
  | Antigüedad | Sube poco a poco, para que nada se olvide. |
  | Veces pospuesta | Si la saltas muchas veces, baja. |

- Las interacciones («pospuesta», «saltada») se guardan como hechos.
- La vista completa de pendientes existe, pero no es la principal.
- **El momento filtra lo imposible y ordena lo demás.** El launcher puede enviar dónde estoy (`context`) y cuánto tiempo tengo (`minutes`). Se ocultan solo las tareas que con seguridad no se pueden hacer ahora: un contexto que no encaja con el momento o un esfuerzo cuyo mínimo ya supera el tiempo. Lo desconocido nunca oculta una tarea, y la lista puede quedar más corta que su límite.
- Qué encaja con cada momento es una tabla en código: en casa, tareas de casa, computadora o teléfono; en la computadora, de computadora o teléfono; fuera, de fuera o teléfono; solo con el teléfono, de teléfono.
### El momento, desde el teléfono

El launcher calcula el momento con lo que el teléfono ya sabe y lo envía en cada `GET /api/tasks?view=now`. Wingman no guarda ubicaciones ni historial: el momento solo existe en esa petición.

| Señal | Cómo la obtiene el launcher | Qué envía |
| --- | --- | --- |
| Wifi conectado | Nombre de la red actual, sin GPS | `place` si coincide con un lugar conocido |
| Geovalla | Android avisa al entrar o salir de un lugar conocido, sin GPS continuo | `place` |
| Fuera de todo lugar conocido | Ni wifi ni geovalla coinciden | `context=outside` |
| Tiempo libre | Calendario del teléfono: minutos hasta el próximo evento | `minutes` |

- **Lugares conocidos:** Records de la Collection del sistema `Places` (tema 15), editados en el panel. El launcher los descarga con `GET /api/places`. Un lugar fija el contexto (un `context` enviado gana) y sube las tareas de su área, por ejemplo empleo en la oficina. Un lugar nuevo es un Record, sin código.
- **Lo mínimo que se registra a mano:** casa, con su wifi. El resto puede aprenderlo el teléfono (abajo).
- **Aprender lugares solo, en el teléfono:** el launcher cuenta en qué redes wifi pasa las noches y en cuáles las horas laborales entre semana, y propone «¿esta red es tu casa / tu trabajo?». Al aceptar, crea el Record en `Places`. Nada se envía sin confirmar.
- **Tipo de lugar sin registrarlo:** al abrir el launcher fuera de todo lugar conocido, una consulta a Google Places con la última ubicación conocida dice el tipo (centro comercial, supermercado, farmacia, gimnasio). Se paga por consulta y solo ocurre al abrir. Para aprovecharlo, cada tarea necesitaría el tipo de lugar donde se hace, con una pregunta nueva a JEV (tema 23).
- **Sitios guardados de Google Maps:** Google no ofrece una API para leer «casa», «trabajo» ni los sitios guardados. Solo se podrían importar una vez desde Google Takeout.
- Otras señales (actividad del teléfono, Bluetooth del auto o audífonos, horario laboral) quedan en el tema 23.

**Conclusión:** captura inteligente y vistas deterministas. Los factores son la dirección aceptada; sus detalles se ajustarán.

---

## 9. Modelo de datos: columnas generales y JSONB

**Estado:** Implementado

- **Columnas para todo lo posible, de la forma más general posible.** Las columnas de hechos se llenan solo cuando aplican; las demás quedan vacías porque conceptualmente no ocurrieron.
- **Columnas generales de Records:** `title`, `subtitle`, `body`, `category`, `rating`, `amount`, `url`, `checked` (sí/no), `occurredAt`, `dueAt`, `archivedAt`, `createdAt` y `updatedAt`. La API siempre devuelve estas propiedades; cada Collection solo describe en `definitions` qué significan para ella. Por ejemplo, en `Movies`: `subtitle` = "Director", `category` = "Genre", `rating` = "My rating", `occurredAt` = "Watched on". La tabla del panel muestra siempre `title` y solo las columnas y campos que la Collection marca en `visible` (por defecto ninguno); ocultar no borra datos. `createdAt` y `updatedAt` también se pueden mostrar, en solo lectura.
- **JSONB (`values`) solo para datos sin comportamiento:** valores extra que una Collection necesita guardar, pero sobre los que el sistema no hace nada, o solo algo muy simple como mostrarlos. Su definición vive en `fields` de la Collection, con tipos simples: text, number, boolean, date, select y url.
- A escala personal, el rendimiento no es un factor; se comprobó el 11/10/2026.

**Conclusión:** columnas generales para todo lo que tenga significado o comportamiento; JSONB solo para datos extra sin comportamiento.

---

## 10. Referencias (links)

**Estado:** Implementado

Una sola tabla relaciona cualquier elemento con cualquier otro (Entries, Collections y Records):

```text
links (fromId, toId, fieldId?, note?, createdAt, archivedAt?)
```

- Todos los ids son UUID únicos en todo el sistema, así que un link puede apuntar a cualquier tabla, presente o futura, sin llaves foráneas.
- La existencia de ambos extremos se valida en código al crear el link.
- No hay borrado físico, solo archivo (`archivedAt`), así que no quedan links huérfanos. Los links también se archivan en lugar de borrarse: quitar un link, cambiar una referencia o eliminar un campo de referencia los marca con `archivedAt`, y volver a crear un link archivado lo restaura.
- La relación inversa se consulta sin duplicarla.
- Un link no ejecuta nada: es solo asociación.
- Las relaciones **estructurales** (Record → Collection con `collectionId`, Entry → Entry padre con `parentId`) van como columna con llave foránea real, no como link.
- `fieldId` indica qué campo representa un link entre Records, por ejemplo un visionado que apunta a una película. No hay etiquetas de relación por ahora.
- Los links se crean manualmente: con `@` en el launcher se busca por título y se elige.

**Conclusión:** una sola tabla `links` con UUIDs, sin llaves foráneas y validada en código.

---

## 11. Captura desde el launcher

**Estado:** Implementado en el servidor; falta el launcher

- **Una sola entrada de texto.** El launcher manda solo el texto. No hay bandeja que revisar ni selector de tipo.
- `kind` es opcional en la API. Si llega, se respeta y no se pregunta a JEV; sirve al panel y a otras fuentes.
- Sin `kind`, la Entry se guarda como nota y JEV responde la pregunta de destino (tarea o nota) junto con las demás. Si es tarea, el kind cambia en la misma fila, una sola vez, y se aplican sus atributos. Después es definitivo.
- **En la duda, tarea.** El umbral inicial es 0.5: una tarea de más se ve y se archiva; una tarea guardada como nota se pierde de vista.
- Las fechas de una captura sin kind se detectan después de conocer el destino, porque significan cosas distintas en una nota y en una tarea.
- La respuesta es inmediata (recibo con id). La clasificación ocurre en segundo plano.
- Funciona offline: el launcher guarda en una cola local y reenvía con la misma `submissionKey`.
- **Compartir desde Android:** desde cualquier app (Drive, Photos, YouTube, un artículo), «Compartir → Wingman» crea una Entry con la URL.
- Los Records no se crean desde la entrada de texto, solo desde el formulario de su Collection: JEV no puede llenar sus campos.

**Conclusión:** una sola entrada de texto; el kind lo elijo yo o, si no lo indico, JEV. No hay conversiones: lo mal clasificado se captura de nuevo y se archiva.

---

## 12. API

**Estado:** Implementado

La API es el puente entre el launcher y el sistema: solo expone endpoints útiles para el launcher y se orienta a recursos. Este esbozo es el punto de partida y evolucionará con el uso:

```text
GET/POST  /api/entries                     captura (kind opcional) y listado por filtros
GET/PATCH /api/entries/{id}                detalle y corrección de atributos
POST      /api/entries/{id}/archive | /restore
GET       /api/tasks?view=now&place&context&minutes   lista corta priorizada según el momento
GET       /api/places                      lugares conocidos que detecta el launcher
GET       /api/agenda?from&to              tareas con fecha por día, hacia adelante (tema 24)
POST      /api/tasks/{id}/finish | /reopen | /postpone | /skip
GET/POST/DELETE /api/entries/{id}/links    DELETE archiva el link
GET       /api/journal?from&to
GET       /api/search?q=
GET       /api/notifications               avisos vigentes (tema 13)
GET       /api/collections?projectId=&all=
GET/POST  /api/collections/{id}/records
PATCH     /api/records/{id}
GET       /api/queries                     consultas guardadas (tema 22)
POST      /api/queries/{id}/run
```

El panel administrativo (tema 18) usa sus propias rutas internas.

**Conclusión:** API orientada a recursos, solo para el launcher, con este esbozo como punto de partida.

---

## 13. Funcionalidades priorizadas

**Estado:** Implementado

| Funcionalidad | Decisión |
| --- | --- |
| **Búsqueda** | Simple pero completa: encuentra cualquier Entry, Collection o Record a partir de texto. Usa la búsqueda de texto de Postgres en español, que ignora acentos y tolera errores de tipeo. |
| **Notificaciones** | No invasivas. `GET /api/notifications` devuelve los avisos vigentes y el launcher decide cómo listarlos. Sin push, sonido ni vibración. |
| **Recordatorios derivados** | Avisos inteligentes generados a partir de los datos (vencimientos cercanos, tareas olvidadas), que aparecen en `/api/notifications`. |
| **Projects** | Importante para ordenar (tema 20). |
| **Backup** | Por ahora, un comando simple en el README para generar el respaldo desde Railway, por ejemplo `pg_dump "$DATABASE_PUBLIC_URL" -Fc -f wingman.dump`. |
| **Recurrencia** | Tareas con regla de repetición (tema 21). |
| **Consultas guardadas** | SQL con nombre, de solo lectura (tema 22). |
| **Calendar** | Prioridad baja; se revisa cuando el sistema esté más sólido. |

**Conclusión:** búsqueda, notificaciones pasivas, recordatorios derivados, Projects, recurrencia, consultas guardadas y backup por comando entran; Calendar espera.

---

## 14. Herramientas deterministas y modelos locales

**Estado:** Implementado

Se usan solo si aportan y son confiables.

- **`chrono-node`** detecta en el servidor la primera fecha en español («mañana a las 3», «el viernes», «ayer») y llena `plannedFor`, `dueAt` u `occurredAt`. Es la excepción al principio 3: JEV solo elige entre opciones cerradas y no puede devolver una fecha. Las palabras de plazo («antes del», «hasta», «vence») convierten la fecha en vencimiento.
- **Días sueltos con JEV.** `chrono-node` no detecta un día escrito solo («el 25», «antes del 5»), y un número tras un artículo también puede ser una cantidad. Por eso, si una tarea no tiene ninguna fecha, el código busca esos números como candidatos y JEV elige cuál es un día del mes, o ninguno (umbral 0.8). El día elegido es la próxima fecha con ese número desde la captura: vencimiento si van antes palabras de plazo, día planeado si no. En una prueba con 10 frases, JEV acertó las 6 fechas y descartó los números que eran cantidades; el único caso dudoso («revisar el 2 y el 14 cuál vuelo conviene») quedó bajo el umbral.
- **Día de la semana con número:** `chrono-node` lee «el lunes 19» como el lunes a las 19:00, o ignora el número si sigue una hora («el lunes 19 a la 1 pm»). En una tarea, un número suelto justo después del día de la semana es el día del mes, y la hora, si la hay, se toma del texto que sigue.
- Límite conocido: un mes suelto («en marzo») sigue sin detectarse.
- **En espera:** ML Kit en el teléfono (extracción de entidades, traducción) y embeddings para búsqueda semántica con `pgvector`.

**Conclusión:** `chrono-node` para fechas; el resto queda en espera.

---

## 15. Collections iniciales e ideas

**Estado:** Aceptado

Los nombres de las Collections, sus `definitions` y sus campos van en inglés (tema 2).

| Collection | Contenido |
| --- | --- |
| `Movies` | Películas. |
| `Series` | Series. |
| `Anime` | Anime. |
| `Places` | Sitios visitados o por visitar, restaurantes. |
| `Phrases` | Citas y frases. |
| `Recipes` | Recetas. |
| `Games` | Juegos. |

### Collections del sistema

Una Collection también puede guardar configuración, así el sistema se usa a sí mismo sin tablas extra:

- **`Settings`:** cada Record es un ajuste; `title` es la clave y `body` el valor (por ejemplo, `timezone` = `America/Lima`).
- El código define qué claves existen, su valor por defecto y cómo se valida cada valor. Si una clave no existe o su valor es inválido, se usa el valor por defecto.
- Los Records no tienen comportamiento propio: el sistema solo lee sus valores. Así se respeta la idea de que las Collections son almacenamiento.
- **`Places`:** lugares conocidos para la lista «ahora» (tema 8). `title` es el nombre y `subtitle` la red wifi; los campos extra son contexto, área, latitud, longitud y radio en metros. El código ignora valores inválidos.
- Se identifican por un id fijo creado en la migración, no por su nombre, y no se pueden archivar.

### Lluvia de ideas para después

Libros, cursos, música, podcasts, personas, preferencias personales (comida, marcas, tallas), ideas de regalo, lista de deseos, cosas que tengo (con garantía), suscripciones, compras, hábitos y métricas (sueño, ejercicio), salud (medicinas, citas médicas), mantenimiento del vehículo, viajes, «para leer/ver después», logros, decisiones importantes, preguntas por investigar y sueños.

No se guardan contraseñas, documentos de identidad ni datos sensibles.

**Conclusión:** siete Collections iniciales, separadas por tema porque cada una necesita sus propias `definitions`, más `Settings` como Collection del sistema; las demás quedan como ideas.

---

## 16. Integraciones futuras

**Estado:** Abierto

Se piensan cuando el sistema esté más sólido.

- **Macropad en Windows:** la de mayor interés. Encaja como otra fuente de captura (`source = macropad`). Falta definir el puente y el flujo.
- **Google Calendar:** lectura, y a futuro escritura en un calendario propio de Wingman: cada tarea con vencimiento u hora crearía un evento, derivado de las fechas ya guardadas, nunca de notas ni de texto libre. La precisión depende de las fechas detectadas, así que conviene empezar solo con las que tienen hora explícita o se corrigieron.
- **Outlook:** leer y clasificar correos, sin enviar.
- **Google Drive/Photos:** solo URLs, al compartir desde Android.
- **Google Contactos:** descartado por ahora.

**Conclusión:** —

---

## 17. Factibilidad y escalado

**Estado:** Decidido

- **Costo:** Railway con Postgres cuesta pocos dólares al mes; JEV, pocos dólares al año.
- **Volumen:** un uso personal intenso genera decenas de miles de filas en años, y Postgres no lo nota.
- **Evolución:** agregar kinds, preguntas o preferencias no exige rediseño.
- **Riesgo real:** el alcance, no la técnica. Cada funcionalidad nueva debe responder qué vista o comportamiento cambia.

**Conclusión:** el sistema es factible y escala para su uso personal.

---

## 18. Panel administrativo

**Estado:** Implementado

Forma parte de la primera versión y tiene dos funciones:

1. **Flujo del procesamiento:** cada captura, las preguntas enviadas a JEV con sus respuestas y probabilidades, los atributos asignados y su motivo, los errores y los reintentos. Se actualiza con refresco periódico.
2. **Gestión de recursos:** Collections con sus definiciones y campos, Records (incluidos los `Settings`), Projects, preferencias de clasificación y consultas guardadas. Desde el flujo también se corrigen el área, el proyecto y la repetición de una Entry.

Decisiones técnicas:

- **Servidor:** archivos estáticos servidos por el mismo servidor Fastify, con los datos del mismo servidor.
- **Build:** una app React pequeña compilada con Vite dentro del `npm run build` existente. Radix UI requiere React, y compilar permite usar TypeScript con el mismo typecheck del proyecto, sin depender de CDNs al ejecutar.
- **Autenticación:** el mismo token de la API, sin login propio.
- **UI:** estilo similar a shadcn en tema oscuro, sin usar shadcn. Componentes primitivos de Radix UI e iconos de Radix Icons, con estilos propios en CSS normal. Un archivo `theme.css` define las variables (custom properties) que usa todo el panel.

**Conclusión:** panel simple en la primera versión, en el mismo servidor y con el token de la API.

---

## 19. Revisión final de coherencia

**Estado:** Pendiente

Se hace al cerrar los temas anteriores. Hay que comprobar que kinds, Collections, links, clasificación, vistas, API y panel forman un sistema coherente y lo más simple posible.

---

## 20. Projects y jerarquía de Entries

**Estado:** Implementado

### Relación padre (`parentId`)

Las Entries tienen una relación genérica consigo mismas: `parentId`, opcional, con llave foránea hacia `entries`. Indica a qué Entry pertenece otra. Projects son un uso de esta relación, no un campo propio.

- Una Entry tiene como máximo un padre; sin padre, `parentId` es `NULL`. No existe un valor literal como «none».
- Es una relación **estructural** (pertenencia, una sola). Las asociaciones libres siguen en `links` (tema 10).
- El código define qué kinds pueden ser padre de cuáles. En la primera versión solo un `project` puede ser padre, de cualquier Entry que no sea otro proyecto. Más adelante se podrían permitir subtareas (`task` → `task`) sin cambiar el modelo.
- El código impide ciclos y que una Entry sea su propio padre.

### Projects

- **Kind `project` de Entry**, no Collection, porque tiene comportamiento: agrupa Entries y tiene cierre. Solo se usa para objetivos importantes: «pintar la casa», por ejemplo, no es un proyecto.
- Se crean **solo desde el panel**, para simplificar el launcher.
- Un proyecto puede durar años abierto. Se cierra con `finishedAt`.
- Una Collection puede pertenecer a un proyecto con `projectId`, opcional y con llave foránea. Así un negocio es un proyecto de larga duración con sus Entries y sus Collections. Los Records no guardan proyecto: usan el de su Collection.
- Las Collections de un proyecto terminado o archivado dejan de aparecer en la lista principal, sin archivarse. Siguen visibles al filtrar por ese proyecto y en el panel.
- El área de una Entry se clasifica por separado y no se hereda del proyecto, a diferencia de los Records con su Collection.
- JEV elige el proyecto de cada Entry nueva entre los proyectos abiertos, o ninguno (`NULL`), y el resultado se guarda en `parentId` (tema 7). Las preferencias del tema 6 pueden orientarlo.

**Conclusión:** `parentId` genérico entre Entries; los Projects son Entries de kind `project`, creadas desde el panel, que actúan como padre de Entries y agrupan Collections.

---

## 21. Recurrencia

**Estado:** Implementado

Una tarea puede repetirse. No hay un planificador: la siguiente se crea al terminar la actual.

- La regla son tres columnas de la tarea, todas o ninguna: `repeatEvery` (cuántos), `repeatUnit` (`day`, `week`, `month` o `year`) y `repeatFrom` (`due`: cuenta desde la fecha de la tarea; `finished`: cuenta desde que se terminó). `previousId` apunta a la tarea de la que viene, con llave foránea y único.
- **JEV propone la regla al capturar,** con dos preguntas en la misma llamada: el intervalo, entre opciones cerradas (diario, semanal, quincenal, mensual, trimestral, semestral, anual o ninguno), y el origen. El origen solo se lee si hay intervalo; si no supera su umbral, se usa `due` cuando la tarea tiene fecha y `finished` cuando no.
- La regla no se envía al capturar. Se corrige o se quita con `PATCH /api/entries/{id}` (las tres columnas, o las tres en `null`), igual que el área; así también se fijan intervalos fuera de la lista, como cada 10 días.
- Umbrales iniciales: 0.9 para el intervalo y 0.7 para el origen.
- Al terminar una tarea con regla, en la misma transacción se crea la siguiente con sus atributos copiados y sin reclasificar. `previousId` evita duplicarla si se reabre y se termina otra vez.
- `due`: la fecha siguiente es la anterior más el intervalo; si ya pasó, salta a la próxima que no esté en el pasado, y un vencimiento conserva su hora. `finished`: `plannedFor` es el día en que se terminó más el intervalo. Una tarea `due` sin ninguna fecha se comporta como `finished`.
- La serie se detiene archivando la tarea abierta o quitándole la regla.
- Siempre hay una sola instancia abierta, así que una regla equivocada produce como mucho una tarea de más.
- Límites conocidos: un vencimiento el día 31 pasa al 28 en febrero y se queda en 28; no hay reglas por varios días de la semana ni por kilometraje. Un día suelto como «el 15» se fecha con JEV (tema 14); un mes suelto («en marzo») no, y la primera fecha se pone a mano.
- **Hábitos:** si no deben reclamar nada, son una Collection `Habits` normal, sin comportamiento. Si deben reclamar, son tareas con regla.

**Conclusión:** regla de repetición como hechos de la tarea, propuesta por JEV y corregible; la siguiente tarea nace al terminar la anterior.

---

## 22. Consultas guardadas

**Estado:** Implementado

Los cálculos y reportes no son comportamiento de una Collection: son consultas sobre los datos.

- Tabla propia `queries (id, name, sql, createdAt, updatedAt, archivedAt)`, como `preferences`. No es una Collection porque tiene comportamiento: el sistema la ejecuta y tiene vista propia.
- Una consulta es un `SELECT` con nombre. Se ejecuta como subconsulta, en una transacción de solo lectura que siempre se revierte, con límite de 5 segundos y 1000 filas, y devuelve columnas y filas.
- Se crean y se prueban desde el panel, con un campo de SQL. Sin constructor visual y sin parámetros: el SQL usa fechas relativas.
- El SQL lo escribo yo o lo redacta una IA externa; `definitions` de cada Collection explica qué significa cada columna.
- El launcher puede listarlas y ejecutarlas; no pasan por la entrada de texto ni por JEV.

**Conclusión:** consultas guardadas en tabla propia, de solo lectura, creadas desde el panel.

---

## 23. Ideas en espera

**Estado:** Abierto

Cada una entra solo cuando aparezca un caso real que la necesite y diga qué vista o comportamiento cambia.

- **Lectura por IA:** un rol de Postgres de solo lectura para que una IA externa consulte los datos.
- **Duplicados:** Postgres busca las tareas abiertas más parecidas y JEV elige si la nueva es igual a alguna o a ninguna, en la misma llamada.
- **Collection sugerida:** JEV propone la Collection de lo que parece un Record. Los campos seguirían llenándose a mano.
- **Más señales del momento:** el área acorde al horario (empleo en horario laboral, tema 8), la actividad del teléfono (en auto, solo llamadas), el Bluetooth del auto o los audífonos, y el tipo de comercio cercano con un servicio de mapas (por ejemplo, supermercado para las compras; pediría una pregunta nueva a JEV sobre el tipo de lugar de cada tarea). Un nivel de energía por tarea solo si hace falta.
- **Limpieza de telemetría:** borrar eventos técnicos antiguos (`telemetry.events` crece con cada petición). No toca datos del usuario.
- **Binarios** (`bytea`, en el mismo backup), **embeddings** para búsqueda semántica, **reportes HTML**, **reescritura de texto con LLM** (siempre aparte del original), **extracción de campos** para Records y **notas de más de 20 000 caracteres** (el límite está en el código, no en la base).

---

## 24. Agenda

**Estado:** Implementado en el servidor (paso 1); falta el launcher

Una cita futura («comida de negocios el lunes 7») se guarda como tarea con fecha. La lista «ahora» solo la muestra ese día; la agenda muestra lo que viene.

1. **Vista de agenda, sin tipo nuevo.** `GET /api/agenda?from&to` devuelve, agrupadas por día local, las tareas abiertas con fecha en el rango. Es el diario (tema 4) mirando hacia adelante.
   - Una tarea va en su día planeado, o si no tiene, en su día de vencimiento.
   - Cada una trae `at` (su hora, si la tiene; un vencimiento a las 23:59 no cuenta como hora), `importance`, `area`, `parentId` y si se repite.
   - Dentro del día, primero las que tienen hora, por hora; después por importancia.
   - **Evento o tarea se distingue por la hora, no por el tipo.** Lo que tiene hora exacta (`at`) es un compromiso en el tiempo y es lo que una vista de calendario debe destacar. Lo que solo tiene día (planeado, o un vencimiento a las 23:59) es una tarea con fecha: la agenda lo trae para que el launcher decida si lo muestra compacto o no lo muestra, pero nunca va a un calendario externo.
   - **En el launcher:** una cabecera pequeña en el home con hoy y mañana, o una sola tarjeta con lo más importante: el primer elemento con hora de hoy, o de mañana si hoy no hay nada. No hace falta otra ruta.
2. **Kind `event`, si hace falta.** Una cita no se «termina» como una tarea y necesita hora de inicio y aviso previo. Se agregaría como kind con `startsAt` (y `endsAt` opcional), una opción más en la pregunta de destino («algo que ocurre en un momento dado, como una cita o una reunión»), aparición en la agenda y un aviso antes de empezar. Después de su hora pasa solo al diario, sin marcarlo.

Criterio para dar el paso 2: que las citas guardadas como tareas estorben en la lista «ahora» o que haga falta el aviso previo. La escritura en Google Calendar (tema 16) se apoyaría en esta misma agenda y solo con elementos que tengan hora, para no llenar el calendario.

**Pantalla de inicio del launcher (por debatir antes de implementar):** tres superficies, cada una con un solo papel. Arriba, la mini agenda: los compromisos con hora de hoy y mañana. Una tarjeta de avisos silenciosa con `GET /api/notifications` (vencimientos, tareas olvidadas, fallos de clasificación), sin push, sonido ni vibración, visible solo en la pantalla de inicio. Y la lista «ahora» con pocas tareas para el momento (tema 8). Ninguna repite lo de otra.

**Conclusión:** vista de agenda calculada, sin tipo nuevo; el kind `event` solo si el uso lo pide.
