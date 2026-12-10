from typing import Annotated
from uuid import UUID

from pydantic import BaseModel, Field, model_validator

from app.schemas.common import (
    INPUT_MODEL_CONFIG,
)


# ============================================
# Límites de una operación de stock
# ============================================

MAX_ITEM_QUANTITY = 100

MAX_ITEMS_PER_ORDER = 100


# ============================================
# ENTRADA (Order Service -> Product Service)
# ============================================


class StockItem(BaseModel):
    product_id: UUID
    # strict: no acepta "5" ni true como cantidad
    quantity: Annotated[
        int,
        Field(strict=True, ge=1, le=MAX_ITEM_QUANTITY),
    ]

    model_config = INPUT_MODEL_CONFIG


class StockOperationRequest(BaseModel):
    order_id: UUID
    items: list[StockItem] = Field(
        min_length=1,
        max_length=MAX_ITEMS_PER_ORDER,
    )

    model_config = INPUT_MODEL_CONFIG

    @model_validator(mode="after")
    def distinct_products(self) -> "StockOperationRequest":

        # Un producto repetido duplicaría el descuento
        product_ids = [item.product_id for item in self.items]

        if len(product_ids) != len(set(product_ids)):

            raise ValueError("Los product_id de items deben ser distintos")

        return self


# ============================================
# SALIDA
# ============================================


class StockItemResult(BaseModel):
    product_id: UUID
    # Stock restante tras la operación
    stock: int


class StockOperationResponse(BaseModel):
    order_id: UUID
    items: list[StockItemResult]
