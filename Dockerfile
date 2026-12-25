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
EXPOSE 8080

# Container healthcheck: confirm the app is actually SERVING, not merely that
# the process is up. Probes GET / (the HTML shell: 200, no auth, no state) on
# the app port using Python's stdlib urllib - no curl/wget, so the image stays
# slim (python:3.12-slim ships neither). 127.0.0.1:8080 works under both bridge
# and host networking because uvicorn binds 0.0.0.0, which includes loopback.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["python", "-c", "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8080/', timeout=3).status==200 else 1)"]

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8080"]
