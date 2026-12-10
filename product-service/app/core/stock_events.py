import asyncio
import json
import logging

from collections.abc import Iterable
from concurrent.futures import Future
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any
from uuid import UUID, uuid4

from fastapi import WebSocket

from app.core.config import settings


logger = logging.getLogger("app.stock_events")


# ============================================================
# EVENTOS DE STOCK EN TIEMPO REAL (WebSocket)
#
# Gestor EN MEMORIA de las conexiones del endpoint
# /api/v1/ws/stock. Es válido porque el servicio corre en
# UN solo proceso uvicorn (ver Dockerfile). Con varios
# workers / réplicas habría que publicar los eventos en un
# bus compartido (p. ej. Redis pub/sub o LISTEN/NOTIFY).
#
# Los endpoints de stock y PATCH de producto son "def"
# síncronos (threadpool) y los WebSocket viven en el event
# loop: el broadcast se programa con
# asyncio.run_coroutine_threadsafe SIN esperar el resultado,
# así la respuesta HTTP nunca espera a clientes lentos.
# ============================================================

REASON_ORDER_RESERVE = "order.reserve"
REASON_ORDER_RELEASE = "order.release"
REASON_PRODUCT_UPDATE = "product.update"


# ============================================================
# CONEXIÓN
# ============================================================


@dataclass(eq=False)
class StockConnection:
    websocket: WebSocket
    user_id: UUID
    connection_id: str = field(default_factory=lambda: str(uuid4()))
    # Un solo envío a la vez por socket (broadcast + pong)
    send_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    # Tarea del handler: se cancela si no se puede cerrar
    task: asyncio.Task | None = None
    closed: bool = False


# ============================================================
# GESTOR DE CONEXIONES
# ============================================================


class StockConnectionManager:

    def __init__(self) -> None:

        # Solo se modifica desde el event loop (un hilo)
        self._connections: set[StockConnection] = set()

        # Cupos ocupados: incluye sockets aún sin autenticar,
        # así un atacante no puede abrir sockets ilimitados
        # sin token (CWE-770)
        self._slots = 0

        self._loop: asyncio.AbstractEventLoop | None = None

    # ---------- Ciclo de vida ----------

    def bind_loop(
        self,
        loop: asyncio.AbstractEventLoop,
    ) -> None:

        # Se llama en el lifespan (event loop de uvicorn)
        self._loop = loop

    async def close_all(
        self,
        code: int = 1001,
        reason: str = "Servicio detenido",
    ) -> None:

        for connection in list(self._connections):

            await self._close(connection, code, reason)

        self._connections.clear()

        self._loop = None

    # ---------- Cupos (CWE-770) ----------

    def try_acquire_slot(self) -> bool:

        if self._slots >= settings.WS_MAX_CONNECTIONS:

            return False

        self._slots += 1

        return True

    def release_slot(self) -> None:

        self._slots = max(0, self._slots - 1)

    # ---------- Registro ----------

    def register(
        self,
        connection: StockConnection,
    ) -> None:

        self._connections.add(connection)

    def unregister(
        self,
        connection: StockConnection,
    ) -> None:

        self._connections.discard(connection)

    @property
    def active_connections(self) -> int:

        return len(self._connections)

    # ---------- Envío ----------

    async def send_json(
        self,
        connection: StockConnection,
        message: dict[str, Any],
    ) -> bool:

        return await self._send_text(
            connection,
            json.dumps(message, ensure_ascii=False),
        )

    async def _send_text(
        self,
        connection: StockConnection,
        data: str,
    ) -> bool:

        if connection.closed:

            return False

        try:

            # Timeout por cliente: uno lento no bloquea al resto
            await asyncio.wait_for(
                self._locked_send(connection, data),
                timeout=settings.WS_SEND_TIMEOUT_SECONDS,
            )

            return True

        except Exception:

            # Lento, desconectado o socket roto: se descarta
            self._drop(connection, 1008, "Cliente demasiado lento")

            return False

    @staticmethod
    async def _locked_send(
        connection: StockConnection,
        data: str,
    ) -> None:

        async with connection.send_lock:

            await connection.websocket.send_text(data)

    def _drop(
        self,
        connection: StockConnection,
        code: int,
        reason: str,
    ) -> None:

        if connection.closed:

            return

        self.unregister(connection)

        logger.warning(
            "WebSocket descartado (conexión=%s): %s",
            connection.connection_id,
            reason,
        )

        asyncio.get_running_loop().create_task(
            self._close(connection, code, reason),
        )

    async def _close(
        self,
        connection: StockConnection,
        code: int,
        reason: str,
    ) -> None:

        if connection.closed:

            return

        connection.closed = True

        try:

            await asyncio.wait_for(
                connection.websocket.close(code=code, reason=reason),
                timeout=settings.WS_SEND_TIMEOUT_SECONDS,
            )

        except Exception:

            # No se pudo cerrar limpio: se corta el handler
            if connection.task is not None and not connection.task.done():

                connection.task.cancel()

    # ---------- Broadcast ----------

    async def broadcast(
        self,
        message: dict[str, Any],
    ) -> None:

        # Solo conexiones YA autenticadas están registradas
        connections = list(self._connections)

        if not connections:

            return

        data = json.dumps(message, ensure_ascii=False)

        # Envíos en paralelo, cada uno con su propio timeout
        await asyncio.gather(
            *(self._send_text(connection, data) for connection in connections),
            return_exceptions=True,
        )

    def publish_threadsafe(
        self,
        message: dict[str, Any],
    ) -> None:

        # Llamado desde el threadpool (endpoints "def")
        loop = self._loop

        if loop is None or loop.is_closed():

            return

        try:

            future = asyncio.run_coroutine_threadsafe(
                self.broadcast(message),
                loop,
            )

        except RuntimeError:

            # Loop detenido durante el apagado
            return

        # No se espera: solo se registra un posible error
        future.add_done_callback(_log_broadcast_error)


def _log_broadcast_error(
    future: Future,
) -> None:

    if future.cancelled():

        return

    error = future.exception()

    if error is not None:

        logger.error(
            "Error al difundir evento de stock: %s",
            type(error).__name__,
        )


stock_manager = StockConnectionManager()


# ============================================================
# EVENTO stock.update
#
# Solo product_id, sku y stock restante: sin precios ni
# identificadores de usuario (CWE-200 / CWE-359).
# ============================================================


def publish_stock_update(
    reason: str,
    items: Iterable[tuple[UUID, str, int]],
    order_id: UUID | None = None,
) -> None:

    try:

        payload_items = [
            {
                "product_id": str(product_id),
                "sku": sku,
                "stock": stock,
            }
            for product_id, sku, stock in items
        ]

        if not payload_items:

            return

        stock_manager.publish_threadsafe(
            {
                "type": "stock.update",
                "reason": reason,
                "order_id": str(order_id) if order_id else None,
                "items": payload_items,
                "ts": datetime.now(timezone.utc).isoformat(),
            }
        )

    except Exception:

        # El evento es informativo: nunca rompe la operación
        # de stock ya confirmada en la BD
        logger.exception("No se pudo publicar el evento de stock")
