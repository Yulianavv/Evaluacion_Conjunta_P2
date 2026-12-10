FROM python:3.12-slim
WORKDIR /app

ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY app ./app
RUN useradd --system app

USER app
EXPOSE 8000
# Un solo proceso: el gestor de WebSocket es en memoria.
# --ws-max-size: mensajes entrantes > 4 KiB se cierran con 1009
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--ws-max-size", "4096"]
