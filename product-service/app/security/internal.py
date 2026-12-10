import hmac

from fastapi import (
    Header,
    HTTPException,
    status,
)

from app.core.config import (
    settings,
)


# ============================================
# Clave compartida entre microservicios
# ============================================


def require_internal_key(
    x_internal_api_key: str | None = Header(default=None),
) -> None:

    # compare_digest: comparación de tiempo constante
    if x_internal_api_key is None or not hmac.compare_digest(
        x_internal_api_key.encode(),
        settings.INTERNAL_API_KEY.encode(),
    ):

        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Acceso no autorizado",
        )
