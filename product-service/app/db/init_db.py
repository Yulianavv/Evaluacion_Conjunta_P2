from sqlalchemy import text

from app.db.base_class import Base
from app.db.session import engine

from app.models.category import Category
from app.models.product import Product
from app.models.product_category import ProductCategory
from app.models.stock_movement import StockMovement


# ============================================================
# CREACIÓN DEL ESQUEMA (DDL)
#
# Requiere el rol DUEÑO del esquema (permiso CREATE).
# Solo lo ejecuta el contenedor one-shot de migración
# (python -m app.db.migrate) o la API con
# DB_INIT_SCHEMA=true (desarrollo local).
# ============================================================


def init_db() -> None:
    Base.metadata.create_all(
        bind=engine,
    )


# ============================================================
# VERIFICACIÓN DEL ESQUEMA (solo lectura)
#
# Usada por la API cuando corre con el rol DML
# (DB_INIT_SCHEMA=false, CWE-250). information_schema
# solo muestra las tablas sobre las que el rol tiene
# algún privilegio, por lo que una tabla "faltante"
# también delata GRANTs ausentes.
# ============================================================


EXPECTED_TABLES = frozenset(Base.metadata.tables.keys())


def missing_tables() -> list[str]:

    statement = text(
        "SELECT table_name "
        "FROM information_schema.tables "
        "WHERE table_schema = current_schema()"
    )

    with engine.connect() as connection:

        existing = {row[0] for row in connection.execute(statement)}

    return sorted(EXPECTED_TABLES - existing)
