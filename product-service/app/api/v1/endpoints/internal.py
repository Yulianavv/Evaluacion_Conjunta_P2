from uuid import UUID

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    Query,
)

from fastapi.responses import (
    JSONResponse,
)

from sqlalchemy.orm import Session

from app.api.deps import get_db

from app.core.audit import (
    audit_event,
)

from app.core.stock_events import (
    REASON_ORDER_RELEASE,
    REASON_ORDER_RESERVE,
    publish_stock_update,
)

from app.crud.product import (
    get_product,
    get_product_references,
)

from app.crud.stock import (
    StockOperationError,
    StockOperationResult,
    release_stock,
    reserve_stock,
)

from app.schemas.product import (
    ProductInternalRead,
    ProductReferencePage,
)

from app.schemas.stock import (
    StockItemResult,
    StockOperationRequest,
    StockOperationResponse,
)

from app.security.internal import (
    require_internal_key,
)

# /api/v1/internal/products
# Solo para Order Service; el gateway no enruta /internal.
router = APIRouter(
    prefix="/internal/products",
    tags=["Internal"],
    dependencies=[Depends(require_internal_key)],
    include_in_schema=False,
)


# Único llamador autorizado con la clave interna
INTERNAL_ACTOR = "order-service"


# ============================================================
# UTILIDADES DE STOCK
# ============================================================


def _audit_stock(
    action: str,
    payload: StockOperationRequest,
    result: StockOperationResult | None = None,
    error: StockOperationError | None = None,
) -> None:

    # Una entrada por producto: stock anterior / nuevo
    changes = {
        f"stock:{product_id}": values
        for product_id, values in (result.changes if result else {}).items()
    }

    if result is not None and not result.applied:

        changes["noop"] = {
            "old": None,
            "new": "reintento sin cambios",
        }

    if error is not None:

        changes["error"] = {
            "old": None,
            "new": f"{error.detail} ({error.product_id})",
        }

    audit_event(
        action=action,
        resource="order",
        resource_id=payload.order_id,
        actor_id=INTERNAL_ACTOR,
        changes=changes,
        outcome="failure" if error is not None else "success",
    )


def _publish_stock(
    reason: str,
    payload: StockOperationRequest,
    result: StockOperationResult,
) -> None:

    # Solo si hubo cambio real (no en reintentos no-op) y
    # después del commit: los clientes WebSocket ven el
    # stock ya confirmado. No bloquea la respuesta HTTP.
    if not result.applied:

        return

    publish_stock_update(
        reason,
        [
            (
                product_id,
                result.skus.get(product_id, ""),
                result.stock[product_id],
            )
            for product_id in result.changes
        ],
        order_id=payload.order_id,
    )


def _stock_response(
    payload: StockOperationRequest,
    result: StockOperationResult,
) -> StockOperationResponse:

    # Mismo orden de items que la petición
    return StockOperationResponse(
        order_id=payload.order_id,
        items=[
            StockItemResult(
                product_id=item.product_id,
                stock=result.stock[item.product_id],
            )
            for item in payload.items
        ],
    )


def _stock_error_response(
    error: StockOperationError,
) -> JSONResponse:

    return JSONResponse(
        status_code=error.status_code,
        content={
            "detail": error.detail,
            "product_id": str(error.product_id),
        },
    )


# ============================================================
# RESERVAR STOCK (descuento real al crear la orden)
#
# Todo o nada; idempotente por order_id.
# 422 producto no disponible / 409 stock insuficiente
# ============================================================


@router.post(
    "/stock/reserve",
    response_model=StockOperationResponse,
)
def reserve_stock_endpoint(
    payload: StockOperationRequest,
    db: Session = Depends(get_db),
):

    try:

        result = reserve_stock(
            db,
            payload.order_id,
            payload.items,
        )

    except StockOperationError as error:

        _audit_stock("stock.reserve", payload, error=error)

        return _stock_error_response(error)

    _audit_stock("stock.reserve", payload, result=result)

    _publish_stock(REASON_ORDER_RESERVE, payload, result)

    return _stock_response(payload, result)


# ============================================================
# LIBERAR STOCK (orden fallida o CANCELADA)
#
# Solo devuelve lo reservado por la orden y una sola vez.
# ============================================================


@router.post(
    "/stock/release",
    response_model=StockOperationResponse,
)
def release_stock_endpoint(
    payload: StockOperationRequest,
    db: Session = Depends(get_db),
):

    try:

        result = release_stock(
            db,
            payload.order_id,
            payload.items,
        )

    except StockOperationError as error:

        _audit_stock("stock.release", payload, error=error)

        return _stock_error_response(error)

    _audit_stock("stock.release", payload, result=result)

    _publish_stock(REASON_ORDER_RELEASE, payload, result)

    return _stock_response(payload, result)


# ============================================================
# LISTAR REFERENCIAS (sincronización de products_ref)
#
# Todos los productos (incluidos eliminados lógicos con
# estado=false), orden estable por id. Declarado antes de
# "/{product_id}" para que no lo capture esa ruta.
# ============================================================


@router.get(
    "",
    response_model=ProductReferencePage,
)
def list_internal_products_endpoint(
    page: int = Query(
        1,
        ge=1,
    ),
    limit: int = Query(
        500,
        ge=1,
        le=500,
    ),
    db: Session = Depends(get_db),
):

    items, total = get_product_references(
        db,
        skip=(page - 1) * limit,
        limit=limit,
    )

    return ProductReferencePage(
        items=items,
        total=total,
        page=page,
        limit=limit,
    )


# ============================================================
# VALIDAR PRODUCTO (precio, stock, estado)
# ============================================================


@router.get(
    "/{product_id}",
    response_model=ProductInternalRead,
)
def get_internal_product_endpoint(
    product_id: UUID,
    db: Session = Depends(get_db),
):

    db_obj = get_product(
        db,
        product_id,
    )

    if not db_obj:

        raise HTTPException(
            status_code=404,
            detail=("Producto no encontrado"),
        )

    return db_obj
