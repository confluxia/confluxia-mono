FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 HOME=/tmp
WORKDIR /app
COPY pyproject.toml README.md ./
COPY confluxia_relayer/ confluxia_relayer/
RUN pip install --no-cache-dir .
USER 10001:10001
CMD ["confluxia-relayer"]
