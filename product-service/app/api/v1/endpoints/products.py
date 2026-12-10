from uuid import UUID

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    Query,
    status,
)

from sqlalchemy.exc import (
    IntegrityError,
)

from sqlalchemy.orm import Session

from app.api.deps import get_db

from app.core.audit import (
    audit_event,
    diff_changes,
    snapshot,
)

from app.core.stock_events import (
    REASON_PRODUCT_UPDATE,
    publish_stock_update,
)

from app.crud.product import (
    create_product,
    delete_product,
    get_product,
    get_products,
    update_product,
)

from app.schemas.auth import (
    AuthenticatedUser,
)

from app.schemas.product import (
    ProductCreate,
    ProductRead,
    ProductUpdate,
)

from app.security.dependencies import (
    require_roles,
)

from app.security.roles import (
    ADMIN_ONLY,
    PRODUCT_WRITE_ROLES,
    READ_ROLES,
)

router = APIRouter(
    prefix="/products",
    tags=["Products"],
)


# ============================================================
# CREAR
# ADMIN
# ============================================================


@router.post(
    "/",
    response_model=ProductRead,
    status_code=status.HTTP_201_CREATED,
)
def create_product_endpoint(
    payload: ProductCreate,
    current_user: AuthenticatedUser = Depends(require_roles(*PRODUCT_WRITE_ROLES)),
    db: Session = Depends(get_db),
):

    try:

        db_obj = create_product(
            db,
            payload,
        )

    except IntegrityError:

        db.rollback()

        raise HTTPException(
            status_code=409,
            detail=("Ya existe un producto " "con ese SKU"),
        )

    # Auditoría: alta de producto
    audit_event(
        action="product.create",
        resource="product",
        resource_id=db_obj.id,
        actor_id=current_user.userId,
        changes=diff_changes({}, snapshot(db_obj)),
    )

    return db_obj


# ============================================================
# LISTAR
# ADMIN / OPERADOR / CLIENTE
# ============================================================


@router.get(
    "/",
    response_model=list[ProductRead],
)
def list_products_endpoint(
    page: int = Query(
        1,
        ge=1,
    ),
    limit: int = Query(
        20,
        ge=1,
        le=100,
    ),
    _current_user: AuthenticatedUser = Depends(require_roles(*READ_ROLES)),
    db: Session = Depends(get_db),
):

    skip = (page - 1) * limit

    return get_products(
        db,
        skip=skip,
        limit=limit,
    )


# ============================================================
# CONSULTAR
# ADMIN / OPERADOR / CLIENTE
# ============================================================


@router.get(
    "/{product_id}",
    response_model=ProductRead,
)
def get_product_endpoint(
    product_id: UUID,
    _current_user: AuthenticatedUser = Depends(require_roles(*READ_ROLES)),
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


# ============================================================
# ACTUALIZAR
# ADMIN
# ============================================================


@router.patch(
    "/{product_id}",
    response_model=ProductRead,
)
def update_product_endpoint(
    product_id: UUID,
    payload: ProductUpdate,
    current_user: AuthenticatedUser = Depends(require_roles(*PRODUCT_WRITE_ROLES)),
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

    # Valores previos ANTES de modificar (precio, stock, ...)
    old_values = snapshot(db_obj)

    try:

        db_obj = update_product(
            db,
            db_obj,
            payload,
        )

    except IntegrityError:

        db.rollback()

        raise HTTPException(
            status_code=409,
            detail=("Conflicto al actualizar " "el producto"),
        )

    new_values = snapshot(db_obj)

    # Auditoría: solo campos que cambiaron (old / new)
    audit_event(
        action="product.update",
        resource="product",
        resource_id=db_obj.id,
        actor_id=current_user.userId,
        changes=diff_changes(old_values, new_values),
    )

    # WebSocket: solo si cambió el stock o el estado
    # (sin precios ni id del administrador)
    if any(
        old_values.get(field) != new_values.get(field)
        for field in ("stock", "estado")
    ):

        publish_stock_update(
            REASON_PRODUCT_UPDATE,
            [(db_obj.id, db_obj.sku, db_obj.stock)],
        )

    return db_obj


# ============================================================
# ELIMINAR
# SOLO ADMIN
# ============================================================


@router.delete(
    "/{product_id}",
    response_model=ProductRead,
)
def delete_product_endpoint(
    product_id: UUID,
    current_user: AuthenticatedUser = Depends(require_roles(*ADMIN_ONLY)),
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

    old_values = snapshot(db_obj)

    db_obj = delete_product(
        db,
        db_obj,
    )

    # Auditoría: eliminación lógica
    audit_event(
        action="product.delete",
        resource="product",
        resource_id=db_obj.id,
        actor_id=current_user.userId,
        changes=diff_changes(old_values, snapshot(db_obj)),
    )

    return db_obj
