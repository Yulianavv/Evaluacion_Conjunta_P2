# SecureShop

Tienda en microservicios con foco en el **microservicio de Órdenes**:

- Usuarios: NestJS + PostgreSQL
- Productos: FastAPI + PostgreSQL
- Órdenes: Spring Boot 4.1 + MySQL 8.4
- API Gateway: Traefik

Es solo backend. Todo se levanta con un solo `docker compose`.

## Integrantes y aportes

El trabajo se dividió en tres partes de igual peso (aprox. 7 000 líneas cada una).

| Integrante | Área | Aportes |
|---|---|---|
| **Alisson Ayo** | Microservicio de Órdenes y modelado STRIDE | Backend de Órdenes: endpoints y reglas de acceso (`OrderController`), Zero Trust en cada petición (`AuthenticationFilter`), validación de usuario, producto y precio contra los otros servicios, cálculo decimal, transacción y compensación de stock (`OrderServiceImpl`), auditoría con `requestId`; esquema MySQL con PK, FK, CHECK, UNIQUE, triggers y permisos mínimos (`order/db/init/01-schema.sql`); seed de órdenes; pruebas con MySQL real (Testcontainers); matriz STRIDE ([`docs/STRIDE-ORDENES.md`](docs/STRIDE-ORDENES.md)), guía de Swagger, evidencias y este README |
| **Xavier Altamirano** | User Service (identidad y roles) | Autenticación JWT HS256 con `tokenVersion`, refresh token rotativo, bloqueo por intentos y MFA; roles con separación de funciones (409 + trigger en PostgreSQL); endpoint `/auth/me` que Órdenes usa para validar cada petición; APIs internas con `X-Internal-Api-Key`; seed de roles y usuarios de demostración; Swagger y pruebas con vitest (`ms-users-nestjs/`) |
| **Yuliana Valencia** | Product Service, gateway e infraestructura | Catálogo y reserva atómica de stock (`SELECT … FOR UPDATE`, idempotente por orden) que consume Órdenes; WebSocket de stock; seed de productos (`product-service/`); API Gateway Traefik con rate limit, tamaño máximo de cuerpo y HSTS (`api-gateway/`); `compose.yaml`, cuentas de BD de mínimo privilegio (`db/postgres-init/`), `.env.example` y CI con Shift Left (`.github/workflows/ci.yml`) |

## Documentos de la entrega

| Documento | Contenido |
|---|---|
| [`docs/STRIDE-ORDENES.md`](docs/STRIDE-ORDENES.md) | **Matriz STRIDE en Markdown**: análisis, 30 amenazas (S 4, T 6, R 5, I 5, D 5, E 5), CWE, controles, evidencia y pruebas; principios Zero Trust, mínimo privilegio, Shift Left y defensa en profundidad |
| [`docs/evidencias/order-tests/`](docs/evidencias/order-tests/) | Resultados de `mvn test`: 35 pruebas, 0 fallos |
| [`docs/GUIA-EJECUCION-SWAGGER.md`](docs/GUIA-EJECUCION-SWAGGER.md) | Paso a paso para reproducir cada prueba en Swagger |
| [`docs/stride/Tabla6_STRIDE_SecureShop_v2.pdf`](docs/stride/Tabla6_STRIDE_SecureShop_v2.pdf) | Tabla STRIDE general del sistema (44 filas); la guía de Swagger usa su numeración de filas |

## 1. Levantar el entorno desde una base vacía

Requisitos: Docker con Compose v2 (Docker Desktop en Windows).

```bash
docker compose up --build
```

No hace falta crear `.env`: sin él, Compose usa valores **de demostración** (solo uso local). Para cualquier otro entorno, copia `.env.example` a `.env` y cambia los valores. El stack está listo cuando `orders-seed` muestra `exited with code 0` (de 3 a 5 minutos la primera vez).

La API queda en `http://localhost:8080/api/v1`. El gateway escucha solo en `127.0.0.1`.

**Orden de ejecución.** Compose lo resuelve solo con `depends_on`:

| # | Servicio | Qué hace | Tipo |
|---|---|---|---|
| 1 | `users-db`, `product-db`, `order-db` | Bases vacías. MySQL ejecuta `order/db/init/01-schema.sql` al crear el volumen: tablas, restricciones, triggers, procedimientos y permisos de `order_app` | Base de datos |
| 2 | `users-seed` | Crea el esquema de usuarios y carga roles y usuarios de demostración (`ms-users-nestjs/src/database/seed.ts`) | Una vez |
| 3 | `products-migrate` | Crea el esquema de productos y carga el catálogo (`product-service/app/db/seed.py`) | Una vez |
| 4 | `users`, `products`, `orders` | APIs con cuentas de base de datos de mínimo privilegio | Servicio |
| 5 | `gateway` | Traefik en `127.0.0.1:8080` | Servicio |
| 6 | `orders-seed` | Crea órdenes de ejemplo **a través de la API** (`order/db/seed/seed-orders.mjs`), con precios, stock y referencias coherentes entre servicios | Una vez |

Los seeds son idempotentes: si los datos ya existen, no los duplican.

Comandos útiles:

```bash
docker compose ps                         # todo healthy / exited 0
docker compose logs orders-seed           # órdenes creadas por el seed
docker compose up -d orders-seed          # volver a ejecutar solo el seed de órdenes
docker compose down --volumes             # ATENCIÓN: borra todos los datos de las tres bases
```

## 2. Credenciales de demostración

Son **exclusivamente de demostración**. La contraseña de todos los usuarios es el valor de `SEED_USERS_PASSWORD` en `.env`.

| Usuario | Rol | En Órdenes puede | Órdenes del seed |
|---|---|---|---|
| `mgomez` | CLIENTE | Crear órdenes y ver solo las propias | 1 COMPLETED (PROD-001 ×1, PROD-003 ×2) y 1 PENDING (PROD-002 ×1) |
| `lcastro` | CLIENTE | Igual que `mgomez` | 1 CONFIRMED (PROD-004 ×1) y 1 CANCELLED (PROD-005 ×1, stock devuelto) |
| `cvega`, `amendoza` | OPERADOR | Ver todas; cambiar el estado de órdenes **ajenas** | - |
| `jperez` | ADMIN | Ver todas. **No** crea órdenes ni cambia estados | - |

Un usuario no puede ser CLIENTE y OPERADOR, ni CLIENTE y ADMIN (separación de funciones).

## 3. Endpoints de Órdenes

| Método | Ruta | Roles | Regla |
|---|---|---|---|
| `POST` | `/api/v1/orders` | CLIENTE | El dueño sale del token. Nombre, SKU y precio vienen de Product Service. 1-100 ítems, cantidad 1-100, sin productos repetidos. Máximo 5 PENDING por cliente |
| `GET` | `/api/v1/orders?page=0&size=20&sort=createdAt,desc` | CLIENTE, OPERADOR, ADMIN | CLIENTE ve solo las suyas. `size` ≤ 50. `sort` solo por `createdAt`, `total` o `status` |
| `GET` | `/api/v1/orders/{id}` | CLIENTE, OPERADOR, ADMIN | Una orden ajena responde 404, igual que una inexistente |
| `PATCH` | `/api/v1/orders/{id}/status` | OPERADOR | Nunca una orden propia. Transiciones: PENDING → CONFIRMED o CANCELLED; CONFIRMED → COMPLETED o CANCELLED. Exige `version` (bloqueo optimista). CANCELLED devuelve el stock |

**Swagger UI** (solo en desarrollo, `API_DOCS_ENABLED=true`): http://localhost:8080/docs/orders/swagger-ui.html. Pulsa **Authorize** y pega el `accessToken`.

### Ejemplos

**1. Login** (User Service):

```bash
curl -s -X POST http://localhost:8080/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"identifier":"mgomez","password":"<SEED_USERS_PASSWORD>"}'
```

```json
{ "accessToken": "eyJhbGciOiJIUzI1NiIs...", "tokenType": "Bearer", "expiresIn": 900,
  "user": { "id": "...", "username": "mgomez", "roles": ["CLIENTE"] } }
```

**2. Crear orden** (CLIENTE). Obtén un `productId` con `GET /api/v1/products/`:

```bash
curl -s -X POST http://localhost:8080/api/v1/orders \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"observations":"Entrega en oficina","items":[{"productId":"<uuid>","quantity":2}]}'
```

`201 Created`:

```json
{
  "id": "d3a07760-9cba-4447-b18c-6e4f4cf4bd34",
  "userId": "93c44116-ee1a-415b-873e-cdd967477a98",
  "status": "PENDING",
  "observations": "Entrega en oficina",
  "total": 2400.00,
  "items": [ { "productId": "0ece2bd8-...", "productName": "Laptop Lenovo ThinkPad",
               "productSku": "PROD-001", "quantity": 2, "unitPrice": 1200.00, "subtotal": 2400.00 } ],
  "version": 0,
  "createdAt": "2026-12-10T12:58:04.353Z"
}
```

**3. Cambiar estado** (OPERADOR):

```bash
curl -s -X PATCH http://localhost:8080/api/v1/orders/<id>/status \
  -H "Authorization: Bearer $TOKEN_OPERADOR" -H 'Content-Type: application/json' \
  -d '{"status":"CONFIRMED","version":0}'
```

`200` con `"status":"CONFIRMED","version":1`.

**Respuestas de rechazo** (verificadas):

| Caso | Respuesta |
|---|---|
| Sin token | `401 "Se requiere un token Bearer"` |
| ADMIN u OPERADOR crean una orden | `403 "Solo un CLIENTE puede crear órdenes"` |
| `"quantity": 1000` | `400 "items[0].quantity": "must be less than or equal to 100"` |
| Más de 100 ítems | `400 "items": "size must be between 0 and 100"` |
| `"unitPrice": 0.01` en el body | Se ignora: `201` con el precio real |
| Producto inexistente | `422 "El producto <id> no existe"` |
| Orden de otro cliente | `404 "Orden no encontrada"` |
| PENDING → COMPLETED | `409 "Transición de estado no permitida: PENDING -> COMPLETED"` |
| `version` desactualizada | `409 "La orden fue modificada por otra operación"` |
| 6.ª orden PENDING | `429 "Límite de órdenes pendientes alcanzado (5)"` |
| Product Service caído | `503 "Product Service no disponible"`; el stock reservado se libera |
| `sort=deletedAt` | `400 "Campo de ordenamiento no permitido"` |

## 4. Pruebas automatizadas

| Suite | Qué prueba | Base de datos |
|---|---|---|
| `order/.../OrderSecurityTests` (26) | Autenticación, roles, IDOR, transiciones, bloqueo optimista, compensación de stock, dependencias caídas | H2 + mocks |
| `order/.../OrderDatabaseIntegrationTests` (5) | Creación válida; rechazo por autorización y por datos inválidos con la BD sin cambios; CHECK, FK, UNIQUE, triggers y permisos aplicados directamente; **reversión de la transacción** sin registros parciales | **MySQL 8.4 real** (Testcontainers) con `01-schema.sql` y la cuenta `order_app` |
| `order/.../ReferenceSyncJobTests` (3) | Sincronización de `users_ref` / `products_ref` | Mocks |
| `ms-users-nestjs` (vitest, 20) | Variables de entorno, conflictos de roles, política de contraseñas | - |

Ejecutar. Las pruebas de MySQL necesitan Docker en marcha.

```bash
# Order Service (Java 21 + Maven)
cd order && mvn test

# Sin Java local, con Docker (Linux/macOS; en Windows usa Git Bash)
docker run --rm -v "$PWD/order:/app" -v /var/run/docker.sock:/var/run/docker.sock \
  -e TESTCONTAINERS_HOST_OVERRIDE=host.docker.internal -w /app maven:3.9-eclipse-temurin-21 mvn -B test

# User Service
cd ms-users-nestjs && npm ci && npx vitest run
```

**Shift Left.** `.github/workflows/ci.yml` ejecuta `order-tests` y `users-tests` en cada push y pull request a `main`. El build con Compose y el smoke test (incluido el seed de órdenes) solo corren si esas pruebas pasan.

### Evidencias

| Evidencia | Archivo | Cómo regenerarla |
|---|---|---|
| Pruebas funcionales, de seguridad y de datos inválidos contra el stack real, con el estado final verificado | [`docs/evidencias/api/resultado-api.md`](docs/evidencias/api/resultado-api.md) | Con el stack levantado: `docker compose --profile evidencias run --rm evidencias` |
| Restricciones de MySQL aplicadas directamente (CHECK, FK, UNIQUE, triggers, permisos) y ROLLBACK | [`docs/evidencias/bd/bd-restricciones.txt`](docs/evidencias/bd/bd-restricciones.txt) | `docker compose exec -T order-db sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" mysql -u order_app order_db --force -v -t' < scripts/evidencias/bd-restricciones.sql` |
| Pruebas automatizadas (35), incluida la reversión de transacción con MySQL real | [`docs/evidencias/order-tests/casos.txt`](docs/evidencias/order-tests/casos.txt) | `cd order && mvn test` |

## 5. Seguridad de la configuración

- `.env` está en `.gitignore`. [`.env.example`](.env.example) solo tiene valores de ejemplo. Los valores por defecto de `compose.yaml` son de demostración, para que `docker compose up` funcione sin configuración; ningún secreto real está en el repositorio.
- Cada API usa una cuenta de base de datos de mínimo privilegio (`users_app`, `product_app`, `order_app`). Los esquemas los crean los contenedores de seed o migración con la cuenta dueña.
- Los logs de auditoría van a stdout en JSON, con `requestId`. Nunca incluyen tokens, contraseñas ni claves.

## Otros flujos del sistema

- **Crear un cliente nuevo:**
  1. El ADMIN hace `POST /api/v1/users` con un `password` inicial que cumpla la política.
  2. El primer login del usuario responde `{"requiresPasswordChange": true, "challengeId": ...}`, sin sesión.
  3. El usuario fija su contraseña con `POST /api/v1/auth/password-change-required`.
- **Recuperar contraseña:**
  - `POST /api/v1/auth/password-reset/request` siempre responde 202.
  - En desarrollo, el token aparece en `docker compose logs users`.
  - Se confirma con `POST /api/v1/auth/password-reset/confirm`.
- **Stock en tiempo real:**
  - Conéctate a `ws://localhost:8080/api/v1/ws/stock`.
  - En menos de 5 s envía `{"type":"auth","token":"<JWT>"}`.
  - Recibirás `stock.update` cuando una orden reserve o libere stock.

