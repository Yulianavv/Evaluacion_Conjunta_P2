from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Integer,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base_class import Base


# ============================================================
# MOVIMIENTOS DE STOCK
#
# Registro por orden y producto de cada reserva (descuento)
# y liberación (devolución) de stock.
#
# UNIQUE(order_id, product_id, movement_type) garantiza la
# idempotencia: una orden no puede descontar ni devolver
# dos veces el mismo producto aunque Order Service reintente.
# ============================================================

MOVEMENT_RESERVE = "RESERVE"
MOVEMENT_RELEASE = "RELEASE"


class StockMovement(Base):
    __tablename__ = "stock_movements"

    __table_args__ = (
        UniqueConstraint(
            "order_id",
            "product_id",
            "movement_type",
            name="uq_stock_movement_order_product_type",
        ),
        CheckConstraint(
            "quantity > 0",
            name="chk_stock_movement_quantity",
        ),
        CheckConstraint(
            "movement_type IN ('RESERVE', 'RELEASE')",
            name="chk_stock_movement_type",
        ),
    )

    id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        primary_key=True,
        default=uuid4,
    )

    order_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        nullable=False,
        index=True,
    )

    product_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey(
            "products.id",
            ondelete="RESTRICT",
        ),
        nullable=False,
        index=True,
    )

    quantity: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
    )

    movement_type: Mapped[str] = mapped_column(
        String(10),
        nullable=False,
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        nullable=False,
    )
