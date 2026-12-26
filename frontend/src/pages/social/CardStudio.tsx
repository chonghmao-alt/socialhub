import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { toBlob, toPng } from 'html-to-image'
import { Button, Input, Modal, Segmented, Space, Switch, message } from 'antd'
import { DesktopOutlined, DownloadOutlined, DownOutlined, LeftOutlined, MobileOutlined, RightOutlined, SettingOutlined, UpOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'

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

export interface Theme {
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
export const CARD_W = 620
export const CARD_H = 827

const FONT_STACK = "-apple-system, 'PingFang SC', 'Noto Sans SC', 'Microsoft YaHei', sans-serif"
export const MONO_STACK = "'SF Mono', Menlo, Consolas, monospace"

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

export interface TemplateLayout {
  padX: number
  headerTop: number
  bodyTop: number
  bodyBottom: number
  footerBottom: number
  paper: boolean
}

export const LAYOUTS: Record<string, TemplateLayout> = {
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

export interface Metrics {
  bodySize: number
  lineHeight: number
  paraGap: number
  coverScale: number
}

// 行高与段落间距随字号联动：纸张版式的横线/点阵按 lineHeight 画，段落间距取整行才能让基线落在格线上
export const deriveMetrics = (layout: TemplateLayout, scale: FontScale): Metrics => {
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

export interface Paper {
  backdrop: string
  sheet: string
  ink: string
  sub: string
  line: string
  accent: string
  chip: string
  shadow: string
}

export const PAPER_PALETTES: Record<string, Paper> = {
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

export const paperOf = (theme: Theme): Paper => PAPER_PALETTES[theme.id] ?? PAPER_PALETTES.paper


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

type CardKind = 'cover' | 'topgain' | 'toploss' | 'assigned' | 'content' | 'tags' | 'disclaimer'

interface CardSpec {
  kind: CardKind
  index?: number
  text?: string
}

const cardKeyOf = (spec: CardSpec): string =>
  spec.kind === 'content' ? `card:content-${spec.index}` : `card:${spec.kind}`

const cardLabelOf = (spec: CardSpec): string => {
  if (spec.kind === 'cover') return '封面卡'
  if (spec.kind === 'topgain') return '收益标的卡'
  if (spec.kind === 'toploss') return '亏损标的卡'
  if (spec.kind === 'assigned') return '被指派卡'
  if (spec.kind === 'content') return `正文卡 ${String((spec.index ?? 0) + 1).padStart(2, '0')}`
  if (spec.kind === 'tags') return '标签卡'
  return '免责卡'
}

// 封面标题自适应字号：优先一行放下；多行时保证每行 ≥2 字，避免「了」这类单字孤行
export const coverTitleFontSize = (text: string, innerWidth: number, scale = 1): number => {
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

export const decorStyle = (theme: Theme): React.CSSProperties => ({
  position: 'absolute',
  inset: 0,
  backgroundImage: `linear-gradient(${theme.bgDecor} 1px, transparent 1px), linear-gradient(90deg, ${theme.bgDecor} 1px, transparent 1px)`,
  backgroundSize: '52px 52px',
  pointerEvents: 'none',
})

// 纸张版式背景层：便签 = 圆角纸 + 顶部色条；备忘 = 圆角纸 + 点阵 + 侧边线 + 胶带
export const PaperLayers: React.FC<{ templateId: string; paper: Paper }> = ({ templateId, paper }) => (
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

export const Header: React.FC<{ accent: string; personaName: string; top: number; padX: number }> = ({ accent, personaName, top, padX }) => {
  // 右上角留空：让位给小红书自带的图片计数（文章分类在右下角页脚）
  return (
    <div style={{ position: 'absolute', left: padX, right: padX, top }}>
      <span style={{ color: accent, fontSize: 22, fontWeight: 700, letterSpacing: 1, whiteSpace: 'nowrap' }}>{personaName}</span>
    </div>
  )
}

export const Footer: React.FC<{ sub: string; brand: string; category?: string | null; categorySeq?: number | null; bottom: number; padX: number }> = ({ sub, brand, category, categorySeq, bottom, padX }) => {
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
export const WatermarkLayer: React.FC<{ ink: string; text: string; fontFamily: string }> = ({ ink, text, fontFamily }) => {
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

// ==================== 周报数据封面（交易复盘笔记专用） ====================
// 交易复盘笔记的封面直接给周报数据（钩子标题 / 盈亏 / 胜率 / 了结结构一行 / 报告日在持），
// 不再是一行大标题。主题 / 版式 / 字体 / 页眉页脚 / 水印全部沿用图卡体系。

export interface ReviewOutcomeRow {
  outcome?: string
  contracts?: number
  pnl_cny?: number
}

export interface ReviewUnderlyingRow {
  name?: string
  contracts?: number
  qty?: number
  pnl_cny?: number
}

export interface ReviewAssignedRow {
  name?: string
  shares?: number
  direction?: string
  strike?: number
  option_type?: string
  option_pnl_cny?: number | null
  stock_pnl_cny?: number | null
  stock_leg_closed?: boolean
  estimated?: boolean
}

export interface ReviewTotals {
  contracts?: number
  qty?: number
  pnl_cny?: number
  fees_cny?: number
  wins?: number
  losses?: number
  win_rate?: number
  stock_float_cny?: number
}

export interface ReviewOpenSummary {
  contracts?: number
  qty?: number
  premium_cny?: number
}

export interface ReviewPayload {
  week_start?: string
  week_end?: string
  generated_at?: string
  fx?: { USD_TO_CNY?: number; HKD_TO_CNY?: number }
  closed?: { totals?: ReviewTotals; by_outcome?: ReviewOutcomeRow[]; by_underlying?: ReviewUnderlyingRow[] }
  week_activity?: { opened_contracts?: number; csp?: number; cc?: number; naked_call?: number }
  // 后端生成周数据时把「报告日口径」的在持汇总一起冻结进快照，封面才有「截至 X 未了结 N 笔」
  open_summary?: ReviewOpenSummary
  // 复盘分享页链接（后端按周一日期算出的短链）：正文末尾那份供用户长按复制，封面那份只是让截图/转发时入口不丢
  share_link?: string
  // 当周被指派的股票腿（期权腿 / 股票腿 / 净），供「被指派卡」渲染
  assigned_stocks?: ReviewAssignedRow[]
}

export interface CoverModel {
  weekCode: string
  range: string
  // 默认钩子：手填封面主标为空时用，一句话说明「这是一篇什么」，不复述任何数字
  hookText: string
  pnlText: string
  pnlValue: number
  contracts: number
  winRateText: string
  // 了结结构压成一行（只给笔数，不给金额：金额属于明细，首图留给钩子与主数字）
  mixLine: string
  openLine: string
  asOfNote: string
  shareLink: string
}

// outcome 枚举 -> 封面结构行里的短标签：与后端 OUTCOME_LABELS、复盘分享页同一套词，只取短名
const OUTCOME_SHORT_LABELS: Record<string, string> = {
  expired_otm: '到期作废',
  closed_profit: '平仓盈利',
  closed_loss: '平仓亏损',
  assigned: '被指派',
}

// 金额统一 USD（与小红书正文、复盘分享页同口径）
const coverMoney = (value: number): string => `${value >= 0 ? '+' : '-'}$${Math.round(Math.abs(value)).toLocaleString('en-US')}`
const coverMoneyPlain = (value: number): string => `$${Math.round(Math.abs(value)).toLocaleString('en-US')}`

const coverPctText = (ratio: number): string => {
  const text = `${(ratio * 100).toFixed(1)}`
  return `${text.endsWith('.0') ? text.slice(0, -2) : text}%`
}

// ISO 周号：26-51W（与后端 date.isocalendar() 一致）
const coverIsoWeekParts = (isoDate: string): { year: number; week: number } | null => {
  const d = new Date(`${isoDate}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) return null
  const target = new Date(d.getTime())
  const dayNum = (target.getUTCDay() + 6) % 7
  target.setUTCDate(target.getUTCDate() - dayNum + 3)
  const firstThursday = new Date(Date.UTC(target.getUTCFullYear(), 0, 4))
  const firstDayNum = (firstThursday.getUTCDay() + 6) % 7
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDayNum + 3)
  const week = 1 + Math.round((target.getTime() - firstThursday.getTime()) / (7 * 86400000))
  return { year: target.getUTCFullYear() % 100, week }
}

const coverIsoWeekCode = (isoDate: string): string => {
  const parts = coverIsoWeekParts(isoDate)
  return parts ? `${parts.year}-${parts.week}W` : ''
}

const coverMonthDay = (isoDate: string): string => {
  const parts = (isoDate || '').slice(5, 10).split('-')
  return parts.length === 2 ? `${Number(parts[0])}/${Number(parts[1])}` : ''
}

// 数据封面标题字号：下方还有盈亏与结构行，标题最多占 2 行（比通用封面卡的 3 行更紧），
// 且末行不能只剩一两个字；缩到下限仍放不下就按下限排，由外层整体收缩兜底。
const weeklyCoverTitleSize = (text: string, innerWidth: number, scale: number): number => {
  // 按字符实际宽度估算：汉字 / 全角标点算 1，数字、字母、空格、间隔号约 0.45 个字宽。
  // 统一按 1 算会把窄字符当全角，估算比实际窄，放行后就会出现「最后一个字独占一行」。
  const total = [...(text || '')].reduce((sum, ch) => sum + (ch.charCodeAt(0) > 0x2e80 ? 1 : 0.45), 0)
  const maxSize = Math.round(52 * scale)
  const minSize = Math.round(30 * scale)
  for (let size = maxSize; size >= minSize; size -= 2) {
    const cap = innerWidth / size
    if (cap <= 0) continue
    const lines = Math.ceil(total / cap)
    if (lines <= 1) return size
    // 末行至少要占 1/3 行（且不少于两个字宽），否则继续缩字号直到排得下
    if (lines === 2 && total - cap >= Math.max(2, cap / 3)) return size
  }
  return minSize
}

// 报告日口径的封面数据：盈亏/在持一律折 USD；未了结取快照里的 open_summary（上游 /details）
export const buildCoverModel = (payload: ReviewPayload, openSummary?: ReviewOpenSummary | null): CoverModel | null => {
  const rate = Number(payload.fx?.USD_TO_CNY || 0)
  if (!(rate > 0)) return null
  const usd = (cny?: number | null): number => Number(cny || 0) / rate

  const weekStart = payload.week_start || ''
  const weekEnd = payload.week_end || ''
  const totals = payload.closed?.totals || {}
  const pnl = usd(totals.pnl_cny)

  // 了结结构压成一行：按笔数降序全部列出（结果最多四种），只给笔数不给金额——
  // 金额属于明细，首图把面积让给钩子与主数字；按结果的金额在分享页里看
  const mixLine = (payload.closed?.by_outcome || [])
    .filter((row) => Number(row.contracts || 0) > 0)
    .map((row) => ({
      label: OUTCOME_SHORT_LABELS[row.outcome || ''] || '其他',
      contracts: Number(row.contracts || 0),
    }))
    .sort((a, b) => b.contracts - a.contracts)
    .map((row) => `${row.contracts} 笔${row.label}`)
    .join(' · ')

  // 「本周是否结束」按报告周最后一个交易日（周五）判断，与后端正文同一口径
  const asOf = payload.generated_at ? dayjs(payload.generated_at) : dayjs()
  const lastTradingDay = weekEnd ? dayjs(weekEnd).subtract(2, 'day') : null
  const unfinished = Boolean(lastTradingDay && asOf.isBefore(lastTradingDay, 'day'))

  const summary = openSummary ?? payload.open_summary ?? null
  let openLine = ''
  if (summary && weekEnd) {
    const n = Number(summary.contracts || 0)
    openLine = `截至 ${coverMonthDay(weekEnd)} 未了结 ${n} 笔 · 权利金 ${coverMoneyPlain(usd(summary.premium_cny))}`
  }

  const weekParts = coverIsoWeekParts(weekStart)

  return {
    weekCode: coverIsoWeekCode(weekStart),
    range: `${coverMonthDay(weekStart)}–${coverMonthDay(weekEnd)}`,
    // 默认钩子只说「这是一篇什么」：不复述笔数/盈亏（那两样下面就有），周号取不到就不出钩子。
    // 长度刻意压到一行以内：「…第 51 周复盘」在 52px 下会多出一个「盘」字独占第二行，白占一行还难看
    hookText: weekParts ? `期权卖方 · 第 ${weekParts.week} 周` : '',
    pnlText: coverMoney(pnl),
    pnlValue: pnl,
    contracts: Number(totals.contracts || 0),
    winRateText: coverPctText(Number(totals.win_rate || 0)),
    mixLine,
    openLine,
    asOfNote: unfinished ? `数据截至 ${asOf.format('M/D')}，本周尚未结束` : '',
    // 封面只放裸域名 + 短码：图片里的链接点不了也复制不了，去掉协议头省一半字符、手输更省事
    shareLink: (payload.share_link || '').trim().replace(/^https?:\/\//i, ''),
  }
}

// ==================== 收益标的卡 / 亏损标的卡（紧跟封面） ====================
// 只取已了结盈亏为正（亏损卡为负）的标的，按金额降序（亏损卡为亏损最大在前）取前 N 个；
// 进度条长度 = 该标的金额 / 本卡最大标的金额（两卡各用各的基准，不共用）。

export const MAX_TOP_GAINERS = 5
export const MAX_TOP_LOSERS = 5

export interface TopGainerRow {
  name: string
  contracts: number
  pnl: number
  pnlText: string
  // 单笔平均（行内小字）：只有 2 笔及以上才给——1 笔时单笔就等于金额，重复一遍只会把行挤紧
  perText: string
  ratio: number
}

// 收益标的卡 / 亏损标的卡共用同一套版式，只差标题与配色（tone）
export interface TopListModel {
  title: string
  tone: 'gain' | 'loss'
  weekCode: string
  range: string
  rows: TopGainerRow[]
  totalText: string
  totalContracts: number
  positiveCount: number
  // 前 N 只合计占全周已了结盈亏的比例；全周为负或算不出时不输出（亏损卡不给占比：分母口径对不上）
  shareText: string
  // 亏损卡副标里的对照：同期正收益合计（盈利合计为 0 时为空）
  contrastText: string
  // 底部结论句（替换原来那句解释条长含义的图例）
  hookLine: string
  // 底部口径说明（亏损卡才给）
  note: string
}

export type TopGainersModel = TopListModel
export type TopLosersModel = TopListModel

// 结论句固定骨架，变量全部来自数据：同时给出「头部集中度（第一名）」与「整体集中度（前 3 名）」，
// 任何分布都成立——不设阈值、不分档，避免 39.9% / 40.1% 两周换句式，也避免出现没写过的分布形状。
// 单笔效率是条件性的（只有高度集中时才有戏剧性），不进这句话，改放行内小字。
const topListHookLine = (rows: { name: string; pnl: number }[], sumAbs: number): string => {
  // 只有一只标的时没有「集中度」可言，不出这句
  if (rows.length < 2 || !(sumAbs > 0)) return ''
  const lead = rows[0]
  const headCount = Math.min(3, rows.length)
  const headAbs = rows.slice(0, headCount).reduce((sum, row) => sum + Math.abs(row.pnl), 0)
  return `${lead.name} 一只占 ${coverPctText(Math.abs(lead.pnl) / sumAbs)}，前 ${headCount} 只合计 ${coverPctText(headAbs / sumAbs)}`
}

export const buildTopGainersModel = (payload: ReviewPayload, limit = MAX_TOP_GAINERS): TopListModel | null => {
  const rate = Number(payload.fx?.USD_TO_CNY || 0)
  if (!(rate > 0)) return null
  const usd = (cny?: number | null): number => Number(cny || 0) / rate

  const positives = (payload.closed?.by_underlying || [])
    .map((row) => ({
      name: (row.name || '').trim(),
      contracts: Number(row.contracts || 0),
      pnl: usd(row.pnl_cny),
    }))
    .filter((row) => row.name && row.pnl > 0)
    .sort((a, b) => b.pnl - a.pnl)
  if (!positives.length) return null

  const rows = positives.slice(0, Math.max(1, limit))
  const max = rows[0].pnl
  const topSum = rows.reduce((sum, row) => sum + row.pnl, 0)

  // 前 N 只占全周盈亏多少：副标里最有用的一句话（笔数只属于前 N 只，容易被误读成全周）
  const weekTotal = usd(payload.closed?.totals?.pnl_cny)
  const share = weekTotal > 0 ? topSum / weekTotal : 0
  const shareText = share > 0 && share <= 1 ? `占本周盈亏 ${coverPctText(share)}` : ''

  return {
    // 只有一只时标题不带「Top 1」（读起来别扭，也不存在排名）
    title: rows.length > 1 ? `收益标的 Top ${rows.length}` : '收益标的',
    tone: 'gain',
    weekCode: coverIsoWeekCode(payload.week_start || ''),
    range: `${coverMonthDay(payload.week_start || '')}–${coverMonthDay(payload.week_end || '')}`,
    rows: rows.map((row) => ({
      ...row,
      pnlText: coverMoney(row.pnl),
      perText: row.contracts > 1 ? coverMoneyPlain(row.pnl / row.contracts) : '',
      ratio: max > 0 ? row.pnl / max : 0,
    })),
    totalText: coverMoney(topSum),
    totalContracts: rows.reduce((sum, row) => sum + row.contracts, 0),
    positiveCount: positives.length,
    shareText,
    contrastText: '',
    hookLine: topListHookLine(rows, topSum),
    note: '',
  }
}

// 亏损标的卡：同一数据源取负值，亏损最大的在前。条长各自相对本卡最大值（两卡不共用基准，
// 否则亏损远大于盈利的周会把收益卡的条压到看不清）。本周无亏损标的时返回 null，卡片不出现。
export const buildTopLosersModel = (payload: ReviewPayload, limit = MAX_TOP_LOSERS): TopListModel | null => {
  const rate = Number(payload.fx?.USD_TO_CNY || 0)
  if (!(rate > 0)) return null
  const usd = (cny?: number | null): number => Number(cny || 0) / rate

  const negatives = (payload.closed?.by_underlying || [])
    .map((row) => ({
      name: (row.name || '').trim(),
      contracts: Number(row.contracts || 0),
      pnl: usd(row.pnl_cny),
    }))
    .filter((row) => row.name && row.pnl < 0)
    .sort((a, b) => a.pnl - b.pnl)
  if (!negatives.length) return null

  const rows = negatives.slice(0, Math.max(1, limit))
  const maxAbs = Math.abs(rows[0].pnl)
  const sum = rows.reduce((total, row) => total + row.pnl, 0)

  // 副标里的对照：同期正收益合计——「亏损是盈利的几倍」是这张卡最有信息量的一句，单独看亏损金额没有参照
  const gainSum = (payload.closed?.by_underlying || []).reduce((total, row) => total + Math.max(0, usd(row.pnl_cny)), 0)

  // 亏损标的超过卡上显示数时，副标的「前 N 只合计」不等于全部亏损，必须补一句占比说明口径；
  // 分母取同一数据源的全部亏损标的合计（口径自洽），不像「占本周盈亏」那样跨口径。全部在卡上时不输出。
  const allLossAbs = negatives.reduce((total, row) => total + Math.abs(row.pnl), 0)
  const truncated = negatives.length > rows.length
  const lossShare = allLossAbs > 0 ? Math.abs(sum) / allLossAbs : 0

  return {
    title: rows.length > 1 ? `亏损标的 Top ${rows.length}` : '亏损标的',
    tone: 'loss',
    weekCode: coverIsoWeekCode(payload.week_start || ''),
    range: `${coverMonthDay(payload.week_start || '')}–${coverMonthDay(payload.week_end || '')}`,
    rows: rows.map((row) => ({
      ...row,
      pnlText: coverMoney(row.pnl),
      perText: row.contracts > 1 ? coverMoney(row.pnl / row.contracts) : '',
      ratio: maxAbs > 0 ? Math.abs(row.pnl) / maxAbs : 0,
    })),
    totalText: coverMoney(sum),
    totalContracts: rows.reduce((total, row) => total + row.contracts, 0),
    positiveCount: negatives.length,
    shareText: truncated && lossShare > 0 && lossShare <= 1 ? `占亏损总额 ${coverPctText(lossShare)}` : '',
    contrastText: gainSum > 0 ? `同期盈利 ${coverMoney(gainSum)}` : '',
    hookLine: topListHookLine(rows, Math.abs(sum)),
    // 与被指派卡口径不同：这里是「按标的汇总」，被指派卡是「按单笔腿」，同一标的可能两边都出现。
    // 刻意压到一行（23 字 / 18px ≈ 414px < 492px），两行灰字在信息流里既占地方又读不清
    note: '按标的汇总（含被指派股票腿），与被指派卡口径不同',
  }
}

// ==================== 被指派卡（紧跟收益标的卡） ====================
// 每条被指派两腿各一条中轴条：0 在轨道正中，盈利向右、亏损向左，两侧共用同一个 maxAbs
// （对称分配，跨标的可比）；净盈亏 = 两腿之和，标在行首右侧。股票腿未平且无行情时不画条，只给一句说明。

export interface AssignedLegBar {
  label: string
  text: string
  value: number
  ratio: number
}

export const MAX_ASSIGNED_LEGS = 4

// head 字号自适应：head（标的｜期权段 · 股票段）与行内「净 $X」同行，放不下就整体降一档，
// 降到底（20px）还放不下才允许在段与段之间折行。估算偏保守（×1.05），宁可比实际小半档也不折行。
const ASSIGNED_HEAD_MAX = 23
const ASSIGNED_HEAD_MIN = 20
const ASSIGNED_HEAD_GAP = 10
// 段间分隔符「· 」前留 0.35em（用 marginLeft 而不是空格：inline-block 行首空格会被折叠掉）
const ASSIGNED_HEAD_SEP_EM = 0.35
const estimateTextWidth = (text: string, size: number): number => {
  let em = 0
  for (const ch of text) {
    const code = ch.charCodeAt(0)
    if (code === 32) em += 0.35
    else if (code > 0x2e80) em += 1
    else em += 0.62
  }
  return em * size
}
export const assignedHeadSize = (units: string[], netText: string, available: number): number => {
  const head = units.reduce(
    (sum, unit, idx) => sum + estimateTextWidth(`${idx > 0 ? '· ' : ''}${unit}`, 1) + (idx > 0 ? ASSIGNED_HEAD_SEP_EM : 0),
    0,
  )
  const net = netText ? estimateTextWidth(`净 ${netText}`, 1) : 0
  const gap = netText ? ASSIGNED_HEAD_GAP : 0
  for (let size = ASSIGNED_HEAD_MAX; size > ASSIGNED_HEAD_MIN; size -= 0.5) {
    if ((head + net) * 1.05 * size + gap <= available) return size
  }
  return ASSIGNED_HEAD_MIN
}

export interface AssignedLegModel {
  name: string
  // head 拆成不拆词的段（标的｜期权段 / 股票段）：只在段与段之间允许折行，
  // 避免「买入 200 股」被拆成「买入」/「200 股」两行
  headUnits: string[]
  bars: AssignedLegBar[]
  note: string
  netText: string
  netValue: number | null
}

export interface AssignedModel {
  weekCode: string
  range: string
  legs: AssignedLegModel[]
  netText: string
  netValue: number
  contracts: number
  // 算得出净盈亏的笔数：股票腿未平且无行情的条目净额为 null，不进合计
  netCount: number
  // 笔数超过 MAX_ASSIGNED_LEGS 时被折叠的其余笔；合计口径仍包含它们
  restText: string
}

export const buildAssignedModel = (payload: ReviewPayload): AssignedModel | null => {
  const rate = Number(payload.fx?.USD_TO_CNY || 0)
  if (!(rate > 0)) return null
  const usd = (cny?: number | null): number => Number(cny || 0) / rate
  const rows = payload.assigned_stocks || []
  if (!rows.length) return null

  const raw = rows.map((row) => {
    const name = (row.name || '其他').trim()
    const shares = Number(row.shares || 0)
    const action = row.direction === 'buy' ? '买入' : '卖出'
    const strike = row.strike
    const hasStrike = strike !== undefined && strike !== null && Number.isFinite(Number(strike))
    const strikeText = hasStrike ? `@${Number(strike)}` : ''
    // 被指派方永远是卖方：卖 PUT 被行权 → 买入正股，卖 CALL 被行权 → 卖出正股。
    // option_type 缺失或不是 PUT/CALL（大小写不敏感）就不写期权段，回退成「买入 N 股 @行权价」。
    const type = String(row.option_type || '').trim().toUpperCase()
    const optionPart = type === 'PUT' || type === 'CALL' ? `卖出 ${type}${strikeText ? ` ${strikeText}` : ''}` : ''
    const stockPart = `${action} ${shares.toLocaleString('en-US')} 股${!optionPart && strikeText ? ` ${strikeText}` : ''}`
    // 有期权段时拆成两段（段间用「 · 」连接、允许折行）；没有期权段就一段，不留多余的连接符
    const headUnits = optionPart ? [`${name}｜${optionPart}`, stockPart] : [`${name}｜${stockPart}`]

    const bars: { label: string; text: string; value: number }[] = []
    let net: number | null = null
    let note = ''

    const hasOption = row.option_pnl_cny !== undefined && row.option_pnl_cny !== null
    const optionValue = hasOption ? usd(row.option_pnl_cny) : 0
    if (hasOption) bars.push({ label: '期权腿', text: coverMoney(optionValue), value: optionValue })

    const hasStock = row.stock_pnl_cny !== undefined && row.stock_pnl_cny !== null
    if (hasStock && (row.stock_leg_closed || row.estimated)) {
      const stockValue = usd(row.stock_pnl_cny)
      bars.push({
        label: '股票腿',
        // 已平仓是已实现亏损，比浮亏更可信，标出来；未平的仍是按收盘价估的浮盈
        text: row.stock_leg_closed ? `${coverMoney(stockValue)}（已平仓）` : `${coverMoney(stockValue)}（估算）`,
        value: stockValue,
      })
      net = optionValue + stockValue
    } else {
      note = '股票腿未平，暂无行情'
    }

    return { name, headUnits, bars, note, net }
  })

  // 按金额量级降序（净额算不出时退化为各腿绝对值之和），只逐笔展示前 MAX_ASSIGNED_LEGS 笔：
  // 3 笔起 useCardFit 就要整体缩小、7 笔到 0.5 下限、8 笔以上底部会被裁掉，折叠比缩到读不清好。
  // 合计与副标笔数仍是全部笔的口径。
  const rankOf = (leg: { net: number | null; bars: { value: number }[] }): number =>
    leg.net !== null ? Math.abs(leg.net) : leg.bars.reduce((sum, bar) => sum + Math.abs(bar.value), 0)
  const sorted = [...raw].sort((a, b) => rankOf(b) - rankOf(a))
  const shown = sorted.slice(0, MAX_ASSIGNED_LEGS)
  const hidden = sorted.slice(MAX_ASSIGNED_LEGS)

  // 条长基准只取展示出来的这几笔：被折叠的那笔若金额最大，会把看得见的条全压短
  const maxAbs = Math.max(1e-9, ...shown.flatMap((leg) => leg.bars.map((bar) => Math.abs(bar.value))))
  const legs: AssignedLegModel[] = shown.map((leg) => ({
    name: leg.name,
    headUnits: leg.headUnits,
    note: leg.note,
    netValue: leg.net,
    netText: leg.net === null ? '' : coverMoney(leg.net),
    bars: leg.bars.map((bar) => ({ ...bar, ratio: Math.abs(bar.value) / maxAbs })),
  }))

  const nets = raw.filter((leg) => leg.net !== null).map((leg) => leg.net as number)
  const netValue = nets.reduce((sum, value) => sum + value, 0)

  const hiddenNets = hidden.map((leg) => leg.net).filter((value): value is number => value !== null)
  let restText = ''
  if (hidden.length) {
    const restSum = hiddenNets.reduce((sum, value) => sum + value, 0)
    if (hiddenNets.length === hidden.length) restText = `其余 ${hidden.length} 笔合计 ${coverMoney(restSum)}`
    else if (hiddenNets.length > 0) restText = `其余 ${hidden.length} 笔合计 ${coverMoney(restSum)}（不含 ${hidden.length - hiddenNets.length} 笔未平）`
    else restText = `其余 ${hidden.length} 笔净额待定`
  }

  return {
    weekCode: coverIsoWeekCode(payload.week_start || ''),
    range: `${coverMonthDay(payload.week_start || '')}–${coverMonthDay(payload.week_end || '')}`,
    legs,
    netText: coverMoney(netValue),
    netValue,
    contracts: raw.length,
    netCount: nets.length,
    restText,
  }
}

// 卡片内容区自适应：超出可用高度时整体等比收缩（同时把排版宽度放大 1/k，收缩后仍占满宽度），
// 内容不足时垂直居中——按收缩后的视觉高度算上边距，不能用 flex justifyContent:center
// （transform scale 不改变布局高度，会按未缩放高度居中导致顶部被裁）。
const useCardFit = () => {
  const outerRef = useRef<HTMLDivElement | null>(null)
  const innerRef = useRef<HTMLDivElement | null>(null)
  const [fit, setFit] = useState(1)
  const [topGap, setTopGap] = useState(0)
  useLayoutEffect(() => {
    const outer = outerRef.current
    const inner = innerRef.current
    if (!outer || !inner) return
    const width = outer.clientWidth
    const height = outer.clientHeight
    if (!width || !height) return
    let k = 1
    for (let i = 0; i < 5; i += 1) {
      inner.style.width = `${width / k}px`
      const need = inner.scrollHeight
      if (need * k <= height + 0.5) break
      k = Math.max(0.5, height / need)
    }
    inner.style.width = `${width / k}px`
    const need = inner.scrollHeight
    setFit((prev) => (Math.abs(prev - k) < 0.004 ? prev : k))
    const gap = Math.max(0, (height - need * k) / 2)
    setTopGap((prev) => (Math.abs(prev - gap) < 0.5 ? prev : gap))
  })
  return { outerRef, innerRef, fit, topGap }
}

// 数据封面卡（620×827，导出 1240×1654）
export const WeeklyCoverCard: React.FC<{
  theme: Theme
  templateId: string
  metrics: Metrics
  paper: Paper | null
  fontFamily: string
  personaName: string
  brand: string
  title: string
  sub: string
  withWatermark: boolean
  model: CoverModel
  category?: string | null
  categorySeq?: number | null
}> = ({ theme, templateId, metrics, paper, fontFamily, personaName, brand, title, sub, withWatermark, model, category, categorySeq }) => {
  const layout = LAYOUTS[templateId] ?? LAYOUTS.basic
  const ink = paper ? paper.ink : theme.text
  const subColor = paper ? paper.sub : theme.sub
  const accent = paper ? paper.accent : theme.accent
  const inner = CARD_W - layout.padX * 2
  // 亏损色：浅底（纸张 / 纸笺白）用深红，深色底用亮红，避免在深色主题上发灰
  const onLight = Boolean(paper) || theme.id === 'paper'
  const negative = onLight ? '#b42318' : '#f87171'
  const pnlColor = model.pnlValue >= 0 ? accent : negative

  // 主标：手填优先；没填就用默认钩子（一句话说明「这是一篇什么」，不复述任何数字）。
  // 不回退笔记标题——笔记标题里的「48笔了结+$2.7k」与下方大数字重复。
  const titleText = title.trim() || model.hookText
  const titleSize = titleText ? weeklyCoverTitleSize(titleText, inner, metrics.coverScale) : 0
  // 大数字按字符数收字号，保证「-$1,234,567」这类长金额也放得下。
  // 上限 100：拆分表下沉后封面空出一截，把主数字放大一档，首图更「满」、锚点更硬
  const bigSize = Math.max(
    44,
    Math.min(Math.round(100 * metrics.coverScale), Math.floor(inner / (Math.max(1, [...model.pnlText].length) * 0.62))),
  )

  // 内容区自适应：先按 1:1 排版，超出可用高度时整体等比收缩（同时把排版宽度放大 1/k，
  // 收缩后仍占满卡片宽度）。导出走同一份节点，PNG 与预览一致。
  const outerRef = useRef<HTMLDivElement | null>(null)
  const innerRef = useRef<HTMLDivElement | null>(null)
  const [fit, setFit] = useState(1)
  const [topGap, setTopGap] = useState(0)
  useLayoutEffect(() => {
    const outer = outerRef.current
    const inner = innerRef.current
    if (!outer || !inner) return
    const width = outer.clientWidth
    const height = outer.clientHeight
    if (!width || !height) return
    let k = 1
    for (let i = 0; i < 5; i += 1) {
      inner.style.width = `${width / k}px`
      const need = inner.scrollHeight
      if (need * k <= height + 0.5) break
      k = Math.max(0.5, height / need)
    }
    inner.style.width = `${width / k}px`
    const need = inner.scrollHeight
    setFit((prev) => (Math.abs(prev - k) < 0.004 ? prev : k))
    // 内容不足时垂直居中：按「收缩后的视觉高度」算上边距，超高时为 0（不裁顶）。
    // 不能用 flex justifyContent:center——transform scale 不改变布局高度，会按未缩放高度居中导致顶部被裁。
    const gap = Math.max(0, (height - need * k) / 2)
    setTopGap((prev) => (Math.abs(prev - gap) < 0.5 ? prev : gap))
  })

  const base: React.CSSProperties = {
    width: CARD_W,
    height: CARD_H,
    background: paper ? paper.backdrop : theme.bg,
    color: ink,
    fontFamily,
    boxSizing: 'border-box',
    position: 'relative',
    overflow: 'hidden',
    flexShrink: 0,
  }

  return (
    <div style={base}>
      {paper ? <PaperLayers templateId={templateId} paper={paper} /> : <div style={decorStyle(theme)} />}
      {withWatermark && <WatermarkLayer ink={ink} text={personaName} fontFamily={fontFamily} />}
      <Header accent={accent} personaName={personaName} top={layout.headerTop} padX={layout.padX} />

      <div
        ref={outerRef}
        style={{
          position: 'absolute',
          left: layout.padX,
          right: layout.padX,
          top: layout.bodyTop - 28,
          bottom: layout.footerBottom + 56,
          overflow: 'hidden',
        }}
      >
        <div
          ref={innerRef}
          style={{
            width: '100%',
            // 内容不足时垂直居中（topGap 按收缩后的视觉高度算），避免下方留一大片空白
            marginTop: topGap,
            transform: `scale(${fit})`,
            transformOrigin: 'top left',
            display: 'flex',
            flexDirection: 'column',
            gap: 26,
          }}
        >
          {/* 周标签 + 钩子标题 */}
          <div>
            <span
              style={{
                display: 'inline-block',
                padding: '6px 16px',
                borderRadius: 999,
                border: `1px solid ${accent}`,
                background: paper ? paper.chip : theme.chip,
                color: accent,
                fontSize: 20,
                fontFamily: MONO_STACK,
                letterSpacing: 0.5,
                whiteSpace: 'nowrap',
              }}
            >
              {model.weekCode} · {model.range}
            </span>
            {titleText && (
              <>
                <div style={{ width: 56, height: 6, background: accent, margin: '22px 0 20px' }} />
                <div style={{ fontSize: titleSize, fontWeight: 800, lineHeight: 1.3, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                  {titleText}
                </div>
              </>
            )}
            {sub.trim() && (
              <div style={{ marginTop: titleText ? 16 : 18, fontSize: 26, lineHeight: 1.5, color: subColor, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                {sub}
              </div>
            )}
          </div>

          {/* 核心数字：本周盈亏（唯一主数字）+ 胜率提权成第二锚点；手续费是成本项，不占首图 */}
          <div>
            <div style={{ fontSize: 20, color: subColor, letterSpacing: 1 }}>本周盈亏（USD）</div>
            <div style={{ marginTop: 2, fontSize: bigSize, fontWeight: 800, lineHeight: 1.1, color: pnlColor, whiteSpace: 'nowrap' }}>
              {model.pnlText}
            </div>
            <div style={{ marginTop: 14, display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '2px 16px' }}>
              <span style={{ fontSize: 34, fontWeight: 800, color: ink, whiteSpace: 'nowrap' }}>胜率 {model.winRateText}</span>
              <span style={{ fontSize: 22, color: subColor, whiteSpace: 'nowrap' }}>{model.contracts} 笔了结</span>
            </div>
          </div>

          {/* 了结结构一行 + 报告日在持（不设小标题：首图只留钩子与主数字，明细在后面两张卡） */}
          <div style={{ borderTop: `2px solid ${accent}`, paddingTop: 14 }}>
            {model.mixLine && <div style={{ fontSize: 22, lineHeight: 1.5, color: ink }}>{model.mixLine}</div>}
            {(model.openLine || model.asOfNote) && (
              <div style={{ marginTop: model.mixLine ? 10 : 0, fontSize: 19, lineHeight: 1.55, color: subColor }}>
                {model.openLine}
                {model.openLine && model.asOfNote && <br />}
                {model.asOfNote}
              </div>
            )}
          </div>

          {/* 分享入口：图片里的链接点不了也复制不了，只是让截图 / 单独转发时入口不丢；
              真正能长按复制的是正文末尾那份，所以两处都要有 */}
          {model.shareLink && (
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', fontSize: 19, lineHeight: 1.5 }}>
              <span style={{ color: subColor, whiteSpace: 'nowrap' }}>完整明细</span>
              <span style={{ fontFamily: MONO_STACK, color: ink, wordBreak: 'break-all' }}>{model.shareLink}</span>
            </div>
          )}
        </div>
      </div>

      <Footer sub={subColor} brand={brand} category={category} categorySeq={categorySeq} bottom={layout.footerBottom} padX={layout.padX} />
    </div>
  )
}

// 收益标的卡 / 亏损标的卡：沿用封面的主题 / 版式 / 字体 / 页眉页脚 / 水印，金额用进度条表达。
// 亏损卡只换标题与金额/条的颜色（红），版式完全一致。
export const WeeklyTopListCard: React.FC<{
  theme: Theme
  templateId: string
  paper: Paper | null
  fontFamily: string
  personaName: string
  brand: string
  withWatermark: boolean
  model: TopListModel
  category?: string | null
  categorySeq?: number | null
}> = ({ theme, templateId, paper, fontFamily, personaName, brand, withWatermark, model, category, categorySeq }) => {
  const layout = LAYOUTS[templateId] ?? LAYOUTS.basic
  const ink = paper ? paper.ink : theme.text
  const subColor = paper ? paper.sub : theme.sub
  const accent = paper ? paper.accent : theme.accent
  const line = paper ? paper.line : theme.bgDecor
  // 亏损色与被指派卡一致：浅底（纸张 / 纸笺白）用深红，深色底用亮红
  const onLight = Boolean(paper) || theme.id === 'paper'
  const isLoss = model.tone === 'loss'
  const toneColor = isLoss ? (onLight ? '#b42318' : '#f87171') : accent

  // 与封面同一套自适应：超出可用高度时整体等比收缩，内容不足时垂直居中
  const { outerRef, innerRef, fit, topGap } = useCardFit()

  const base: React.CSSProperties = {
    width: CARD_W,
    height: CARD_H,
    background: paper ? paper.backdrop : theme.bg,
    color: ink,
    fontFamily,
    boxSizing: 'border-box',
    position: 'relative',
    overflow: 'hidden',
    flexShrink: 0,
  }

  return (
    <div style={base}>
      {paper ? <PaperLayers templateId={templateId} paper={paper} /> : <div style={decorStyle(theme)} />}
      {withWatermark && <WatermarkLayer ink={ink} text={personaName} fontFamily={fontFamily} />}
      <Header accent={accent} personaName={personaName} top={layout.headerTop} padX={layout.padX} />

      <div
        ref={outerRef}
        style={{
          position: 'absolute',
          left: layout.padX,
          right: layout.padX,
          top: layout.bodyTop - 28,
          bottom: layout.footerBottom + 56,
          overflow: 'hidden',
        }}
      >
        <div
          ref={innerRef}
          style={{
            width: '100%',
            marginTop: topGap,
            transform: `scale(${fit})`,
            transformOrigin: 'top left',
            display: 'flex',
            flexDirection: 'column',
            gap: 26,
          }}
        >
          <div>
            <span
              style={{
                display: 'inline-block',
                padding: '6px 16px',
                borderRadius: 999,
                border: `1px solid ${accent}`,
                background: paper ? paper.chip : theme.chip,
                color: accent,
                fontSize: 20,
                fontFamily: MONO_STACK,
                letterSpacing: 0.5,
                whiteSpace: 'nowrap',
              }}
            >
              {model.weekCode} · {model.range}
            </span>
            <div style={{ marginTop: 22, fontSize: 36, fontWeight: 800, lineHeight: 1.3 }}>{model.title}</div>
            <div style={{ marginTop: 8, fontSize: 21, color: subColor }}>
              {model.rows.length > 1 ? `前 ${model.rows.length} 只合计` : '合计'} {model.totalText} · {model.totalContracts} 笔
              {model.shareText ? ` · ${model.shareText}` : ''}
              {model.contrastText ? ` · ${model.contrastText}` : ''}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
            {model.rows.map((row) => (
              <div key={row.name}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
                  <span style={{ flex: 1, minWidth: 0, fontSize: 30, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {row.name}
                  </span>
                  <span style={{ fontFamily: MONO_STACK, fontSize: 20, color: subColor, whiteSpace: 'nowrap' }}>{row.contracts} 笔</span>
                  {row.perText && (
                    <span style={{ fontFamily: MONO_STACK, fontSize: 18, color: subColor, whiteSpace: 'nowrap' }}>· 单笔 {row.perText}</span>
                  )}
                  <span style={{ minWidth: 112, textAlign: 'right', fontFamily: MONO_STACK, fontSize: 26, fontWeight: 700, color: toneColor, whiteSpace: 'nowrap' }}>
                    {row.pnlText}
                  </span>
                </div>
                <div style={{ marginTop: 8, height: 14, borderRadius: 999, background: line, overflow: 'hidden' }}>
                  <div style={{ width: `${Math.max(4, Math.round(row.ratio * 100))}%`, height: '100%', borderRadius: 999, background: toneColor }} />
                </div>
              </div>
            ))}
          </div>

          {model.hookLine && <div style={{ fontSize: 21, lineHeight: 1.5, color: ink }}>{model.hookLine}</div>}
          {model.note && <div style={{ fontSize: 18, lineHeight: 1.5, color: subColor }}>{model.note}</div>}
        </div>
      </div>

      <Footer sub={subColor} brand={brand} category={category} categorySeq={categorySeq} bottom={layout.footerBottom} padX={layout.padX} />
    </div>
  )
}

// 被指派卡：每条两腿各一条中轴条（0 在正中，盈利向右 / 亏损向左），净盈亏标在行首右侧
export const WeeklyAssignedCard: React.FC<{
  theme: Theme
  templateId: string
  paper: Paper | null
  fontFamily: string
  personaName: string
  brand: string
  withWatermark: boolean
  model: AssignedModel
  category?: string | null
  categorySeq?: number | null
}> = ({ theme, templateId, paper, fontFamily, personaName, brand, withWatermark, model, category, categorySeq }) => {
  const layout = LAYOUTS[templateId] ?? LAYOUTS.basic
  const ink = paper ? paper.ink : theme.text
  const subColor = paper ? paper.sub : theme.sub
  const accent = paper ? paper.accent : theme.accent
  const line = paper ? paper.line : theme.bgDecor
  // 亏损色与封面一致：浅底（纸张 / 纸笺白）用深红，深色底用亮红
  const onLight = Boolean(paper) || theme.id === 'paper'
  const negative = onLight ? '#b42318' : '#f87171'
  const { outerRef, innerRef, fit, topGap } = useCardFit()

  // 口径说明：公式按卡上实际画出的腿动态拼（只有期权腿时不提股票腿），并压到一行内——
  // 「条长按绝对值相对最大值」这类图例元信息已去掉，方向与口径两句就够
  const barLabels = Array.from(new Set(model.legs.flatMap((leg) => leg.bars.map((bar) => bar.label))))
  const caliberNote = `${barLabels.length ? `净盈亏 = ${barLabels.join(' + ')}；` : ''}中轴为 0，右盈左亏`
  // head 与行内「净 $X」同行：按可用宽度自适应字号（23→20），尽量一行放下
  const innerWidth = CARD_W - layout.padX * 2
  const headSizeOf = (leg: AssignedLegModel): number =>
    assignedHeadSize(leg.headUnits, model.contracts > 1 ? leg.netText : '', innerWidth)

  const base: React.CSSProperties = {
    width: CARD_W,
    height: CARD_H,
    background: paper ? paper.backdrop : theme.bg,
    color: ink,
    fontFamily,
    boxSizing: 'border-box',
    position: 'relative',
    overflow: 'hidden',
    flexShrink: 0,
  }

  return (
    <div style={base}>
      {paper ? <PaperLayers templateId={templateId} paper={paper} /> : <div style={decorStyle(theme)} />}
      {withWatermark && <WatermarkLayer ink={ink} text={personaName} fontFamily={fontFamily} />}
      <Header accent={accent} personaName={personaName} top={layout.headerTop} padX={layout.padX} />

      <div
        ref={outerRef}
        style={{
          position: 'absolute',
          left: layout.padX,
          right: layout.padX,
          top: layout.bodyTop - 28,
          bottom: layout.footerBottom + 56,
          overflow: 'hidden',
        }}
      >
        <div
          ref={innerRef}
          style={{
            width: '100%',
            marginTop: topGap,
            transform: `scale(${fit})`,
            transformOrigin: 'top left',
            display: 'flex',
            flexDirection: 'column',
            gap: 26,
          }}
        >
          <div>
            <span
              style={{
                display: 'inline-block',
                padding: '6px 16px',
                borderRadius: 999,
                border: `1px solid ${accent}`,
                background: paper ? paper.chip : theme.chip,
                color: accent,
                fontSize: 20,
                fontFamily: MONO_STACK,
                letterSpacing: 0.5,
                whiteSpace: 'nowrap',
              }}
            >
              {model.weekCode} · {model.range}
            </span>
            <div style={{ marginTop: 22, fontSize: 36, fontWeight: 800, lineHeight: 1.3 }}>被指派明细</div>
            <div style={{ marginTop: 8, fontSize: 21, color: subColor }}>{model.contracts} 笔被指派</div>
            {/* 净额只要有就出这一行：1 笔时它是这一笔的净（行内不再重复写「净」，head 才能占满整行不被截断）；
                一笔净额都算不出时不出 */}
            {model.netCount > 0 && (
              <div style={{ marginTop: 16, display: 'flex', alignItems: 'baseline', gap: 12 }}>
                <span style={{ fontSize: 21, color: subColor, whiteSpace: 'nowrap' }}>
                  {model.contracts > 1 ? '净盈亏合计' : '净盈亏'}
                </span>
                <span
                  style={{
                    fontFamily: MONO_STACK,
                    fontSize: 32,
                    fontWeight: 800,
                    color: model.netValue >= 0 ? accent : negative,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {model.netText}
                </span>
                {/* 有条目算不出净额（股票腿未平且无行情）时，合计只是部分之和，必须说清 */}
                {model.netCount < model.contracts && (
                  <span style={{ fontSize: 19, color: subColor, whiteSpace: 'nowrap' }}>
                    不含 {model.contracts - model.netCount} 笔未平
                  </span>
                )}
              </div>
            )}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 26 }}>
            {model.legs.map((leg, i) => (
              <div key={`${i}-${leg.name}`}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                  {/* 段内不拆词、只在段与段之间折行（分隔符跟随后一段，折行时不会留在行尾）；
                      字号按 head + 净 的估算宽度自适应，放不下才降档 */}
                  <span style={{ flex: 1, minWidth: 0, fontSize: headSizeOf(leg), fontWeight: 700, lineHeight: 1.35 }}>
                    {leg.headUnits.map((unit, idx) => (
                      <span
                        key={idx}
                        style={{
                          display: 'inline-block',
                          whiteSpace: 'nowrap',
                          ...(idx > 0 ? { marginLeft: `${ASSIGNED_HEAD_SEP_EM}em` } : {}),
                        }}
                      >
                        {idx > 0 ? '· ' : ''}
                        {unit}
                      </span>
                    ))}
                  </span>
                  {/* 行内净只在多笔时给（跨笔对比要用）；1 笔时它与上面的数字完全相同。
                      与 head 顶对齐（head 折行时净仍贴第一行） */}
                  {model.contracts > 1 && leg.netText && (
                    <span style={{ fontFamily: MONO_STACK, fontSize: headSizeOf(leg), fontWeight: 700, lineHeight: 1.35, color: (leg.netValue ?? 0) >= 0 ? accent : negative, whiteSpace: 'nowrap' }}>
                      净 {leg.netText}
                    </span>
                  )}
                </div>
                {leg.bars.map((bar) => {
                  const positive = bar.value >= 0
                  // 中轴条：0 在轨道正中，两侧各按同一个 maxAbs 对称分配（ratio=1 时正好占满半条轨道）
                  const width = `${Math.max(1.5, Math.round(bar.ratio * 50 * 10) / 10)}%`
                  return (
                    <div key={bar.label} style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 10 }}>
                      <span style={{ width: 62, fontSize: 19, color: subColor, whiteSpace: 'nowrap' }}>{bar.label}</span>
                      <div style={{ position: 'relative', flex: 1, minWidth: 0, height: 12, borderRadius: 999, background: line, overflow: 'hidden' }}>
                        <div
                          style={{
                            position: 'absolute',
                            top: 0,
                            bottom: 0,
                            width,
                            background: positive ? accent : negative,
                            borderRadius: positive ? '0 999px 999px 0' : '999px 0 0 999px',
                            ...(positive ? { left: '50%' } : { right: '50%' }),
                          }}
                        />
                        <div style={{ position: 'absolute', left: '50%', top: 0, bottom: 0, width: 2, marginLeft: -1, background: subColor, opacity: 0.55 }} />
                      </div>
                      <span style={{ minWidth: 118, textAlign: 'right', fontFamily: MONO_STACK, fontSize: 21, fontWeight: 700, color: positive ? accent : negative, whiteSpace: 'nowrap' }}>
                        {bar.text}
                      </span>
                    </div>
                  )
                })}
                {leg.note && <div style={{ marginTop: 10, fontSize: 19, color: subColor }}>{leg.note}</div>}
              </div>
            ))}
          </div>

          {/* 超过 MAX_ASSIGNED_LEGS 笔时被折叠的其余笔：合计口径不变，这里只说明没逐笔画出来 */}
          {model.restText && <div style={{ fontSize: 21, lineHeight: 1.5, color: subColor }}>{model.restText}</div>}

          <div style={{ fontSize: 18, lineHeight: 1.5, color: subColor }}>{caliberNote}</div>
        </div>
      </div>

      <Footer sub={subColor} brand={brand} category={category} categorySeq={categorySeq} bottom={layout.footerBottom} padX={layout.padX} />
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
  // 交易复盘笔记：给到周报数据就把封面换成数据封面；封面主标只取手填值，不再回退笔记标题
  coverModel?: CoverModel | null
  coverTitleRaw?: string
  // 收益标的卡（紧跟封面）：按已了结盈亏取前几个正收益标的，金额用进度条表达
  topGainersModel?: TopGainersModel | null
  // 亏损标的卡（紧跟收益标的卡）：同一数据源取负值，本周无亏损标的时不出这张卡
  topLosersModel?: TopLosersModel | null
  // 被指派卡（紧跟亏损标的卡）：期权腿 / 股票腿各一条进度条 + 净盈亏
  assignedModel?: AssignedModel | null
}> = ({ spec, theme, templateId, layout, metrics, paper, fontFamily, personaName, brand, coverSub, tags, disclaimer, withWatermark, category, categorySeq, coverModel, coverTitleRaw, topGainersModel, topLosersModel, assignedModel }) => {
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
    if (coverModel) {
      return (
        <WeeklyCoverCard
          theme={theme}
          templateId={templateId}
          metrics={metrics}
          paper={paper}
          fontFamily={fontFamily}
          personaName={personaName}
          brand={brand}
          title={coverTitleRaw || ''}
          sub={coverSub}
          withWatermark={Boolean(withWatermark)}
          model={coverModel}
          category={category}
          categorySeq={categorySeq}
        />
      )
    }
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

  // 收益标的卡与亏损标的卡是同一套版式（WeeklyTopListCard），只有数据与配色不同
  if (spec.kind === 'topgain' || spec.kind === 'toploss') {
    const model = spec.kind === 'topgain' ? topGainersModel : topLosersModel
    if (model) {
      return (
        <WeeklyTopListCard
          theme={theme}
          templateId={templateId}
          paper={paper}
          fontFamily={fontFamily}
          personaName={personaName}
          brand={brand}
          withWatermark={Boolean(withWatermark)}
          model={model}
          category={category}
          categorySeq={categorySeq}
        />
      )
    }
    // 卡片组只在有数据时才插入这张卡；兜底给一张空壳，避免导出时拿到空节点
    return (
      <div style={base}>
        {backdrop}
        <Header accent={accent} personaName={personaName} top={layout.headerTop} padX={layout.padX} />
        <Footer sub={sub} brand={brand} category={category} categorySeq={categorySeq} bottom={layout.footerBottom} padX={layout.padX} />
      </div>
    )
  }

  if (spec.kind === 'assigned') {
    if (assignedModel) {
      return (
        <WeeklyAssignedCard
          theme={theme}
          templateId={templateId}
          paper={paper}
          fontFamily={fontFamily}
          personaName={personaName}
          brand={brand}
          withWatermark={Boolean(withWatermark)}
          model={assignedModel}
          category={category}
          categorySeq={categorySeq}
        />
      )
    }
    return (
      <div style={base}>
        {backdrop}
        <Header accent={accent} personaName={personaName} top={layout.headerTop} padX={layout.padX} />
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
  // 交易复盘笔记传入周报数据后，封面卡渲染成数据封面（盈亏/笔数/胜率/拆分/在持）
  coverModel?: CoverModel | null
  // 传入后，在封面卡之后插入一张「收益标的」卡（进度条表达金额）
  topGainersModel?: TopGainersModel | null
  // 传入后，紧跟收益标的卡插入一张「亏损标的」卡（同一套版式，红色）
  topLosersModel?: TopLosersModel | null
  // 传入后，紧跟亏损标的卡插入一张「被指派」卡（期权腿 / 股票腿进度条 + 净盈亏）
  assignedModel?: AssignedModel | null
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

const CardStudio = React.forwardRef<CardStudioHandle, CardStudioProps>(({ personas, value, images = [], config, onConfigChange, coverModel = null, topGainersModel = null, topLosersModel = null, assignedModel = null }, ref) => {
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
    // 收益标的卡紧跟封面（没有封面时排在最前），只在有正收益标的时出现
    if (topGainersModel) list.push({ kind: 'topgain' })
    // 亏损标的卡紧跟收益标的卡，只在本周有亏损标的时出现（无亏损的周图组会少一张）
    if (topLosersModel) list.push({ kind: 'toploss' })
    // 被指派卡紧跟亏损标的卡，只在本周有被指派时出现
    if (assignedModel) list.push({ kind: 'assigned' })
    splitBody(body, capacity).forEach((text, i) => list.push({ kind: 'content', index: i, text }))
    if (withTagsCard && tags.length > 0) list.push({ kind: 'tags' })
    if (withDisclaimer) list.push({ kind: 'disclaimer' })
    return list
  }, [withCover, coverTitle, title, body, tags, withTagsCard, withDisclaimer, capacity, topGainersModel, topLosersModel, assignedModel])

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
      coverModel={coverModel}
      coverTitleRaw={coverTitle}
      topGainersModel={topGainersModel}
      topLosersModel={topLosersModel}
      assignedModel={assignedModel}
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

      {/* 放大预览弹层：portal 挂到 body，脱离 Drawer 的层叠上下文
          （Drawer 的 transform 会把 position:fixed 困住，导致正文文字盖在弹层上面） */}
      {(zoomCard !== null || zoomImage) && createPortal(
        <div
          onClick={() => { setZoomCard(null); setZoomImage(null) }}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(238,244,240,0.92)',
            zIndex: 2000,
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
        </div>,
        document.body,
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
