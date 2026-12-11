#!/usr/bin/env python3
# -*- coding: utf-8 -*-

"""简单管理认证

单用户自托管场景：环境变量 SOCIAL_AUTH_TOKEN 配置访问令牌，
前端登录页输入一次存 localStorage，后续请求走 Bearer 头。

- 未配置 SOCIAL_AUTH_TOKEN：开发模式，全部放行（启动时打 WARNING）
- 配置后：所有非 GET 请求必须携带匹配的 Bearer 令牌
"""

import logging
import os
import secrets
from typing import Optional

from fastapi import HTTPException, Request

logger = logging.getLogger(__name__)

AUTH_TOKEN = os.getenv('SOCIAL_AUTH_TOKEN', '')


async def require_admin(request: Request) -> None:
    """写操作门禁依赖（与原 quanterm 版同名，平移零改动）"""
    if not AUTH_TOKEN:
        return
    token: Optional[str] = None
    auth = request.headers.get('Authorization', '')
    if auth.startswith('Bearer '):
        token = auth[7:].strip()
    if not token or not secrets.compare_digest(token, AUTH_TOKEN):
        raise HTTPException(401, '未授权：令牌缺失或不正确')
