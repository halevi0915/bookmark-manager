FROM python:3.12-slim

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

# Reference only. The intended deployment is running directly on the host so
# that /api/server-info reports REAL host metrics (see README). Inside a
# container, psutil reads the container's view, not the host, unless you bind
# the host /proc and grant privileges.
#
# A container must bind 0.0.0.0 to be reachable from outside itself, so this
# overrides the APP_HOST default of 127.0.0.1 used by the host-run path.
EXPOSE 8000

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
