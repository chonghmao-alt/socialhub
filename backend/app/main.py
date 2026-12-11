#!/usr/bin/env python3
# -*- coding: utf-8 -*-

"""SocialHub 独立服务入口

自托管社交内容工作室：人设/账号/草稿/图卡/选题规划/发布留档。
"""

import logging
import os
import pathlib

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from .database import Base, engine
from .models import *  # noqa: F401,F403 - 确保模型注册到 Base.metadata
from .api import router

logging.basicConfig(level=logging.INFO)

app = FastAPI(
    title='SocialHub',
    description='自托管社交内容工作室（小红书/Reddit 等多平台内容规划与发布留档）',
    version='1.0.0',
)

# 本地开发直连（Vite 代理）；同源部署下 CORS 不生效，保留以兼容分离部署
app.add_middleware(
    CORSMiddleware,
    allow_origins=os.getenv('SOCIAL_CORS_ORIGINS', '*').split(','),
    allow_credentials=True,
    allow_methods=['*'],
    allow_headers=['*'],
)

app.include_router(router)

# 前端静态托管（/social/* → frontend/dist，SPA 单页无路由，html=True 即可）
# 容器内路径 /srv/frontend/dist；本地开发 backend/../frontend/dist 同样成立
_DIST = pathlib.Path(__file__).resolve().parents[2] / 'frontend' / 'dist'
if _DIST.is_dir():
    app.mount('/social', StaticFiles(directory=str(_DIST), html=True), name='frontend')


@app.on_event('startup')
def on_startup() -> None:
    """建表（幂等）+ 平台字典播种在首次 API 调用时触发"""
    Base.metadata.create_all(bind=engine)
    if not os.getenv('SOCIAL_AUTH_TOKEN'):
        logging.getLogger(__name__).warning(
            'SOCIAL_AUTH_TOKEN 未配置，运行于无认证开发模式'
        )


@app.get('/api/health')
def health() -> dict:
    return {'status': 'ok', 'service': 'socialhub'}
