# SocialHub 一体化镜像：FastAPI 后端 + 静态前端（由启动脚本聚合）
FROM python:3.11-slim

WORKDIR /srv

COPY backend/requirements.txt backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt

COPY backend backend
COPY frontend/dist frontend/dist

COPY deploy/start.sh deploy/start.sh
RUN chmod +x deploy/start.sh

ENV SOCIAL_PORT=8800
RUN mkdir -p /srv/data
EXPOSE 8800

CMD ["deploy/start.sh"]
