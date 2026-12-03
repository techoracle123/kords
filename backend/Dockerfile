FROM python:3.11-slim

ARG INSTALL_NEURAL_MODELS=0

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    SOUNDBIRDY_TEMP_DIR=/tmp/soundbirdy_jobs \
    SOUNDBIRDY_RETENTION_SECONDS=3600 \
    MALLOC_ARENA_MAX=2

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    libsndfile1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /srv/backend

COPY requirements.txt requirements-gpu.txt ./
RUN pip install --no-cache-dir --upgrade pip && \
    if [ "$INSTALL_NEURAL_MODELS" = "1" ]; then \
        pip install --no-cache-dir -r requirements-gpu.txt && \
        python -c "import demucs.pretrained; demucs.pretrained.get_model('htdemucs')" && \
        python -c "from faster_whisper import WhisperModel; WhisperModel('base', device='cpu', compute_type='int8')"; \
    else \
        pip install --no-cache-dir -r requirements.txt; \
    fi

COPY app ./app

EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
