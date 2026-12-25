FROM python:3.12-slim

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

# Run via docker-compose.yml (see README). That compose file mounts the host
# /proc, /sys, and / read-only and shares the host PID + network namespaces, so
# /api/server-info reports REAL host metrics from inside this container - not
# the container's own narrow view.
#
# Under host networking (network_mode: host) the uvicorn --host 0.0.0.0 bind is
# expected and acceptable: it binds the host's interfaces (including Tailscale),
# and exposure is governed by the host firewall / Tailscale, consistent with the
# single-user Tailscale-only posture. (The host-run path keeps its own
# APP_HOST=127.0.0.1 default; that is separate from this container entrypoint.)
EXPOSE 8000

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
