FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    TZ=Asia/Kolkata \
    FIRESTORE_DATABASE_ID=ai-studio-profitbull-159a3a41-f553-4b3a-bcb5-5cabebffbe0c

WORKDIR /app

COPY profitbull_scalping/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

COPY profitbull_scalping ./profitbull_scalping

RUN useradd --create-home --shell /usr/sbin/nologin appuser
USER appuser

CMD ["python3", "-m", "unittest", "discover", "-s", "profitbull_scalping/tests", "-v"]
