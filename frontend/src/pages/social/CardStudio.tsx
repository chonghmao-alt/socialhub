import React, { useEffect, useMemo, useRef, useState } from 'react'
import { toBlob, toPng } from 'html-to-image'
import { Button, Input, Modal, Segmented, Space, Switch, message } from 'antd'
import { DesktopOutlined, DownloadOutlined, DownOutlined, LeftOutlined, MobileOutlined, RightOutlined, SettingOutlined, UpOutlined } from '@ant-design/icons'

// ==================== 类型（与 SocialHub 共用结构） ====================

export interface PersonaLite {
  id: number
  name: string
  bio: string | null
  disclaimer: string | null
  content_pillars: { name: string; ratio: number }[]
}

// ==================== 图卡 / 排版配置（持久化到 social_posts.card_config） ====================

export interface CardConfig {
  generate_cards: boolean
  theme: string
  template: string
  font: string
  font_scale: string
  cover_title: string
  cover_sub: string
  brand: string
  with_cover: boolean
  with_disclaimer: boolean
  with_tags_card: boolean
  with_watermark: boolean
  order: string[]
}

export const DEFAULT_CARD_CONFIG: CardConfig = {
  generate_cards: true,
  theme: 'paper',
  template: 'basic',
  font: 'system',
  font_scale: 'md',
  cover_title: '',
  cover_sub: '',
  brand: 'Founder of OptionsOnSpot',
  with_cover: true,
  with_disclaimer: true,
  with_tags_card: true,
  with_watermark: true,
  order: [],
}

export const normalizeCardConfig = (raw: unknown): CardConfig => {
  const config = (raw && typeof raw === 'object' ? raw : {}) as Partial<CardConfig>
  return {
    generate_cards: config.generate_cards !== false,
    theme: typeof config.theme === 'string' ? config.theme : DEFAULT_CARD_CONFIG.theme,
    // 版式、字体、字号：非法值一律回退默认，避免旧草稿把渲染带进未知分支
    template: TEMPLATES.some((t) => t.id === config.template) ? (config.template as string) : DEFAULT_CARD_CONFIG.template,
    font: FONTS.some((f) => f.id === config.font) ? (config.font as string) : DEFAULT_CARD_CONFIG.font,
    font_scale: FONT_SCALES.some((s) => s.id === config.font_scale) ? (config.font_scale as string) : DEFAULT_CARD_CONFIG.font_scale,
    // 封面主标：留空则回退到笔记标题（title）
    cover_title: typeof config.cover_title === 'string' ? config.cover_title : '',
    cover_sub: typeof config.cover_sub === 'string' ? config.cover_sub : '',
    brand: typeof config.brand === 'string' ? config.brand : DEFAULT_CARD_CONFIG.brand,
    // 封面卡：关掉后第一张直接是正文页（交易周记这类首屏自带信息的内容用）
    with_cover: config.with_cover !== false,
    with_disclaimer: config.with_disclaimer !== false,
    with_tags_card: config.with_tags_card !== false,
    with_watermark: config.with_watermark !== false,
    order: Array.isArray(config.order) ? config.order.filter((k): k is string => typeof k === 'string') : [],
  }
}

// 排版顺序按“组”记录：cards = 生成图卡整体（内部永远按正文顺序），img:<key> = 单张上传图片。
// 旧版逐卡记录（card:cover / card:content-0…）在此归并为 cards 组，正文改动新增的正文卡不会再被排到图片后面。
const CARD_GROUP_KEY = 'cards'

const normalizeOrderKeys = (order: string[]): string[] => {
  const result: string[] = []
  let cardsPlaced = false
  for (const key of order) {
    if (key === CARD_GROUP_KEY || key.startsWith('card:')) {
      if (!cardsPlaced) { result.push(CARD_GROUP_KEY); cardsPlaced = true }
      continue
    }
    if (key.startsWith('img:') && !result.includes(key)) result.push(key)
  }
  if (!cardsPlaced) result.unshift(CARD_GROUP_KEY)
  return result
}

// ==================== 主题 ====================

interface Theme {
  id: string
  name: string
  bg: string
  bgDecor: string
  accent: string
  text: string
  sub: string
  chip: string
  // 该主题最搭的字体 id（仅作推荐标记，不强制切换）
  fontHint: string
}

export const THEMES: Theme[] = [
  { id: 'paper', name: '纸笺白', bg: '#ffffff', bgDecor: 'rgba(15,159,118,0.06)', accent: '#0f9f76', text: '#24332d', sub: '#66736d', chip: 'rgba(15,159,118,0.08)', fontHint: 'yozai' },
  { id: 'midnight', name: '终端蓝', bg: '#0e1220', bgDecor: 'rgba(94,234,212,0.05)', accent: '#5eead4', text: '#eef2fa', sub: '#8a93ab', chip: 'rgba(94,234,212,0.09)', fontHint: 'wenkai' },
  { id: 'ledger', name: '账本绿', bg: '#0d1410', bgDecor: 'rgba(134,239,172,0.05)', accent: '#86efac', text: '#eef5ee', sub: '#93a392', chip: 'rgba(134,239,172,0.09)', fontHint: 'yozai' },
  { id: 'ink', name: '灯下米', bg: '#171310', bgDecor: 'rgba(251,191,36,0.05)', accent: '#fbbf24', text: '#f5efe6', sub: '#a89d8c', chip: 'rgba(251,191,36,0.09)', fontHint: 'xiaolai' },
]

// 卡片逻辑尺寸（3:4），导出 pixelRatio=2 → 1240x1654，对应小红书 3:4 推荐 1242x1660
const CARD_W = 620
const CARD_H = 827

const FONT_STACK = "-apple-system, 'PingFang SC', 'Noto Sans SC', 'Microsoft YaHei', sans-serif"
const MONO_STACK = "'SF Mono', Menlo, Consolas, monospace"

// ==================== 字体（自托管 woff2，均为 OFL 授权，授权文件见 public/fonts/） ====================
// 页面渲染只注入 URL 版 @font-face（保持 document.styleSheets 轻量）；
// 导出时再把字体转成 data URL 经 fontEmbedCSS 传给 html-to-image，避免每张卡重复抓取与内联。

export interface CardFont {
  id: string
  name: string
  family: string
  familyName?: string
  url?: string
}

const FONT_BASE = `${import.meta.env.BASE_URL}fonts/`
// 字体文件走一年期 immutable 强缓存（后端下发 Cache-Control），内容更新时必须递增此版本号换 URL 失效旧缓存
const FONT_ASSET_VERSION = '20261221a'
const fontUrl = (file: string): string => `${FONT_BASE}${file}.woff2?v=${FONT_ASSET_VERSION}`

export const FONTS: CardFont[] = [
  { id: 'system', name: '系统黑体', family: FONT_STACK },
  { id: 'yozai', name: '悠哉手写', family: `'SH Yozai', ${FONT_STACK}`, familyName: 'SH Yozai', url: fontUrl('yozai') },
  { id: 'xiaolai', name: '小赖手写', family: `'SH Xiaolai', ${FONT_STACK}`, familyName: 'SH Xiaolai', url: fontUrl('xiaolai') },
  { id: 'wenkai', name: '霞鹜文楷', family: `'SH WenKai', ${FONT_STACK}`, familyName: 'SH WenKai', url: fontUrl('wenkai') },
  { id: 'longcang', name: '龙藏行草', family: `'SH LongCang', ${FONT_STACK}`, familyName: 'SH LongCang', url: fontUrl('longcang') },
]

const fontCssCache = new Map<string, Promise<string>>()
const injectedFonts = new Set<string>()

const injectFontFace = (font: CardFont): void => {
  if (!font.familyName || !font.url || injectedFonts.has(font.id)) return
  const style = document.createElement('style')
  style.dataset.cardFont = font.id
  // font-weight 100-900：单字重字体声明为全字重区间，避免浏览器合成假粗体把手写体描糊
  style.textContent = `@font-face{font-family:'${font.familyName}';src:url(${font.url}) format('woff2');font-weight:100 900;font-style:normal;font-display:swap;}`
  document.head.appendChild(style)
  injectedFonts.add(font.id)
}

const blobToDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })

// 返回导出用的 @font-face CSS（含 data URL）；系统字体返回空串
export const loadCardFont = async (font: CardFont): Promise<string> => {
  if (!font.familyName || !font.url) return ''
  injectFontFace(font)
  const cached = fontCssCache.get(font.id)
  if (cached) return cached
  const task = (async () => {
    const response = await fetch(font.url as string)
    if (!response.ok) throw new Error(`字体加载失败：${font.name}`)
    const dataUrl = await blobToDataUrl(await response.blob())
    // 等字体真正就绪再返回，避免导出瞬间回退到系统字体
    await document.fonts.load(`30px '${font.familyName}'`, '慢生活')
    return `@font-face{font-family:'${font.familyName}';src:url(${dataUrl}) format('woff2');font-weight:100 900;font-style:normal;}`
  })()
  // 失败不缓存，避免一次网络抖动让该字体永久不可用
  task.catch(() => fontCssCache.delete(font.id))
  fontCssCache.set(font.id, task)
  return task
}

// ==================== 版式模板 ====================

export interface CardTemplate {
  id: string
  name: string
  hint: string
}

export const TEMPLATES: CardTemplate[] = [
  { id: 'basic', name: '基础', hint: '极简网格' },
  { id: 'sticky', name: '便签', hint: '便签纸 + 横线' },
  { id: 'memo', name: '备忘', hint: '点阵纸 + 胶带' },
]

interface TemplateLayout {
  padX: number
  headerTop: number
  bodyTop: number
  bodyBottom: number
  footerBottom: number
  paper: boolean
}

const LAYOUTS: Record<string, TemplateLayout> = {
  basic: { padX: 44, headerTop: 44, bodyTop: 140, bodyBottom: 80, footerBottom: 34, paper: false },
  // 纸张内缩 26px：正文可用宽 492px；正文区高度 = 827 - 168 - 96 - 74（序号行）
  sticky: { padX: 64, headerTop: 62, bodyTop: 168, bodyBottom: 96, footerBottom: 54, paper: true },
  memo: { padX: 64, headerTop: 62, bodyTop: 168, bodyBottom: 96, footerBottom: 54, paper: true },
}

// ==================== 字号档位 ====================
// 只缩放正文与封面主标；页眉/页脚/标签/免责卡字号固定，不随档位变化。

export interface FontScale {
  id: string
  name: string
  bodySize: number
  coverScale: number
}

export const FONT_SCALES: FontScale[] = [
  { id: 'sm', name: '小', bodySize: 26, coverScale: 0.88 },
  { id: 'md', name: '标准', bodySize: 30, coverScale: 1 },
  { id: 'lg', name: '大', bodySize: 34, coverScale: 1.12 },
]

interface Metrics {
  bodySize: number
  lineHeight: number
  paraGap: number
  coverScale: number
}

// 行高与段落间距随字号联动：纸张版式的横线/点阵按 lineHeight 画，段落间距取整行才能让基线落在格线上
const deriveMetrics = (layout: TemplateLayout, scale: FontScale): Metrics => {
  const lineHeight = layout.paper ? Math.round(scale.bodySize * 1.74) : scale.bodySize * 1.75
  return {
    bodySize: scale.bodySize,
    lineHeight,
    paraGap: layout.paper ? lineHeight : Math.round(scale.bodySize * 0.6),
    coverScale: scale.coverScale,
  }
}

interface Capacity {
  maxLines: number
  charsPerLine: number
  maxChunk: number
  gapLines: number
}

const BODY_HEADER_H = 74  // 正文卡顶部的序号行（44px）+ 与正文的间距（30px）

// 分卡容量由版式与字号推导：每行字数 = 可用宽 / 字号，行数 = 正文区高度 / 行高（留 2% 余量防贴边）。
// 标准档在两种版式下都正好是 9 行（基础 17 字/行、纸张 16 字/行），与加档位前完全一致。
const deriveCapacity = (layout: TemplateLayout, metrics: Metrics): Capacity => {
  const inner = CARD_W - layout.padX * 2
  const area = CARD_H - layout.bodyTop - layout.bodyBottom - BODY_HEADER_H
  const charsPerLine = Math.max(1, Math.floor(inner / metrics.bodySize))
  const maxLines = Math.max(1, Math.floor((area * 0.98) / metrics.lineHeight))
  return {
    maxLines,
    charsPerLine,
    maxChunk: charsPerLine * maxLines,
    gapLines: layout.paper ? 1 : 0,
  }
}

// ==================== 纸张配色（主题 × 纸张版式的搭配表） ====================
// 纸张版式的核心是「浅色纸 + 深色墨」：手写体在深色纸上会发灰、荧光色在深色纸上刺眼，
// 所以三套深色主题改成「深色桌面 + 浅色纸」，主题只决定桌面底色、纸张冷暖与笔迹色。
// 纸笺白保持原样（薄荷底 + 米色纸），其余三套各自给纸色、墨色、格线、笔迹色单独调色。

interface Paper {
  backdrop: string
  sheet: string
  ink: string
  sub: string
  line: string
  accent: string
  chip: string
  shadow: string
}

const PAPER_PALETTES: Record<string, Paper> = {
  // 纸笺白：薄荷绿桌面 + 米色便签纸 + 墨绿笔迹（沿用原有观感）
  paper: {
    backdrop: 'rgb(207, 236, 228)',
    sheet: '#fffdf4',
    ink: '#2c2a26',
    sub: '#7a7468',
    line: 'rgba(120,104,72,0.26)',
    accent: 'rgb(13, 135, 100)',
    chip: 'rgba(15,159,118,0.10)',
    shadow: 'rgba(70,58,24,0.18)',
  },
  // 终端蓝：藏青桌面 + 冷白纸 + 靛蓝笔迹
  midnight: {
    backdrop: '#1a2238',
    sheet: '#f7f8fc',
    ink: '#1f2433',
    sub: '#6d7590',
    line: 'rgba(70,86,140,0.22)',
    accent: '#3d5bd9',
    chip: 'rgba(61,91,217,0.10)',
    shadow: 'rgba(6,10,28,0.5)',
  },
  // 账本绿：墨绿桌面 + 淡青白纸 + 松绿笔迹
  ledger: {
    backdrop: '#132a1e',
    sheet: '#f8fbf5',
    ink: '#1e2a21',
    sub: '#6c7d6f',
    line: 'rgba(60,110,80,0.24)',
    accent: '#2f7d57',
    chip: 'rgba(47,125,87,0.10)',
    shadow: 'rgba(5,18,10,0.5)',
  },
  // 灯下米：暖棕桌面 + 旧米黄纸 + 琥珀棕笔迹
  ink: {
    backdrop: '#2b2017',
    sheet: '#fdf6e6',
    ink: '#2b2118',
    sub: '#85735f',
    line: 'rgba(140,105,60,0.26)',
    accent: '#b0731a',
    chip: 'rgba(176,115,26,0.12)',
    shadow: 'rgba(28,18,6,0.5)',
  },
}

const paperOf = (theme: Theme): Paper => PAPER_PALETTES[theme.id] ?? PAPER_PALETTES.paper


// ==================== 正文自动分卡 ====================

// 容量按「行」预算，正文区高度与可用宽度由版式决定（见 LAYOUTS / CAPACITIES）。
// （Footer 是 absolute 定位不占流，超出不会挤开页脚，而是压在页脚上或被 overflow:hidden 裁掉）

// 段落间的空行：基础版式渲染成 CSS 间距（不占行数），横线/点阵版式占整行（保持基线落在格线上）
const estLines = (s: string, cap: Capacity): number => {
  const paras = s.split('\n\n')
  const lines = paras.reduce(
    (n, para) =>
      n + para.split('\n').reduce((m, line) => m + (line.trim() ? Math.max(1, Math.ceil([...line].length / cap.charsPerLine)) : 0), 0),
    0,
  )
  return lines + cap.gapLines * Math.max(0, paras.length - 1)
}

const fitsCard = (s: string, cap: Capacity): boolean => estLines(s, cap) <= cap.maxLines && s.length <= cap.maxChunk

const hardSplit = (s: string, cap: Capacity): string[] => {
  const limit = cap.charsPerLine * cap.maxLines
  const chars = [...s]
  const out: string[] = []
  for (let i = 0; i < chars.length; i += limit) out.push(chars.slice(i, i + limit).join(''))
  return out
}

const splitLongParagraph = (p: string, cap: Capacity): string[] => {
  if (fitsCard(p, cap)) return [p]
  const sentences = p.replace(/([。！？!?；;])/g, '$1\u0001').split('\u0001').filter(Boolean)
  const chunks: string[] = []
  let cur = ''
  const flush = () => {
    if (cur.trim()) chunks.push(cur.trim())
    cur = ''
  }
  for (const s of sentences) {
    if (!fitsCard(s, cap)) {
      // 单句就超容量（缺标点的长句）：硬切，避免溢出被裁
      flush()
      chunks.push(...hardSplit(s, cap))
      continue
    }
    if (cur && !fitsCard(cur + s, cap)) flush()
    cur += s
  }
  flush()
  return chunks
}

const splitBody = (body: string, cap: Capacity): string[] => {
  const chunks: string[] = []
  // `---` 是硬分页标记：正文里单独写一行即可强制断开，用于保护语义边界
  for (const block of body.split(/\n\s*---\s*\n/)) {
    let paras = block.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean)
    if (paras.length <= 1) {
      paras = block.split(/\n/).map((s) => s.trim()).filter(Boolean)
    }
    let cur = ''
    for (const p of paras) {
      for (const piece of splitLongParagraph(p, cap)) {
        // 容量贪心：能放进当前卡就放，放不下才开新卡。
        // 正文统一 30px 字号，卡片留白只能靠合并填满，所以不设语义保护。
        const next = cur ? `${cur}\n\n${piece}` : piece
        if (cur && !fitsCard(next, cap)) {
          chunks.push(cur)
          cur = piece
        } else {
          cur = next
        }
      }
    }
    if (cur) chunks.push(cur)
  }
  return chunks
}

// ==================== 卡片渲染（纯内联样式，保证导出还原度） ====================

type CardKind = 'cover' | 'content' | 'tags' | 'disclaimer'

interface CardSpec {
  kind: CardKind
  index?: number
  text?: string
}

const cardKeyOf = (spec: CardSpec): string =>
  spec.kind === 'content' ? `card:content-${spec.index}` : `card:${spec.kind}`

const cardLabelOf = (spec: CardSpec): string => {
  if (spec.kind === 'cover') return '封面卡'
  if (spec.kind === 'content') return `正文卡 ${String((spec.index ?? 0) + 1).padStart(2, '0')}`
  if (spec.kind === 'tags') return '标签卡'
  return '免责卡'
}

// 封面标题自适应字号：优先一行放下；多行时保证每行 ≥2 字，避免「了」这类单字孤行
const coverTitleFontSize = (text: string, innerWidth: number, scale = 1): number => {
  const chars = [...(text || '')]
  const maxSize = Math.round(58 * scale)
  const minSize = Math.round(30 * scale)
  for (let size = maxSize; size >= minSize; size -= 2) {
    const perLine = Math.floor(innerWidth / size)
    if (perLine <= 0) continue
    if (chars.length <= perLine) return size
    const lines = Math.ceil(chars.length / perLine)
    const lastLine = chars.length - (lines - 1) * perLine
    if (lines <= 3 && lastLine >= 2) return size
  }
  return minSize
}

const decorStyle = (theme: Theme): React.CSSProperties => ({
  position: 'absolute',
  inset: 0,
  backgroundImage: `linear-gradient(${theme.bgDecor} 1px, transparent 1px), linear-gradient(90deg, ${theme.bgDecor} 1px, transparent 1px)`,
  backgroundSize: '52px 52px',
  pointerEvents: 'none',
})

// 纸张版式背景层：便签 = 圆角纸 + 顶部色条；备忘 = 圆角纸 + 点阵 + 侧边线 + 胶带
const PaperLayers: React.FC<{ templateId: string; paper: Paper }> = ({ templateId, paper }) => (
  <>
    <div style={{ position: 'absolute', inset: 26, borderRadius: 22, background: paper.sheet, boxShadow: `0 14px 34px ${paper.shadow}` }} />
    {templateId === 'sticky' && (
      <div style={{ position: 'absolute', left: 26, right: 26, top: 26, height: 16, borderRadius: '22px 22px 0 0', background: paper.accent, opacity: 0.9 }} />
    )}
    {templateId === 'memo' && (
      <>
        <div
          style={{
            position: 'absolute',
            inset: 26,
            borderRadius: 22,
            backgroundImage: `radial-gradient(${paper.line} 1.6px, transparent 1.7px)`,
            backgroundSize: '26px 26px',
            backgroundPosition: '20px 24px',
          }}
        />
        <div style={{ position: 'absolute', left: 50, top: 26, bottom: 26, width: 2, background: paper.accent, opacity: 0.4 }} />
        <div style={{ position: 'absolute', left: '50%', top: 12, width: 150, height: 34, transform: 'translateX(-50%) rotate(-2deg)', background: paper.accent, opacity: 0.3, borderRadius: 3 }} />
      </>
    )}
  </>
)

// 便签横线：画在正文容器内部，行距 = 正文 lineHeight、段落间距也取整行，保证基线始终落在格线上
const ruledStyle = (paper: Paper, lineHeight: number): React.CSSProperties => ({
  position: 'absolute',
  inset: 0,
  backgroundImage: `repeating-linear-gradient(to bottom, transparent 0, transparent ${lineHeight - 1}px, ${paper.line} ${lineHeight - 1}px, ${paper.line} ${lineHeight}px)`,
  pointerEvents: 'none',
})

const Header: React.FC<{ accent: string; personaName: string; top: number; padX: number }> = ({ accent, personaName, top, padX }) => {
  // 右上角留空：让位给小红书自带的图片计数（文章分类在右下角页脚）
  return (
    <div style={{ position: 'absolute', left: padX, right: padX, top }}>
      <span style={{ color: accent, fontSize: 22, fontWeight: 700, letterSpacing: 1, whiteSpace: 'nowrap' }}>{personaName}</span>
    </div>
  )
}

const Footer: React.FC<{ sub: string; brand: string; category?: string | null; categorySeq?: number | null; bottom: number; padX: number }> = ({ sub, brand, category, categorySeq, bottom, padX }) => {
  // 右下角显示文章分类（带自动编号），避开小红书右上角自带的图片计数
  const name = category?.trim() || ''
  const tag = name
    ? categorySeq
      ? `${name} · ${String(Math.min(categorySeq, 99)).padStart(2, '0')}`
      : name
    : ''
  return (
    <div style={{ position: 'absolute', left: padX, right: padX, bottom, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
      <span style={{ color: sub, fontSize: 17 }}>{brand}</span>
      <span style={{ color: sub, fontSize: 17, fontFamily: MONO_STACK, textAlign: 'right', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{tag}</span>
    </div>
  )
}

// 平铺斜纹防盗水印：人设名半透明重复铺满整卡，随导出 PNG 一起画入
const WatermarkLayer: React.FC<{ ink: string; text: string; fontFamily: string }> = ({ ink, text, fontFamily }) => {
  if (!text || !text.trim()) return null
  return (
    <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none' }}>
      <div
        style={{
          position: 'absolute',
          top: '50%',
          left: '50%',
          width: '170%',
          display: 'flex',
          flexWrap: 'wrap',
          gap: '96px 72px',
          justifyContent: 'center',
          transform: 'translate(-50%, -50%) rotate(-20deg)',
        }}
      >
        {Array.from({ length: 28 }).map((_, i) => (
          <span
            key={i}
            style={{
              color: ink,
              opacity: 0.06,
              fontSize: 24,
              fontWeight: 600,
              whiteSpace: 'nowrap',
              fontFamily,
              transform: `translateX(${i % 2 ? 64 : 0}px)`,
            }}
          >
            {text}
          </span>
        ))}
      </div>
    </div>
  )
}

const CardView: React.FC<{
  spec: CardSpec
  theme: Theme
  templateId: string
  layout: TemplateLayout
  metrics: Metrics
  paper: Paper | null
  fontFamily: string
  personaName: string
  brand: string
  coverSub: string
  tags: string[]
  disclaimer: string
  withWatermark?: boolean
  category?: string | null
  categorySeq?: number | null
}> = ({ spec, theme, templateId, layout, metrics, paper, fontFamily, personaName, brand, coverSub, tags, disclaimer, withWatermark, category, categorySeq }) => {
  const ink = paper ? paper.ink : theme.text
  const sub = paper ? paper.sub : theme.sub
  const accent = paper ? paper.accent : theme.accent
  const inner = CARD_W - layout.padX * 2

  const base: React.CSSProperties = {
    width: CARD_W,
    height: CARD_H,
    background: paper ? paper.backdrop : theme.bg,
    color: ink,
    fontFamily,
    padding: 0,
    boxSizing: 'border-box',
    position: 'relative',
    overflow: 'hidden',
    flexShrink: 0,
  }

  // 背景：基础版式用主题网格，纸张版式用纸 + 装饰层
  const backdrop = paper ? <PaperLayers templateId={templateId} paper={paper} /> : <div style={decorStyle(theme)} />

  if (spec.kind === 'cover') {
    return (
      <div style={base}>
        {backdrop}
        {withWatermark && <WatermarkLayer ink={ink} text={personaName} fontFamily={fontFamily} />}
        <Header accent={accent} personaName={personaName} top={layout.headerTop} padX={layout.padX} />
        <div style={{ position: 'absolute', top: '38%', left: layout.padX, right: layout.padX, transform: 'translateY(-50%)' }}>
          <div style={{ width: 56, height: 6, background: accent, marginBottom: 28 }} />
          <div style={{ fontSize: coverTitleFontSize(spec.text || '', inner, metrics.coverScale), fontWeight: 800, lineHeight: 1.3, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
            {spec.text}
          </div>
          {coverSub && (
            <div style={{ marginTop: 26, fontSize: 28, lineHeight: 1.6, color: sub, whiteSpace: 'pre-wrap' }}>
              {coverSub}
            </div>
          )}
        </div>
        <Footer sub={sub} brand={brand} category={category} categorySeq={categorySeq} bottom={layout.footerBottom} padX={layout.padX} />
      </div>
    )
  }

  if (spec.kind === 'content') {
    // 全部顶部对齐：序号与首行位置固定，翻页节奏稳定
    return (
      <div style={base}>
        {backdrop}
        {withWatermark && <WatermarkLayer ink={ink} text={personaName} fontFamily={fontFamily} />}
        <Header accent={accent} personaName={personaName} top={layout.headerTop} padX={layout.padX} />
        <div style={{ position: 'absolute', left: layout.padX, right: layout.padX, top: layout.bodyTop, bottom: layout.bodyBottom, display: 'flex', flexDirection: 'column', justifyContent: 'flex-start' }}>
          <div style={{ display: 'flex', gap: 20, alignItems: 'flex-start' }}>
            <span style={{ color: accent, fontSize: 44, fontWeight: 800, fontFamily: MONO_STACK, lineHeight: 1 }}>
              {String((spec.index ?? 0) + 1).padStart(2, '0')}
            </span>
            <span style={{ width: 3, alignSelf: 'stretch', background: accent, opacity: 0.55, flexShrink: 0 }} />
          </div>
          <div style={{ marginTop: 30, fontSize: metrics.bodySize, lineHeight: `${metrics.lineHeight}px`, position: 'relative' }}>
            {templateId === 'sticky' && paper && <div style={ruledStyle(paper, metrics.lineHeight)} />}
            {(spec.text || '').split('\n\n').map((para, i) => (
              <div key={i} style={{ marginTop: i === 0 ? 0 : metrics.paraGap, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                {para}
              </div>
            ))}
          </div>
        </div>
        <Footer sub={sub} brand={brand} category={category} categorySeq={categorySeq} bottom={layout.footerBottom} padX={layout.padX} />
      </div>
    )
  }

  if (spec.kind === 'tags') {
    return (
      <div style={base}>
        {backdrop}
        {withWatermark && <WatermarkLayer ink={ink} text={personaName} fontFamily={fontFamily} />}
        <Header accent={accent} personaName={personaName} top={layout.headerTop} padX={layout.padX} />
        <div style={{ position: 'absolute', left: layout.padX, right: layout.padX, top: layout.bodyTop, display: 'flex', flexWrap: 'wrap', gap: 16, alignContent: 'flex-start' }}>
          {tags.map((t) => (
            <span
              key={t}
              style={{
                padding: '12px 22px',
                borderRadius: 999,
                border: `1px solid ${accent}`,
                color: accent,
                fontSize: 26,
                background: paper ? paper.chip : theme.chip,
              }}
            >
              #{t}
            </span>
          ))}
        </div>
        <Footer sub={sub} brand={brand} category={category} categorySeq={categorySeq} bottom={layout.footerBottom} padX={layout.padX} />
      </div>
    )
  }

  // disclaimer
  return (
    <div style={base}>
      {backdrop}
      {withWatermark && <WatermarkLayer ink={ink} text={personaName} fontFamily={fontFamily} />}
      <Header accent={accent} personaName={personaName} top={layout.headerTop} padX={layout.padX} />
      <div style={{ position: 'absolute', top: '42%', left: layout.padX, right: layout.padX, transform: 'translateY(-50%)' }}>
        <div style={{ fontSize: 30, fontWeight: 700, color: accent, marginBottom: 24 }}>风险提示</div>
        <div style={{ fontSize: 26, lineHeight: 1.8, color: ink, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
          {disclaimer}
        </div>
      </div>
      <Footer sub={sub} brand={brand} category={category} categorySeq={categorySeq} bottom={layout.footerBottom} padX={layout.padX} />
    </div>
  )
}

// ==================== 本地目录句柄持久化（File System Access API） ====================
// 用户首次打包时选择根目录，句柄存 IndexedDB，之后写入静默复用。

type PublishDirHandle = FileSystemDirectoryHandle & {
  queryPermission?: (descriptor: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>
  requestPermission?: (descriptor: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>
}

const idbOpen = (): Promise<IDBDatabase> => new Promise((resolve, reject) => {
  const req = indexedDB.open('socialhub-fs', 1)
  req.onupgradeneeded = () => req.result.createObjectStore('handles')
  req.onsuccess = () => resolve(req.result)
  req.onerror = () => reject(req.error)
})

const idbGet = async <T,>(key: string): Promise<T | null> => {
  const db = await idbOpen()
  return new Promise((resolve, reject) => {
    const tx = db.transaction('handles', 'readonly')
    const req = tx.objectStore('handles').get(key)
    req.onsuccess = () => resolve((req.result as T) ?? null)
    req.onerror = () => reject(req.error)
  })
}

const idbSet = async (key: string, value: unknown): Promise<void> => {
  const db = await idbOpen()
  return new Promise((resolve, reject) => {
    const tx = db.transaction('handles', 'readwrite')
    tx.objectStore('handles').put(value, key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

const idbDelete = async (key: string): Promise<void> => {
  const db = await idbOpen()
  return new Promise((resolve, reject) => {
    const tx = db.transaction('handles', 'readwrite')
    tx.objectStore('handles').delete(key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

// ==================== 主组件：发布效果预览 ====================
// 手机 = 图文上下，电脑 = 图文左右；只模拟布局与交互，不仿平台 UI 外壳。
// 轮播 = 按正文生成的图卡 + 已上传图片，顺序由 config.order 决定并随草稿保存。

export interface PreviewImage {
  key: string
  url: string
  name: string
}

interface CardStudioProps {
  personas: PersonaLite[]
  value: { persona_id: number; post_id?: number | null; title: string; body: string; caption?: string | null; tags: string[]; pillar?: string | null; pillar_seq?: number | null }
  images?: PreviewImage[]
  config: CardConfig
  onConfigChange: (patch: Partial<CardConfig>) => void
}

type Device = 'mobile' | 'desktop'

interface Slide {
  key: string
  kind: 'card' | 'image'
  cardIdx: number
  name: string
  url?: string
}

type LayoutGroup =
  | { key: typeof CARD_GROUP_KEY; kind: 'cards' }
  | { key: string; kind: 'image'; slide: Slide }

export interface CardStudioHandle {
  createPublishBundle: () => Promise<void>
}

const CardStudio = React.forwardRef<CardStudioHandle, CardStudioProps>(({ personas, value, images = [], config, onConfigChange }, ref) => {
  const [packing, setPacking] = useState(false)
  const [bundleLinks, setBundleLinks] = useState<{ dir: string; localBase: string; savedLocal: boolean; links: { name: string; url: string }[] } | null>(null)
  const [zoomCard, setZoomCard] = useState<number | null>(null)
  const [zoomImage, setZoomImage] = useState<string | null>(null)
  const [device, setDevice] = useState<Device>('desktop')
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [stageWidth, setStageWidth] = useState(300)

  const cardRefs = useRef<(HTMLDivElement | null)[]>([])
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const touchX = useRef<number | null>(null)

  const { persona_id: personaId, post_id: postId, title, body, caption: captionNote, tags, pillar, pillar_seq: pillarSeq } = value
  const { generate_cards: generateCards, theme: themeId, template: templateId, font: fontId, font_scale: fontScaleId, cover_title: coverTitle, cover_sub: coverSub, brand, with_cover: withCover, with_disclaimer: withDisclaimer, with_tags_card: withTagsCard, with_watermark: withWatermark, order } = config
  const persona = personas.find((p) => p.id === personaId)
  const theme = THEMES.find((t) => t.id === themeId) ?? THEMES[0]
  const layout = LAYOUTS[templateId] ?? LAYOUTS.basic
  const font = FONTS.find((f) => f.id === fontId) ?? FONTS[0]
  const fontScale = FONT_SCALES.find((s) => s.id === fontScaleId) ?? FONT_SCALES[1]
  const metrics = useMemo(() => deriveMetrics(layout, fontScale), [layout, fontScale])
  const capacity = useMemo(() => deriveCapacity(layout, metrics), [layout, metrics])
  const paper = useMemo(() => (layout.paper ? paperOf(theme) : null), [layout.paper, theme])

  // 预览阶段就把字体拉起来（否则手写体卡片在导出前一直显示系统黑体）
  useEffect(() => {
    loadCardFont(font).catch(() => {})
  }, [font])

  const cards = useMemo<CardSpec[]>(() => {
    // 封面主标优先用 cover_title（钩子），留空回退到笔记标题；两者在信息流里是独立展示位
    const list: CardSpec[] = withCover ? [{ kind: 'cover', text: coverTitle.trim() || title || '标题待填写' }] : []
    splitBody(body, capacity).forEach((text, i) => list.push({ kind: 'content', index: i, text }))
    if (withTagsCard && tags.length > 0) list.push({ kind: 'tags' })
    if (withDisclaimer) list.push({ kind: 'disclaimer' })
    return list
  }, [withCover, coverTitle, title, body, tags, withTagsCard, withDisclaimer, capacity])

  const cardSlides = useMemo<Slide[]>(
    () => generateCards
      ? cards.map((spec, i) => ({ key: cardKeyOf(spec), kind: 'card' as const, cardIdx: i, name: cardLabelOf(spec) }))
      : [],
    [generateCards, cards],
  )
  const imageSlides = useMemo<Slide[]>(
    () => images.map((img) => ({ key: `img:${img.key}`, kind: 'image' as const, cardIdx: -1, url: img.url, name: img.name })),
    [images],
  )

  // 组级排版：图卡组（内部按正文顺序）与上传图片之间的先后由 order 决定；新图片追加到末尾
  const orderedGroups = useMemo<LayoutGroup[]>(() => {
    const groupOrder = normalizeOrderKeys(order)
    const byKey = new Map(imageSlides.map((slide) => [slide.key, slide]))
    const groups: LayoutGroup[] = []
    const seen = new Set<string>()
    for (const key of groupOrder) {
      if (key === CARD_GROUP_KEY) {
        if (cardSlides.length) { groups.push({ key: CARD_GROUP_KEY, kind: 'cards' }); seen.add(CARD_GROUP_KEY) }
        continue
      }
      const slide = byKey.get(key)
      if (slide) { groups.push({ key, kind: 'image', slide }); seen.add(key) }
    }
    for (const slide of imageSlides) if (!seen.has(slide.key)) groups.push({ key: slide.key, kind: 'image', slide })
    return groups
  }, [order, imageSlides, cardSlides])

  const slides = useMemo<Slide[]>(
    () => orderedGroups.flatMap((group) => group.kind === 'cards' ? cardSlides : [group.slide]),
    [orderedGroups, cardSlides],
  )

  // 预览位置以「当前卡片的 key」为状态源：切主题/字体/字号/改正文导致重新分卡后，
  // 同一张内容卡（card:content-N）的 key 不变，仍能对上，预览不退回第一张；
  // key 对不上（该卡被删/顺序调整后）则回退到上次有效索引并 clamp。
  const lastValidIdxRef = useRef(0)
  const activeIdx = useMemo(() => {
    if (slides.length === 0) return 0
    if (activeKey) {
      const idx = slides.findIndex((slide) => slide.key === activeKey)
      if (idx >= 0) return idx
    }
    return Math.min(lastValidIdxRef.current, slides.length - 1)
  }, [slides, activeKey])
  useEffect(() => {
    lastValidIdxRef.current = activeIdx
  }, [activeIdx])

  useEffect(() => {
    const el = viewportRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width
      if (width) setStageWidth(width)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [device])

  const cardScale = stageWidth / CARD_W
  const personaName = persona?.name ?? '未选人设'
  const disclaimer = persona?.disclaimer ?? '仅为个人记录，不构成投资建议。'
  const fileNameBase = (personaName || 'cards').replace(/[^\w\u4e00-\u9fff-]+/g, '_')

  const renderCard = (spec: CardSpec, cardIdx: number) => (
    <CardView
      spec={spec}
      theme={theme}
      templateId={templateId}
      layout={layout}
      metrics={metrics}
      paper={paper}
      fontFamily={font.family}
      personaName={personaName}
      brand={brand}
      coverSub={coverSub}
      tags={tags}
      disclaimer={disclaimer}
      withWatermark={withWatermark}
      category={pillar}
      categorySeq={pillarSeq}
    />
  )

  // 导出参数：自定义字体走 fontEmbedCSS（预取一次 data URL，全部卡片复用）；
  // 系统字体走 skipFonts，避免把页面上其它 @font-face 一起内联进每张卡。
  const exportOptions = async () => {
    const css = await loadCardFont(font)
    const backgroundColor = paper ? paper.backdrop : theme.bg
    return css
      ? { pixelRatio: 2, backgroundColor, fontEmbedCSS: css }
      : { pixelRatio: 2, backgroundColor, skipFonts: true }
  }

  const exportOne = async (idx: number, filename?: string) => {
    const node = cardRefs.current[idx]
    if (!node) return
    const dataUrl = await toPng(node, await exportOptions())
    const a = document.createElement('a')
    a.download = filename || `${fileNameBase}-${String(idx + 1).padStart(2, '0')}.png`
    a.href = dataUrl
    a.click()
  }

  // ==================== 一键发布包：归档到服务器 publish/分类/编号_时间戳/ ====================
  // 按钮在编辑器右上角（与保存草稿同区），由父组件经 ref 调用

  React.useImperativeHandle(ref, () => ({ createPublishBundle }))

  const createPublishBundle = async () => {
    if (!postId) {
      message.warning('请先保存草稿，再生成发布包')
      return
    }
    if (!slides.length) {
      message.warning('没有可打包的素材')
      return
    }
    if (slides.length > 18) {
      message.warning('已超过小红书 18 张上限，请精简后再打包')
      return
    }
    setPacking(true)
    try {
      const options = await exportOptions()
      const files: File[] = []
      for (const [pos, slide] of slides.entries()) {
        const num = String(pos + 1).padStart(2, '0')
        if (slide.kind === 'card') {
          const node = cardRefs.current[slide.cardIdx]
          if (!node) throw new Error('图卡渲染节点缺失')
          // toBlob 直接产出 Blob，避免 fetch(data:) 受 CSP connect-src 限制
          const cardBlob = await toBlob(node, options)
          if (!cardBlob) throw new Error(`图卡渲染失败（第 ${pos + 1} 张）`)
          files.push(new File([cardBlob], `${num}.png`, { type: 'image/png' }))
        } else {
          if (!slide.url) throw new Error(`图片素材链接缺失（第 ${pos + 1} 张）`)
          const response = await fetch(slide.url)
          if (!response.ok) throw new Error(`图片素材读取失败（第 ${pos + 1} 张）`)
          const blob = await response.blob()
          const ext = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg'
          files.push(new File([blob], `${num}.${ext}`, { type: blob.type || 'image/jpeg' }))
        }
      }
      // 文案.txt 优先用发布文案（AI 总结版），留空回退正文全文
      const captionText = [title || '', (captionNote || body) || '', tags.map((t) => `#${t}`).join(' ')].filter((s) => s.trim()).join('\n\n')
      files.push(new File([captionText], '文案.txt', { type: 'text/plain' }))
      const form = new FormData()
      files.forEach((f) => form.append('files', f, f.name))
      const token = localStorage.getItem('socialhub.authToken') || ''
      const response = await fetch(`/api/social/posts/${postId}/publish-bundle`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.detail || `发布包生成失败 ${response.status}`)
      const { dir, files: names } = data.data as { dir: string; files: string[] }
      const link = (name: string) =>
        `/api/social/publish-bundles/file?path=${encodeURIComponent(`${dir}/${name}`)}&token=${encodeURIComponent(token)}`
      // 本地落盘：优先写入用户指定目录（Chrome/Edge，按 账号/分类/编号/时间戳 子目录），否则回退 zip 下载
      // 编号/时间戳 两级直接取服务器返回 dir 的末两段，保证与服务器归档结构一致
      const categorySeg = (pillar || '未分类').trim() || '未分类'
      const dirParts = dir.split('/')
      const localBase = `${personaName}/${categorySeg}/${dirParts.slice(-2).join('/')}`
      let savedLocal = false
      const picker = (window as unknown as { showDirectoryPicker?: (opts?: { mode?: string; id?: string }) => Promise<PublishDirHandle> }).showDirectoryPicker
      if (picker) {
        try {
          let root = await idbGet<PublishDirHandle>('publishRoot')
          if (root && (await root.queryPermission?.({ mode: 'readwrite' })) !== 'granted') {
            if ((await root.requestPermission?.({ mode: 'readwrite' })) !== 'granted') root = null
          }
          if (!root) {
            root = await picker({ mode: 'readwrite', id: 'socialhub-publish' })
            await idbSet('publishRoot', root)
          }
          let dirHandle = root
          for (const seg of localBase.split('/')) {
            dirHandle = await dirHandle.getDirectoryHandle(seg, { create: true })
          }
          for (const f of files) {
            const fileHandle = await dirHandle.getFileHandle(f.name, { create: true })
            const writable = await fileHandle.createWritable()
            await writable.write(f)
            await writable.close()
          }
          savedLocal = true
          message.success(`素材已按序写入本地目录：${localBase}`)
        } catch (e) {
          if ((e as Error).name === 'AbortError') message.info('已取消选择目录，改为下载 zip')
        }
      }
      if (!savedLocal) {
        // 回退：下载 zip（内部同样按 账号/分类/编号/时间戳 组织）
        const zipName = names[names.length - 1]
        const zipResponse = await fetch(link(zipName))
        if (zipResponse.ok) {
          const zipBlob = await zipResponse.blob()
          const a = document.createElement('a')
          a.download = zipName
          a.href = URL.createObjectURL(zipBlob)
          a.click()
          setTimeout(() => URL.revokeObjectURL(a.href), 4000)
        }
        message.success('发布包已归档到服务器并下载 zip')
      }
      setBundleLinks({ dir, localBase, savedLocal, links: names.map((name) => ({ name, url: link(name) })) })
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setPacking(false)
    }
  }

  const go = (delta: number) => {
    const next = Math.max(0, Math.min(slides.length - 1, activeIdx + delta))
    setActiveKey(slides[next]?.key ?? null)
  }
  const moveGroup = (from: number, to: number) => {
    if (to < 0 || to >= orderedGroups.length) return
    const next = orderedGroups.map((group) => group.key)
    ;[next[from], next[to]] = [next[to], next[from]]
    onConfigChange({ order: next })
  }
  // 组在最终轮播中的起始位置（用于点击排序项时定位预览）
  const groupStartIndex = (index: number) => orderedGroups
    .slice(0, index)
    .reduce((acc, group) => acc + (group.kind === 'cards' ? cardSlides.length : 1), 0)
  const orderScale = 0.09
  const zoomScale = 0.72

  return (
    <div className="publish-preview">
      <div className="pp-bar">
        <Segmented
          value={device}
          onChange={(v) => setDevice(v as Device)}
          options={[
            { label: <span><MobileOutlined /> 手机视图</span>, value: 'mobile' },
            { label: <span><DesktopOutlined /> 电脑视图</span>, value: 'desktop' },
          ]}
        />
        <span className="pp-bar__switch">
          按正文生成图卡
          <Switch size="small" checked={generateCards} onChange={(v) => onConfigChange({ generate_cards: v })} />
        </span>
        <span className="pp-bar__hint">共 {slides.length} 张（图卡 {cardSlides.length} + 图片 {imageSlides.length}）· {slides[0]?.kind === 'card' ? (withCover ? '第一张为封面' : '第一张为正文页（无封面）') : '第一张为上传图片'} · 布局示意</span>
      </div>

      <div className={`pp-frame pp-frame--${device}`}>
        <div className="pp-gallery">
          <div
            className="pp-gallery__viewport"
            ref={viewportRef}
            onTouchStart={(e) => { touchX.current = e.touches[0].clientX }}
            onTouchEnd={(e) => {
              if (touchX.current === null) return
              const delta = e.changedTouches[0].clientX - touchX.current
              touchX.current = null
              if (Math.abs(delta) > 40) go(delta < 0 ? 1 : -1)
            }}
          >
            {slides.length > 1 && <span className="pp-gallery__counter">{activeIdx + 1} / {slides.length}</span>}
            {slides.length === 0 ? (
              <div className="pp-gallery__empty">暂无图片：开启「按正文生成图卡」或在左侧上传图片</div>
            ) : (
              <div className="pp-gallery__track" style={{ transform: `translateX(-${activeIdx * 100}%)` }}>
                {slides.map((slide) => (
                  <div
                    key={slide.key}
                    className="pp-gallery__slide"
                    onClick={() => {
                      const current = slides[activeIdx]
                      if (current?.kind === 'card') setZoomCard(current.cardIdx)
                      else if (current?.kind === 'image') setZoomImage(current.url || null)
                    }}
                    title="点击放大"
                  >
                    {slide.kind === 'card' ? (
                      <div className="pp-gallery__scaler" style={{ width: CARD_W * cardScale, height: CARD_H * cardScale }}>
                        <div style={{ transform: `scale(${cardScale})`, transformOrigin: 'top left' }}>
                          {renderCard(cards[slide.cardIdx], slide.cardIdx)}
                        </div>
                      </div>
                    ) : (
                      <img className="pp-gallery__image" src={slide.url} alt={slide.name} />
                    )}
                  </div>
                ))}
              </div>
            )}
            {slides.length > 1 && (
              <>
                <button className="pp-gallery__arrow is-prev" disabled={activeIdx === 0} onClick={() => go(-1)} aria-label="上一张"><LeftOutlined /></button>
                <button className="pp-gallery__arrow is-next" disabled={activeIdx === slides.length - 1} onClick={() => go(1)} aria-label="下一张"><RightOutlined /></button>
              </>
            )}
          </div>
          {slides.length > 1 && (
            <div className="pp-gallery__dots">
              {slides.map((slide, i) => (
                <button key={slide.key} className={i === activeIdx ? 'is-active' : ''} onClick={() => setActiveKey(slide.key)} aria-label={`第 ${i + 1} 张`} />
              ))}
            </div>
          )}
        </div>

        <div className="pp-copy">
          <h3 className="pp-copy__title">{title || '标题待填写'}</h3>
          {/* 正文区域优先显示发布文案（粘贴到平台的内容），没有则回退正文全文（与图卡一致） */}
          {captionNote && <small className="pp-copy__source">发布文案（粘贴到笔记正文）</small>}
          <p className={`pp-copy__body${expanded ? '' : ' is-clamped'}`}>{(captionNote || body) || '写下正文后，这里会显示发布后的文案。'}</p>
          {(captionNote || body).length > 120 && (
            <button className="pp-copy__more" onClick={() => setExpanded((v) => !v)}>{expanded ? '收起' : '展开'}</button>
          )}
          {tags.length > 0 && <div className="pp-copy__tags">{tags.map((tag) => <span key={tag}>#{tag}</span>)}</div>}
        </div>
      </div>

      <div className="pp-settings">
        <button className="pp-settings__toggle" onClick={() => setSettingsOpen((v) => !v)}>
          <SettingOutlined /> 排版顺序与导出 <span>{settingsOpen ? '收起' : '展开'}</span>
        </button>
        {settingsOpen && (
          <div className="pp-settings__body">
            <div className="pp-order">
              <div className="pp-order__head">
                <strong>排版顺序</strong>
                <span>调整「生成图卡」与各张上传图片的先后；图卡内部始终按正文顺序，顺序随草稿保存</span>
              </div>
              {orderedGroups.length === 0 && <div className="pp-order__empty">暂无图片素材</div>}
              <div className="pp-order__list">
                {orderedGroups.map((group, i) => {
                  const startIndex = groupStartIndex(i)
                  return (
                    <div className="pp-order__item" key={group.key}>
                      <span className="pp-order__index">{String(i + 1).padStart(2, '0')}</span>
                      <div
                        className="pp-order__thumb"
                        onClick={() => {
                          setActiveKey(slides[startIndex]?.key ?? null)
                          if (group.kind === 'cards') setZoomCard(0)
                          else setZoomImage(group.slide.url || null)
                        }}
                      >
                        {group.kind === 'cards' ? (
                          <div style={{ width: CARD_W * orderScale, height: CARD_H * orderScale, overflow: 'hidden' }}>
                            <div style={{ transform: `scale(${orderScale})`, transformOrigin: 'top left' }}>{renderCard(cards[0], 0)}</div>
                          </div>
                        ) : <img src={group.slide.url} alt={group.slide.name} />}
                      </div>
                      <div className="pp-order__meta">
                        <strong>{group.kind === 'cards' ? `生成图卡 · ${cardSlides.length} 张` : '上传图片'}</strong>
                        <span>{group.kind === 'cards' ? '封面 + 正文 + 免责，按正文顺序' : group.slide.name}</span>
                      </div>
                      <Button size="small" icon={<UpOutlined />} disabled={i === 0} onClick={() => moveGroup(i, i - 1)} aria-label={`上移${group.kind === 'cards' ? '生成图卡' : group.slide.name}`} />
                      <Button size="small" icon={<DownOutlined />} disabled={i === orderedGroups.length - 1} onClick={() => moveGroup(i, i + 1)} aria-label={`下移${group.kind === 'cards' ? '生成图卡' : group.slide.name}`} />
                    </div>
                  )
                })}
              </div>
            </div>

            <div className="card-studio__meta">
              {slides.length > 18 && <span className="is-warning">已超过小红书 18 张上限，请精简后再发布。</span>}
              {slides.length <= 18 && `小红书上限 18 张 · 图卡 3:4（导出 1240×1654）· 主题与文字在左侧表单`}
            </div>
            {!generateCards && <div className="pp-settings__note">已关闭按正文生成图卡：上方设置暂不生效，轮播只使用上传图片。</div>}
          </div>
        )}
      </div>

      {/* 导出用离屏卡片层：保证任何素材状态下 toPng 都有原始 620×827 节点 */}
      <div className="pp-export-layer" aria-hidden="true">
        {cards.map((spec, i) => (
          <div key={i} ref={(el) => { cardRefs.current[i] = el }}>{renderCard(spec, i)}</div>
        ))}
      </div>

      {/* 放大预览弹层 */}
      {(zoomCard !== null || zoomImage) && (
        <div
          onClick={() => { setZoomCard(null); setZoomImage(null) }}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(238,244,240,0.88)',
            zIndex: 1100,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 16,
          }}
        >
          {zoomCard !== null && cards[zoomCard] ? (
            <div style={{ width: CARD_W * zoomScale, height: CARD_H * zoomScale, overflow: 'hidden' }}>
              <div style={{ transform: `scale(${zoomScale})`, transformOrigin: 'top left' }}>
                {renderCard(cards[zoomCard], zoomCard)}
              </div>
            </div>
          ) : (
            <img src={zoomImage || ''} alt="素材预览" style={{ maxWidth: '80vw', maxHeight: '75vh', objectFit: 'contain' }} />
          )}
          <div style={{ display: 'flex', gap: 10 }}>
            {zoomCard !== null && (
              <Button icon={<DownloadOutlined />} onClick={(e) => { e.stopPropagation(); exportOne(zoomCard) }}>
                导出第 {zoomCard + 1} 张
              </Button>
            )}
            <Button onClick={() => { setZoomCard(null); setZoomImage(null) }}>关闭</Button>
          </div>
        </div>
      )}

      {/* 发布包文件链接弹窗（链接自带令牌，手机可直接打开） */}
      <Modal
        title="发布包已生成"
        open={bundleLinks !== null}
        onCancel={() => setBundleLinks(null)}
        footer={
          <Space>
            {bundleLinks?.savedLocal && (
              <Button
                onClick={async () => {
                  await idbDelete('publishRoot')
                  setBundleLinks(null)
                  message.info('已清除本地目录，下次打包将重新选择')
                }}
              >
                更改本地目录
              </Button>
            )}
            <Button type="primary" onClick={() => setBundleLinks(null)}>完成</Button>
          </Space>
        }
        width={520}
      >
        {bundleLinks && (
          <>
            <p style={{ marginTop: 0 }}>
              {bundleLinks.savedLocal
                ? <>本地已写入：<code>{bundleLinks.localBase}</code>（你选择的发布根目录下）</>
                : <>已下载 zip，解压后目录：<code>{bundleLinks.localBase}</code></>}
              <br />
              <small>服务器归档：publish/{bundleLinks.dir}（散装素材 + zip 并存，手机可从下方链接取用）</small>
            </p>
            <ul style={{ paddingLeft: 20, margin: 0 }}>
              {bundleLinks.links.map((item) => (
                <li key={item.name} style={{ marginBottom: 4 }}>
                  <a href={item.url} target="_blank" rel="noreferrer">{item.name}</a>
                </li>
              ))}
            </ul>
          </>
        )}
      </Modal>
    </div>
  )
})

CardStudio.displayName = 'CardStudio'

export default CardStudio
