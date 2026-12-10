import asyncio
import json
import time

from typing import Any

from fastapi import (
    APIRouter,
    HTTPException,
    WebSocket,
    WebSocketDisconnect,
)

from app.clients.user_service import (
    validate_user_token,
)

from app.core.audit import (
    audit_event,
)

from app.core.config import (
    settings,
)

from app.core.request_context import (
    client_ip_var,
    request_id_var,
    resolve_client_ip,
    resolve_request_id,
)

from app.core.stock_events import (
    StockConnection,
    stock_manager,
)

from app.schemas.auth import (
    AuthenticatedUser,
)

from app.security.roles import (
    READ_ROLES,
)


# /api/v1/ws/stock
router = APIRouter(
    prefix="/ws",
    tags=["WebSocket"],
)


# ============================================================
# CÓDIGOS DE CIERRE (RFC 6455)
# ============================================================

CLOSE_NORMAL = 1000
CLOSE_UNSUPPORTED_DATA = 1003
CLOSE_POLICY_VIOLATION = 1008
CLOSE_MESSAGE_TOO_BIG = 1009
CLOSE_TRY_AGAIN_LATER = 1013

REASON_UNAUTHORIZED = "No autorizado"

MAX_TOKEN_LENGTH = 4096

ALLOWED_READ_ROLES = frozenset(READ_ROLES)


class WebSocketClose(Exception):

    # Cierre controlado con código y motivo
    def __init__(
        self,
        code: int,
        reason: str,
        audit_reason: str | None = None,
    ) -> None:

        super().__init__(reason)

        self.code = code
        self.reason = reason
        # Detalle SOLO para auditoría (no se envía al cliente)
        self.audit_reason = audit_reason or reason


# ============================================================
# AUDITORÍA (CWE-778)
# ============================================================


def _audit_ws(
    action: str,
    connection_id: str,
    actor_id: Any,
    outcome: str,
    reason: str,
    code: int | None = None,
) -> None:

    changes = {
        "reason": {"old": None, "new": reason},
    }

    if code is not None:

        changes["closeCode"] = {"old": None, "new": code}

    audit_event(
        action=action,
        resource="websocket.stock",
        resource_id=connection_id,
        actor_id=actor_id,
        changes=changes,
        outcome=outcome,
    )


# ============================================================
# RECEPCIÓN CON LÍMITE DE TAMAÑO (CWE-400)
#
# Además del límite de uvicorn (--ws-max-size en el
# Dockerfile) se valida aquí, por si el servidor se arranca
# con otra configuración.
# ============================================================


async def _receive_json(
    websocket: WebSocket,
) -> dict[str, Any] | None:

    message = await websocket.receive()

    if message["type"] == "websocket.disconnect":

        raise WebSocketDisconnect(message.get("code", CLOSE_NORMAL))

    text = message.get("text")

    if text is None:

        raw = message.get("bytes") or b""

        if len(raw) > settings.WS_MAX_MESSAGE_BYTES:

            raise WebSocketClose(CLOSE_MESSAGE_TOO_BIG, "Mensaje demasiado grande")

        raise WebSocketClose(CLOSE_UNSUPPORTED_DATA, "Solo se aceptan mensajes de texto")

    if len(text.encode("utf-8")) > settings.WS_MAX_MESSAGE_BYTES:

        raise WebSocketClose(CLOSE_MESSAGE_TOO_BIG, "Mensaje demasiado grande")

    try:

        data = json.loads(text)

    except (ValueError, RecursionError):

        # JSON inválido o anidamiento excesivo ("[[[[...")
        return None

    return data if isinstance(data, dict) else None


# ============================================================
# AUTENTICACIÓN (CWE-306)
#
# El token NO viaja en la URL (quedaría en el access log
# del gateway, CWE-598): el primer mensaje debe ser
# {"type":"auth","token":"<JWT>"} antes de N segundos.
# Se valida con el User Service (/auth/me) igual que HTTP.
# ============================================================


async def _authenticate(
    websocket: WebSocket,
    request_id: str,
) -> AuthenticatedUser:

    try:

        message = await asyncio.wait_for(
            _receive_json(websocket),
            timeout=settings.WS_AUTH_TIMEOUT_SECONDS,
        )

    except asyncio.TimeoutError:

        raise WebSocketClose(
            CLOSE_POLICY_VIOLATION,
            REASON_UNAUTHORIZED,
            "Sin mensaje de autenticación a tiempo",
        )

    token = message.get("token") if message else None

    if (
        message is None
        or message.get("type") != "auth"
        or not isinstance(token, str)
        or not token.strip()
        or len(token) > MAX_TOKEN_LENGTH
    ):

        raise WebSocketClose(
            CLOSE_POLICY_VIOLATION,
            REASON_UNAUTHORIZED,
            "Mensaje de autenticación inválido",
        )

    try:

        user = await validate_user_token(
            client=websocket.app.state.user_service_client,
            token=token.strip(),
            request_id=request_id,
        )

    except HTTPException as error:

        raise WebSocketClose(
            CLOSE_POLICY_VIOLATION,
            REASON_UNAUTHORIZED,
            f"Token rechazado (HTTP {error.status_code})",
        )

    # RBAC: mismos roles que la lectura del catálogo
    if not set(user.roles) & ALLOWED_READ_ROLES:

        raise WebSocketClose(
            CLOSE_POLICY_VIOLATION,
            REASON_UNAUTHORIZED,
            "Sin roles de lectura",
        )

    return user


# ============================================================
# BUCLE POST-AUTENTICACIÓN
#
# El cliente solo puede enviar {"type":"ping"}; el resto se
# ignora. Sin ping en WS_IDLE_TIMEOUT_SECONDS -> cierre.
# ============================================================


async def _serve(
    websocket: WebSocket,
    connection: StockConnection,
) -> None:

    last_ping = time.monotonic()

    while True:

        remaining = settings.WS_IDLE_TIMEOUT_SECONDS - (time.monotonic() - last_ping)

        if remaining <= 0:

            raise WebSocketClose(CLOSE_NORMAL, "Conexión inactiva")

        try:

            message = await asyncio.wait_for(
                _receive_json(websocket),
                timeout=remaining,
            )

        except asyncio.TimeoutError:

            raise WebSocketClose(CLOSE_NORMAL, "Conexión inactiva")

        if message is not None and message.get("type") == "ping":

            last_ping = time.monotonic()

            await stock_manager.send_json(connection, {"type": "pong"})


# ============================================================
# ENDPOINT
#
# Protocolo:
# 1. Handshake: Origin validado (CWE-1385) y cupo libre
# 2. Cliente -> {"type":"auth","token":"<JWT>"}  (<= 5 s)
#    Servidor -> {"type":"auth.ok","roles":[...]}
# 3. Servidor -> {"type":"stock.update", ...} en cada cambio
# 4. Cliente -> {"type":"ping"}  /  Servidor -> {"type":"pong"}
# ============================================================


@router.websocket("/stock")
async def stock_websocket(
    websocket: WebSocket,
):

    # El middleware HTTP no corre en WebSocket: el contexto
    # de auditoría (request id, IP) se arma aquí
    request_id = resolve_request_id(websocket.headers.get("X-Request-Id"))

    client_ip = resolve_client_ip(
        websocket.headers.get("X-Forwarded-For"),
        websocket.client.host if websocket.client else None,
    )

    request_id_token = request_id_var.set(request_id)
    client_ip_token = client_ip_var.set(client_ip)

    try:

        await _handle(websocket, request_id)

    finally:

        request_id_var.reset(request_id_token)
        client_ip_var.reset(client_ip_token)


async def _handle(
    websocket: WebSocket,
    request_id: str,
) -> None:

    # ---------- Origin (CWE-1385, Cross-Site WebSocket Hijacking) ----------
    #
    # Sin Origin = cliente no navegador: se permite porque la
    # autenticación NO usa cookies (el token va en un mensaje).

    origin = websocket.headers.get("origin")

    if origin is not None and (
        origin.strip().rstrip("/").lower() not in settings.WS_ALLOWED_ORIGIN_SET
    ):

        # Cierre ANTES de aceptar: el handshake se rechaza
        # (uvicorn responde HTTP 403) y no se abre el socket
        _audit_ws(
            "ws.connect",
            request_id,
            None,
            "failure",
            "Origin no permitido",
            CLOSE_POLICY_VIOLATION,
        )

        await websocket.close(code=CLOSE_POLICY_VIOLATION)

        return

    # ---------- Cupo de conexiones (CWE-770) ----------

    if not stock_manager.try_acquire_slot():

        await websocket.accept()

        _audit_ws(
            "ws.connect",
            request_id,
            None,
            "failure",
            "Límite de conexiones alcanzado",
            CLOSE_TRY_AGAIN_LATER,
        )

        await websocket.close(
            code=CLOSE_TRY_AGAIN_LATER,
            reason="Servidor ocupado, intente más tarde",
        )

        return

    connection: StockConnection | None = None

    user: AuthenticatedUser | None = None

    close_code = CLOSE_NORMAL

    close_reason = "Cliente desconectado"

    try:

        await websocket.accept()

        # ---------- Autenticación ----------

        try:

            user = await _authenticate(websocket, request_id)

        except WebSocketClose as error:

            _audit_ws(
                "ws.connect",
                request_id,
                None,
                "failure",
                error.audit_reason,
                error.code,
            )

            raise

        except WebSocketDisconnect as disconnect:

            # Se fue (o uvicorn lo cerró, p. ej. 1009) sin autenticarse
            _audit_ws(
                "ws.connect",
                request_id,
                None,
                "failure",
                _disconnect_reason(disconnect.code),
                disconnect.code,
            )

            raise

        connection = StockConnection(
            websocket=websocket,
            user_id=user.userId,
            connection_id=request_id,
            task=asyncio.current_task(),
        )

        stock_manager.register(connection)

        _audit_ws(
            "ws.connect",
            request_id,
            user.userId,
            "success",
            "Autenticado",
        )

        await stock_manager.send_json(
            connection,
            {"type": "auth.ok", "roles": user.roles},
        )

        await _serve(websocket, connection)

    except WebSocketDisconnect as disconnect:

        close_code = disconnect.code

        close_reason = _disconnect_reason(disconnect.code)

    except WebSocketClose as error:

        close_code = error.code

        close_reason = error.audit_reason

        await _safe_close(websocket, connection, error.code, error.reason)

    except asyncio.CancelledError:

        # Cliente lento que no se pudo cerrar limpio
        close_code = CLOSE_POLICY_VIOLATION

        close_reason = "Cliente demasiado lento"

        raise

    except RuntimeError:

        # Socket ya cerrado por el gestor (cliente lento)
        close_code = CLOSE_POLICY_VIOLATION

        close_reason = "Conexión descartada"

    finally:

        stock_manager.release_slot()

        if connection is not None:

            stock_manager.unregister(connection)

            _audit_ws(
                "ws.disconnect",
                request_id,
                user.userId if user else None,
                "success",
                close_reason,
                close_code,
            )


def _disconnect_reason(
    code: int,
) -> str:

    # 1009: uvicorn (--ws-max-size) cortó un mensaje grande
    if code == CLOSE_MESSAGE_TOO_BIG:

        return "Mensaje demasiado grande"

    return "Cliente desconectado"


async def _safe_close(
    websocket: WebSocket,
    connection: StockConnection | None,
    code: int,
    reason: str,
) -> None:

    if connection is not None:

        if connection.closed:

            return

        connection.closed = True

    try:

        await asyncio.wait_for(
            websocket.close(code=code, reason=reason),
            timeout=settings.WS_SEND_TIMEOUT_SECONDS,
        )

    except Exception:

        # El cliente ya se fue
        pass
