# Modelado de amenazas STRIDE - Microservicio de Órdenes (SecureShop)

Este documento modela las amenazas del Order Service: alcance, actores, activos, puntos de entrada, dependencias y límites de confianza, seguidos de la matriz de amenazas con CWE, control, evidencia y prueba. No incluye diagramas: todo el modelado es texto y tablas.

Las rutas de código son relativas a la raíz del repositorio. Las pruebas automatizadas están en `order/src/test/java/ec/edu/espe/order/` y sus resultados en [`docs/evidencias/`](evidencias/). Las pruebas manuales se hacen en Swagger (`http://localhost:8080/docs/orders/swagger-ui.html`), siguiendo [`GUIA-EJECUCION-SWAGGER.md`](GUIA-EJECUCION-SWAGGER.md).

---

## 1. Análisis

### 1.1 Alcance

El Order Service (Spring Boot 4.1, Java 21, MySQL 8.4) registra y consulta órdenes de compra y sus ítems, y gestiona el ciclo de vida de cada orden. Operaciones disponibles:

| Operación | Endpoint | Roles autorizados | Regla de acceso a la orden |
|---|---|---|---|
| Crear orden | `POST /api/v1/orders` | CLIENTE | El dueño es siempre el usuario del token |
| Listar órdenes | `GET /api/v1/orders` | CLIENTE, ADMIN, OPERADOR | CLIENTE: solo las propias. ADMIN/OPERADOR: todas |
| Consultar orden | `GET /api/v1/orders/{id}` | CLIENTE, ADMIN, OPERADOR | CLIENTE: solo la propia; una ajena responde 404 igual que una inexistente |
| Cambiar estado | `PATCH /api/v1/orders/{id}/status` | OPERADOR | Nunca sobre una orden propia (separación de funciones). Exige `version` |
| Salud | `GET /health` | Público | Sin datos |

Queda **fuera del alcance** la lógica interna de los servicios de Usuarios y Productos. Se modela únicamente cómo Órdenes los usa y cuánto confía en ellos.

### 1.2 Actores

| Actor | Descripción | Confianza |
|---|---|---|
| CLIENTE | Compra; crea y consulta sus órdenes | Autenticado, no confiable para precios ni identidad |
| OPERADOR | Recaudador; confirma, completa o cancela órdenes ajenas | Autenticado, con privilegio limitado |
| ADMIN | Administra el sistema; consulta todas las órdenes y no compra | Autenticado, privilegiado, sin permiso de crear órdenes |
| Atacante externo | Sin cuenta o con un token robado o alterado | No confiable |
| User Service | Valida tokens (`/auth/me`) y usuarios (`/internal/users/{id}`) | Confianza verificada en cada llamada |
| Product Service | Entrega producto y precio (`/internal/products/{id}`) y reserva o libera stock | Confianza verificada en cada llamada |
| API Gateway (Traefik) | Única entrada pública; aplica límites y cabeceras | No se confía en él para identidad |
| Operador de BD / DBA | Acceso directo a MySQL | Fuera de la aplicación; limitado por permisos |

### 1.3 Activos

| Activo | Por qué importa |
|---|---|
| Órdenes (`orders`) | Compromiso de compra: dueño, total, estado y versión |
| Ítems (`order_items`) | Precio unitario aplicado, cantidad y subtotal (valor económico) |
| Tablas de referencia (`users_ref`, `products_ref`) | Segunda validación de que usuario y producto existen y están activos |
| Stock en Product Service | Una orden PENDING lo reserva |
| Token JWT del cliente | Identidad del solicitante |
| `INTERNAL_API_KEY` | Autentica a Órdenes ante las APIs internas |
| Credenciales de MySQL (`order_app`, root) | Acceso a los datos |
| Registros de auditoría | Evidencia contra el repudio |

### 1.4 Puntos de entrada

| # | Punto de entrada | Protocolo | Autenticación |
|---|---|---|---|
| PE1 | `/api/v1/orders/**` a través del gateway `127.0.0.1:8080` | HTTP/JSON | Bearer JWT validado en User Service |
| PE2 | `GET /health` | HTTP | Ninguna (sin datos) |
| PE3 | `/docs/orders/**` (Swagger UI) | HTTP | Ninguna; deshabilitado por defecto (`API_DOCS_ENABLED=false`) |
| PE4 | Conexión JDBC a MySQL `order-db:3306` | MySQL | Usuario `order_app` (red interna de Docker) |
| PE5 | Variables de entorno (`.env`) | - | Acceso al host |

### 1.5 Dependencias

| Dependencia | Uso | Si falla o responde mal |
|---|---|---|
| User Service `GET /api/v1/auth/me` | Validar el token y obtener roles en cada petición | 401 (token rechazado) o 503 (servicio caído). Nunca se acepta la petición |
| User Service `GET /api/v1/internal/users/{id}` | Usuario existe y está activo | 422 si no existe o está inactivo; 503 si no responde |
| Product Service `GET /api/v1/internal/products/{id}` | Nombre, SKU, precio, estado y stock | 422 si no existe o no está disponible; 503 si falta el precio o el servicio no responde |
| Product Service `POST /internal/products/stock/reserve` / `release` | Descontar y devolver stock de forma atómica | 409 sin stock; 503 con compensación (`release`) |
| MySQL `order_db` | Persistencia | Rollback completo de la transacción y compensación del stock |

Todas las llamadas HTTP tienen un timeout de 3 s (`order/src/main/resources/application.yaml:49`).

### 1.6 Límites de confianza

| # | Límite | Qué cruza | Control en el límite |
|---|---|---|---|
| LC1 | Internet / cliente → API Gateway | Petición con JWT | Rate limit, tamaño máximo de cuerpo, HSTS, solo `127.0.0.1` |
| LC2 | Gateway → Order Service | Petición reenviada | Órdenes **no confía** en el gateway: valida el JWT de nuevo (Zero Trust) |
| LC3 | Order Service → User/Product Service | Llamadas internas con `X-Internal-Api-Key` | Clave de 32+ caracteres, timeouts y validación de cada respuesta (estado, precio no nulo) |
| LC4 | Order Service → MySQL | SQL con `order_app` | Mínimo privilegio, consultas parametrizadas; CHECK, FK y triggers repiten las reglas |
| LC5 | Order Service → logs (stdout) | Eventos de auditoría | Sin tokens ni secretos; `requestId` validado |

### 1.7 Principios de seguridad aplicados

| Principio | Cómo se aplica en Órdenes | Evidencia |
|---|---|---|
| **Zero Trust** (NIST SP 800-207) | Cada petición valida el token contra User Service; los roles se leen de la BD en cada petición; se verifica el acceso a la orden concreta; se validan las respuestas de las dependencias (estado activo, precio presente) | `AuthenticationFilter.java:71-74`, `OrderController.java:85-87`, `OrderServiceImpl.java:210-235` |
| **Mínimo privilegio** | Rol por operación (solo CLIENTE crea, solo OPERADOR cambia estado). `order_app` solo tiene SELECT/INSERT/UPDATE sobre `orders`/`order_items` y EXECUTE de 2 procedimientos; sin DELETE ni DDL. `ddl-auto=validate` | `order/db/init/01-schema.sql:161-165`, prueba `databaseRejectsDirectInsertsThatBreakIntegrity` |
| **Shift Left** (NIST SP 800-218) | 35 pruebas automatizadas de seguridad e integridad que se ejecutan en CI **antes** del build y bloquean la integración si fallan | `.github/workflows/ci.yml` (jobs `order-tests`, `users-tests` → `compose`) |
| **Defensa en profundidad** | Cada regla crítica está en la aplicación **y** en la base: cantidad, precio, subtotal, referencias, estados, unicidad. Auditoría con `requestId` y sin secretos | Bean Validation + `01-schema.sql` (CHECK, FK, UNIQUE, triggers) |

---

## 2. Matriz de amenazas

Hay 30 amenazas: S 4, T 6, R 5, I 5, D 5, E 5. En la columna **Prueba**, las de tipo *Auto* son pruebas automatizadas (JUnit) y las de tipo *Swagger* siguen la guía de ejecución.

### S · Suplantación de identidad

| ID | Categoría STRIDE | Activo u operación | Escenario e impacto | CWE y justificación | Control de mitigación | Evidencia de implementación | Prueba y resultado esperado |
|---|---|---|---|---|---|---|---|
| S-01 | Spoofing | Token JWT / todas las operaciones | Un atacante reutiliza el token de un cliente obtenido de un log o por phishing para ver y crear órdenes en su nombre. Impacto: fraude y fuga de datos | **CWE-294** Authentication Bypass by Capture-replay: si el token se acepta sin comprobar si fue revocado, capturarlo basta para suplantar | Token de 15 min; en cada petición Órdenes valida el token en User Service, que compara `tokenVersion` (se incrementa en logout o cambio de contraseña) | `order/.../security/AuthenticationFilter.java:71-74`; `ms-users-nestjs/src/auth/strategies/jwt.strategy/jwt.strategy.ts:73`; `ms-users-nestjs/src/auth/auth.module.ts:32` | *Auto* `OrderSecurityTests.rejectedTokenIs401` → 401. *Swagger* logout y luego reutilizar el token → `401 "La sesión ha expirado"` |
| S-02 | Spoofing | `/api/v1/orders/**` | Un atacante llama a Órdenes sin token o con un token malformado esperando que el gateway sea la única barrera. Impacto: acceso anónimo a las órdenes | **CWE-306** Missing Authentication for Critical Function: si Órdenes confiara en el gateway, una ruta alternativa quedaría sin autenticación | Filtro *deny by default*: toda ruta excepto `/health` exige Bearer; JWT con formato compacto validado antes de llamar a User Service | `AuthenticationFilter.java:49-53` (`shouldNotFilter`), `:58-66` | *Auto* `noTokenIs401`, `missingTokenIs401AndDatabaseUnchanged` → 401 y BD sin cambios. *Swagger* A1 → 401 |
| S-03 | Spoofing | Crear orden (dueño) | El cliente envía `userId` de otra persona en el body (o en una cabecera) para crear órdenes a su nombre. Impacto: cargos a terceros | **CWE-290** Authentication Bypass by Spoofing: si la identidad se toma de un dato que controla el cliente, puede suplantar a cualquiera | El DTO no tiene `userId`; el dueño sale del token validado | `order/.../dto/CreateOrderRequest.java:13-24`; `OrderController.java:50` (`service.create(user.userId(), …)`) | *Auto* `validOrderPersistsOrderItemsAndReferencesWithServerPrice`: `user_id` = usuario del token. *Swagger* B1 |
| S-04 | Spoofing | APIs internas de usuarios/productos (reserva de stock) | Un atacante invoca directamente `/internal/products/stock/reserve` haciéndose pasar por Órdenes para vaciar el inventario. Impacto: DoS comercial | **CWE-288** Authentication Bypass Using an Alternate Path: las rutas internas son un canal alternativo que evita el JWT | `X-Internal-Api-Key` (32+ caracteres, comparación en tiempo constante); el gateway no publica `/internal` | `product-service/app/security/internal.py:24-32`; `ms-users-nestjs/src/internal/guards/internal-api-key.guard.ts:31-32`; `api-gateway/routes.yml:17,23`; `order/.../config/ServiceClientsConfig.java:24-25` | *Swagger* A4 `GET /api/v1/internal/users` → `404 page not found` |

### T · Manipulación de datos

| ID | Categoría STRIDE | Activo u operación | Escenario e impacto | CWE y justificación | Control de mitigación | Evidencia de implementación | Prueba y resultado esperado |
|---|---|---|---|---|---|---|---|
| T-01 | Tampering | Precio y total de la orden | El cliente intercepta la petición y envía `unitPrice: 0.01` o `total: 0.01`. Impacto: pérdida económica | **CWE-472** External Control of Assumed-Immutable Web Parameter: el precio parece fijo pero viaja en la petición | El body solo acepta `productId` y `quantity`; el precio viene de Product Service; subtotal y total se calculan en el servidor con `BigDecimal`; CHECK `subtotal = unit_price * quantity` en MySQL | `OrderServiceImpl.java:287` (precio de `product.precioVenta()`), `:291-296`; `order/db/init/01-schema.sql:71-73` | *Auto* `validOrderPersists…`: `unit_price=25.50`, `subtotal=51.00`; `databaseRejectsDirectInserts…` → `ck_items_subtotal`. *Swagger* B1 → 201 con el precio real |
| T-02 | Tampering | Ítems (cantidad, lista) | Cantidades 0, negativas o mayores de 100, lista vacía o el mismo producto repetido para alterar el total o el stock. Impacto: órdenes inconsistentes | **CWE-20** Improper Input Validation: sin validar límites, el backend acepta valores sin sentido de negocio | `@NotEmpty`, `@Size(max=100)`, `@Min(1) @Max(100)`, rechazo de productId repetido; CHECK `quantity BETWEEN 1 AND 100` y UNIQUE `(order_id, product_id)` | `CreateOrderRequest.java:22-24`; `CreateOrderItemRequest.java:16-22`; `OrderServiceImpl.java:199-207`; `01-schema.sql:68,71` | *Auto* `invalidDataIs400AndDatabaseUnchanged` → 400 y BD vacía; `databaseRejectsDirectInserts…` → `ck_items_quantity`, `uq_order_item`. *Swagger* B2 → 400 |
| T-03 | Tampering | Estado de la orden | Saltar estados (PENDING → COMPLETED), reabrir una orden cerrada o pisar un cambio concurrente. Impacto: entregas sin pago | **CWE-841** Improper Enforcement of Behavioral Workflow: si no se impone la máquina de estados, cualquier transición es posible | Máquina de estados en la app; `@Version` (bloqueo optimista); trigger `trg_orders_bu` repite la regla en MySQL | `order/.../entity/OrderStatus.java:15-18`; `OrderServiceImpl.java:134-143`; `entity/Order.java:49-51`; `01-schema.sql:103-114` | *Auto* `invalidTransitionIs409`, `terminalStateCannotChange`, `staleVersionIs409`; `databaseRejectsDirectInserts…` → `Transicion de estado no permitida` |
| T-04 | Tampering | Persistencia orden + ítems | Un fallo a mitad del guardado deja la orden sin ítems o con referencias huérfanas, y el stock queda reservado. Impacto: datos corruptos e inventario bloqueado | **CWE-460** Improper Cleanup on Thrown Exception: si la excepción no revierte lo ya escrito, quedan registros parciales | Una sola transacción (`TransactionTemplate`) para referencias, orden e ítems; ante un fallo, rollback y compensación `release` del stock | `OrderServiceImpl.java:89-101` | *Auto* `failureInsideTransactionRollsBackOrderItemsAndReferencesAndReleasesStock` (MySQL real): 0 filas en `orders`, `order_items`, `users_ref`, `products_ref` y `release` invocado |
| T-05 | Tampering | Referencias a usuario y producto | Crear órdenes con un `productId` inexistente o inactivo, o para un usuario desactivado. Impacto: órdenes de productos que no existen | **CWE-345** Insufficient Verification of Data Authenticity: los ids de otra base se aceptarían sin comprobar su existencia | Validación por API (existe y está activo) + `sp_registrar_*_ref` + FK y triggers `trg_orders_bi` / `trg_order_items_bi` (SQLSTATE 45000) | `OrderServiceImpl.java:210-235`; `order/.../client/ProductClient.java:37-40`; `01-schema.sql:49,70,82-98` | *Auto* `unavailableProductOnReserveIs422`; `databaseRejectsDirectInserts…` → `Usuario inexistente o inactivo`. *Swagger* B3 → 422 |
| T-06 | Tampering | Consultas SQL | Inyección SQL por el parámetro `sort` o por los datos de referencia. Impacto: lectura o alteración de tablas | **CWE-89** SQL Injection: concatenar entrada del cliente en SQL permite modificar la consulta | Lista blanca de campos de ordenamiento; JPA y `CALL sp_…(?, ?, ?)` parametrizados; ids tipados como UUID | `OrderController.java:33,146-147`; `order/.../repository/JdbcReferenceRegistry.java:19,24` | *Auto* `sortByInternalFieldIs400` → 400. *Swagger* B6 → `"Campo de ordenamiento no permitido"` |

### R · Repudio

| ID | Categoría STRIDE | Activo u operación | Escenario e impacto | CWE y justificación | Control de mitigación | Evidencia de implementación | Prueba y resultado esperado |
|---|---|---|---|---|---|---|---|
| R-01 | Repudiation | Crear orden | El cliente niega haber hecho un pedido. Impacto: disputas sin evidencia | **CWE-778** Insufficient Logging: sin un evento de creación con actor y contexto no hay prueba | Evento `order.create` en JSON con `actorId` (del token), IP real, `requestId`, total y productos | `OrderController.java:51-55`; `order/.../audit/AuditLogger.java:60,67-69` | *Swagger* B1 + `docker compose logs orders \| findstr <x-request-id>` → `"action":"order.create"` |
| R-02 | Repudiation | Cambio de estado | El OPERADOR niega haber cancelado o completado una orden. Impacto: sin responsable | **CWE-223** Omission of Security-relevant Information: registrar el cambio sin el estado anterior, el nuevo y la versión impide reconstruir los hechos | Evento `order.status_change` con `from`, `to` y `version`; los fallos también se auditan | `OrderController.java:121-131` | *Auto* `operadorChangesStatusOfForeignOrder` → 200. *Swagger* D2 + logs → `order.status_change` |
| R-03 | Repudiation | Accesos denegados | Intentos de leer órdenes ajenas o usar roles no permitidos no dejan rastro. Impacto: ataques invisibles | **CWE-778** Insufficient Logging: los fallos de autorización son tan relevantes como los éxitos | Eventos `order.access_denied`, `order.sod_violation` y `auth.failure` con motivo | `OrderController.java:45,86,99,112,138`; `AuthenticationFilter.java:60,65,74` | *Swagger* C1 + `logs orders \| findstr access_denied` → `"reason":"not_owner"` |
| R-04 | Repudiation | Correlación de eventos | Un atacante envía un `X-Request-Id` con saltos de línea para falsificar líneas de log. Impacto: auditoría manipulada | **CWE-117** Improper Output Neutralization for Logs: un identificador sin validar inyecta contenido en los registros | `X-Request-Id` aceptado solo si cumple `^[A-Za-z0-9._-]{1,64}$`; si no, se genera un UUID. Se propaga a Usuarios y Productos | `order/.../security/RequestIdFilter.java:24,31-32`; `ServiceClientsConfig.java:51-53` | *Swagger*: cualquier respuesta trae `x-request-id`; el mismo id aparece en `logs gateway` y `logs orders` |
| R-05 | Repudiation | Registros | Los logs guardan tokens o claves y quien los lee puede suplantar usuarios; o un atacante con acceso borra el archivo de log. Impacto: robo de sesión o pérdida de evidencia | **CWE-532** Insertion of Sensitive Information into Log File: un token en un log permite el replay | La auditoría nunca incluye `Authorization`, contraseñas ni `INTERNAL_API_KEY`; el gateway descarta las cabeceras; los logs van a stdout (no a un archivo del contenedor) y el contenedor corre sin root | `AuditLogger.java:55-75`; `api-gateway/traefik.yml:24-29`; `order/Dockerfile:18` | `docker compose logs orders gateway \| findstr /i "bearer eyJ"` → sin resultados |

### I · Divulgación de información

| ID | Categoría STRIDE | Activo u operación | Escenario e impacto | CWE y justificación | Control de mitigación | Evidencia de implementación | Prueba y resultado esperado |
|---|---|---|---|---|---|---|---|
| I-01 | Information Disclosure | Consultar orden por id | Un cliente prueba ids de otros clientes para ver sus compras. Impacto: fuga de datos personales y comerciales | **CWE-639** Authorization Bypass Through User-Controlled Key: el id lo controla el cliente; sin comprobar el dueño, cualquiera ve cualquier orden | Se comprueba el dueño de cada orden; el CLIENTE solo lista las suyas; ids UUID no secuenciales | `OrderController.java:65,85-87`; `entity/Order.java:29-32` | *Auto* `clienteReadingForeignOrderIs404`, `clienteListsOnlyOwnOrders`. *Swagger* C1 → 404 |
| I-02 | Information Disclosure | Existencia de órdenes | Distinguir entre "no existe" y "no es tuya" permite enumerar órdenes válidas. Impacto: reconocimiento | **CWE-204** Observable Response Discrepancy: respuestas distintas revelan información | Una orden ajena responde exactamente igual que una inexistente (`404 "Orden no encontrada"`) | `OrderController.java:85-87` | *Swagger* C1 con el id ajeno y con `00000000-…` → respuestas idénticas |
| I-03 | Information Disclosure | Respuestas de error | Una excepción devuelve un stack trace, SQL o nombres de tablas. Impacto: facilita otros ataques | **CWE-209** Error Message Containing Sensitive Information | Manejador global con mensajes genéricos; el detalle va solo al log con `requestId`; `server.error.include-* = never` | `order/.../exception/ApiExceptionHandler.java:73-85,102-104`; `application.yaml:21-24` | *Auto* `persistenceFailureAfterReserve…` → mensaje genérico. *Swagger* B7 `GET /orders/abc` → `400 "JSON, tipo de dato o UUID inválido"` |
| I-04 | Information Disclosure | Campos internos | Ordenar por `deletedAt` o `version` para inferir órdenes borradas, o que la respuesta exponga campos internos. Impacto: fuga de metadatos | **CWE-200** Exposure of Sensitive Information to an Unauthorized Actor | Lista blanca `SORTABLE` (createdAt, total, status); la respuesta es un DTO sin `deletedAt` | `OrderController.java:33,146-147`; `order/.../dto/OrderResponse.java:15-23` | *Auto* `sortByInternalFieldIs400` |
| I-05 | Information Disclosure | Contrato OpenAPI | Swagger publicado en producción revela todos los endpoints y esquemas. Impacto: mapa del ataque | **CWE-497** Exposure of Sensitive System Information to an Unauthorized Control Sphere | Swagger desactivado por defecto (`API_DOCS_ENABLED=false`); solo se habilita en local; el filtro solo deja pasar `GET /docs/orders/**` si está activo | `order/src/main/resources/application.yaml:28-35`; `AuthenticationFilter.java:32,51-53` | Con `API_DOCS_ENABLED=false`: `/docs/orders/swagger-ui.html` → 401 (no existe la ruta pública) |

### D · Denegación de servicio

| ID | Categoría STRIDE | Activo u operación | Escenario e impacto | CWE y justificación | Control de mitigación | Evidencia de implementación | Prueba y resultado esperado |
|---|---|---|---|---|---|---|---|
| D-01 | Denial of Service | Stock / crear orden | Un cliente crea muchas órdenes PENDING para bloquear el inventario sin pagar. Impacto: nadie más puede comprar | **CWE-770** Allocation of Resources Without Limits or Throttling: cada orden reserva stock sin tope | Máximo 5 órdenes PENDING por cliente (429); cancelar devuelve el stock | `OrderServiceImpl.java:46,65-68,148-149` | *Auto* `cancelReleasesStock`. *Swagger* F2 → `429 "Límite de órdenes pendientes alcanzado (5)"` |
| D-02 | Denial of Service | Crear orden (tamaño) | Una orden con miles de ítems o un body de varios MB consume CPU, memoria y llamadas a Productos. Impacto: degradación | **CWE-405** Asymmetric Resource Consumption (Amplification): una petición pequeña para el atacante genera N llamadas internas | Máximo 100 ítems (`@Size`); cuerpo máximo de 5 MB en el gateway (413) | `CreateOrderRequest.java:23`; `api-gateway/routes.yml:89` | *Swagger* B4 (101 ítems) → `400 "size must be between 0 and 100"` |
| D-03 | Denial of Service | Listar órdenes | `GET /orders?size=100000` obliga a cargar miles de órdenes. Impacto: memoria agotada | **CWE-770**: paginación sin límite | `max-page-size: 50`; tamaño por defecto 20; índices por `user_id` | `application.yaml:14`; `OrderController.java:60`; `01-schema.sql:53,74` | *Swagger* E2 `size=1000` → `"size":50` |
| D-04 | Denial of Service | Dependencias (User/Product) | Product Service lento o caído deja hilos de Órdenes esperando y la caída se propaga. Impacto: Órdenes deja de responder | **CWE-1088** Synchronous Access of Remote Resource without Timeout | Timeout de 3 s en todas las llamadas; 503 controlado con compensación del stock; circuit breaker en el gateway | `ServiceClientsConfig.java:43-44`; `application.yaml:49`; `OrderServiceImpl.java:243-250`; `routes.yml:93-94` | *Auto* `productServiceDownOnReserveIs503AndCompensates`, `cancelWhenReleaseFailsIs503AndKeepsStatus` |
| D-05 | Denial of Service | Gateway / Órdenes | Inundación de peticiones o conexiones lentas (slowloris) contra la única entrada pública. Impacto: servicio caído | **CWE-400** Uncontrolled Resource Consumption | Rate limit de 50/s por IP (ráfaga de 100); timeouts de lectura y escritura; timeouts hacia los servicios | `api-gateway/routes.yml:73-77,114`; `api-gateway/traefik.yml:6-9` | Ráfaga de más de 100 peticiones/s → `429` del gateway |

### E · Elevación de privilegios

| ID | Categoría STRIDE | Activo u operación | Escenario e impacto | CWE y justificación | Control de mitigación | Evidencia de implementación | Prueba y resultado esperado |
|---|---|---|---|---|---|---|---|
| E-01 | Elevation of Privilege | Crear orden | ADMIN u OPERADOR crean órdenes y luego las aprueban ellos mismos. Impacto: fraude interno | **CWE-266** Incorrect Privilege Assignment: dar a roles administrativos el permiso de comprar mezcla funciones | Solo CLIENTE crea órdenes (403 para los demás, auditado) | `OrderController.java:43-48` | *Auto* `adminCannotCreateOrder`, `operadorCannotCreateOrder` → 403. *Swagger* E1 |
| E-02 | Elevation of Privilege | Cambiar estado | Un CLIENTE o el ADMIN marcan órdenes como COMPLETED. Impacto: entregas sin pago | **CWE-285** Improper Authorization | Solo OPERADOR puede cambiar estados; *deny by default* para roles desconocidos | `OrderController.java:96-103,135-141` | *Auto* `clienteCannotChangeStatus`, `adminCannotChangeStatus` → 403. *Swagger* B5 |
| E-03 | Elevation of Privilege | Cambiar estado de la orden propia | Un OPERADOR que también compra aprueba su propia orden. Impacto: conflicto de interés | **CWE-269** Improper Privilege Management: sin separación de funciones, un rol legítimo se usa para beneficio propio | El OPERADOR no puede cambiar órdenes propias (403 + `order.sod_violation`); además User Service impide combinar CLIENTE con OPERADOR o ADMIN | `OrderController.java:110-115`; `ms-users-nestjs/src/common/security/role-conflicts.ts:28,235-238` | *Auto* `operadorCannotChangeOwnOrder` → 403. *Swagger* E10 → 409 |
| E-04 | Elevation of Privilege | Roles en una sesión activa | A un cliente se le retira el rol, pero su token sigue vigente y sigue comprando. Impacto: permisos que no le corresponden | **CWE-613** Insufficient Session Expiration: si los roles viajaran en el token, seguirían válidos hasta su expiración | Los roles no se leen del token: Órdenes los obtiene de `/auth/me` en cada petición | `AuthenticationFilter.java:82`; `jwt.strategy.ts:58,86` | *Swagger* E11 → `403 "No tiene permisos para esta operación"` con el token aún vigente |
| E-05 | Elevation of Privilege | Cuenta de base de datos | Si la app usa root, una inyección o un fallo permite borrar tablas, leer otras bases o cambiar el esquema. Impacto: compromiso total de los datos | **CWE-250** Execution with Unnecessary Privileges | `order_app`: solo SELECT/INSERT/UPDATE sobre `orders`/`order_items` y EXECUTE de 2 procedimientos `SQL SECURITY DEFINER`; sin DELETE, DDL ni acceso a `*_ref`; `ddl-auto=validate` | `01-schema.sql:161-165`; `application.yaml:9`; `compose.yaml` (servicio `orders`) | *Auto* `databaseRejectsDirectInserts…`: `DELETE`, `DROP` y `UPDATE users_ref` con `order_app` → `denied` |

---

## 3. Controles que cubren varias amenazas

| Control | Amenazas | Justificación por fila |
|---|---|---|
| Validación del token en User Service por petición (`AuthenticationFilter`) | S-01, S-02, E-04 | S-01: detecta tokens revocados. S-02: no hay ruta sin token. E-04: los roles se recalculan en cada petición |
| Transacción única + compensación (`OrderServiceImpl.java:89-101`) | T-04, D-04 | T-04: evita registros parciales. D-04: si una dependencia falla, el stock se libera |
| CHECK, FK y triggers de `01-schema.sql` | T-01, T-02, T-03, T-05 | Cada restricción repite en la BD la regla de su fila; protege aunque se salte la aplicación (prueba de inserción directa) |
| Auditoría `AuditLogger` + `requestId` | R-01, R-02, R-03, R-04 | Cada fila registra un evento distinto; el `requestId` validado permite correlacionarlos sin inyección |
| Lista blanca `SORTABLE` | T-06, I-04 | T-06: impide inyectar expresiones de ordenamiento. I-04: impide inferir campos internos |

## 4. Pruebas exigidas por la evaluación

| Requisito | Prueba automatizada | Resultado | Estado final de la BD verificado |
|---|---|---|---|
| Creación válida | `OrderDatabaseIntegrationTests.validOrderPersistsOrderItemsAndReferencesWithServerPrice` | 201, total 51.00 | 1 orden, 1 ítem, `25.50\|2\|51.00` |
| Rechazo por falta de autorización | `missingTokenIs401AndDatabaseUnchanged`; `OrderSecurityTests.adminCannotCreateOrder` | 401 / 403 | 0 órdenes, 0 ítems |
| Rechazo por datos inválidos | `invalidDataIs400AndDatabaseUnchanged` | 400 (quantity 0, items vacío) | 0 órdenes, 0 ítems; stock no reservado |
| Restricción de BD aplicada directamente | `databaseRejectsDirectInsertsThatBreakIntegrity` | CHECK, FK, UNIQUE, triggers y permisos rechazan | Solo queda la orden y el ítem válidos (PENDING) |
| Reversión de transacción ante un fallo | `failureInsideTransactionRollsBackOrderItemsAndReferencesAndReleasesStock` | 4xx | 0 filas en `orders`, `order_items`, `users_ref`, `products_ref`; stock liberado |

Resultados: [`docs/evidencias/order-tests/casos.txt`](evidencias/order-tests/casos.txt) - 35 pruebas, 0 fallos.
