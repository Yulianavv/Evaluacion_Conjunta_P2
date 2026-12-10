from datetime import datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas.common import (
    CODE_PATTERN,
    INPUT_MODEL_CONFIG,
    PG_INT_MAX,
    reject_explicit_nulls,
)


# ============================================
# Columnas NOT NULL editables por PATCH
# ============================================

PRODUCT_NOT_NULL_FIELDS = (
    "sku",
    "nombre",
    "precio_venta",
    "stock",
    "stock_minimo",
    "estado",
)


class ProductBase(BaseModel):
    sku: str = Field(min_length=2, max_length=50, pattern=CODE_PATTERN)
    nombre: str = Field(min_length=2, max_length=150)
    descripcion: str | None = Field(default=None, max_length=1000)
    marca: str | None = Field(default=None, max_length=100)
    # Coincide con Numeric(10, 2) de la BD
    precio_venta: Decimal = Field(gt=0, max_digits=10, decimal_places=2)
    stock: int = Field(ge=0, le=PG_INT_MAX)
    stock_minimo: int = Field(ge=0, le=PG_INT_MAX)
    estado: bool = True


class ProductCreate(ProductBase):
    model_config = INPUT_MODEL_CONFIG


class ProductUpdate(BaseModel):
    sku: str | None = Field(
        default=None, min_length=2, max_length=50, pattern=CODE_PATTERN
    )
    nombre: str | None = Field(default=None, min_length=2, max_length=150)
    descripcion: str | None = Field(default=None, max_length=1000)
    marca: str | None = Field(default=None, max_length=100)
    precio_venta: Decimal | None = Field(
        default=None, gt=0, max_digits=10, decimal_places=2
    )
    stock: int | None = Field(default=None, ge=0, le=PG_INT_MAX)
    stock_minimo: int | None = Field(default=None, ge=0, le=PG_INT_MAX)
    estado: bool | None = None

    model_config = INPUT_MODEL_CONFIG

    @model_validator(mode="before")
    @classmethod
    def no_null_in_required_columns(cls, data: Any) -> Any:
        return reject_explicit_nulls(data, PRODUCT_NOT_NULL_FIELDS)


class ProductInternalRead(BaseModel):
    # Datos que Order Service necesita para validar y guardar el snapshot
    id: UUID
    sku: str
    nombre: str
    precio_venta: Decimal
    stock: int
    estado: bool

    model_config = ConfigDict(from_attributes=True)


class ProductRead(ProductBase):
    id: UUID
    fecha_creacion: datetime
    fecha_actualizacion: datetime
    fecha_eliminacion: datetime | None = None

    model_config = ConfigDict(from_attributes=True)


class ProductReferenceRead(BaseModel):
    # Referencia mínima para sincronizar products_ref en Order Service
    id: UUID
    sku: str
    estado: bool


class ProductReferencePage(BaseModel):
    items: list[ProductReferenceRead]
    total: int
    page: int
    limit: int
