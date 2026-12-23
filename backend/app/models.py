#!/usr/bin/env python3
# -*- coding: utf-8 -*-

"""社交分享模块（Social Hub）数据模型

人设一等公民 + 多平台发帖记录 + 选题规划。
表由 database.py 的 Base.metadata.create_all 自动创建。
"""

import json
from datetime import datetime

from sqlalchemy import (
    BIGINT, Boolean, Column, Date, DateTime, ForeignKey, Integer,
    String, Text,
)
from sqlalchemy import BigInteger

# BIGINT 主键：PostgreSQL 用 BIGSERIAL，SQLite 回退 INTEGER 以支持自增
PK_TYPE = BigInteger().with_variant(Integer, 'sqlite')

from .database import Base


def _json_loads(value, default):
    """安全解析 JSON 文本字段"""
    if not value:
        return default
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return default


class SocialPlatform(Base):
    """平台字典: 小红书 / Reddit 等"""

    __tablename__ = 'social_platforms'

    id = Column(PK_TYPE, primary_key=True, autoincrement=True)
    code = Column(String(32), nullable=False, unique=True, comment='平台代码: xhs / reddit')
    name = Column(String(64), nullable=False, comment='平台名称')
    publish_mode = Column(
        String(16), nullable=False, default='manual',
        comment='发布方式: api=官方API直连 / manual=人工辅助(复制+回填)',
    )
    publish_constraints = Column(Text, comment='平台约束 JSON: 标题长度/图片要求/推广比例等')
    enabled = Column(Boolean, nullable=False, default=True)
    created_at = Column(DateTime, nullable=False, default=datetime.now)

    def to_dict(self) -> dict:
        return {
            'id': self.id,
            'code': self.code,
            'name': self.name,
            'publish_mode': self.publish_mode,
            'publish_constraints': _json_loads(self.publish_constraints, {}),
            'enabled': self.enabled,
        }


class SocialAccount(Base):
    """平台账号"""

    __tablename__ = 'social_accounts'

    id = Column(PK_TYPE, primary_key=True, autoincrement=True)
    platform_id = Column(BIGINT, ForeignKey('social_platforms.id'), nullable=False)
    nickname = Column(String(120), nullable=False, comment='账号昵称')
    status = Column(String(16), nullable=False, default='active', comment='active / paused')
    credentials_ref = Column(String(255), comment='凭据引用（加密存储或密钥名）')
    notes = Column(Text, comment='备注')
    created_at = Column(DateTime, nullable=False, default=datetime.now)
    updated_at = Column(DateTime, nullable=False, default=datetime.now, onupdate=datetime.now)

    def to_dict(self) -> dict:
        return {
            'id': self.id,
            'platform_id': self.platform_id,
            'nickname': self.nickname,
            'status': self.status,
            'notes': self.notes,
            'created_at': self.created_at.isoformat() if self.created_at else None,
            'updated_at': self.updated_at.isoformat() if self.updated_at else None,
        }


class SocialPersona(Base):
    """人设（核心）: 定位/语言/语气/红线词/内容支柱，绑定账号"""

    __tablename__ = 'social_personas'

    id = Column(PK_TYPE, primary_key=True, autoincrement=True)
    account_id = Column(BIGINT, ForeignKey('social_accounts.id'), nullable=False)
    name = Column(String(120), nullable=False, comment='人设名称')
    positioning = Column(Text, comment='人设定位（一句话）')
    language = Column(String(8), nullable=False, default='zh', comment='内容语言: zh / en')
    tone_prompt = Column(Text, comment='语气风格 prompt，生成时拼装进 system prompt')
    taboo_words = Column(Text, comment='红线词库 JSON 数组')
    disclaimer = Column(Text, comment='固定免责声明，生成后自动追加')
    content_pillars = Column(Text, comment='内容支柱 JSON: [{name, ratio}]')
    bio = Column(Text, comment='账号简介模板')
    enabled = Column(Boolean, nullable=False, default=True)
    created_at = Column(DateTime, nullable=False, default=datetime.now)
    updated_at = Column(DateTime, nullable=False, default=datetime.now, onupdate=datetime.now)

    def to_dict(self) -> dict:
        return {
            'id': self.id,
            'account_id': self.account_id,
            'name': self.name,
            'positioning': self.positioning,
            'language': self.language,
            'tone_prompt': self.tone_prompt,
            'taboo_words': _json_loads(self.taboo_words, []),
            'disclaimer': self.disclaimer,
            'content_pillars': _json_loads(self.content_pillars, []),
            'bio': self.bio,
            'enabled': self.enabled,
            'created_at': self.created_at.isoformat() if self.created_at else None,
            'updated_at': self.updated_at.isoformat() if self.updated_at else None,
        }


class SocialPost(Base):
    """帖子主表: 草稿 -> 已排期 -> 已发布 -> 归档"""

    __tablename__ = 'social_posts'

    STATUS_DRAFT = 'draft'
    STATUS_SCHEDULED = 'scheduled'
    STATUS_PUBLISHED = 'published'
    STATUS_ARCHIVED = 'archived'

    id = Column(PK_TYPE, primary_key=True, autoincrement=True)
    persona_id = Column(BIGINT, ForeignKey('social_personas.id'), nullable=False)
    plan_item_id = Column(BIGINT, ForeignKey('social_plan_items.id'), comment='来源选题')
    title = Column(String(255), nullable=False, default='')
    note_type = Column(String(24), nullable=False, default='image_text', comment='video / image_text / long_text')
    body = Column(Text, nullable=False, default='')
    caption = Column(Text, comment='发布文案：粘贴到平台笔记正文的总结版（AI 生成或手写，与图卡内容互补）')
    tags = Column(Text, comment='标签 JSON 数组')
    media_assets = Column(Text, comment='媒体附件 JSON 数组')
    card_config = Column(Text, comment='图卡与排版配置 JSON')
    cover_note = Column(String(500), comment='封面建议')
    pillar = Column(String(64), comment='所属内容支柱')
    pillar_seq = Column(Integer, comment='同账号同分类下的文章序号（按保存顺序递增，不复用）')
    source = Column(String(16), nullable=False, default='manual', comment='manual / ai / data')
    status = Column(String(16), nullable=False, default=STATUS_DRAFT)
    scheduled_at = Column(DateTime, comment='计划发布时间')
    taboo_hits = Column(Text, comment='最近一次红线词命中 JSON 数组')
    version = Column(Integer, nullable=False, default=1)
    created_at = Column(DateTime, nullable=False, default=datetime.now)
    updated_at = Column(DateTime, nullable=False, default=datetime.now, onupdate=datetime.now)

    def to_dict(self) -> dict:
        return {
            'id': self.id,
            'persona_id': self.persona_id,
            'plan_item_id': self.plan_item_id,
            'title': self.title,
            'note_type': self.note_type or 'image_text',
            'body': self.body,
            'caption': self.caption,
            'tags': _json_loads(self.tags, []),
            'media_assets': _json_loads(self.media_assets, []),
            'card_config': _json_loads(self.card_config, None),
            'cover_note': self.cover_note,
            'pillar': self.pillar,
            'pillar_seq': self.pillar_seq,
            'source': self.source,
            'status': self.status,
            'scheduled_at': self.scheduled_at.isoformat() if self.scheduled_at else None,
            'taboo_hits': _json_loads(self.taboo_hits, []),
            'version': self.version,
            'created_at': self.created_at.isoformat() if self.created_at else None,
            'updated_at': self.updated_at.isoformat() if self.updated_at else None,
        }


class SocialPublishRecord(Base):
    """发布记录: 一条帖子在某个平台的发布留档"""

    __tablename__ = 'social_publish_records'

    id = Column(PK_TYPE, primary_key=True, autoincrement=True)
    post_id = Column(BIGINT, ForeignKey('social_posts.id'), nullable=False)
    platform_id = Column(BIGINT, ForeignKey('social_platforms.id'), nullable=False)
    mode = Column(String(16), nullable=False, default='manual', comment='api / manual')
    status = Column(String(16), nullable=False, default='pending', comment='pending / published / failed')
    platform_url = Column(String(500), comment='平台帖子链接（人工回填）')
    published_at = Column(DateTime, comment='实际发布时间')
    notes = Column(Text, comment='备注')
    metrics = Column(Text, comment='表现数据 JSON: {views, likes, collects, comments}')
    created_at = Column(DateTime, nullable=False, default=datetime.now)
    updated_at = Column(DateTime, nullable=False, default=datetime.now, onupdate=datetime.now)

    def to_dict(self) -> dict:
        return {
            'id': self.id,
            'post_id': self.post_id,
            'platform_id': self.platform_id,
            'mode': self.mode,
            'status': self.status,
            'platform_url': self.platform_url,
            'published_at': self.published_at.isoformat() if self.published_at else None,
            'notes': self.notes,
            'metrics': _json_loads(self.metrics, {}),
            'created_at': self.created_at.isoformat() if self.created_at else None,
            'updated_at': self.updated_at.isoformat() if self.updated_at else None,
        }


class SocialContentPlan(Base):
    """发帖规划（分组）: 一个规划 = 人设 × 周期，选题挂靠其下

    例:「2026-10 小红书月度规划」。按分组批量生成/修改/查看。
    """

    __tablename__ = 'social_content_plans'

    id = Column(PK_TYPE, primary_key=True, autoincrement=True)
    persona_id = Column(BIGINT, ForeignKey('social_personas.id'), nullable=False)
    name = Column(String(120), nullable=False, comment='规划名称, 如: 2026-10 月度规划')
    period_start = Column(Date, nullable=False, comment='周期开始')
    period_end = Column(Date, nullable=False, comment='周期结束')
    status = Column(
        String(16), nullable=False, default='active',
        comment='active=进行中 / completed=已完成 / archived=已归档',
    )
    notes = Column(Text, comment='备注')
    created_at = Column(DateTime, nullable=False, default=datetime.now)
    updated_at = Column(DateTime, nullable=False, default=datetime.now, onupdate=datetime.now)

    def to_dict(self) -> dict:
        return {
            'id': self.id,
            'persona_id': self.persona_id,
            'name': self.name,
            'period_start': self.period_start.isoformat() if self.period_start else None,
            'period_end': self.period_end.isoformat() if self.period_end else None,
            'status': self.status,
            'notes': self.notes,
            'created_at': self.created_at.isoformat() if self.created_at else None,
            'updated_at': self.updated_at.isoformat() if self.updated_at else None,
        }


class SocialPlanItem(Base):
    """选题规划条目"""

    __tablename__ = 'social_plan_items'

    id = Column(PK_TYPE, primary_key=True, autoincrement=True)
    persona_id = Column(BIGINT, ForeignKey('social_personas.id'), nullable=False)
    # 挂靠的规划分组（可为空 = 散装选题，向后兼容旧数据）
    plan_id = Column(BIGINT, ForeignKey('social_content_plans.id'), comment='所属规划分组')
    topic = Column(String(255), nullable=False, comment='选题')
    pillar = Column(String(64), comment='所属内容支柱')
    planned_date = Column(Date, nullable=False, comment='计划发布日期')
    status = Column(
        String(16), nullable=False, default='planned',
        comment='planned / drafted / done / skipped',
    )
    # 不加外键，避免与 social_posts.plan_item_id 形成循环依赖
    post_id = Column(BIGINT, comment='已生成的帖子')
    created_at = Column(DateTime, nullable=False, default=datetime.now)

    def to_dict(self) -> dict:
        return {
            'id': self.id,
            'persona_id': self.persona_id,
            'plan_id': self.plan_id,
            'topic': self.topic,
            'pillar': self.pillar,
            'planned_date': self.planned_date.isoformat() if self.planned_date else None,
            'status': self.status,
            'post_id': self.post_id,
            'created_at': self.created_at.isoformat() if self.created_at else None,
        }


class SocialTradeReview(Base):
    """交易复盘快照：某篇 trade_review 帖子对应的周交易数据。

    快照必须冻结：周报是「那一周」的记录，不能随行情变动；上游不可达时
    草稿仍可编辑；复盘内容可追溯。同一帖子只保留一份，重新生成即覆盖。
    """

    __tablename__ = 'social_trade_reviews'

    id = Column(PK_TYPE, primary_key=True, autoincrement=True)
    post_id = Column(BIGINT, ForeignKey('social_posts.id', ondelete='CASCADE'), nullable=False, unique=True)
    week_start = Column(Date, nullable=False, comment='统计周周一')
    week_end = Column(Date, nullable=False, comment='统计周周日')
    payload = Column(Text, nullable=False, comment='上游返回的聚合数据 JSON（含标的名称/分标的盈亏，不含行权价/到期日/成交价）')
    source_url = Column(String(255), comment='数据来源端点')
    generated_at = Column(DateTime, comment='上游数据生成时间')
    created_at = Column(DateTime, nullable=False, default=datetime.now)
    updated_at = Column(DateTime, nullable=False, default=datetime.now, onupdate=datetime.now)

    def to_dict(self) -> dict:
        return {
            'id': self.id,
            'post_id': self.post_id,
            'week_start': self.week_start.isoformat() if self.week_start else None,
            'week_end': self.week_end.isoformat() if self.week_end else None,
            'payload': _json_loads(self.payload, {}),
            'source_url': self.source_url,
            'generated_at': self.generated_at.isoformat() if self.generated_at else None,
            'created_at': self.created_at.isoformat() if self.created_at else None,
            'updated_at': self.updated_at.isoformat() if self.updated_at else None,
        }


class SocialTradeDefault(Base):
    """交易复盘默认配置（单行表，id=1）。

    记住最近一次满意的 trade_review 配置（persona / tags / 图卡配置），
    新建交易复盘帖时自动套用，省去每周重选。source_post_id 记录配置
    从哪篇帖子复制而来，便于追溯。
    """

    __tablename__ = 'social_trade_defaults'

    id = Column(PK_TYPE, primary_key=True, autoincrement=True)
    persona_id = Column(BIGINT, nullable=True, comment='默认 persona')
    tags = Column(Text, comment='默认标签 JSON 数组')
    card_config = Column(Text, comment='默认图卡配置 JSON（generate_cards/theme/template 等）')
    source_post_id = Column(BIGINT, comment='配置来源帖子（复制自哪篇）')
    updated_at = Column(DateTime, nullable=False, default=datetime.now, onupdate=datetime.now)

    def to_dict(self) -> dict:
        return {
            'id': self.id,
            'persona_id': self.persona_id,
            'tags': _json_loads(self.tags, []),
            'card_config': _json_loads(self.card_config, {}),
            'source_post_id': self.source_post_id,
            'updated_at': self.updated_at.isoformat() if self.updated_at else None,
        }
