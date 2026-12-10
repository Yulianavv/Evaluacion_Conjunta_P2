import logging
import os
import sys


# ============================================================
# MIGRACIÓN ONE-SHOT (CWE-250)
#
# Uso:  python -m app.db.migrate
#
# Se ejecuta UNA vez, en un contenedor separado, con el rol
# DUEÑO del esquema (permiso CREATE). Crea las tablas
# (incluye stock_movements y todos los CHECK / UNIQUE) y,
# si ENABLE_SEED=true, ejecuta la siembra idempotente.
#
# La API corre después con un rol solo DML
# (SELECT / INSERT / UPDATE / DELETE) y DB_INIT_SCHEMA=false.
#
# Código de salida: 0 = OK, 1 = error.
# ============================================================


# ============================================================
# Variables que solo usa la API
#
# Settings exige USER_SERVICE_URL e INTERNAL_API_KEY para que
# la API nunca arranque sin ellas. La migración no las usa,
# así que se asignan valores ficticios SOLO si no existen,
# ANTES de importar settings. Nunca llegan a la API: cada
# contenedor tiene su propio entorno.
# ============================================================

os.environ.setdefault(
    "USER_SERVICE_URL",
    "http://unused-by-migrate.invalid",
)

os.environ.setdefault(
    "INTERNAL_API_KEY",
    "unused-by-migrate-" + "x" * 32,
)


from app.core.audit import configure_logging  # noqa: E402
from app.core.config import settings  # noqa: E402
from app.db.init_db import init_db, missing_tables  # noqa: E402
from app.db.seed import seed_database  # noqa: E402


logger = logging.getLogger("app.db.migrate")


def main() -> int:

    configure_logging()

    try:

        # ========================================
        # Esquema (DDL)
        # ========================================

        logger.info(
            "Creando esquema de %s como rol dueño...",
            settings.DB_NAME,
        )

        init_db()

        missing = missing_tables()

        if missing:

            logger.error(
                "Tablas no creadas: %s",
                ", ".join(missing),
            )

            return 1

        logger.info("Esquema listo")

        # ========================================
        # Siembra idempotente (DML)
        # ========================================

        if settings.ENABLE_SEED:

            seed_database()

        else:

            logger.info("ENABLE_SEED=false: se omite la siembra")

    except Exception as error:

        # Solo el tipo de error; el detalle (SQL, host)
        # queda en DEBUG (CWE-209)
        logger.error(
            "Migración fallida (%s)",
            type(error).__name__,
        )

        logger.debug(
            "Detalle del error de migración",
            exc_info=True,
        )

        return 1

    logger.info("Migración completada")

    return 0


if __name__ == "__main__":
    sys.exit(main())
