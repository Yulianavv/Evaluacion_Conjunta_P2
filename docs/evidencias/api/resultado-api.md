# Evidencia: pruebas de la API de Órdenes

Generado: 2026-12-10T16:58:09.824Z contra `http://gateway:8080` (stack de `docker compose up`).

**Resultado: 21/21 casos correctos.**

| # | Tipo | Caso | Petición | Esperado | Obtenido | Resultado | Detalle |
|---|---|---|---|---|---|---|---|
| 1 | Funcional | Creación válida (precio enviado 0.01 ignorado) | `POST /api/v1/orders` | 201 | 201 | OK | total=25.9, unitPrice=25.9 (precio de Product Service 25.90), estado=PENDING |
| 2 | Funcional | Consultar la orden propia | `GET /api/v1/orders/{id}` | 200 | 200 | OK |  |
| 3 | Funcional | Listar solo las órdenes propias | `GET /api/v1/orders` | 200 | 200 | OK | 3 órdenes, todas con userId del cliente: true |
| 4 | Funcional | OPERADOR confirma la orden | `PATCH /api/v1/orders/{id}/status` | 200 | 200 | OK | estado=CONFIRMED, version=1 |
| 5 | Seguridad | Sin token | `POST /api/v1/orders` | 401 | 401 | OK | Se requiere un token Bearer |
| 6 | Seguridad | Token con firma alterada | `GET /api/v1/orders` | 401 | 401 | OK | Token inválido o expirado |
| 7 | Seguridad | ADMIN no puede crear órdenes | `POST /api/v1/orders` | 403 | 403 | OK | Solo un CLIENTE puede crear órdenes |
| 8 | Seguridad | OPERADOR no puede crear órdenes | `POST /api/v1/orders` | 403 | 403 | OK | Solo un CLIENTE puede crear órdenes |
| 9 | Seguridad | Cliente lee la orden de otro (IDOR) | `GET /api/v1/orders/{id}` | 404 | 404 | OK | Orden no encontrada |
| 10 | Seguridad | Cliente cambia el estado | `PATCH /api/v1/orders/{id}/status` | 403 | 403 | OK | Solo un OPERADOR puede cambiar el estado de una orden |
| 11 | Seguridad | Transición no permitida (CONFIRMED -> PENDING) | `PATCH /api/v1/orders/{id}/status` | 409 | 409 | OK | Transición de estado no permitida: CONFIRMED -> PENDING |
| 12 | Seguridad | Versión desactualizada (bloqueo optimista) | `PATCH /api/v1/orders/{id}/status` | 409 | 409 | OK | La orden fue modificada por otra operación |
| 13 | Seguridad | Ordenar por campo interno | `GET /api/v1/orders?sort=deletedAt` | 400 | 400 | OK | Campo de ordenamiento no permitido |
| 14 | Datos inválidos | Cantidad 0 | `POST /api/v1/orders` | 400 | 400 | OK | Datos de entrada inválidos |
| 15 | Datos inválidos | Cantidad 1000 (máx. 100) | `POST /api/v1/orders` | 400 | 400 | OK | Datos de entrada inválidos |
| 16 | Datos inválidos | Sin ítems | `POST /api/v1/orders` | 400 | 400 | OK | Datos de entrada inválidos |
| 17 | Datos inválidos | Más de 100 ítems | `POST /api/v1/orders` | 400 | 400 | OK | Datos de entrada inválidos |
| 18 | Datos inválidos | Producto repetido en la orden | `POST /api/v1/orders` | 409 | 409 | OK | No se puede repetir productId dentro de una orden; aumente quantity |
| 19 | Datos inválidos | Producto inexistente | `POST /api/v1/orders` | 422 | 422 | OK | El producto 00000000-0000-4000-8000-000000000000 no existe |
| 20 | Datos inválidos | productId no es UUID | `POST /api/v1/orders` | 400 | 400 | OK | JSON, tipo de dato o UUID inválido |
| 21 | Estado final | Órdenes del cliente antes y después de los 15 rechazos | `GET /api/v1/orders` | 3 | 3 | OK | sin registros nuevos |

Las restricciones de MySQL aplicadas directamente y la reversión de transacciones están en [`../bd/bd-restricciones.txt`](../bd/bd-restricciones.txt) y en [`../order-tests/`](../order-tests/).
