FROM python:3.12-slim

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY worker.py ./

ENV ESEEVIEW_URL=http://127.0.0.1:3000
ENV GO2RTC_URL=http://127.0.0.1:1984
ENV DATA_DIR=/data
ENV POLL_INTERVAL_SEC=1.5
ENV MOTION_THRESHOLD=0.025

EXPOSE 8000

CMD ["uvicorn", "worker:app", "--host", "0.0.0.0", "--port", "8000"]
