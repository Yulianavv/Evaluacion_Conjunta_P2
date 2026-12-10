from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy import URL

#
# from pydantic_settings import (
# BaseSettings,
# SettingsConfigDict,
# )


class Settings(BaseSettings):

    APP_NAME: str = "product-service"
    APP_VERSION: str = "1.0.0"
    API_V1_STR: str = "/api/v1"

    ENABLE_SEED: bool = False

    # ==========================================
    # Swagger UI en /docs/products (CWE-200)
    #
    # Apagado por defecto: el contrato de la API
    # solo se publica en desarrollo local.
    # ==========================================

    ENABLE_DOCS: bool = False

    # ==========================================
    # Creación del esquema al iniciar la API
    #
    # False (por defecto, CWE-250): la API corre con
    # un rol solo DML y NO ejecuta DDL; el esquema lo
    # crea el contenedor one-shot "python -m
    # app.db.migrate" con el rol dueño. Al iniciar,
    # la API solo verifica que las tablas existan.
    #
    # True: create_all al iniciar (solo desarrollo
    # local con un rol que tenga permiso CREATE).
    # ==========================================

    DB_INIT_SCHEMA: bool = False

    # ==========================================
    # PostgreSQL
    # ==========================================

    DB_HOST: str
    DB_PORT: int
    DB_NAME: str
    DB_USER: str
    DB_PASSWORD: str

    # ==========================================
    # User Service
    # ==========================================

    # Obligatoria: sin valor por defecto para no apuntar
    # por error a un servicio local no confiable
    USER_SERVICE_URL: str = Field(min_length=1)

    USER_SERVICE_AUTH_ME_PATH: str = "/api/v1/auth/me"

    USER_SERVICE_TIMEOUT_SECONDS: float = 3.0

    # ==========================================
    # Endpoints internos (Order Service)
    # ==========================================

    INTERNAL_API_KEY: str = Field(min_length=32)

    # ==========================================
    # WebSocket de stock en tiempo real
    # ==========================================

    # Orígenes de navegador permitidos (CWE-1385).
    # Separados por coma; se comparan sin "/" final.
    WS_ALLOWED_ORIGINS: str = "http://localhost:8080,http://127.0.0.1:8080"

    # Conexiones simultáneas (incluye las que aún no
    # se autentican) para evitar agotamiento (CWE-770)
    WS_MAX_CONNECTIONS: int = Field(default=200, ge=1)

    # Tiempo máximo para enviar el mensaje de auth (CWE-306)
    WS_AUTH_TIMEOUT_SECONDS: float = Field(default=5.0, gt=0)

    # Cierre por inactividad (sin ping del cliente)
    WS_IDLE_TIMEOUT_SECONDS: float = Field(default=300.0, gt=0)

    # Tamaño máximo de un mensaje entrante (CWE-400)
    WS_MAX_MESSAGE_BYTES: int = Field(default=4096, ge=256)

    # Tiempo máximo de envío por cliente: un cliente lento
    # se desconecta y no bloquea el broadcast
    WS_SEND_TIMEOUT_SECONDS: float = Field(default=2.0, gt=0)

    model_config = SettingsConfigDict(
        env_file=".env",
        case_sensitive=True,
    )

    @property
    def DATABASE_URL(self) -> URL:
        return URL.create(
            drivername="postgresql+psycopg",
            username=self.DB_USER,
            password=self.DB_PASSWORD,
            host=self.DB_HOST,
            port=self.DB_PORT,
            database=self.DB_NAME,
        )

    @property
    def WS_ALLOWED_ORIGIN_SET(self) -> frozenset[str]:
        return frozenset(
            origin.strip().rstrip("/").lower()
            for origin in self.WS_ALLOWED_ORIGINS.split(",")
            if origin.strip()
        )


settings = Settings()
