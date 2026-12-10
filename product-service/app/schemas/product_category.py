from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, model_validator

from app.schemas.category import CategoryRead
from app.schemas.common import (
    INPUT_MODEL_CONFIG,
    reject_explicit_nulls,
)
from app.schemas.product import ProductRead


class ProductCategoryCreate(BaseModel):
    product_id: UUID
    category_id: UUID
    estado: bool = True

    model_config = INPUT_MODEL_CONFIG


class ProductCategoryUpdate(BaseModel):
    estado: bool | None = None

    model_config = INPUT_MODEL_CONFIG

    @model_validator(mode="before")
    @classmethod
    def no_null_in_required_columns(cls, data: Any) -> Any:
        # estado es NOT NULL en la BD
        return reject_explicit_nulls(data, ("estado",))


class ProductCategoryRead(BaseModel):
    id: UUID
    product_id: UUID
    category_id: UUID
    estado: bool
    fecha_creacion: datetime
    fecha_actualizacion: datetime

    product: ProductRead | None = None
    category: CategoryRead | None = None

    model_config = ConfigDict(from_attributes=True)
