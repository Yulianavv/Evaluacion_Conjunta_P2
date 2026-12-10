import asyncio
import logging

from contextlib import (
    asynccontextmanager,
)

import httpx

from fastapi import (
    FastAPI,
    Request,
    status,
)

from fastapi.responses import (
    JSONResponse,
)

from sqlalchemy.exc import (
    DataError,
)

from app.api.v1.api import (
    api_router,
)

from app.core.audit import (
    configure_logging,
)

from app.core.config import (
    settings,
)

from app.core.stock_events import (
    stock_manager,
)

from app.core.request_context import (
    client_ip_var,
    request_id_var,
    resolve_client_ip,
    resolve_request_id,
)

from app.db.init_db import (
    init_db,
    missing_tables,
)

from app.db.seed import (
    seed_database,
)


# ============================================
# Logging (auditoría + aplicación)
# ============================================

configure_logging()

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(
    app: FastAPI,
):

    logger.info("Iniciando Product Service...")

    # ========================================
    # Base de datos (CWE-250)
    #
    # DB_INIT_SCHEMA=false: la API usa un rol
    # solo DML; no ejecuta DDL y solo verifica
    # el esquema. Si faltan tablas se registra
    # el error y se ABORTA el arranque: el
    # contenedor sale con error y Docker lo
    # reinicia hasta que la migración termine
    # (mejor que servir 500 en cada petición).
    # ========================================

    if settings.DB_INIT_SCHEMA:

        init_db()

    else:

        missing = missing_tables()

        if missing:

            logger.error(
                "Esquema incompleto, faltan tablas: %s. "
                "Ejecute primero 'python -m app.db.migrate' "
                "con el rol dueño del esquema y verifique "
                "los GRANT del rol de la API.",
                ", ".join(missing),
            )

            raise RuntimeError("Esquema de base de datos incompleto")

        logger.info("Esquema verificado (sin DDL)")

    if settings.ENABLE_SEED:

        seed_database()

    # ========================================
    # Cliente HTTP compartido para
    # comunicación con User Service
    # ========================================

    timeout = httpx.Timeout(
        settings.USER_SERVICE_TIMEOUT_SECONDS,
        connect=2.0,
    )

    app.state.user_service_client = httpx.AsyncClient(
        base_url=(settings.USER_SERVICE_URL.rstrip("/")),
        timeout=timeout,
        follow_redirects=False,
    )

    # ========================================
    # WebSocket de stock: se guarda el event
    # loop para que los endpoints síncronos
    # (threadpool) programen el broadcast
    # ========================================

    stock_manager.bind_loop(asyncio.get_running_loop())

    logger.info("Product Service inicializado")

    try:

        yield

    finally:

        await stock_manager.close_all()

        await app.state.user_service_client.aclose()

        logger.info("Product Service detenido")


app = FastAPI(
    title=settings.APP_NAME,
    version=settings.APP_VERSION,
    description=("Microservicio de gestión " "de productos y categorías"),
    lifespan=lifespan,
    # Rutas bajo /docs/products para publicarlas detrás del API Gateway
    docs_url="/docs/products" if settings.ENABLE_DOCS else None,
    openapi_url=("/docs/products/openapi.json" if settings.ENABLE_DOCS else None),
    redoc_url=None,
    swagger_ui_parameters={"persistAuthorization": True},
)


# ============================================
# Manejo global de errores (CWE-209)
#
# El detalle técnico se registra SOLO en el
# servidor junto con el request id; el cliente
# recibe un mensaje genérico.
# ============================================


async def unhandled_exception_handler(
    request: Request,
    exc: Exception,
) -> JSONResponse:

    request_id = getattr(request.state, "request_id", None)

    logger.exception(
        "Error no controlado (requestId=%s, %s %s)",
        request_id,
        request.method,
        request.url.path,
        exc_info=exc,
    )

    headers = {"X-Request-Id": request_id} if request_id else None

    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={"detail": "Error interno del servidor"},
        headers=headers,
    )


async def data_error_handler(
    request: Request,
    exc: DataError,
) -> JSONResponse:

    # Valor fuera de rango / tipo inválido para la BD
    logger.warning(
        "DataError en BD (requestId=%s, %s %s)",
        getattr(request.state, "request_id", None),
        request.method,
        request.url.path,
    )

    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        content={"detail": "Datos inválidos para la operación solicitada"},
    )


app.add_exception_handler(
    DataError,
    data_error_handler,
)

app.add_exception_handler(
    Exception,
    unhandled_exception_handler,
)


# ============================================
# Middleware de contexto por petición
#
# - X-Request-Id validado o generado (uuid4)
# - IP del cliente (X-Forwarded-For de Traefik)
# - Se devuelve X-Request-Id en la respuesta
# ============================================


@app.middleware("http")
async def request_context_middleware(
    request: Request,
    call_next,
):

    request_id = resolve_request_id(
        request.headers.get("X-Request-Id"),
    )

    client_ip = resolve_client_ip(
        request.headers.get("X-Forwarded-For"),
        request.client.host if request.client else None,
    )

    request.state.request_id = request_id
    request.state.client_ip = client_ip

    request_id_token = request_id_var.set(request_id)
    client_ip_token = client_ip_var.set(client_ip)

    try:

        try:

            response = await call_next(request)

        except Exception as exc:

            # Garantiza respuesta genérica con X-Request-Id
            return await unhandled_exception_handler(
                request,
                exc,
            )

        response.headers["X-Request-Id"] = request_id

        return response

    finally:

        request_id_var.reset(request_id_token)
        client_ip_var.reset(client_ip_token)


# ============================================
# Health público
# ============================================


@app.get(
    "/health",
    tags=["Health"],
)
def health():

    return {
        "status": "ok",
        "service": settings.APP_NAME,
    }


# ============================================
# API
# ============================================

app.include_router(
    api_router,
    prefix=settings.API_V1_STR,
)
