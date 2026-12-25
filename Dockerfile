# Playlist Scope engine + web app in one container, for running off the PC.
# Speech-to-text runs in the cloud (Gemini, Groq), so no GPU is needed.
#
#   docker build -t playlist-scope .
#   docker run -d -p 8775:8775 -v ps-data:/data \
#     -e PS_ACCESS_TOKEN=<long random text> -e PS_PUBLIC_HOST=<your.domain> \
#     -e GEMINI_API_KEY=... -e GROQ_API_KEY=... playlist-scope

FROM node:22-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY index.html vite.config.js tailwind.config.js postcss.config.js ./
COPY src ./src
COPY public ./public
# offline notes (src/lib/offlineStudy.js) bundle some of the engine's own files as text (?raw)
COPY engine/*.py engine/*.css engine/*.js engine/*.json ./engine/
RUN npx vite build

FROM python:3.13-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg nodejs aria2 ca-certificates \
    && apt-get clean && find /var/lib/apt/lists -type f -delete
WORKDIR /srv
COPY engine/requirements-cloud.txt engine/
RUN pip install --no-cache-dir -r engine/requirements-cloud.txt
COPY engine ./engine
COPY --from=web /app/dist ./dist
ENV PS_HOST=0.0.0.0 \
    PS_PORT=8775 \
    PS_DATA_DIR=/data \
    PS_DOWNLOAD_DIR=/data/downloads \
    PYTHONUNBUFFERED=1
VOLUME /data
EXPOSE 8775
CMD ["python", "engine/server.py"]
