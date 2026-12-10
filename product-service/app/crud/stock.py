from dataclasses import dataclass, field
from uuid import UUID

from sqlalchemy import func, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.product import Product
from app.models.stock_movement import (
    MOVEMENT_RELEASE,
    MOVEMENT_RESERVE,
    StockMovement,
)
from app.schemas.stock import StockItem


# ============================================================
# ERRORES DE NEGOCIO
#
# El endpoint los traduce a 422 / 409 con el product_id
# que provocó el rechazo. La transacción ya está revertida.
# ============================================================

DETAIL_NOT_AVAILABLE = "Producto no disponible"
DETAIL_INSUFFICIENT = "Stock insuficiente"


class StockOperationError(Exception):

    def __init__(
        self,
        status_code: int,
        detail: str,
        product_id: UUID,
    ) -> None:

        super().__init__(detail)

        self.status_code = status_code
        self.detail = detail
        self.product_id = product_id


# ============================================================
# RESULTADO
#
# - stock: stock restante por producto
# - changes: stock anterior / nuevo (solo lo que cambió),
#   usado por la auditoría
# - applied: False si fue un reintento (no-op)
# - skus: SKU de los productos bloqueados (evento WebSocket)
# ============================================================


@dataclass
class StockOperationResult:
    stock: dict[UUID, int]
    changes: dict[UUID, dict[str, int]] = field(default_factory=dict)
    applied: bool = True
    skus: dict[UUID, str] = field(default_factory=dict)


products_table = Product.__table__


# ============================================================
# BLOQUEOS
# ============================================================


def _lock_order(
    db: Session,
    order_id: UUID,
) -> None:

    # Serializa operaciones concurrentes de la MISMA orden
    # (reintentos); se libera al terminar la transacción
    db.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:order_id, 0))"),
        {"order_id": str(order_id)},
    )


def _lock_products(
    db: Session,
    product_ids: list[UUID],
) -> dict[UUID, dict]:

    # SELECT ... FOR UPDATE en orden de id: todas las
    # transacciones bloquean en el mismo orden (sin deadlocks)
    statement = (
        select(
            products_table.c.id,
            products_table.c.sku,
            products_table.c.stock,
            products_table.c.estado,
            products_table.c.fecha_eliminacion,
        )
        .where(products_table.c.id.in_(product_ids))
        .order_by(products_table.c.id)
        .with_for_update()
    )

    return {row.id: row._asdict() for row in db.execute(statement)}


def _movements(
    db: Session,
    order_id: UUID,
    movement_type: str,
) -> dict[UUID, int]:

    statement = select(
        StockMovement.product_id,
        StockMovement.quantity,
    ).where(
        StockMovement.order_id == order_id,
        StockMovement.movement_type == movement_type,
    )

    return {row.product_id: row.quantity for row in db.execute(statement)}


def _current_stock(
    db: Session,
    product_ids: list[UUID],
) -> dict[UUID, int]:

    statement = select(
        products_table.c.id,
        products_table.c.stock,
    ).where(products_table.c.id.in_(product_ids))

    return {row.id: row.stock for row in db.execute(statement)}


# ============================================================
# RESERVAR (descontar) STOCK
#
# Todo o nada en UNA transacción:
# 1. Bloqueo de la orden y de los productos (orden de id)
# 2. Si la orden ya reservó -> no-op (idempotencia)
# 3. Producto inexistente / inactivo / eliminado -> 422
# 4. Stock insuficiente -> 409
# 5. UPDATE condicional (stock >= cantidad) + movimiento
# ============================================================


def reserve_stock(
    db: Session,
    order_id: UUID,
    items: list[StockItem],
) -> StockOperationResult:

    quantities = {item.product_id: item.quantity for item in items}

    product_ids = sorted(quantities)

    try:

        _lock_order(db, order_id)

        rows = _lock_products(db, product_ids)

        # ---------- Idempotencia ----------

        already_reserved = db.scalar(
            select(func.count())
            .select_from(StockMovement)
            .where(
                StockMovement.order_id == order_id,
                StockMovement.movement_type == MOVEMENT_RESERVE,
            )
        )

        if already_reserved:

            for product_id in product_ids:

                if product_id not in rows:

                    raise StockOperationError(
                        422,
                        DETAIL_NOT_AVAILABLE,
                        product_id,
                    )

            stock = {pid: row["stock"] for pid, row in rows.items()}

            db.rollback()

            return StockOperationResult(
                stock=stock,
                applied=False,
                skus={pid: row["sku"] for pid, row in rows.items()},
            )

        # ---------- Disponibilidad ----------

        for product_id in product_ids:

            row = rows.get(product_id)

            if (
                row is None
                or not row["estado"]
                or row["fecha_eliminacion"] is not None
            ):

                raise StockOperationError(
                    422,
                    DETAIL_NOT_AVAILABLE,
                    product_id,
                )

        for product_id in product_ids:

            if rows[product_id]["stock"] < quantities[product_id]:

                raise StockOperationError(
                    409,
                    DETAIL_INSUFFICIENT,
                    product_id,
                )

        # ---------- Descuento ----------

        result = StockOperationResult(
            stock={},
            skus={pid: row["sku"] for pid, row in rows.items()},
        )

        for product_id in product_ids:

            quantity = quantities[product_id]

            # Condición en la BD: nunca deja stock negativo
            # aunque otra transacción se haya adelantado
            new_stock = db.execute(
                update(products_table)
                .where(
                    products_table.c.id == product_id,
                    products_table.c.stock >= quantity,
                    products_table.c.estado.is_(True),
                    products_table.c.fecha_eliminacion.is_(None),
                )
                .values(
                    stock=products_table.c.stock - quantity,
                    fecha_actualizacion=func.now(),
                )
                .returning(products_table.c.stock)
            ).scalar_one_or_none()

            if new_stock is None:

                raise StockOperationError(
                    409,
                    DETAIL_INSUFFICIENT,
                    product_id,
                )

            db.add(
                StockMovement(
                    order_id=order_id,
                    product_id=product_id,
                    quantity=quantity,
                    movement_type=MOVEMENT_RESERVE,
                )
            )

            result.stock[product_id] = new_stock

            result.changes[product_id] = {
                "old": rows[product_id]["stock"],
                "new": new_stock,
            }

        db.flush()

        db.commit()

        return result

    except IntegrityError:

        # Reintento concurrente que ya registró la reserva
        db.rollback()

        return StockOperationResult(
            stock=_current_stock(db, product_ids),
            applied=False,
        )

    except Exception:

        db.rollback()

        raise


# ============================================================
# LIBERAR (devolver) STOCK
#
# Solo devuelve productos que tienen RESERVE para la orden
# y aún no tienen RELEASE. Se devuelve la cantidad
# RESERVADA (no la enviada), así un pedido no puede
# inflar el stock. El resto de productos es no-op.
# ============================================================


def release_stock(
    db: Session,
    order_id: UUID,
    items: list[StockItem],
) -> StockOperationResult:

    product_ids = sorted({item.product_id for item in items})

    try:

        _lock_order(db, order_id)

        rows = _lock_products(db, product_ids)

        for product_id in product_ids:

            if product_id not in rows:

                raise StockOperationError(
                    422,
                    DETAIL_NOT_AVAILABLE,
                    product_id,
                )

        reserved = _movements(db, order_id, MOVEMENT_RESERVE)

        released = _movements(db, order_id, MOVEMENT_RELEASE)

        result = StockOperationResult(
            stock={pid: row["stock"] for pid, row in rows.items()},
            applied=False,
            skus={pid: row["sku"] for pid, row in rows.items()},
        )

        for product_id in product_ids:

            if product_id not in reserved or product_id in released:

                continue

            quantity = reserved[product_id]

            new_stock = db.execute(
                update(products_table)
                .where(products_table.c.id == product_id)
                .values(
                    stock=products_table.c.stock + quantity,
                    fecha_actualizacion=func.now(),
                )
                .returning(products_table.c.stock)
            ).scalar_one()

            db.add(
                StockMovement(
                    order_id=order_id,
                    product_id=product_id,
                    quantity=quantity,
                    movement_type=MOVEMENT_RELEASE,
                )
            )

            result.stock[product_id] = new_stock

            result.changes[product_id] = {
                "old": rows[product_id]["stock"],
                "new": new_stock,
            }

            result.applied = True

        db.flush()

        db.commit()

        return result

    except IntegrityError:

        db.rollback()

        return StockOperationResult(
            stock=_current_stock(db, product_ids),
            applied=False,
        )

    except Exception:

        db.rollback()

        raise
