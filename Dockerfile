FROM python:3.13-slim
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY cloud_app.py art_backend.py cloud_sync.py cloud_art.py cloud_share.py cloud_memories.py ./
COPY web/ ./web/
USER 65532:65532
CMD ["sh", "-c", "exec gunicorn --bind 0.0.0.0:${PORT:-8080} --workers 1 --threads 8 --timeout 360 cloud_app:app"]
