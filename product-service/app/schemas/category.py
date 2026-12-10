from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas.common import (
    CODE_PATTERN,
    INPUT_MODEL_CONFIG,
    reject_explicit_nulls,
)


# ============================================
# Columnas NOT NULL editables por PATCH
# ============================================

CATEGORY_NOT_NULL_FIELDS = (
    "codigo",
    "nombre",
    "estado",
)


class CategoryBase(BaseModel):
    codigo: str = Field(min_length=2, max_length=50, pattern=CODE_PATTERN)
    nombre: str = Field(min_length=2, max_length=150)
    descripcion: str | None = Field(default=None, max_length=1000)
    estado: bool = True


class CategoryCreate(CategoryBase):
    model_config = INPUT_MODEL_CONFIG


class CategoryUpdate(BaseModel):
    codigo: str | None = Field(
        default=None, min_length=2, max_length=50, pattern=CODE_PATTERN
    )
    nombre: str | None = Field(default=None, min_length=2, max_length=150)
    descripcion: str | None = Field(default=None, max_length=1000)
    estado: bool | None = None

    model_config = INPUT_MODEL_CONFIG

    @model_validator(mode="before")
    @classmethod
    def no_null_in_required_columns(cls, data: Any) -> Any:
        return reject_explicit_nulls(data, CATEGORY_NOT_NULL_FIELDS)


class CategoryRead(CategoryBase):
    id: UUID
    fecha_creacion: datetime
    fecha_actualizacion: datetime
    fecha_eliminacion: datetime | None = None

    model_config = ConfigDict(from_attributes=True)
