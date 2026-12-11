#!/bin/sh
# 启动：uvicorn 后端（8800），前端由外层 nginx 直接服务静态文件
set -e
cd /srv/backend
exec uvicorn app.main:app --host 0.0.0.0 --port "${SOCIAL_PORT}"
