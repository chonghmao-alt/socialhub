#!/usr/bin/env python3
# -*- coding: utf-8 -*-

"""SocialHub 独立服务入口

自托管社交内容工作室：人设/账号/草稿/图卡/选题规划/发布留档。
"""

import logging
import mimetypes
import os
import pathlib

from fastapi import FastAPI
from sqlalchemy import inspect, text
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from .database import Base, engine
from .models import *  # noqa: F401,F403 - 确保模型注册到 Base.metadata
from .api import MEDIA_DIR, router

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

# 容器内 Python 的 mimetypes 不一定认识 woff2（会回 application/octet-stream），
# 显式注册，避免浏览器对 @font-face 的 MIME 挑剔导致字体加载失败
mimetypes.add_type('font/woff2', '.woff2')
mimetypes.add_type('font/woff', '.woff')

# 前端静态托管（/social/* → frontend/dist，SPA 单页无路由，html=True 即可）
# 容器内路径 /srv/frontend/dist；本地开发 backend/../frontend/dist 同样成立
_DIST = pathlib.Path(__file__).resolve().parents[2] / 'frontend' / 'dist'
if _DIST.is_dir():
    app.mount('/social', StaticFiles(directory=str(_DIST), html=True), name='frontend')


@app.on_event('startup')
def on_startup() -> None:
    """建表并为既有帖子表补充笔记类型、媒体与图卡配置字段。"""
    Base.metadata.create_all(bind=engine)
    columns = {column['name'] for column in inspect(engine).get_columns('social_posts')}
    with engine.begin() as connection:
        if 'note_type' not in columns:
            connection.execute(text(
                "ALTER TABLE social_posts ADD COLUMN note_type VARCHAR(24) NOT NULL DEFAULT 'image_text'"
            ))
        if 'media_assets' not in columns:
            connection.execute(text(
                'ALTER TABLE social_posts ADD COLUMN media_assets TEXT'
            ))
        if 'card_config' not in columns:
            connection.execute(text(
                'ALTER TABLE social_posts ADD COLUMN card_config TEXT'
            ))
        if 'pillar_seq' not in columns:
            connection.execute(text(
                'ALTER TABLE social_posts ADD COLUMN pillar_seq INTEGER'
            ))
            # 存量回填：已有分类的帖子按 (账号, 分类) 分组、id 顺序编号
            connection.execute(text(
                "WITH ranked AS ("
                "  SELECT id, ROW_NUMBER() OVER (PARTITION BY persona_id, pillar ORDER BY id) AS rn"
                "  FROM social_posts WHERE pillar IS NOT NULL AND pillar != ''"
                ") UPDATE social_posts SET pillar_seq = ranked.rn FROM ranked"
                " WHERE social_posts.id = ranked.id"
            ))
    MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    if not os.getenv('SOCIAL_AUTH_TOKEN'):
        logging.getLogger(__name__).warning(
            'SOCIAL_AUTH_TOKEN 未配置，运行于无认证开发模式'
        )


@app.get('/api/health')
def health() -> dict:
    return {'status': 'ok', 'service': 'socialhub'}
