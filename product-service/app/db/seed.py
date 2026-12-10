import logging

from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.session import SessionLocal

from app.models.category import Category
from app.models.product import Product
from app.models.product_category import ProductCategory


logger = logging.getLogger("app.db.seed")


# ============================================================
# CATEGORÍAS
# ============================================================

CATEGORIES = [
    {
        "codigo": "TEC",
        "nombre": "Tecnología",
        "descripcion": "Productos tecnológicos y electrónicos",
        "estado": True,
    },
    {
        "codigo": "PER",
        "nombre": "Periféricos",
        "descripcion": "Dispositivos periféricos para computadoras",
        "estado": True,
    },
    {
        "codigo": "ACC",
        "nombre": "Accesorios",
        "descripcion": "Accesorios tecnológicos",
        "estado": True,
    },
    {
        "codigo": "RED",
        "nombre": "Redes",
        "descripcion": "Equipos y accesorios de conectividad",
        "estado": True,
    },
    {
        "codigo": "ALM",
        "nombre": "Almacenamiento",
        "descripcion": "Dispositivos de almacenamiento de datos",
        "estado": True,
    },
]


# ============================================================
# PRODUCTOS
# ============================================================

PRODUCTS = [
    {
        "sku": "PROD-001",
        "nombre": "Laptop Lenovo ThinkPad",
        "descripcion": "Laptop empresarial con 16 GB RAM y SSD",
        "marca": "Lenovo",
        "precio_venta": Decimal("1200.00"),
        "stock": 10,
        "stock_minimo": 2,
        "estado": True,
    },
    {
        "sku": "PROD-002",
        "nombre": "Mouse Inalámbrico",
        "descripcion": "Mouse inalámbrico ergonómico",
        "marca": "Logitech",
        "precio_venta": Decimal("25.90"),
        "stock": 50,
        "stock_minimo": 5,
        "estado": True,
    },
    {
        "sku": "PROD-003",
        "nombre": "Teclado Mecánico",
        "descripcion": "Teclado mecánico USB",
        "marca": "Redragon",
        "precio_venta": Decimal("65.00"),
        "stock": 30,
        "stock_minimo": 5,
        "estado": True,
    },
    {
        "sku": "PROD-004",
        "nombre": "Router WiFi 6",
        "descripcion": "Router inalámbrico WiFi 6",
        "marca": "TP-Link",
        "precio_venta": Decimal("95.50"),
        "stock": 20,
        "stock_minimo": 3,
        "estado": True,
    },
    {
        "sku": "PROD-005",
        "nombre": "SSD 1TB",
        "descripcion": "Unidad de estado sólido de 1 TB",
        "marca": "Kingston",
        "precio_venta": Decimal("89.99"),
        "stock": 25,
        "stock_minimo": 4,
        "estado": True,
    },
]


# ============================================================
# RELACIONES PRODUCTO - CATEGORÍA
#
# Se trabaja con SKU y código porque son identificadores
# naturales y conocidos antes de generar los UUID.
# ============================================================

PRODUCT_CATEGORIES = [
    {
        "sku": "PROD-001",
        "category_code": "TEC",
    },

    {
        "sku": "PROD-002",
        "category_code": "TEC",
    },
    {
        "sku": "PROD-002",
        "category_code": "PER",
    },
    {
        "sku": "PROD-002",
        "category_code": "ACC",
    },

    {
        "sku": "PROD-003",
        "category_code": "TEC",
    },
    {
        "sku": "PROD-003",
        "category_code": "PER",
    },

    {
        "sku": "PROD-004",
        "category_code": "TEC",
    },
    {
        "sku": "PROD-004",
        "category_code": "RED",
    },

    {
        "sku": "PROD-005",
        "category_code": "TEC",
    },
    {
        "sku": "PROD-005",
        "category_code": "ALM",
    },
]


# ============================================================
# SEED DE CATEGORÍAS
# ============================================================

def seed_categories(
    db: Session,
) -> dict[str, Category]:

    categories: dict[str, Category] = {}

    logger.info("📂 Registrando categorías...")

    for item in CATEGORIES:

        statement = select(Category).where(
            Category.codigo == item["codigo"]
        )

        category = db.scalar(statement)

        if category is None:

            category = Category(
                **item,
            )

            db.add(category)

            db.flush()

            logger.info(
                f"   ✅ Categoría creada: "
                f"{category.codigo} - "
                f"{category.nombre}"
            )

        else:

            logger.info(
                f"   ℹ️ Categoría existente: "
                f"{category.codigo}"
            )

        categories[category.codigo] = category

    db.commit()

    return categories


# ============================================================
# SEED DE PRODUCTOS
# ============================================================

def seed_products(
    db: Session,
) -> dict[str, Product]:

    products: dict[str, Product] = {}

    logger.info("📦 Registrando productos...")

    for item in PRODUCTS:

        statement = select(Product).where(
            Product.sku == item["sku"]
        )

        product = db.scalar(statement)

        if product is None:

            product = Product(
                **item,
            )

            db.add(product)

            db.flush()

            logger.info(
                f"   ✅ Producto creado: "
                f"{product.sku} - "
                f"{product.nombre}"
            )

        else:

            logger.info(
                f"   ℹ️ Producto existente: "
                f"{product.sku}"
            )

        products[product.sku] = product

    db.commit()

    return products


# ============================================================
# SEED PRODUCTO - CATEGORÍA
# ============================================================

def seed_product_categories(
    db: Session,
    products: dict[str, Product],
    categories: dict[str, Category],
) -> None:

    logger.info(
        "🔗 Registrando relaciones "
        "producto-categoría..."
    )

    for relation in PRODUCT_CATEGORIES:

        sku = relation["sku"]

        category_code = relation[
            "category_code"
        ]

        product = products.get(
            sku
        )

        category = categories.get(
            category_code
        )

        if product is None:

            logger.warning(
                f"   ⚠️ Producto no encontrado: "
                f"{sku}"
            )

            continue

        if category is None:

            logger.warning(
                f"   ⚠️ Categoría no encontrada: "
                f"{category_code}"
            )

            continue

        statement = select(
            ProductCategory
        ).where(
            ProductCategory.product_id
            == product.id,

            ProductCategory.category_id
            == category.id,
        )

        product_category = db.scalar(
            statement
        )

        if product_category is None:

            product_category = (
                ProductCategory(
                    product_id=
                        product.id,

                    category_id=
                        category.id,

                    estado=True,
                )
            )

            db.add(
                product_category
            )

            logger.info(
                f"   ✅ {product.sku} "
                f"→ {category.codigo}"
            )

        else:

            # Si ya existe pero estaba
            # desactivada, se reactiva.
            if not product_category.estado:

                product_category.estado = (
                    True
                )

                logger.info(
                    f"   ♻️ Relación reactivada: "
                    f"{product.sku} "
                    f"→ {category.codigo}"
                )

            else:

                logger.info(
                    f"   ℹ️ Relación existente: "
                    f"{product.sku} "
                    f"→ {category.codigo}"
                )

    db.commit()


# ============================================================
# SEED PRINCIPAL
# ============================================================

def seed_database() -> None:

    db = SessionLocal()

    try:

        logger.info(
            "\n"
            "======================================"
        )

        logger.info(
            "🌱 Iniciando siembra de Product Service"
        )

        logger.info(
            "======================================"
        )

        categories = seed_categories(
            db
        )

        products = seed_products(
            db
        )

        seed_product_categories(
            db,
            products,
            categories,
        )

        logger.info(
            "======================================"
        )

        logger.info(
            "✅ Siembra completada correctamente"
        )

        logger.info(
            f"📂 Categorías: "
            f"{len(categories)}"
        )

        logger.info(
            f"📦 Productos: "
            f"{len(products)}"
        )

        logger.info(
            f"🔗 Relaciones configuradas: "
            f"{len(PRODUCT_CATEGORIES)}"
        )

        logger.info(
            "======================================"
            "\n"
        )

    except Exception as error:

        db.rollback()

        # Solo el tipo de error a nivel ERROR;
        # el detalle de la BD (SQL, parámetros,
        # host) queda únicamente en DEBUG (CWE-209)
        logger.error(
            "❌ Error durante la siembra (%s)",
            type(error).__name__,
        )

        logger.debug(
            "Detalle del error de siembra",
            exc_info=True,
        )

        raise

    finally:

        db.close()


# ============================================================
# EJECUCIÓN MANUAL
# ============================================================

if __name__ == "__main__":
    from app.core.audit import configure_logging

    configure_logging()
    seed_database()