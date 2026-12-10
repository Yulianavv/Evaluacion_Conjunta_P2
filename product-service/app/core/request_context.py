import ipaddress
import re

from contextvars import ContextVar
from uuid import uuid4


# ============================================
# Contexto por petición
#
# Se guarda el identificador de la petición
# y la IP del cliente para poder usarlos en
# auditoría, logs y llamadas a otros servicios
# sin tener que pasarlos por parámetro.
# ============================================

request_id_var: ContextVar[str | None] = ContextVar(
    "request_id",
    default=None,
)

client_ip_var: ContextVar[str | None] = ContextVar(
    "client_ip",
    default=None,
)


# Solo se acepta un X-Request-Id "seguro":
# evita inyección en logs (CWE-117) y valores gigantes
REQUEST_ID_PATTERN = re.compile(r"^[A-Za-z0-9._-]{1,64}$")


# ============================================
# Request id
# ============================================


def resolve_request_id(
    incoming: str | None,
) -> str:

    if incoming and REQUEST_ID_PATTERN.fullmatch(incoming):

        return incoming

    return str(uuid4())


# ============================================
# IP del cliente
#
# El servicio está detrás del gateway Traefik,
# que AGREGA la IP real del cliente al final de
# X-Forwarded-For. Las entradas de la izquierda
# las puede falsificar el cliente, por eso se
# toma la entrada más a la derecha.
# ============================================


def resolve_client_ip(
    forwarded_for: str | None,
    direct_host: str | None,
) -> str | None:

    if forwarded_for:

        candidate = forwarded_for.split(",")[-1].strip()

        try:

            return str(ipaddress.ip_address(candidate))

        except ValueError:

            pass

    return direct_host


# ============================================
# Getters
# ============================================


def get_request_id() -> str | None:

    return request_id_var.get()


def get_client_ip() -> str | None:

    return client_ip_var.get()
