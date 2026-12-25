#!/usr/bin/env python3
# -*- coding: utf-8 -*-

"""社交分享模块（Social Hub）API

P0 原型范围:
1. 平台/账号/人设 CRUD（人设一等公民: 语言/语气 prompt/红线词/内容支柱）
2. 帖子草稿 CRUD + 状态机 (draft -> scheduled -> published -> archived)
3. AI 内容生成: OpenAI 兼容接口（SOCIAL_LLM_* 环境变量），未配置时回退模板生成
4. 小红书人工发布闭环: 一键复制内容由前端完成，此模块负责「标记已发 + 回填链接」
5. 选题规划: 按人设内容支柱配比轮换生成周选题（规则版，后续接 LLM）
"""

import json
import logging
import mimetypes
import os
import pathlib
import re
import secrets
import uuid
import zipfile
from datetime import date, datetime, timedelta, timezone
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from .database import get_db
from .models import (
    SocialAccount,
    SocialContentPlan,
    SocialPersona,
    SocialPlanItem,
    SocialPlatform,
    SocialPost,
    SocialPublishRecord,
    SocialTradeDefault,
    SocialTradeReview,
)
from .auth import AUTH_TOKEN, require_admin

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/social", tags=["社交分享"])


def _resolve_media_dir() -> pathlib.Path:
    configured = os.getenv('SOCIAL_MEDIA_DIR')
    if configured:
        return pathlib.Path(configured).expanduser()
    database_url = os.getenv('DATABASE_URL', 'sqlite:///./socialhub.db')
    if database_url.startswith('sqlite:///'):
        database_path = pathlib.Path(database_url.removeprefix('sqlite:///')).expanduser()
        return database_path.resolve().parent / 'media'
    return pathlib.Path('/srv/data/media')


MEDIA_DIR = _resolve_media_dir()
IMAGE_MAX_BYTES = 20 * 1024 * 1024
VIDEO_MAX_BYTES = 300 * 1024 * 1024
MEDIA_EXTENSIONS = {
    '.jpg': ('image', 'image/jpeg'),
    '.jpeg': ('image', 'image/jpeg'),
    '.png': ('image', 'image/png'),
    '.webp': ('image', 'image/webp'),
    '.mp4': ('video', 'video/mp4'),
    '.mov': ('video', 'video/quicktime'),
    '.webm': ('video', 'video/webm'),
}


def _detect_media_format(data: bytes) -> Optional[tuple[str, str, str]]:
    """Return canonical extension/type/MIME from file signature, not its filename."""
    if data.startswith(b'\xff\xd8\xff'):
        return '.jpg', 'image', 'image/jpeg'
    if data.startswith(b'\x89PNG\r\n\x1a\n'):
        return '.png', 'image', 'image/png'
    if data.startswith(b'RIFF') and data[8:12] == b'WEBP':
        return '.webp', 'image', 'image/webp'
    if data[4:8] == b'ftyp':
        brand = data[8:12]
        if brand == b'qt  ':
            return '.mov', 'video', 'video/quicktime'
        if brand in {b'avif', b'avis', b'heic', b'heix', b'hevc', b'hevx', b'mif1', b'msf1'}:
            return None
        return '.mp4', 'video', 'video/mp4'
    if data.startswith(b'\x1a\x45\xdf\xa3'):
        return '.webm', 'video', 'video/webm'
    return None


def _media_path(media_id: str) -> Optional[pathlib.Path]:
    if not re.fullmatch(r'[0-9a-f]{32}', media_id):
        return None
    matches = list(MEDIA_DIR.glob(f'{media_id}.*')) if MEDIA_DIR.is_dir() else []
    return matches[0] if len(matches) == 1 else None


def _serialize_media_assets(note_type: str, assets: List['MediaAssetIn']) -> str:
    media_types = [asset.media_type for asset in assets]
    if note_type == 'video' and (len(media_types) > 1 or any(kind != 'video' for kind in media_types)):
        raise HTTPException(400, '视频笔记仅支持一个视频附件')
    if note_type != 'video' and any(kind != 'image' for kind in media_types):
        raise HTTPException(400, '图文和长文笔记仅支持图片附件')
    if len(media_types) > 18:
        raise HTTPException(400, '图片附件最多 18 张')
    normalized = []
    image_bytes = 0
    for asset in assets:
        path = _media_path(asset.id)
        if path is None or path.stat().st_size != asset.size:
            raise HTTPException(400, f'媒体文件不存在或无效：{asset.name}')
        expected_type, expected_mime = MEDIA_EXTENSIONS.get(path.suffix.lower(), (None, None))
        if asset.media_type != expected_type or asset.mime_type != expected_mime:
            raise HTTPException(400, f'媒体类型与实际文件不匹配：{asset.name}')
        image_bytes += asset.size if asset.media_type == 'image' else 0
        normalized.append(asset.model_dump())
    if image_bytes > 100 * 1024 * 1024:
        raise HTTPException(400, '笔记图片总大小不能超过 100 MB')
    return json.dumps(normalized, ensure_ascii=False)


_CARD_THEMES = {'paper', 'midnight', 'ledger', 'ink'}
_CARD_TEMPLATES = {'basic', 'sticky', 'memo'}
_CARD_FONTS = {'system', 'yozai', 'xiaolai', 'wenkai', 'longcang'}
_CARD_FONT_SCALES = {'sm', 'md', 'lg'}


def _serialize_card_config(config: Optional[dict]) -> Optional[str]:
    """图卡/排版配置：字段白名单 + 长度限制，避免任意结构入库。"""
    if config is None:
        return None
    order = config.get('order')
    if not isinstance(order, list):
        order = []
    order = [item for item in order if isinstance(item, str) and len(item) <= 160][:40]
    normalized = {
        'generate_cards': bool(config.get('generate_cards', True)),
        'theme': config.get('theme') if config.get('theme') in _CARD_THEMES else 'midnight',
        'template': config.get('template') if config.get('template') in _CARD_TEMPLATES else 'basic',
        'font': config.get('font') if config.get('font') in _CARD_FONTS else 'system',
        'font_scale': config.get('font_scale') if config.get('font_scale') in _CARD_FONT_SCALES else 'md',
        'cover_title': str(config.get('cover_title') or '')[:40],
        'cover_sub': str(config.get('cover_sub') or '')[:40],
        'brand': str(config.get('brand') or '')[:120],
        # 封面卡：关掉后第一张直接是正文页（交易周记首屏自带周标签与合计时用）
        'with_cover': bool(config.get('with_cover', True)),
        'with_disclaimer': bool(config.get('with_disclaimer', True)),
        'with_tags_card': bool(config.get('with_tags_card', True)),
        'with_watermark': bool(config.get('with_watermark', True)),
        'order': order,
    }
    return json.dumps(normalized, ensure_ascii=False)


def _cleanup_unreferenced_media(db: Session, media_ids: set[str]) -> None:
    if not media_ids:
        return
    referenced = set()
    for raw_assets in db.query(SocialPost.media_assets).all():
        try:
            assets = json.loads(raw_assets[0] or '[]')
        except (TypeError, ValueError):
            assets = []
        for asset in assets:
            if isinstance(asset, dict) and asset.get('id'):
                referenced.add(asset['id'])
    for media_id in media_ids - referenced:
        path = _media_path(media_id)
        if path:
            path.unlink(missing_ok=True)


# ----------------------------------------------------------------------
# 内置常量
# ----------------------------------------------------------------------

DEFAULT_PLATFORMS = [
    {
        'code': 'xhs',
        'name': '小红书',
        'publish_mode': 'manual',
        'publish_constraints': {
            'title_max_len': 20,
            'cover_required': True,
            'note': '无官方发帖 API，人工复制发布，回填链接',
        },
    },
    {
        'code': 'reddit',
        'name': 'Reddit',
        'publish_mode': 'api',
        'publish_constraints': {
            'format': 'markdown',
            'self_promotion_ratio': 0.1,
            'note': '官方 PRAW API，注意 subreddit 自封禁规则',
        },
    },
]

DEFAULT_TABOO_ZH = ['稳赚', '保底', '躺赚', '包赚', '必赚', '稳赚不赔', '保本保息', '跟买', '带你飞', '荐股']
DEFAULT_TABOO_EN = ['guaranteed', 'risk-free', 'sure thing', 'get rich', 'insider', 'free money']

DISCLAIMER_ZH = '⚠️ 仅为个人交易记录，不构成投资建议。期权风险极高，可能导致全部本金损失。'
DISCLAIMER_EN = 'Not financial advice. Options trading involves substantial risk of loss.'


def _seed_platforms(db: Session) -> None:
    """首次使用时播种平台字典"""
    for item in DEFAULT_PLATFORMS:
        exists = db.query(SocialPlatform).filter_by(code=item['code']).first()
        if not exists:
            db.add(SocialPlatform(
                code=item['code'],
                name=item['name'],
                publish_mode=item['publish_mode'],
                publish_constraints=json.dumps(item['publish_constraints'], ensure_ascii=False),
            ))
    db.commit()


def _check_taboo(persona: SocialPersona, *texts: str) -> List[str]:
    """红线词检测，返回命中词列表"""
    words = []
    if persona.taboo_words:
        try:
            words = json.loads(persona.taboo_words)
        except (TypeError, ValueError):
            words = []
    joined = '\n'.join(t for t in texts if t)
    return [w for w in words if w and w in joined]


# ----------------------------------------------------------------------
# Pydantic 入参
# ----------------------------------------------------------------------

class AccountIn(BaseModel):
    platform_id: int
    nickname: str = Field(..., max_length=120)
    status: str = 'active'
    notes: Optional[str] = None


class PersonaIn(BaseModel):
    account_id: int
    name: str = Field(..., max_length=120)
    positioning: Optional[str] = None
    language: str = 'zh'
    tone_prompt: Optional[str] = None
    taboo_words: List[str] = []
    disclaimer: Optional[str] = None
    content_pillars: List[dict] = []
    bio: Optional[str] = None


class MediaAssetIn(BaseModel):
    id: str = Field(..., pattern=r'^[0-9a-f]{32}$')
    name: str = Field(..., max_length=255)
    media_type: Literal['image', 'video']
    mime_type: str = Field(..., max_length=80)
    size: int = Field(..., ge=0)


class PostIn(BaseModel):
    persona_id: int
    plan_item_id: Optional[int] = None
    title: str = ''
    note_type: Literal['video', 'image_text', 'long_text', 'trade_review'] = 'image_text'
    body: str = ''
    caption: Optional[str] = None
    tags: List[str] = Field(default_factory=list)
    media_assets: List[MediaAssetIn] = Field(default_factory=list)
    card_config: Optional[dict] = None
    cover_note: Optional[str] = None
    pillar: Optional[str] = None
    status: Optional[str] = None
    scheduled_at: Optional[datetime] = None


class GenerateIn(BaseModel):
    persona_id: int
    topic: str = Field(..., description='选题')
    pillar: Optional[str] = None
    plan_item_id: Optional[int] = None


class SummarizeIn(BaseModel):
    persona_id: int
    title: str = ''
    body: str = ''
    tags: List[str] = Field(default_factory=list)


class PublishIn(BaseModel):
    platform_id: Optional[int] = None
    platform_url: Optional[str] = None
    notes: Optional[str] = None


class MetricsIn(BaseModel):
    metrics: dict = {}


class PlanItemIn(BaseModel):
    persona_id: int
    topic: str
    pillar: Optional[str] = None
    planned_date: date
    plan_id: Optional[int] = None


class PlanItemPatchIn(BaseModel):
    topic: Optional[str] = None
    pillar: Optional[str] = None
    planned_date: Optional[date] = None
    status: Optional[str] = None


class ContentPlanIn(BaseModel):
    persona_id: int
    name: str = Field(..., max_length=120)
    period_start: date
    period_end: date
    status: str = 'active'
    notes: Optional[str] = None


class ContentPlanPatchIn(BaseModel):
    name: Optional[str] = None
    period_start: Optional[date] = None
    period_end: Optional[date] = None
    status: Optional[str] = None
    notes: Optional[str] = None


class BatchIdsIn(BaseModel):
    ids: List[int]


class BatchStatusIn(BaseModel):
    ids: List[int]
    status: str


# ----------------------------------------------------------------------
# 平台
# ----------------------------------------------------------------------

@router.get("/platforms")
async def list_platforms(db: Session = Depends(get_db)):
    """平台列表（首次调用自动播种 xhs/reddit）"""
    _seed_platforms(db)
    rows = db.query(SocialPlatform).order_by(SocialPlatform.id).all()
    return {'success': True, 'data': [r.to_dict() for r in rows]}


# ----------------------------------------------------------------------
# 账号
# ----------------------------------------------------------------------

@router.get("/accounts")
async def list_accounts(db: Session = Depends(get_db)):
    rows = db.query(SocialAccount).order_by(SocialAccount.id.desc()).all()
    return {'success': True, 'data': [r.to_dict() for r in rows]}


@router.post("/accounts", dependencies=[Depends(require_admin)])
async def create_account(payload: AccountIn, db: Session = Depends(get_db)):
    if not db.query(SocialPlatform).get(payload.platform_id):
        raise HTTPException(404, '平台不存在')
    acc = SocialAccount(**payload.model_dump())
    db.add(acc)
    db.commit()
    db.refresh(acc)
    return {'success': True, 'data': acc.to_dict()}


@router.patch("/accounts/{account_id}", dependencies=[Depends(require_admin)])
async def update_account(account_id: int, payload: AccountIn, db: Session = Depends(get_db)):
    acc = db.query(SocialAccount).get(account_id)
    if not acc:
        raise HTTPException(404, '账号不存在')
    for k, v in payload.model_dump().items():
        setattr(acc, k, v)
    db.commit()
    return {'success': True, 'data': acc.to_dict()}


@router.delete("/accounts/{account_id}", dependencies=[Depends(require_admin)])
async def delete_account(account_id: int, db: Session = Depends(get_db)):
    acc = db.query(SocialAccount).get(account_id)
    if not acc:
        raise HTTPException(404, '账号不存在')
    if db.query(SocialPersona).filter_by(account_id=account_id).count() > 0:
        raise HTTPException(400, '该账号下存在人设，请先删除人设')
    db.delete(acc)
    db.commit()
    return {'success': True}


# ----------------------------------------------------------------------
# 人设
# ----------------------------------------------------------------------

def _dump_persona(payload: PersonaIn) -> dict:
    data = payload.model_dump()
    data['taboo_words'] = json.dumps(payload.taboo_words, ensure_ascii=False)
    data['content_pillars'] = json.dumps(payload.content_pillars, ensure_ascii=False)
    return data


@router.get("/personas")
async def list_personas(db: Session = Depends(get_db)):
    rows = db.query(SocialPersona).order_by(SocialPersona.id.desc()).all()
    return {'success': True, 'data': [r.to_dict() for r in rows]}


@router.post("/personas", dependencies=[Depends(require_admin)])
async def create_persona(payload: PersonaIn, db: Session = Depends(get_db)):
    if not db.query(SocialAccount).get(payload.account_id):
        raise HTTPException(404, '账号不存在')
    persona = SocialPersona(**_dump_persona(payload))
    db.add(persona)
    db.commit()
    db.refresh(persona)
    return {'success': True, 'data': persona.to_dict()}


@router.patch("/personas/{persona_id}", dependencies=[Depends(require_admin)])
async def update_persona(persona_id: int, payload: PersonaIn, db: Session = Depends(get_db)):
    persona = db.query(SocialPersona).get(persona_id)
    if not persona:
        raise HTTPException(404, '人设不存在')
    for k, v in _dump_persona(payload).items():
        setattr(persona, k, v)
    db.commit()
    return {'success': True, 'data': persona.to_dict()}


@router.delete("/personas/{persona_id}", dependencies=[Depends(require_admin)])
async def delete_persona(persona_id: int, db: Session = Depends(get_db)):
    persona = db.query(SocialPersona).get(persona_id)
    if not persona:
        raise HTTPException(404, '人设不存在')
    db.delete(persona)
    db.commit()
    return {'success': True}


@router.post("/personas/seed-templates", dependencies=[Depends(require_admin)])
async def seed_persona_templates(db: Session = Depends(get_db)):
    """播种预置人设模板：小红书「灯下码农札记」+ Reddit「Wheel Income Log」"""
    _seed_platforms(db)
    created = []

    xhs = db.query(SocialPlatform).filter_by(code='xhs').first()
    reddit = db.query(SocialPlatform).filter_by(code='reddit').first()

    def _ensure(platform, nickname, persona_data):
        acc = db.query(SocialAccount).filter_by(
            platform_id=platform.id, nickname=nickname,
        ).first()
        if not acc:
            acc = SocialAccount(platform_id=platform.id, nickname=nickname)
            db.add(acc)
            db.flush()
        if db.query(SocialPersona).filter_by(account_id=acc.id).count() == 0:
            persona = SocialPersona(account_id=acc.id, **persona_data)
            db.add(persona)
            created.append(persona_data['name'])

    _ensure(xhs, '灯下码农札记', {
        'name': '灯下码农札记',
        'positioning': '写了二十年代码的 40+ 工程师，用真实交易记录期权卖方策略的权利金、被行权与回撤，攒工资之外通往半 FIRE 的第二现金流',
        'language': 'zh',
        'tone_prompt': (
            '工程师视角，讲逻辑讲数据，不喊单；口语化记账风，像和朋友聊天；'
            '克制使用 emoji；多用「收租」「权利金」「被行权」等具象说法；'
            '亏损要写得比盈利更认真；绝不炫耀，绝不给他人操作建议；'
            '沉稳不焦虑不鸡血，接受慢慢变富'
        ),
        'taboo_words': json.dumps(
            DEFAULT_TABOO_ZH + ['躺平', '带单', '卖课'], ensure_ascii=False,
        ),
        'disclaimer': DISCLAIMER_ZH,
        'content_pillars': json.dumps([
            {'name': '月度现金流账单', 'ratio': 30},
            {'name': '真实交易复盘', 'ratio': 30},
            {'name': '亏损、行权与风险', 'ratio': 20},
            {'name': '40+第二收入规划', 'ratio': 20},
        ], ensure_ascii=False),
        'bio': (
            '码农二十年\n'
            'Founder of OptionsOnSpot\n'
            '前海外金融机构 × 大厂工程师\n'
            '白天写代码，闲时做投资，FIRE努力中'
        ),
    })

    _ensure(reddit, 'wheel_income_log (sample)', {
        'name': 'Wheel Income Log',
        'positioning': 'A developer running the Wheel strategy as a side income, sharing real trades',
        'language': 'en',
        'tone_prompt': (
            'Data-driven, matter-of-fact tone; show real numbers including losses; '
            'no hype, no trade calls; suitable for r/thetagang weekly threads'
        ),
        'taboo_words': json.dumps(DEFAULT_TABOO_EN, ensure_ascii=False),
        'disclaimer': DISCLAIMER_EN,
        'content_pillars': json.dumps([
            {'name': 'Monthly income report', 'ratio': 40},
            {'name': 'Trade review', 'ratio': 30},
            {'name': 'Wheel mechanics notes', 'ratio': 30},
        ], ensure_ascii=False),
        'bio': 'Developer selling options premium as a side hustle. Real trades, real numbers.',
    })

    db.commit()
    return {'success': True, 'data': {'created': created}}


# ----------------------------------------------------------------------
# 笔记媒体
# ----------------------------------------------------------------------

@router.post('/media', dependencies=[Depends(require_admin)])
async def upload_media(file: UploadFile = File(...)):
    """上传单张图片或视频素材，按实际文件签名判断格式。"""
    original_name = pathlib.Path(file.filename or 'media').name[:255]
    declared_extension = pathlib.Path(original_name).suffix.lower()
    if declared_extension not in MEDIA_EXTENSIONS:
        raise HTTPException(415, f'文件“{original_name}”的扩展名不受支持，请使用 JPG、PNG、WebP 图片或 MP4、MOV、WebM 视频')
    MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    media_id = uuid.uuid4().hex
    temporary = MEDIA_DIR / f'{media_id}.upload'
    total = 0
    prefix = bytearray()
    try:
        with temporary.open('wb') as output:
            while chunk := await file.read(1024 * 1024):
                total += len(chunk)
                if total > VIDEO_MAX_BYTES:
                    raise HTTPException(413, f'文件“{original_name}”超过 300 MB 上限')
                if len(prefix) < 32:
                    prefix.extend(chunk[:32 - len(prefix)])
                output.write(chunk)
        detected = _detect_media_format(bytes(prefix))
        if detected is None:
            raise HTTPException(
                415,
                f'文件“{original_name}”内容格式无法识别。可能是扩展名与实际格式不符、HEIC/AVIF 等暂不支持的格式，或文件已损坏；请另存为 JPG、PNG 或 WebP 后重试。',
            )
        extension, media_type, mime_type = detected
        max_bytes = VIDEO_MAX_BYTES if media_type == 'video' else IMAGE_MAX_BYTES
        if total > max_bytes:
            raise HTTPException(413, f'文件“{original_name}”超过单个{("视频" if media_type == "video" else "图片")}上限 {max_bytes // (1024 * 1024)} MB')
        destination = MEDIA_DIR / f'{media_id}{extension}'
        temporary.replace(destination)
    except Exception:
        temporary.unlink(missing_ok=True)
        raise
    finally:
        await file.close()
    if declared_extension != extension:
        logger.info('media extension normalized: name=%s declared=%s detected=%s', original_name, declared_extension, extension)
    return {
        'success': True,
        'data': {
            'id': media_id,
            'name': original_name,
            'media_type': media_type,
            'mime_type': mime_type,
            'size': total,
        },
    }


@router.get('/media/{media_id}', dependencies=[Depends(require_admin)])
async def get_media(media_id: str):
    path = _media_path(media_id)
    if path is None:
        raise HTTPException(404, '媒体文件不存在')
    media_info = MEDIA_EXTENSIONS.get(path.suffix.lower())
    if not media_info:
        raise HTTPException(404, '媒体文件类型无效')
    return FileResponse(path, media_type=media_info[1], headers={'Cache-Control': 'private, max-age=3600'})


@router.delete('/media/{media_id}', dependencies=[Depends(require_admin)])
async def delete_media(media_id: str, db: Session = Depends(get_db)):
    if not re.fullmatch(r'[0-9a-f]{32}', media_id):
        raise HTTPException(404, '媒体文件不存在')
    path = _media_path(media_id)
    if path is None:
        return {'success': True}
    _cleanup_unreferenced_media(db, {media_id})
    if path.exists():
        raise HTTPException(409, '媒体已关联到笔记，不能删除')
    return {'success': True}


# ----------------------------------------------------------------------
# 一键发布包：按 分类/编号/时间戳 归档散装素材 + 同名 zip
# 同一篇文章（编号固定）的所有导出版本都落在同一个编号文件夹下，
# 每次导出是里面的一个时间戳版本子目录，多版本不分散。
# ----------------------------------------------------------------------

PUBLISH_DIR = MEDIA_DIR.parent / 'publish'

# 容器时区是 UTC，datetime.now() 会慢 8 小时；用户可见的时间戳统一取北京墙钟。
# 库里 DateTime 列都是 naive，这里返回 naive 的北京时间保持一致。
def _now_cn() -> datetime:
    return datetime.now(timezone(timedelta(hours=8))).replace(tzinfo=None)


def _safe_path_segment(name: str) -> str:
    cleaned = re.sub(r'[\\/:*?"<>|\r\n\t]', '_', (name or '').strip())
    return cleaned[:80] or '未分类'


def _publish_bundle_file(relpath: str) -> Optional[pathlib.Path]:
    """解析发布包内文件相对路径，拒目录穿越。"""
    root = PUBLISH_DIR.resolve()
    target = (root / relpath).resolve()
    if target != root and root not in target.parents:
        return None
    return target if target.is_file() else None


def _publish_token_ok(request: Request, token: Optional[str]) -> bool:
    provided = token
    if not provided:
        auth = request.headers.get('Authorization', '')
        provided = auth[7:].strip() if auth.startswith('Bearer ') else None
    if not AUTH_TOKEN:
        return True
    return bool(provided) and secrets.compare_digest(provided, AUTH_TOKEN)


@router.post('/posts/{post_id}/publish-bundle', dependencies=[Depends(require_admin)])
async def create_publish_bundle(
    post_id: int,
    files: List[UploadFile] = File(...),
    db: Session = Depends(get_db),
):
    """接收按发布顺序命名好的素材，归档到 publish/账号/分类/编号/时间戳/ 并生成同名 zip。"""
    post = db.query(SocialPost).get(post_id)
    if not post:
        raise HTTPException(404, '帖子不存在')
    persona = db.query(SocialPersona).get(post.persona_id)
    account_seg = _safe_path_segment(persona.name if persona else '未命名账号')
    category = _safe_path_segment(post.pillar or '未分类')
    seq = f'{post.pillar_seq:02d}' if post.pillar_seq else f'id{post.id}'
    # 版本子目录：同一编号固定复用；同分钟内重复导出加 -2/-3 后缀避免互相覆盖
    # 时间戳显式用北京时间（UTC+8）：容器时区是 UTC，datetime.now() 会慢 8 小时
    folder = PUBLISH_DIR / account_seg / category / seq
    stamp = _now_cn().strftime('%Y%m%d-%H%M')
    version_dir = folder / stamp
    suffix = 2
    while version_dir.exists():
        version_dir = folder / f'{stamp}-{suffix}'
        suffix += 1
    version_dir.mkdir(parents=True)
    folder = version_dir
    saved: List[str] = []
    try:
        for upload in files:
            name = _safe_path_segment(pathlib.Path(upload.filename or '').name)
            if not name or name.startswith('.'):
                continue
            data = await upload.read()
            if len(data) > VIDEO_MAX_BYTES:
                raise HTTPException(413, f'文件“{name}”超过 300 MB 上限')
            (folder / name).write_bytes(data)
            saved.append(name)
    finally:
        for upload in files:
            await upload.close()
    if not saved:
        raise HTTPException(400, '发布包内容为空')
    zip_name = f'{account_seg}-{category}-{seq}-{folder.name}.zip'
    with zipfile.ZipFile(folder / zip_name, 'w', zipfile.ZIP_STORED) as bundle:
        for name in saved:
            bundle.write(folder / name, arcname=f'{account_seg}/{category}/{seq}/{folder.name}/{name}')
    rel_dir = folder.relative_to(PUBLISH_DIR).as_posix()
    logger.info('publish bundle created: %s (%d files + zip)', folder, len(saved))
    return {'success': True, 'data': {'category': category, 'dir': rel_dir, 'files': saved + [zip_name]}}


@router.get('/publish-bundles/file')
async def get_publish_bundle_file(request: Request, path: str, token: Optional[str] = None):
    """下载发布包内文件；支持 Authorization 头或 ?token= 查询参数（便于手机直接访问）。"""
    if not _publish_token_ok(request, token):
        raise HTTPException(401, '未授权：令牌缺失或不正确')
    target = _publish_bundle_file(path)
    if target is None:
        raise HTTPException(404, '文件不存在')
    mime = mimetypes.guess_type(target.name)[0] or 'application/octet-stream'
    download = 'attachment' if target.suffix.lower() != '.txt' else 'inline'
    return FileResponse(target, media_type=mime, filename=target.name, content_disposition_type=download)


# ----------------------------------------------------------------------
# 帖子
# ----------------------------------------------------------------------

@router.get("/posts")
async def list_posts(
    persona_id: Optional[int] = None,
    status: Optional[str] = None,
    db: Session = Depends(get_db),
):
    q = db.query(SocialPost)
    if persona_id:
        q = q.filter_by(persona_id=persona_id)
    if status:
        q = q.filter_by(status=status)
    rows = q.order_by(SocialPost.updated_at.desc()).limit(200).all()
    return {'success': True, 'data': [r.to_dict() for r in rows]}


def _assign_pillar_seq(db: Session, post: SocialPost, pillar_changed: bool) -> None:
    """按 (账号, 分类) 自动编号：新建或换分类时取 max+1，删除不复用，清空分类则清号。"""
    if not (post.pillar or '').strip():
        post.pillar_seq = None
        return
    if post.pillar_seq is not None and not pillar_changed:
        return
    q = db.query(func.max(SocialPost.pillar_seq)).filter(
        SocialPost.persona_id == post.persona_id,
        SocialPost.pillar == post.pillar,
    )
    if post.id is not None:
        q = q.filter(SocialPost.id != post.id)
    post.pillar_seq = (q.scalar() or 0) + 1


@router.post("/posts", dependencies=[Depends(require_admin)])
async def create_post(payload: PostIn, db: Session = Depends(get_db)):
    persona = db.query(SocialPersona).get(payload.persona_id)
    if not persona:
        raise HTTPException(404, '人设不存在')
    data = payload.model_dump(exclude={'tags', 'media_assets', 'card_config'})
    data['tags'] = json.dumps(payload.tags, ensure_ascii=False)
    data['media_assets'] = _serialize_media_assets(payload.note_type, payload.media_assets)
    data['card_config'] = _serialize_card_config(payload.card_config)
    post = SocialPost(**data)
    post.taboo_hits = json.dumps(
        _check_taboo(persona, post.title, f"{post.body}\n{post.caption or ''}"), ensure_ascii=False,
    )
    _assign_pillar_seq(db, post, pillar_changed=True)
    db.add(post)
    db.commit()
    db.refresh(post)
    return {'success': True, 'data': post.to_dict()}


@router.patch("/posts/{post_id}", dependencies=[Depends(require_admin)])
async def update_post(post_id: int, payload: PostIn, db: Session = Depends(get_db)):
    post = db.query(SocialPost).get(post_id)
    if not post:
        raise HTTPException(404, '帖子不存在')
    try:
        previous_media_ids = {asset.get('id') for asset in json.loads(post.media_assets or '[]') if asset.get('id')}
    except (TypeError, ValueError):
        previous_media_ids = set()
    persona = db.query(SocialPersona).get(payload.persona_id)
    if not persona:
        raise HTTPException(404, '人设不存在')
    data = payload.model_dump(exclude={'tags', 'media_assets', 'card_config'})
    data['tags'] = json.dumps(payload.tags, ensure_ascii=False)
    data['media_assets'] = _serialize_media_assets(payload.note_type, payload.media_assets)
    data['card_config'] = _serialize_card_config(payload.card_config)
    field_set = payload.model_fields_set
    previous_pillar = post.pillar
    for k, v in data.items():
        # 显式传 None 的字段（如清空分类）允许覆盖，避免清空操作被静默丢弃
        if v is not None or k in field_set:
            setattr(post, k, v)
    pillar_changed = 'pillar' in field_set and payload.pillar != previous_pillar
    _assign_pillar_seq(db, post, pillar_changed=pillar_changed)
    post.version = (post.version or 1) + 1
    post.taboo_hits = json.dumps(
        _check_taboo(persona, post.title, f"{post.body}\n{post.caption or ''}"), ensure_ascii=False,
    )
    db.commit()
    new_media_ids = {asset.id for asset in payload.media_assets}
    _cleanup_unreferenced_media(db, previous_media_ids - new_media_ids)
    return {'success': True, 'data': post.to_dict()}


@router.delete("/posts/{post_id}", dependencies=[Depends(require_admin)])
async def delete_post(post_id: int, db: Session = Depends(get_db)):
    post = db.query(SocialPost).get(post_id)
    if not post:
        raise HTTPException(404, '帖子不存在')
    try:
        media_ids = {asset.get('id') for asset in json.loads(post.media_assets or '[]') if asset.get('id')}
    except (TypeError, ValueError):
        media_ids = set()
    db.query(SocialPublishRecord).filter_by(post_id=post_id).delete()
    # SQLite 默认不启用外键级联，交易复盘快照必须显式删除，否则留下孤儿行
    db.query(SocialTradeReview).filter_by(post_id=post_id).delete()
    db.delete(post)
    db.commit()
    _cleanup_unreferenced_media(db, media_ids)
    return {'success': True}


@router.post("/posts/check-taboo", dependencies=[Depends(require_admin)])
async def check_taboo(payload: PostIn, db: Session = Depends(get_db)):
    """保存前红线词预检"""
    persona = db.query(SocialPersona).get(payload.persona_id)
    if not persona:
        raise HTTPException(404, '人设不存在')
    hits = _check_taboo(persona, payload.title, f"{payload.body}\n{payload.caption or ''}")
    return {'success': True, 'data': {'hits': hits, 'passed': len(hits) == 0}}


# ----------------------------------------------------------------------
# AI 内容生成
# ----------------------------------------------------------------------

def _build_generate_prompt(persona: SocialPersona, topic: str, pillar: Optional[str]) -> list:
    """拼装人设化 prompt"""
    pillars = []
    if persona.content_pillars:
        try:
            pillars = json.loads(persona.content_pillars)
        except (TypeError, ValueError):
            pillars = []
    lang_name = '简体中文' if persona.language == 'zh' else 'English'
    platform_hint = (
        '小红书图文笔记（标题不超过20字，正文口语化分段，结尾给3-6个话题标签）'
        if persona.language == 'zh'
        else 'A Reddit post in Markdown (concise title, structured body, suitable for r/thetagang)'
    )
    system = (
        f'You are ghostwriting for a social media persona.\n'
        f'Persona: {persona.name}\n'
        f'Positioning: {persona.positioning or ""}\n'
        f'Language: {lang_name}\n'
        f'Tone: {persona.tone_prompt or ""}\n'
        f'Content pillars: {json.dumps(pillars, ensure_ascii=False)}\n'
        f'Hard rules: never promise returns, never recommend specific trades, '
        f'avoid these words: {persona.taboo_words or "[]"}\n'
        f'Output format: first line is the title (prefix "TITLE: "), '
        f'then the body, then a line of tags (prefix "TAGS: "). '
        f'Do NOT append any disclaimer; it is rendered separately as a risk-notice card.'
    )
    user = f'Platform format: {platform_hint}\nTopic: {topic}\nPillar: {pillar or "auto"}'
    return [
        {'role': 'system', 'content': system},
        {'role': 'user', 'content': user},
    ]


def _parse_llm_output(text: str) -> dict:
    """解析 LLM 输出的 TITLE/TAGS 结构"""
    title, tags, body_lines = '', [], []
    for line in text.splitlines():
        if line.startswith('TITLE:'):
            title = line[6:].strip()
        elif line.startswith('TAGS:'):
            tags = [t.strip().lstrip('#') for t in line[5:].split() if t.strip()]
        else:
            body_lines.append(line)
    return {'title': title, 'body': '\n'.join(body_lines).strip(), 'tags': tags}


async def _call_llm(messages: list) -> Optional[str]:
    """OpenAI 兼容接口；未配置或失败返回 None 走模板兜底"""
    api_key = os.getenv('SOCIAL_LLM_API_KEY')
    if not api_key:
        return None
    base = os.getenv('SOCIAL_LLM_BASE_URL', 'https://api.openai.com/v1')
    model = os.getenv('SOCIAL_LLM_MODEL', 'gpt-4o-mini')
    try:
        import httpx

        async with httpx.AsyncClient(timeout=60) as client:
            resp = await client.post(
                f'{base}/chat/completions',
                headers={'Authorization': f'Bearer {api_key}'},
                json={'model': model, 'messages': messages, 'temperature': 0.7},
            )
            resp.raise_for_status()
            data = resp.json()
            return data['choices'][0]['message']['content']
    except Exception as e:  # noqa: BLE001 - 兜底模板，任何 LLM 故障都不阻断
        logger.warning(f"LLM 生成失败，回退模板: {e}")
        return None


def _template_draft(persona: SocialPersona, topic: str, pillar: Optional[str]) -> dict:
    """无 LLM 时的模板兜底草稿"""
    if persona.language == 'zh':
        title = f'{topic}｜实盘记录'[:20]
        body = (
            f'【{pillar or "实盘记录"}】\n\n'
            f'本期主题：{topic}\n\n'
            '发生了什么：\n（在这里补充事实经过）\n\n'
            '我的处理：\n（在这里补充操作与理由）\n\n'
            '结果与教训：\n（在这里补充数字与反思）\n'
        )
        tags = ['期权', '副业', '实盘记录', 'wheel策略']
    else:
        title = f'{topic} — real trade log'
        body = (
            f'**{pillar or "Trade log"}**\n\n'
            f'Topic: {topic}\n\n'
            'What happened:\n\n'
            'What I did and why:\n\n'
            'Outcome and lessons:\n'
        )
        tags = ['options', 'thetagang', 'wheel']
    return {'title': title, 'body': body, 'tags': tags}


@router.post("/posts/generate", dependencies=[Depends(require_admin)])
async def generate_post(payload: GenerateIn, db: Session = Depends(get_db)):
    """AI 生成草稿：人设 prompt + 选题 -> 新帖子（source=ai），自动追加免责声明"""
    persona = db.query(SocialPersona).get(payload.persona_id)
    if not persona:
        raise HTTPException(404, '人设不存在')

    messages = _build_generate_prompt(persona, payload.topic, payload.pillar)
    llm_text = await _call_llm(messages)
    parsed = _parse_llm_output(llm_text) if llm_text else _template_draft(
        persona, payload.topic, payload.pillar,
    )

    # 免责声明不写入正文：由前端免责卡（card_config.with_disclaimer）单独呈现，
    # 否则正文卡与免责卡会重复，且占用正文分卡预算。
    body = parsed['body']

    post = SocialPost(
        persona_id=persona.id,
        plan_item_id=payload.plan_item_id,
        title=parsed['title'] or payload.topic,
        body=body,
        tags=json.dumps(parsed['tags'], ensure_ascii=False),
        pillar=payload.pillar,
        source='ai' if llm_text else 'data',
        status=SocialPost.STATUS_DRAFT,
    )
    post.taboo_hits = json.dumps(
        _check_taboo(persona, post.title, post.body), ensure_ascii=False,
    )
    _assign_pillar_seq(db, post, pillar_changed=True)
    db.add(post)

    if payload.plan_item_id:
        item = db.query(SocialPlanItem).get(payload.plan_item_id)
        if item:
            item.status = 'drafted'
            item.post_id = post.id

    db.commit()
    db.refresh(post)
    return {
        'success': True,
        'data': post.to_dict(),
        'meta': {'llm_used': llm_text is not None},
    }


def _template_caption(body: str) -> str:
    """无 LLM 时的发布文案兜底：首段起头 + 各段首句，确定性生成"""
    paragraphs = [p.strip() for p in re.split(r'\n\s*\n', body) if p.strip()]
    if not paragraphs:
        return ''
    lines = [paragraphs[0].replace('\n', ' ')[:100]]
    for paragraph in paragraphs[1:4]:
        sentence = re.split(r'[。！？.!?]', paragraph.replace('\n', ' '))[0].strip()
        if sentence:
            lines.append(f'· {sentence[:48]}')
    return '\n'.join(lines)[:980]


@router.post("/posts/summarize", dependencies=[Depends(require_admin)])
async def summarize_post(payload: SummarizeIn, db: Session = Depends(get_db)):
    """把正文浓缩成「发布文案」：粘贴到平台笔记正文输入框的总结版。

    图卡已承载正文细节，发布文案只放钩子 + 要点 + 互动引导，不逐字重复图卡内容。
    LLM 未配置时回退确定性模板摘要。
    """
    if not payload.body.strip():
        raise HTTPException(400, '正文为空，先写正文再生成发布文案')
    persona = db.query(SocialPersona).get(payload.persona_id)
    if not persona:
        raise HTTPException(404, '人设不存在')

    lang_name = '简体中文' if persona.language == 'zh' else 'English'
    limit = '180 字以内' if persona.language == 'zh' else '180 characters or fewer'
    system = (
        f'You are ghostwriting for a social media persona.\n'
        f'Persona: {persona.name}\n'
        f'Positioning: {persona.positioning or ""}\n'
        f'Language: {lang_name}\n'
        f'Tone: {persona.tone_prompt or ""}\n'
        f'Hard rules: never promise returns, never recommend specific trades, '
        f'avoid these words: {persona.taboo_words or "[]"}\n'
        f'Task: write the post CAPTION — the text pasted into the platform note body.\n'
        f'The full details are already rendered as carousel images; the caption must '
        f'COMPLEMENT them, not repeat them verbatim.\n'
        f'Requirements:\n'
        f'- First line: a hook or one-sentence takeaway that makes people open the images\n'
        f'- Then 2-4 short lines summarizing the key points, phrased newly (not copied sentences)\n'
        f'- Last line: one light engagement nudge (a question or follow invite)\n'
        f'- {limit}; no hashtags (tags are filled separately); no disclaimer; at most 2 emoji\n'
        f'- Output ONLY the caption text, no title, no explanations'
    )
    user = (
        f'Title: {payload.title or "(none)"}\n'
        f'Tags: {" ".join("#" + t for t in payload.tags[:6]) or "(none)"}\n'
        f'Body:\n{payload.body}'
    )
    llm_text = await _call_llm([
        {'role': 'system', 'content': system},
        {'role': 'user', 'content': user},
    ])
    caption = (llm_text or _template_caption(payload.body)).strip()[:980]
    return {
        'success': True,
        'data': {'caption': caption},
        'meta': {'llm_used': llm_text is not None},
    }


# ----------------------------------------------------------------------
# 发布闭环（小红书人工模式）
# ----------------------------------------------------------------------

@router.post("/posts/{post_id}/publish", dependencies=[Depends(require_admin)])
async def publish_post(post_id: int, payload: PublishIn, db: Session = Depends(get_db)):
    """创建发布记录。红线词命中时禁止标记已发布。"""
    post = db.query(SocialPost).get(post_id)
    if not post:
        raise HTTPException(404, '帖子不存在')
    persona = db.query(SocialPersona).get(post.persona_id)

    platform_id = payload.platform_id
    if not platform_id:
        account = db.query(SocialAccount).get(persona.account_id)
        platform_id = account.platform_id if account else None
    platform = db.query(SocialPlatform).get(platform_id)
    if not platform:
        raise HTTPException(404, '平台不存在')

    if platform.code == 'xhs':
        try:
            media_assets = json.loads(post.media_assets or '[]')
        except (TypeError, ValueError):
            media_assets = []
        media_types = {asset.get('media_type') for asset in media_assets if isinstance(asset, dict)}
        note_type = post.note_type or 'image_text'
        if note_type == 'video' and 'video' not in media_types:
            raise HTTPException(400, '视频笔记需要先添加视频素材')
        # trade_review 底层就是图文，素材要求与 image_text 一致
        if note_type in ('image_text', 'trade_review') and 'image' not in media_types:
            raise HTTPException(400, '图文笔记需要至少添加一张图片')

    hits = _check_taboo(persona, post.title, post.body)
    if hits and payload.platform_url:
        raise HTTPException(400, f'命中红线词 {hits}，禁止标记为已发布')

    record = SocialPublishRecord(
        post_id=post.id,
        platform_id=platform.id,
        mode=platform.publish_mode,
        status='published' if payload.platform_url else 'pending',
        platform_url=payload.platform_url,
        published_at=_now_cn() if payload.platform_url else None,
        notes=payload.notes,
    )
    db.add(record)
    if payload.platform_url:
        post.status = SocialPost.STATUS_PUBLISHED
    db.commit()
    db.refresh(record)
    return {'success': True, 'data': record.to_dict()}


@router.get("/publish-records")
async def list_publish_records(
    post_id: Optional[int] = None,
    db: Session = Depends(get_db),
):
    q = db.query(SocialPublishRecord)
    if post_id:
        q = q.filter_by(post_id=post_id)
    rows = q.order_by(SocialPublishRecord.id.desc()).limit(200).all()
    return {'success': True, 'data': [r.to_dict() for r in rows]}


@router.patch("/publish-records/{record_id}", dependencies=[Depends(require_admin)])
async def update_publish_record(
    record_id: int, payload: PublishIn, db: Session = Depends(get_db),
):
    """回填平台链接/备注；回填链接后置为已发布"""
    record = db.query(SocialPublishRecord).get(record_id)
    if not record:
        raise HTTPException(404, '发布记录不存在')
    if payload.platform_url is not None:
        record.platform_url = payload.platform_url
        record.status = 'published'
        record.published_at = _now_cn()
        post = db.query(SocialPost).get(record.post_id)
        if post:
            post.status = SocialPost.STATUS_PUBLISHED
    if payload.notes is not None:
        record.notes = payload.notes
    db.commit()
    return {'success': True, 'data': record.to_dict()}


@router.patch("/publish-records/{record_id}/metrics", dependencies=[Depends(require_admin)])
async def update_metrics(record_id: int, payload: MetricsIn, db: Session = Depends(get_db)):
    """回填表现数据（阅读/赞/藏/评）"""
    record = db.query(SocialPublishRecord).get(record_id)
    if not record:
        raise HTTPException(404, '发布记录不存在')
    record.metrics = json.dumps(payload.metrics, ensure_ascii=False)
    db.commit()
    return {'success': True, 'data': record.to_dict()}


# ----------------------------------------------------------------------
# 选题规划（规则版）
# ----------------------------------------------------------------------

def _dump_content_plan(payload) -> dict:
    data = payload.model_dump(exclude_none=True)
    return data


def _ensure_no_period_overlap(
    db: Session,
    persona_id: int,
    period_start: date,
    period_end: date,
    exclude_plan_id: Optional[int] = None,
) -> None:
    """校验同人设下规划周期不重叠"""
    q = db.query(SocialContentPlan).filter(
        SocialContentPlan.persona_id == persona_id,
        SocialContentPlan.period_start <= period_end,
        SocialContentPlan.period_end >= period_start,
    )
    if exclude_plan_id:
        q = q.filter(SocialContentPlan.id != exclude_plan_id)
    clash = q.first()
    if clash:
        raise HTTPException(
            400,
            f'周期与「{clash.name}」（{clash.period_start} ~ {clash.period_end}）重叠，'
            '请调整周期或直接在该分组内添加选题',
        )


def _find_overlapping_plan(
    db: Session,
    persona_id: int,
    period_start: date,
    period_end: date,
) -> Optional[SocialContentPlan]:
    """查找同人设下与给定周期重叠的规划（供生成时挂靠复用）"""
    return (
        db.query(SocialContentPlan)
        .filter(
            SocialContentPlan.persona_id == persona_id,
            SocialContentPlan.period_start <= period_end,
            SocialContentPlan.period_end >= period_start,
        )
        .order_by(SocialContentPlan.period_start.asc())
        .first()
    )


@router.get("/plans")
async def list_content_plans(
    persona_id: Optional[int] = None,
    db: Session = Depends(get_db),
):
    """规划分组列表（每条附带选题数统计）"""
    q = db.query(SocialContentPlan)
    if persona_id:
        q = q.filter_by(persona_id=persona_id)
    rows = q.order_by(SocialContentPlan.period_start.desc()).limit(100).all()
    data = []
    for r in rows:
        item_count = db.query(SocialPlanItem).filter_by(plan_id=r.id).count()
        done_count = db.query(SocialPlanItem).filter_by(
            plan_id=r.id, status='done',
        ).count()
        d = r.to_dict()
        d['item_count'] = item_count
        d['done_count'] = done_count
        data.append(d)
    return {'success': True, 'data': data}


@router.post("/plans", dependencies=[Depends(require_admin)])
async def create_content_plan(payload: ContentPlanIn, db: Session = Depends(get_db)):
    if not db.query(SocialPersona).get(payload.persona_id):
        raise HTTPException(404, '人设不存在')
    if payload.period_end < payload.period_start:
        raise HTTPException(400, '周期结束日期不能早于开始日期')
    _ensure_no_period_overlap(db, payload.persona_id, payload.period_start, payload.period_end)
    plan = SocialContentPlan(**_dump_content_plan(payload))
    db.add(plan)
    db.commit()
    db.refresh(plan)
    d = plan.to_dict()
    d['item_count'] = 0
    d['done_count'] = 0
    return {'success': True, 'data': d}


@router.patch("/plans/{plan_id}", dependencies=[Depends(require_admin)])
async def update_content_plan(
    plan_id: int, payload: ContentPlanPatchIn, db: Session = Depends(get_db),
):
    plan = db.query(SocialContentPlan).get(plan_id)
    if not plan:
        raise HTTPException(404, '规划不存在')
    if payload.status is not None and payload.status not in ('active', 'completed', 'archived'):
        raise HTTPException(400, '非法状态')
    for k, v in payload.model_dump(exclude_none=True).items():
        setattr(plan, k, v)
    if plan.period_end < plan.period_start:
        raise HTTPException(400, '周期结束日期不能早于开始日期')
    _ensure_no_period_overlap(db, plan.persona_id, plan.period_start, plan.period_end, plan.id)
    db.commit()
    return {'success': True, 'data': plan.to_dict()}


@router.delete("/plans/{plan_id}", dependencies=[Depends(require_admin)])
async def delete_content_plan(plan_id: int, db: Session = Depends(get_db)):
    """删除规划分组；组内选题一并删除"""
    plan = db.query(SocialContentPlan).get(plan_id)
    if not plan:
        raise HTTPException(404, '规划不存在')
    db.query(SocialPlanItem).filter_by(plan_id=plan_id).delete()
    db.delete(plan)
    db.commit()
    return {'success': True}


@router.get("/plan-items")
async def list_plan_items(
    persona_id: Optional[int] = None,
    plan_id: Optional[int] = None,
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    db: Session = Depends(get_db),
):
    q = db.query(SocialPlanItem)
    if persona_id:
        q = q.filter_by(persona_id=persona_id)
    if plan_id:
        q = q.filter_by(plan_id=plan_id)
    if start_date:
        q = q.filter(SocialPlanItem.planned_date >= start_date)
    if end_date:
        q = q.filter(SocialPlanItem.planned_date <= end_date)
    rows = q.order_by(SocialPlanItem.planned_date.asc()).limit(200).all()
    return {'success': True, 'data': [r.to_dict() for r in rows]}


@router.post("/plan-items", dependencies=[Depends(require_admin)])
async def create_plan_item(payload: PlanItemIn, db: Session = Depends(get_db)):
    if not db.query(SocialPersona).get(payload.persona_id):
        raise HTTPException(404, '人设不存在')
    if payload.plan_id and not db.query(SocialContentPlan).get(payload.plan_id):
        raise HTTPException(404, '规划分组不存在')
    item = SocialPlanItem(**payload.model_dump())
    db.add(item)
    db.commit()
    db.refresh(item)
    return {'success': True, 'data': item.to_dict()}


@router.patch("/plan-items/batch-status", dependencies=[Depends(require_admin)])
async def batch_update_status(payload: BatchStatusIn, db: Session = Depends(get_db)):
    """批量修改选题状态（跳过/完成等）"""
    if payload.status not in ('planned', 'drafted', 'done', 'skipped'):
        raise HTTPException(400, '非法状态')
    updated = (
        db.query(SocialPlanItem)
        .filter(SocialPlanItem.id.in_(payload.ids))
        .update({'status': payload.status}, synchronize_session=False)
    )
    db.commit()
    return {'success': True, 'data': {'updated': updated}}


@router.post("/plan-items/batch-delete", dependencies=[Depends(require_admin)])
async def batch_delete(payload: BatchIdsIn, db: Session = Depends(get_db)):
    """批量删除选题"""
    deleted = (
        db.query(SocialPlanItem)
        .filter(SocialPlanItem.id.in_(payload.ids))
        .delete(synchronize_session=False)
    )
    db.commit()
    return {'success': True, 'data': {'deleted': deleted}}


@router.patch("/plan-items/{item_id}", dependencies=[Depends(require_admin)])
async def update_plan_item(item_id: int, payload: PlanItemPatchIn, db: Session = Depends(get_db)):
    """更新选题：支持改标题/支柱/日期/状态"""
    item = db.query(SocialPlanItem).get(item_id)
    if not item:
        raise HTTPException(404, '选题不存在')
    if payload.status is not None and payload.status not in ('planned', 'drafted', 'done', 'skipped'):
        raise HTTPException(400, '非法状态')
    for k, v in payload.model_dump(exclude_none=True).items():
        setattr(item, k, v)
    db.commit()
    return {'success': True, 'data': item.to_dict()}


@router.delete("/plan-items/{item_id}", dependencies=[Depends(require_admin)])
async def delete_plan_item(item_id: int, db: Session = Depends(get_db)):
    item = db.query(SocialPlanItem).get(item_id)
    if not item:
        raise HTTPException(404, '选题不存在')
    db.delete(item)
    db.commit()
    return {'success': True}


@router.post("/personas/{persona_id}/plan/generate", dependencies=[Depends(require_admin)])
async def generate_weekly_plan(
    persona_id: int,
    days: int = 7,
    plan_id: Optional[int] = None,
    db: Session = Depends(get_db),
):
    """按内容支柱配比轮换生成未来 N 天选题，自动挂靠规划分组。

    - 传 plan_id: 选题挂到指定规划
    - 不传: 自动创建一个覆盖生成周期的规划分组
    """
    persona = db.query(SocialPersona).get(persona_id)
    if not persona:
        raise HTTPException(404, '人设不存在')

    try:
        pillars = json.loads(persona.content_pillars or '[]')
    except (TypeError, ValueError):
        pillars = []
    if not pillars:
        raise HTTPException(400, '该人设未配置内容支柱')

    today = date.today()
    start = today + timedelta(days=1)
    end = today + timedelta(days=days)

    # 挂靠指定规划；未指定时优先复用重叠周期的既有分组，避免产生重叠分组
    if plan_id:
        plan = db.query(SocialContentPlan).get(plan_id)
        if not plan:
            raise HTTPException(404, '规划分组不存在')
    else:
        plan = _find_overlapping_plan(db, persona.id, start, end)
        if not plan:
            plan = SocialContentPlan(
                persona_id=persona.id,
                name=f"{persona.name} {start.isoformat()}~{end.isoformat()}",
                period_start=start,
                period_end=end,
            )
            db.add(plan)
            db.flush()

    # 隔天一更，按支柱轮换
    slots = max(1, days // 2)
    created = []
    for i in range(slots):
        pillar = pillars[i % len(pillars)]
        planned = start + timedelta(days=i * 2)
        if planned > end:
            break
        topic = (
            f"[{pillar['name']}] 待细化选题（{planned.isoformat()}）"
            if persona.language == 'zh'
            else f"[{pillar['name']}] topic TBD ({planned.isoformat()})"
        )
        item = SocialPlanItem(
            persona_id=persona.id,
            plan_id=plan.id,
            topic=topic,
            pillar=pillar['name'],
            planned_date=planned,
        )
        db.add(item)
        created.append(item)
    db.commit()
    return {'success': True, 'data': [c.to_dict() for c in created], 'plan': plan.to_dict()}


# ----------------------------------------------------------------------
# 交易复盘（note_type='trade_review'）
#
# 底层仍是图文笔记（素材/图卡/发布包全部复用 image_text 能力），额外提供
# 「按周拉取交易数据 -> 冻结快照 -> 生成标题/正文/标签」。
#
# 合规硬约束（不靠人工自觉）：
# - 上游聚合端点只返回金额与笔数（含标的名称、被指派股票腿盈亏与行权价），
#   不含成本价/现价/到期日 —— 正文里不会出现买卖成交价位；逐笔明细仅进属主核对弹窗；
# - 正文模板强制带统计区间 + 统计口径 + 风险提示（置于正文末尾）；
# - 本模块不生成任何二维码或外链。
# ----------------------------------------------------------------------

WEEKLY_REVIEW_URL = os.getenv('SOCIAL_WEEKLY_REVIEW_URL', '')
WEEKLY_REVIEW_TOKEN = os.getenv('SOCIAL_WEEKLY_REVIEW_TOKEN', '')
WEEKLY_REVIEW_TIMEOUT = float(os.getenv('SOCIAL_WEEKLY_REVIEW_TIMEOUT', '15'))
# 复盘分享页：短链优先（/w/<code>，code 由分享密钥 + 周一日期算出），未配置密钥时回退长链
WEEKLY_REVIEW_SHARE_URL = os.getenv('SOCIAL_WEEKLY_REVIEW_SHARE_URL', '')
WEEKLY_REVIEW_SHARE_KEY = os.getenv('SOCIAL_WEEKLY_REVIEW_SHARE_KEY', '')
WEEKLY_REVIEW_SHORT_BASE = os.getenv('SOCIAL_WEEKLY_REVIEW_SHORT_BASE', 'https://optionsonspot.com/w')

# outcome 枚举 -> 中文表述，集中在这里避免各处自己造词（与复盘分享页口径一致）
OUTCOME_LABELS = {
    'expired_otm': '到期作废（OTM）',
    'closed_profit': '平仓 · 盈利',
    'closed_loss': '平仓 · 亏损',
    'assigned': '被指派',
}

DEFAULT_RISK_NOTE = (
    '期权卖方收益有限、亏损可能很大，被指派后需要接股票。'
    '以上是个人实盘交易记录，不构成任何投资建议，据此操作风险自担。'
)

DEFAULT_REVIEW_TAGS = ['期权', '投资复盘', '期权卖方', '港股', '美股', '理财记录']


class TradeReviewIn(BaseModel):
    week_start: date = Field(..., description='周内任意一天，上游自动对齐到该周周一')
    persona_id: Optional[int] = None


async def _fetch_weekly_review(week_start: date) -> dict:
    """向 quanterm 只读端点拉取某周聚合数据。"""
    if not WEEKLY_REVIEW_URL or not WEEKLY_REVIEW_TOKEN:
        raise HTTPException(503, '未配置 SOCIAL_WEEKLY_REVIEW_URL / SOCIAL_WEEKLY_REVIEW_TOKEN')
    import httpx

    try:
        async with httpx.AsyncClient(timeout=WEEKLY_REVIEW_TIMEOUT) as client:
            response = await client.get(
                WEEKLY_REVIEW_URL.rstrip('/'),
                params={'week_start': week_start.isoformat()},
                headers={'Authorization': f'Bearer {WEEKLY_REVIEW_TOKEN}'},
            )
    except httpx.HTTPError as exc:
        raise HTTPException(502, f'周复盘数据源不可达: {exc}') from exc
    if response.status_code != 200:
        raise HTTPException(502, f'周复盘数据源返回 HTTP {response.status_code}')
    try:
        return response.json()
    except ValueError as exc:
        raise HTTPException(502, '周复盘数据源返回非 JSON') from exc


async def _fetch_weekly_review_open_summary(week_start: date) -> dict:
    """拉取「报告日口径」的未了结汇总（只取 open_summary，不取逐笔明细）。

    与复盘分享页同源：页面的在持 = 截至报告日（报告周最后一天）已开仓且未了结，
    不随生成时间漂移。聚合端点只有实时 active_now，同一天生成多周会得到同一个数字，
    因此这里额外取一次 details 的汇总（逐笔明细不进快照，也不进正文）。
    """
    if not WEEKLY_REVIEW_URL or not WEEKLY_REVIEW_TOKEN:
        raise HTTPException(503, '未配置 SOCIAL_WEEKLY_REVIEW_URL / SOCIAL_WEEKLY_REVIEW_TOKEN')
    import httpx

    url = WEEKLY_REVIEW_URL.rstrip('/') + '/details'
    try:
        async with httpx.AsyncClient(timeout=WEEKLY_REVIEW_TIMEOUT) as client:
            response = await client.get(
                url,
                params={'week_start': week_start.isoformat()},
                headers={'Authorization': f'Bearer {WEEKLY_REVIEW_TOKEN}'},
            )
    except httpx.HTTPError as exc:
        raise HTTPException(502, f'周复盘在持汇总不可达: {exc}') from exc
    if response.status_code != 200:
        raise HTTPException(502, f'周复盘在持汇总返回 HTTP {response.status_code}')
    try:
        body = response.json()
    except ValueError as exc:
        raise HTTPException(502, '周复盘在持汇总返回非 JSON') from exc
    return body.get('open_summary') or {}


def _usd_rate(payload: dict) -> float:
    """上游 fx 里的 USD→CNY 汇率；缺失或非法直接报错，不编造数字。"""
    fx = payload.get('fx') or {}
    try:
        rate = float(fx.get('USD_TO_CNY') or 0)
    except (TypeError, ValueError):
        rate = 0.0
    if rate <= 0:
        raise HTTPException(502, '周复盘数据缺少 USD→CNY 汇率，无法折算美元')
    return rate


def _money(value: float) -> str:
    """带符号美元金额（对外统一 USD）。"""
    sign = '+' if value >= 0 else '-'
    return f"{sign}${abs(value):,.0f}"


def _money_plain(value: float) -> str:
    """无符号金额（手续费这类没有正负含义的数）。"""
    return f"${abs(value):,.0f}"


def _money_short(value: float) -> str:
    """标题用的紧凑金额（带货币符号，小红书标题 20 字以内）。"""
    sign = '+' if value >= 0 else '-'
    if abs(value) >= 10000:
        return f"{sign}${abs(value) / 1000:.1f}k"
    return f"{sign}${abs(value):,.0f}"


def _money_compact(value: float) -> str:
    """标题超长时的兜底金额：+$2,672 → +$2.7k（保住「复盘/周中」字样）。"""
    sign = '+' if value >= 0 else '-'
    return f"{sign}${abs(value) / 1000:.1f}k"


def _strike_text(value) -> str:
    """行权价展示：去掉无意义尾零（400.0 → 400，62.5 → 62.5）。"""
    try:
        num = float(value)
    except (TypeError, ValueError):
        return str(value)
    return f"{num:.4f}".rstrip('0').rstrip('.') or '0'


def _pct_text(value) -> str:
    """涨跌幅展示：带符号、保留一位小数（1.23 → +1.2%）。"""
    try:
        num = float(value)
    except (TypeError, ValueError):
        return str(value)
    return f"{num:+.1f}%"


def _md_text(value) -> str:
    """日期展示：2026-12-24 → 12-24（与事件条目写法一致）。"""
    text = str(value or '')
    return text[5:10] if len(text) >= 10 else ''


def _iso_date(value) -> Optional[date]:
    """宽松解析日期：'2026-12-25' / '2026-12-25T16:35:15' → date。"""
    try:
        return date.fromisoformat(str(value or '')[:10])
    except (TypeError, ValueError):
        return None


def _as_of_date(payload: dict) -> Optional[date]:
    """数据截至日：优先用上游 generated_at（数据实际生成时间），否则今天。"""
    stamp = payload.get('generated_at')
    if stamp:
        try:
            return datetime.fromisoformat(str(stamp).replace('Z', '+00:00')).date()
        except ValueError:
            pass
    return date.today()


def _event_date_text(time_bj, week_end: str) -> str:
    """事件日期补年份：上游 time_bj 只有 MM-DD，跨年时按报告周最后一天推算。

    月份小于 week_end 月份 → 明年（12 月的周看 1 月事件）。写法与复盘页一致。
    """
    md = (time_bj or '')[:5]
    if not re.match(r'^\d{2}-\d{2}$', md):
        return md
    end = _iso_date(week_end)
    year = end.year if end else date.today().year
    if end and int(md[:2]) < end.month:
        year += 1
    return f"{year}年{int(md[:2])}月{int(md[3:5])}日"


def _share_pct(count: int, total: int) -> str:
    """占比展示（整数百分比）；total 为 0 时返回占位。"""
    if not total:
        return '—'
    return f"{count / total * 100:.0f}%"


def _weekly_review_short_code(week_start: str, share_key: str) -> str:
    """复盘分享短码：base32(HMAC-SHA256(share_key, 周一日期)[:5])，去掉填充。

    必须与 heatmap 分享端点（app/weekly_review_share.py: short_code_for_week）完全一致：
    两边用同一个 WEEKLY_REVIEW_SHARE_KEY 和已对齐到周一的 week_start。
    """
    import base64
    import hashlib
    import hmac

    digest = hmac.new(share_key.encode('utf-8'), week_start.encode('utf-8'), hashlib.sha256).digest()
    return base64.b32encode(digest[:5]).decode('ascii').rstrip('=')


EVENT_SHORT_PREFIXES = ('美国', '季调后')
EVENT_CALIBER_SUFFIXES = ('月率', '年率', '季率', '周度变动', '初值', '终值', '总数年化')


def _event_short(title) -> str:
    """事件简称：去掉「美国」「季调后」前缀与口径后缀。

    美国零售销售月率 → 零售销售；美国季调后非农就业人口 → 非农就业人口。
    """
    text = (title or '').strip()
    for prefix in EVENT_SHORT_PREFIXES:
        if text.startswith(prefix):
            text = text[len(prefix):]
    for suffix in EVENT_CALIBER_SUFFIXES:
        text = text.replace(suffix, '')
    return text.strip() or (title or '').strip()


def _pick_distinct_dates(events, limit: int = 2):
    """按发布日去重取前 limit 条：同一份报告的多项指标只留一条，避免占满名额。"""
    picked, seen = [], set()
    for ev in events or []:
        day = (ev.get('time_bj') or '')[:5]
        if day and day in seen:
            continue
        if day:
            seen.add(day)
        picked.append(ev)
        if len(picked) >= limit:
            break
    return picked


def _render_trade_review(
    payload: dict,
    persona: Optional[SocialPersona],
    with_disclaimer_card: bool = True,
    open_summary: Optional[dict] = None,
) -> dict:
    """把上游聚合数据渲染成标题/正文/标签（纯模板，不调 LLM，避免编造数字）。

    风险提示与免责卡只留一处：默认由免责卡承担（免责卡渲染的就是 persona.disclaimer），
    只有该篇关掉免责卡时才把风险提示写进正文，保证始终有一处。

    open_summary 为「报告日口径」的未了结汇总（见 _fetch_weekly_review_open_summary）；
    缺省时未了结那行不输出，避免用实时口径冒充报告日口径。
    """
    closed = payload.get('closed') or {}
    totals = closed.get('totals') or {}
    by_outcome = closed.get('by_outcome') or []
    active_now = payload.get('active_now') or []

    # 对外统一 USD：上游金额是人民币折算值，这里按 fx.USD_TO_CNY 统一折回美元
    usd_rate = _usd_rate(payload)

    def _usd(cny) -> float:
        try:
            return float(cny or 0) / usd_rate
        except (TypeError, ValueError):
            return 0.0

    week_start = payload.get('week_start') or ''
    week_end = payload.get('week_end') or ''
    contracts = int(totals.get('contracts') or 0)
    pnl_usd = _usd(totals.get('pnl_cny'))
    fees_usd = _usd(totals.get('fees_cny'))
    wins = int(totals.get('wins') or 0)
    losses = int(totals.get('losses') or 0)

    # 未了结：报告日口径（与复盘分享页一致）。不用实时 active_now——同一天生成多周会得到同一个数字。
    summary = open_summary or {}
    active_n = int(summary.get('contracts') or 0)
    active_premium = _usd(summary.get('premium_cny'))

    # 周标签：ISO 周号 + 日期区间，如 26-51W（12/14–12/20）；首屏图卡用
    week_label = ''
    week_code = ''
    try:
        iso_year, iso_week, _ = date.fromisoformat(week_start).isocalendar()
        week_code = f"{iso_year % 100}-{iso_week}W"
        week_label = f"{week_code}（{week_start[5:].replace('-', '/')}–{week_end[5:].replace('-', '/')}）"
    except ValueError:
        week_label = f"{week_start[5:].replace('-', '/')}–{week_end[5:].replace('-', '/')}"

    # 数据截至日：上游生成时间（无则今天）。
    # 「本周是否结束」按报告周最后一个交易日（周五）判断，而不是自然周是否过完：
    # 港美股周末无交易，周六/周日生成时交易已经收官；遇到周五休市（如圣诞），
    # 周五当天生成也视为已结束——否则会把已经收官的周写成「尚未结束」。
    # 已知近似：没有节假日日历，周五盘中生成时同样按「已结束」处理。
    as_of = _as_of_date(payload)
    as_of_md = f"{as_of.month}/{as_of.day}" if as_of else ''
    week_end_date = _iso_date(week_end)
    last_trading_day = week_end_date - timedelta(days=2) if week_end_date else None  # week_end 为周日 → 周五
    week_unfinished = bool(as_of and last_trading_day and as_of < last_trading_day)

    # 原币金额折美元（裸卖明细给的是合约原币）
    fx = payload.get('fx') or {}

    def _native_usd(value, currency) -> float:
        try:
            num = float(value or 0)
        except (TypeError, ValueError):
            return 0.0
        cur = (currency or '').upper()
        if cur == 'USD':
            return num
        if cur == 'CNY':
            return num / usd_rate
        if cur == 'HKD':
            try:
                hkd = float(fx.get('HKD_TO_CNY') or 0)
            except (TypeError, ValueError):
                hkd = 0.0
            return num * hkd / usd_rate if hkd > 0 else 0.0
        return 0.0

    # --- 第 1 页：周标签 + 已了结合计 + 胜负 + 按结果拆解（同一笔钱的总分关系，放一页） ---
    week_float = _usd(totals.get('stock_float_cny'))
    total_note = f"（已含手续费 {_money_plain(fees_usd)}"
    if week_float:
        total_note += f"；含未平股票腿浮盈亏 {_money(week_float)}"
    total_note += '）'
    win_rate = float(totals.get('win_rate') or 0) * 100
    win_rate_text = f"{win_rate:.1f}".rstrip('0').rstrip('.') + '%'
    lines = [week_label]
    if week_unfinished and as_of_md:
        lines.append(f"数据截至 {as_of_md}，本周尚未结束。")
    lines += [
        '',
        f"当周了结 {contracts} 笔，合计 {_money(pnl_usd)}{total_note}。",
        f"胜 {wins} 笔，负 {losses} 笔，胜率 {win_rate_text}。",
        '',
        '拆开看：',
    ]
    for row in by_outcome:
        label = OUTCOME_LABELS.get(row.get('outcome'), row.get('outcome') or '其他')
        lines.append(f"· {label} {int(row.get('contracts') or 0)} 笔：{_money(_usd(row.get('pnl_cny')))}")

    # 被指派明细（名称/方向/股数/行权价/金额；不含成本价与现价）：真正的风险敞口，值得单独交代。
    # 期权腿 + 股票腿 + 净盈亏三段给全，读者才能和上面「被指派 N 笔」那行对上账（与复盘页三列一致）。
    stock_legs = payload.get('assigned_stocks') or []
    if stock_legs:
        lines += ['', '被指派明细：']
        for row in stock_legs:
            name = row.get('name') or '其他'
            shares = int(row.get('shares') or 0)
            # 卖 PUT / 买 CALL 被指派 = 买入股票；卖 CALL / 买 PUT 被指派 = 卖出股票
            action = '买入' if row.get('direction') == 'buy' else '卖出'
            strike = row.get('strike')
            strike_note = f"（行权价 {_strike_text(strike)}）" if strike is not None else ''
            head = f"· {name}：被指派{action} {shares:,} 股{strike_note}"
            if row.get('option_pnl_cny') is not None:
                opt_usd = _usd(row.get('option_pnl_cny'))
                head += f"，期权腿 {_money(opt_usd)}"
            else:
                opt_usd = 0.0
            if row.get('stock_leg_closed'):
                stock_usd = _usd(row.get('stock_pnl_cny'))
                lines.append(f"{head}、股票腿 {_money(stock_usd)}，净 {_money(opt_usd + stock_usd)}")
            elif row.get('estimated'):
                stock_usd = _usd(row.get('stock_pnl_cny'))
                lines.append(
                    f"{head}、股票腿浮盈亏 {_money(stock_usd)}（按了结日收盘价估算），"
                    f"净 {_money(opt_usd + stock_usd)}"
                )
            else:
                lines.append(f"{head}，股票腿还没平，浮盈亏暂无行情可估")

    # --- 第 2 页：仓位与交易思路（全部数据驱动，不调 LLM） ---
    report_md = f"{week_end_date.month}/{week_end_date.day}" if week_end_date else ''
    if open_summary is not None and report_md:
        open_line = f"截至 {report_md} 未了结 {active_n} 笔，权利金 {_money_plain(active_premium)}。"
    elif open_summary is not None:
        open_line = f"未了结 {active_n} 笔，权利金 {_money_plain(active_premium)}。"
    else:
        open_line = '当周未了结明细见文末链接。'
    lines += [
        '---',
        '',
        open_line,
        '',
        '交易思路：',
    ]

    activity = payload.get('week_activity') or {}
    us_events = payload.get('us_events') or []
    ideas = []

    # 1）操作：只有单一策略占比 ≥60% 才说「为主」，否则并列陈述（避免 8 vs 8 打平时误判）
    opened_total = int(activity.get('opened_contracts') or 0)
    csp = int(activity.get('csp') or 0)
    cc = int(activity.get('cc') or 0)
    naked = int(activity.get('naked_call') or 0)
    if opened_total:
        ranked = sorted(
            [('卖看跌（CSP）', 'CSP', csp), ('备兑看涨（CC）', 'CC', cc), ('裸卖看涨', '卖看涨', naked)],
            key=lambda item: -item[2],
        )
        main_label, main_short, main_n = ranked[0]
        if main_n / opened_total >= 0.6:
            ideas.append(
                f"{len(ideas) + 1}）操作：以{main_label}为主，当周新开仓 {opened_total} 笔，"
                f"其中 {main_short} {main_n} 笔（{_share_pct(main_n, opened_total)}）。"
            )
        else:
            parts = '、'.join(
                f"{short} {n} 笔（{_share_pct(n, opened_total)}）" for _label, short, n in ranked if n > 0
            )
            ideas.append(f"{len(ideas) + 1}）操作：当周新开仓 {opened_total} 笔，结构较分散：{parts}。")

    # 2）裸卖敞口：真实存续的上行风险，不能只靠「以 CSP 为主」盖过去
    naked_open = activity.get('naked_open') or []
    if naked_open:
        legs = '、'.join(
            f"{(row.get('name') or row.get('underlying') or '').strip()} {_strike_text(row.get('strike'))}C"
            for row in naked_open
        )
        naked_qty = sum(int(row.get('qty') or 0) for row in naked_open)
        naked_premium = sum(_native_usd(row.get('premium_native'), row.get('currency')) for row in naked_open)
        expiries = sorted((row.get('expiry') or '')[:10] for row in naked_open if row.get('expiry'))
        # 名义敞口只在全部为美股（每张 100 股）时给出，港股每张股数因标的而异
        all_us = all(row.get('market') == 'US' and row.get('strike') is not None for row in naked_open)
        notional = sum(
            float(row.get('strike') or 0) * 100 * int(row.get('qty') or 0) for row in naked_open
        ) if all_us else 0.0
        seg = f"{len(ideas) + 1}）裸卖敞口：{len(naked_open)} 笔在持（{legs}），共 {naked_qty} 张、权利金 {_money_plain(naked_premium)}"
        if expiries:
            seg += f"，最早 {_md_text(expiries[0])} 到期"
        if notional:
            seg += f"，行权价名义敞口 {_money_plain(notional)}"
        ideas.append(seg + '。')

    # 3）重点关注标的：给笔数与集中度，只列名字读者看不出仓位分布
    focus = activity.get('focus_underlyings') or []
    focus_rows = [
        (str(row.get('name')), int(row.get('contracts') or 0)) for row in focus[:5] if row.get('name')
    ]
    if focus_rows:
        seg = f"{len(ideas) + 1}）重点关注：" + '、'.join(f"{name} {n} 笔" for name, n in focus_rows) + '。'
        top3 = sorted(focus_rows, key=lambda item: -item[1])[:3]
        top3_n = sum(n for _name, n in top3)
        if len(focus) > 3 and opened_total and top3_n / opened_total >= 0.4:
            seg += (
                f"其中 {'、'.join(name for name, _n in top3)} 合计 {top3_n} 笔"
                f"（{_share_pct(top3_n, opened_total)}）。"
            )
        ideas.append(seg)

    # 4）市场：只留当周变化项（事件 + SPY 幅度）与接下来的事件。
    # 波动/趋势是实时快照，同一天生成多周会逐字重复，整句交给文末链接的复盘页。
    outlook = payload.get('next_week_outlook') or {}
    next_events = outlook.get('events') or []
    market_clauses = []

    past = []
    past_names = [_event_short(ev.get('title')) for ev in _pick_distinct_dates(us_events, 2)]
    past_names = [n for n in past_names if n]
    if past_names:
        joined = '、'.join(past_names)
        # 西文缩写结尾时补空格，避免「PPI落地」粘在一起
        past.append(f"当周{joined}{' ' if joined[-1].isascii() else ''}落地")
    market = payload.get('week_market') or {}
    max_drop = market.get('spy_max_drop')
    if max_drop is not None:
        drop = abs(float(max_drop))
        if drop <= 1.5:
            note = '单日波动有限'
        elif drop <= 3:
            note = '有小幅回撤'
        else:
            note = '出现明显回撤'
        # 周未结束时不能写「整周」，否则把阶段数据说成整周统计
        span = '截至目前' if week_unfinished else '整周'
        past.append(f"{span} SPY 最大单日跌幅 {drop:.1f}%（{note}）")
    if past:
        market_clauses.append('，'.join(past))

    upcoming = []
    for ev in _pick_distinct_dates(next_events, 2):
        name = _event_short(ev.get('title'))
        if not name:
            continue
        when = _event_date_text(ev.get('time_bj'), week_end)
        upcoming.append(f"{when} {name}".strip())
    if upcoming:
        market_clauses.append('接下来 ' + '、'.join(upcoming))

    if market_clauses:
        ideas.append(f"{len(ideas) + 1}）市场：{'；'.join(market_clauses)}。")

    lines += ideas

    # 复盘分享页链接（可选）：完整逐笔明细 + 更详细的复盘与下周思路
    share_link = ''
    if WEEKLY_REVIEW_SHARE_KEY and week_start:
        share_link = f"{WEEKLY_REVIEW_SHORT_BASE.rstrip('/')}/{_weekly_review_short_code(week_start, WEEKLY_REVIEW_SHARE_KEY)}"
    elif WEEKLY_REVIEW_SHARE_URL and week_start:
        share_link = f"{WEEKLY_REVIEW_SHARE_URL.rstrip('/')}?week={week_start}"
    if share_link:
        lines += ['', f'完整交易明细与复盘：{share_link}']

    # 风险提示与免责卡只留一处：免责卡开着就交给卡片，正文不再重复
    if not with_disclaimer_card:
        lines += [
            '',
            '风险提示：' + (((persona.disclaimer or '').strip() if persona else '') or DEFAULT_RISK_NOTE),
        ]

    # 标题：写明具体周号 + 带货币符号的金额；小红书标题 20 字上限。
    # 周未结束时用「周中」而非「复盘」，避免把阶段数据说成整周收官。
    # 超长时先压缩金额（+$2,672 → +$2.7k）保住「复盘/周中」，实在放不下才去掉。
    amount = _money_short(pnl_usd)
    amount_compact = _money_compact(pnl_usd)
    label = '周中' if week_unfinished else '复盘'
    prefix = week_code or '周'
    title = f"{prefix}{label}｜{contracts}笔了结{amount}"
    if len(title) > 20:
        title = f"{prefix}{label}｜{contracts}笔了结{amount_compact}"
    if len(title) > 20:
        title = f"{prefix}｜{contracts}笔了结{amount_compact}"

    # 标签按实际涉及的市场生成：本周了结 + 当前在持都没有港股/美股时，不挂对应标签
    markets = {(row.get('market') or '').upper() for row in (closed.get('by_market') or [])}
    markets |= {(row.get('market') or '').upper() for row in active_now}
    tags = [
        t for t in DEFAULT_REVIEW_TAGS
        if not (t == '港股' and 'HK' not in markets) and not (t == '美股' and 'US' not in markets)
    ]
    return {'title': title[:20], 'body': '\n'.join(lines), 'tags': tags}


@router.post("/trade-reviews/preview", dependencies=[Depends(require_admin)])
async def preview_trade_review(payload: TradeReviewIn, db: Session = Depends(get_db)):
    """只拉取 + 渲染，不落库，用于挑周和确认口径。"""
    persona = db.query(SocialPersona).get(payload.persona_id) if payload.persona_id else None
    data = await _fetch_weekly_review(payload.week_start)
    open_summary = await _fetch_weekly_review_open_summary(payload.week_start)
    return {
        'success': True,
        'data': {'payload': data, 'draft': _render_trade_review(data, persona, open_summary=open_summary)},
    }


@router.post("/posts/{post_id}/trade-review", dependencies=[Depends(require_admin)])
async def apply_trade_review(post_id: int, payload: TradeReviewIn, db: Session = Depends(get_db)):
    """拉取周数据 -> 覆盖式写入快照 -> 用模板填充帖子（保留已有素材与图卡配置）。"""
    post = db.query(SocialPost).get(post_id)
    if not post:
        raise HTTPException(404, '帖子不存在')
    persona = db.query(SocialPersona).get(post.persona_id)
    data = await _fetch_weekly_review(payload.week_start)
    open_summary = await _fetch_weekly_review_open_summary(payload.week_start)
    # 该篇关掉免责卡时才把风险提示写进正文，避免与免责卡重复
    try:
        card_cfg = json.loads(post.card_config) if post.card_config else {}
    except (TypeError, ValueError):
        card_cfg = {}
    draft = _render_trade_review(
        data, persona, with_disclaimer_card=card_cfg.get('with_disclaimer', True) is not False,
        open_summary=open_summary,
    )

    review = db.query(SocialTradeReview).filter_by(post_id=post.id).first()
    if review is None:
        review = SocialTradeReview(post_id=post.id)
        db.add(review)
    review.week_start = date.fromisoformat(data['week_start'])
    review.week_end = date.fromisoformat(data['week_end'])
    review.payload = json.dumps(data, ensure_ascii=False)
    review.source_url = WEEKLY_REVIEW_URL
    review.generated_at = (
        datetime.fromisoformat(data['generated_at']) if data.get('generated_at') else None
    )

    post.note_type = 'trade_review'
    post.source = 'data'
    post.title = draft['title']
    post.body = draft['body']
    post.tags = json.dumps(draft['tags'], ensure_ascii=False)
    post.taboo_hits = json.dumps(
        _check_taboo(persona, post.title, f"{post.body}\n{post.caption or ''}"), ensure_ascii=False,
    )
    post.version = (post.version or 1) + 1
    db.commit()
    db.refresh(post)
    db.refresh(review)
    return {'success': True, 'data': post.to_dict(), 'review': review.to_dict()}


@router.get("/posts/{post_id}/trade-review")
async def get_trade_review(post_id: int, db: Session = Depends(get_db)):
    review = db.query(SocialTradeReview).filter_by(post_id=post_id).first()
    if not review:
        raise HTTPException(404, '该帖子还没有交易复盘快照')
    return {'success': True, 'data': review.to_dict()}


class TradeDefaultIn(BaseModel):
    """存默认配置：给 post_id 就从该帖复制，否则用显式传入的字段。"""
    post_id: Optional[int] = None
    persona_id: Optional[int] = None
    tags: Optional[List[str]] = None
    card_config: Optional[dict] = None


@router.get("/trade-reviews/defaults", dependencies=[Depends(require_admin)])
async def get_trade_review_defaults(db: Session = Depends(get_db)):
    row = db.query(SocialTradeDefault).filter_by(id=1).first()
    return {'success': True, 'data': row.to_dict() if row else None}


@router.put("/trade-reviews/defaults", dependencies=[Depends(require_admin)])
async def set_trade_review_defaults(payload: TradeDefaultIn, db: Session = Depends(get_db)):
    row = db.query(SocialTradeDefault).filter_by(id=1).first()
    if row is None:
        row = SocialTradeDefault(id=1)
        db.add(row)

    if payload.post_id is not None:
        post = db.query(SocialPost).get(payload.post_id)
        if not post:
            raise HTTPException(404, f'帖子 {payload.post_id} 不存在')
        row.persona_id = post.persona_id
        row.tags = post.tags
        row.card_config = post.card_config
        row.source_post_id = post.id
    else:
        if payload.persona_id is not None:
            row.persona_id = payload.persona_id
        if payload.tags is not None:
            row.tags = json.dumps(payload.tags, ensure_ascii=False)
        if payload.card_config is not None:
            row.card_config = json.dumps(payload.card_config, ensure_ascii=False)
        if payload.post_id is None and payload.persona_id is None \
                and payload.tags is None and payload.card_config is None:
            raise HTTPException(422, '没有要保存的字段')

    db.commit()
    db.refresh(row)
    return {'success': True, 'data': row.to_dict()}
