from typing import Any

from pydantic import ConfigDict


# ============================================
# Lista blanca para identificadores naturales
# (SKU de producto, código de categoría)
# ============================================

CODE_PATTERN = r"^[A-Za-z0-9._-]+$"


# Límite de un INTEGER de PostgreSQL
PG_INT_MAX = 2_147_483_647


# ============================================
# Configuración de esquemas de ENTRADA
#
# - extra="forbid": rechaza campos no esperados
#   (evita asignación masiva de columnas)
# - str_strip_whitespace: limpia espacios
# ============================================

INPUT_MODEL_CONFIG = ConfigDict(
    extra="forbid",
    str_strip_whitespace=True,
)


# ============================================
# PATCH: null explícito en columnas NOT NULL
#
# Omitir el campo = no modificarlo.
# Enviar null en una columna NOT NULL debe ser
# un 422 claro, no un 409 engañoso de la BD.
# ============================================


def reject_explicit_nulls(
    data: Any,
    not_null_fields: tuple[str, ...],
) -> Any:

    if isinstance(data, dict):

        null_fields = [
            field
            for field in not_null_fields
            if field in data and data[field] is None
        ]

        if null_fields:

            raise ValueError(
                "Los siguientes campos no admiten null: "
                + ", ".join(null_fields)
            )

    return data
