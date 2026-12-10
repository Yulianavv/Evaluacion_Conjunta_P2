import json
import logging
import sys

from datetime import datetime, timezone
from typing import Any

from app.core.request_context import (
    get_client_ip,
    get_request_id,
)


SERVICE_NAME = "product-service"

audit_logger = logging.getLogger("audit")


# Columnas que no aportan a la auditoría
# (cambian solas en cada actualización)
IGNORED_FIELDS = {
    "fecha_creacion",
    "fecha_actualizacion",
}


# ============================================
# Configuración de logging
#
# - "audit": una línea JSON por evento a stdout
# - "app":   logs técnicos del servicio
# ============================================


def configure_logging() -> None:

    # ---------- Auditoría ----------

    if not audit_logger.handlers:

        audit_handler = logging.StreamHandler(sys.stdout)

        audit_handler.setFormatter(logging.Formatter("%(message)s"))

        audit_logger.addHandler(audit_handler)

    audit_logger.setLevel(logging.INFO)

    # No duplicar en el logger raíz / uvicorn
    audit_logger.propagate = False

    # ---------- Aplicación ----------

    app_logger = logging.getLogger("app")

    if not app_logger.handlers:

        app_handler = logging.StreamHandler(sys.stdout)

        app_handler.setFormatter(
            logging.Formatter("%(asctime)s %(levelname)s [%(name)s] %(message)s")
        )

        app_logger.addHandler(app_handler)

    app_logger.setLevel(logging.INFO)

    app_logger.propagate = False


# ============================================
# Utilidades para calcular cambios
# ============================================


def snapshot(
    obj: Any,
) -> dict[str, Any]:

    # Copia de los valores de columnas del modelo
    # ANTES / DESPUÉS de la operación
    if obj is None:

        return {}

    return {
        column: getattr(obj, column)
        for column in obj.__table__.columns.keys()
        if column not in IGNORED_FIELDS
    }


def diff_changes(
    old: dict[str, Any],
    new: dict[str, Any],
) -> dict[str, dict[str, Any]]:

    # Solo los campos que realmente cambiaron
    changes: dict[str, dict[str, Any]] = {}

    for field in sorted(set(old) | set(new)):

        old_value = old.get(field)
        new_value = new.get(field)

        if old_value != new_value:

            changes[field] = {
                "old": old_value,
                "new": new_value,
            }

    return changes


# ============================================
# Evento de auditoría
# ============================================


def audit_event(
    action: str,
    resource: str,
    resource_id: Any,
    actor_id: Any,
    changes: dict[str, dict[str, Any]] | None = None,
    outcome: str = "success",
) -> None:

    event = {
        "type": "AUDIT",
        "ts": datetime.now(timezone.utc).isoformat(),
        "service": SERVICE_NAME,
        "action": action,
        "actorId": actor_id,
        "ip": get_client_ip(),
        "requestId": get_request_id(),
        "resource": resource,
        "resourceId": resource_id,
        "changes": changes or {},
        "outcome": outcome,
    }

    # default=str: Decimal, datetime y UUID como texto
    audit_logger.info(
        json.dumps(
            event,
            default=str,
            ensure_ascii=False,
        )
    )
