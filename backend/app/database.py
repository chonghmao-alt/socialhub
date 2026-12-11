#!/usr/bin/env python3
# -*- coding: utf-8 -*-

"""数据库连接与会话管理

DATABASE_URL 优先；未配置时回退本地 SQLite（开发模式）。
表结构由 main.py 启动时 create_all 自动创建（幂等）。
"""

import os

from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, sessionmaker

DATABASE_URL = os.getenv(
    'DATABASE_URL',
    'sqlite:///./socialhub.db',
)

# SQLite 需要 check_same_thread=False 支持多线程访问
_connect_args = {'check_same_thread': False} if DATABASE_URL.startswith('sqlite') else {}

engine = create_engine(
    DATABASE_URL,
    connect_args=_connect_args,
    pool_pre_ping=True,
)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


class Base(DeclarativeBase):
    """SQLAlchemy 2.x 声明基类"""


def get_db():
    """FastAPI 依赖：请求级数据库会话"""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
