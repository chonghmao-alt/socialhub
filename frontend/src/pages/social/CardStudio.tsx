import React, { useEffect, useMemo, useRef, useState } from 'react'
import { toPng } from 'html-to-image'
import { Button, Input, Segmented, Switch, message } from 'antd'
import { CopyOutlined, DesktopOutlined, DownloadOutlined, DownOutlined, LeftOutlined, MobileOutlined, RightOutlined, SettingOutlined, UpOutlined } from '@ant-design/icons'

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
  cover_sub: string
  brand: string
  with_disclaimer: boolean
  with_tags_card: boolean
  order: string[]
}

export const DEFAULT_CARD_CONFIG: CardConfig = {
  generate_cards: true,
  theme: 'paper',
  cover_sub: '',
  brand: 'Founder of OptionsOnSpot',
  with_disclaimer: true,
  with_tags_card: true,
  order: [],
}

export const normalizeCardConfig = (raw: unknown): CardConfig => {
  const config = (raw && typeof raw === 'object' ? raw : {}) as Partial<CardConfig>
  return {
    generate_cards: config.generate_cards !== false,
    theme: typeof config.theme === 'string' ? config.theme : DEFAULT_CARD_CONFIG.theme,
    cover_sub: typeof config.cover_sub === 'string' ? config.cover_sub : '',
    brand: typeof config.brand === 'string' ? config.brand : DEFAULT_CARD_CONFIG.brand,
    with_disclaimer: config.with_disclaimer !== false,
    with_tags_card: config.with_tags_card !== false,
    order: Array.isArray(config.order) ? config.order.filter((k): k is string => typeof k === 'string') : [],
  }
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
}

const THEMES: Theme[] = [
  { id: 'paper', name: '纸笺白', bg: '#ffffff', bgDecor: 'rgba(15,159,118,0.06)', accent: '#0f9f76', text: '#24332d', sub: '#66736d', chip: 'rgba(15,159,118,0.08)' },
  { id: 'midnight', name: '终端蓝', bg: '#0e1220', bgDecor: 'rgba(94,234,212,0.05)', accent: '#5eead4', text: '#eef2fa', sub: '#8a93ab', chip: 'rgba(94,234,212,0.09)' },
  { id: 'ledger', name: '账本绿', bg: '#0d1410', bgDecor: 'rgba(134,239,172,0.05)', accent: '#86efac', text: '#eef5ee', sub: '#93a392', chip: 'rgba(134,239,172,0.09)' },
  { id: 'ink', name: '灯下米', bg: '#171310', bgDecor: 'rgba(251,191,36,0.05)', accent: '#fbbf24', text: '#f5efe6', sub: '#a89d8c', chip: 'rgba(251,191,36,0.09)' },
]

// 卡片逻辑尺寸（3:4），导出 pixelRatio=2 → 1240x1654，对应小红书 3:4 推荐 1242x1660
const CARD_W = 620
const CARD_H = 827

const FONT_STACK = "-apple-system, 'PingFang SC', 'Noto Sans SC', 'Microsoft YaHei', sans-serif"
const MONO_STACK = "'SF Mono', Menlo, Consolas, monospace"

// ==================== 正文自动分卡 ====================

const MAX_CHUNK = 150

const splitLongParagraph = (p: string): string[] => {
  if (p.length <= MAX_CHUNK) return [p]
  const sentences = p.replace(/([。！？!?；;])/g, '$1\u0001').split('\u0001')
  const chunks: string[] = []
  let cur = ''
  for (const s of sentences) {
    if (cur && (cur + s).length > MAX_CHUNK) {
      chunks.push(cur.trim())
      cur = s
    } else {
      cur += s
    }
  }
  if (cur.trim()) chunks.push(cur.trim())
  return chunks
}

const splitBody = (body: string): string[] => {
  let paras = body.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean)
  if (paras.length <= 1) {
    paras = body.split(/\n/).map((s) => s.trim()).filter(Boolean)
  }
  const chunks: string[] = []
  for (const p of paras) {
    for (const piece of splitLongParagraph(p)) {
      // 相邻短段合并填充，避免卡片过空
      const last = chunks[chunks.length - 1]
      if (last && last.length + piece.length + 1 <= MAX_CHUNK) {
        chunks[chunks.length - 1] = `${last}\n${piece}`
      } else {
        chunks.push(piece)
      }
    }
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

const decorStyle = (theme: Theme): React.CSSProperties => ({
  position: 'absolute',
  inset: 0,
  backgroundImage: `linear-gradient(${theme.bgDecor} 1px, transparent 1px), linear-gradient(90deg, ${theme.bgDecor} 1px, transparent 1px)`,
  backgroundSize: '52px 52px',
  pointerEvents: 'none',
})

const Header: React.FC<{ theme: Theme; personaName: string }> = ({ theme, personaName }) => {
  const today = new Date().toISOString().slice(0, 10)
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
      <span style={{ color: theme.accent, fontSize: 22, fontWeight: 700, letterSpacing: 1 }}>{personaName}</span>
      <span style={{ color: theme.sub, fontSize: 18, fontFamily: MONO_STACK }}>{today}</span>
    </div>
  )
}

const Footer: React.FC<{ theme: Theme; brand: string; page: string }> = ({ theme, brand, page }) => (
  <div style={{ position: 'absolute', left: 44, right: 44, bottom: 34, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
    <span style={{ color: theme.sub, fontSize: 17 }}>{brand}</span>
    <span style={{ color: theme.sub, fontSize: 17, fontFamily: MONO_STACK }}>{page}</span>
  </div>
)

const CardView: React.FC<{
  spec: CardSpec
  total: number
  theme: Theme
  personaName: string
  brand: string
  coverSub: string
  tags: string[]
  disclaimer: string
}> = ({ spec, total, theme, personaName, brand, coverSub, tags, disclaimer }) => {
  const base: React.CSSProperties = {
    width: CARD_W,
    height: CARD_H,
    background: theme.bg,
    color: theme.text,
    fontFamily: FONT_STACK,
    padding: 44,
    boxSizing: 'border-box',
    position: 'relative',
    overflow: 'hidden',
    flexShrink: 0,
  }
  const pageNo = spec.kind === 'cover' ? '01' : String((spec.index ?? 0) + 2).padStart(2, '0')
  const pageNum = `${pageNo} / ${String(total).padStart(2, '0')}`

  if (spec.kind === 'cover') {
    return (
      <div style={base}>
        <div style={decorStyle(theme)} />
        <Header theme={theme} personaName={personaName} />
        <div style={{ position: 'absolute', top: '38%', left: 44, right: 44, transform: 'translateY(-50%)' }}>
          <div style={{ width: 56, height: 6, background: theme.accent, marginBottom: 28 }} />
          <div style={{ fontSize: 58, fontWeight: 800, lineHeight: 1.3, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
            {spec.text}
          </div>
          {coverSub && (
            <div style={{ marginTop: 26, fontSize: 28, lineHeight: 1.6, color: theme.sub, whiteSpace: 'pre-wrap' }}>
              {coverSub}
            </div>
          )}
        </div>
        <Footer theme={theme} brand={brand} page={pageNum} />
      </div>
    )
  }

  if (spec.kind === 'content') {
    return (
      <div style={base}>
        <div style={decorStyle(theme)} />
        <Header theme={theme} personaName={personaName} />
        <div style={{ marginTop: 34, display: 'flex', gap: 20, alignItems: 'flex-start' }}>
          <span style={{ color: theme.accent, fontSize: 44, fontWeight: 800, fontFamily: MONO_STACK, lineHeight: 1 }}>
            {String((spec.index ?? 0) + 1).padStart(2, '0')}
          </span>
          <span style={{ width: 3, alignSelf: 'stretch', background: theme.accent, opacity: 0.55, flexShrink: 0 }} />
        </div>
        <div style={{ marginTop: 30, fontSize: 30, lineHeight: 1.75, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
          {spec.text}
        </div>
        <Footer theme={theme} brand={brand} page={pageNum} />
      </div>
    )
  }

  if (spec.kind === 'tags') {
    return (
      <div style={base}>
        <div style={decorStyle(theme)} />
        <Header theme={theme} personaName={personaName} />
        <div style={{ marginTop: 60, display: 'flex', flexWrap: 'wrap', gap: 16, alignContent: 'flex-start' }}>
          {tags.map((t) => (
            <span
              key={t}
              style={{
                padding: '12px 22px',
                borderRadius: 999,
                border: `1px solid ${theme.accent}`,
                color: theme.accent,
                fontSize: 26,
                background: theme.chip,
              }}
            >
              #{t}
            </span>
          ))}
        </div>
        <Footer theme={theme} brand={brand} page={pageNum} />
      </div>
    )
  }

  // disclaimer
  return (
    <div style={base}>
      <div style={decorStyle(theme)} />
      <Header theme={theme} personaName={personaName} />
      <div style={{ position: 'absolute', top: '42%', left: 44, right: 44, transform: 'translateY(-50%)' }}>
        <div style={{ fontSize: 30, fontWeight: 700, color: theme.accent, marginBottom: 24 }}>风险提示</div>
        <div style={{ fontSize: 26, lineHeight: 1.8, color: theme.text, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
          {disclaimer}
        </div>
      </div>
      <Footer theme={theme} brand={brand} page={pageNum} />
    </div>
  )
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
  value: { persona_id: number; title: string; body: string; tags: string[] }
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

const CardStudio: React.FC<CardStudioProps> = ({ personas, value, images = [], config, onConfigChange }) => {
  const [exporting, setExporting] = useState(false)
  const [zoomCard, setZoomCard] = useState<number | null>(null)
  const [zoomImage, setZoomImage] = useState<string | null>(null)
  const [device, setDevice] = useState<Device>('mobile')
  const [slideIdx, setSlideIdx] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [stageWidth, setStageWidth] = useState(300)

  const cardRefs = useRef<(HTMLDivElement | null)[]>([])
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const touchX = useRef<number | null>(null)

  const { persona_id: personaId, title, body, tags } = value
  const { generate_cards: generateCards, theme: themeId, cover_sub: coverSub, brand, with_disclaimer: withDisclaimer, with_tags_card: withTagsCard, order } = config
  const persona = personas.find((p) => p.id === personaId)
  const theme = THEMES.find((t) => t.id === themeId) ?? THEMES[0]

  const cards = useMemo<CardSpec[]>(() => {
    const list: CardSpec[] = [{ kind: 'cover', text: title || '标题待填写' }]
    splitBody(body).forEach((text, i) => list.push({ kind: 'content', index: i, text }))
    if (withTagsCard && tags.length > 0) list.push({ kind: 'tags' })
    if (withDisclaimer) list.push({ kind: 'disclaimer' })
    return list
  }, [title, body, tags, withTagsCard, withDisclaimer])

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

  // 默认顺序：生成图卡在前（封面作首图），已上传图片在后；order 中失效项忽略、新项追加
  const slides = useMemo<Slide[]>(() => {
    const pool = [...cardSlides, ...imageSlides]
    if (!pool.length) return []
    const byKey = new Map(pool.map((slide) => [slide.key, slide]))
    const used = new Set<string>()
    const ordered: Slide[] = []
    for (const key of order) {
      const slide = byKey.get(key)
      if (slide && !used.has(key)) { ordered.push(slide); used.add(key) }
    }
    for (const slide of pool) if (!used.has(slide.key)) ordered.push(slide)
    return ordered
  }, [cardSlides, imageSlides, order])

  const activeIdx = Math.min(slideIdx, Math.max(slides.length - 1, 0))

  useEffect(() => { setSlideIdx(0) }, [slides.length])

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

  const renderCard = (spec: CardSpec) => (
    <CardView
      spec={spec}
      total={cards.length}
      theme={theme}
      personaName={personaName}
      brand={brand}
      coverSub={coverSub}
      tags={tags}
      disclaimer={disclaimer}
    />
  )

  const exportOne = async (idx: number, filename?: string) => {
    const node = cardRefs.current[idx]
    if (!node) return
    const dataUrl = await toPng(node, { pixelRatio: 2, backgroundColor: theme.bg })
    const a = document.createElement('a')
    a.download = filename || `${fileNameBase}-${String(idx + 1).padStart(2, '0')}.png`
    a.href = dataUrl
    a.click()
  }

  // 按排版顺序导出图卡，文件名序号 = 最终轮播位置，便于按序上传
  const exportAll = async () => {
    if (slides.length > 18) {
      message.warning('排版超过 18 张（小红书上限），请精简图卡或图片')
      return
    }
    const cardPositions = slides
      .map((slide, pos) => ({ slide, pos }))
      .filter(({ slide }) => slide.kind === 'card')
    if (!cardPositions.length) {
      message.info('当前没有生成图卡，可在上方开启「按正文生成图卡」')
      return
    }
    setExporting(true)
    try {
      for (const { slide, pos } of cardPositions) {
        await exportOne(slide.cardIdx, `${fileNameBase}-${String(pos + 1).padStart(2, '0')}.png`)
        await new Promise((r) => setTimeout(r, 350))
      }
      message.success(`已按排版顺序导出 ${cardPositions.length} 张图卡`)
    } catch (e) {
      message.error(`导出失败：${(e as Error).message}`)
    } finally {
      setExporting(false)
    }
  }

  const copyBodyText = () => {
    const text = `${title}\n\n${body}${tags.length ? `\n\n${tags.map((t) => `#${t}`).join(' ')}` : ''}`
    navigator.clipboard
      .writeText(text)
      .then(() => message.success('已复制标题+正文+标签'))
      .catch(() => message.error('复制失败'))
  }

  const go = (delta: number) => setSlideIdx((i) => Math.max(0, Math.min(slides.length - 1, i + delta)))
  const moveItem = (from: number, to: number) => {
    if (to < 0 || to >= slides.length) return
    const next = slides.map((slide) => slide.key)
    ;[next[from], next[to]] = [next[to], next[from]]
    onConfigChange({ order: next })
  }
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
        <span className="pp-bar__hint">共 {slides.length} 张（图卡 {cardSlides.length} + 图片 {imageSlides.length}）· 第一张为封面 · 布局示意</span>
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
                          {renderCard(cards[slide.cardIdx])}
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
                <span className="pp-gallery__counter">{activeIdx + 1} / {slides.length}</span>
              </>
            )}
          </div>
          {slides.length > 1 && (
            <div className="pp-gallery__dots">
              {slides.map((slide, i) => (
                <button key={slide.key} className={i === activeIdx ? 'is-active' : ''} onClick={() => setSlideIdx(i)} aria-label={`第 ${i + 1} 张`} />
              ))}
            </div>
          )}
        </div>

        <div className="pp-copy">
          <h3 className="pp-copy__title">{title || '标题待填写'}</h3>
          <p className={`pp-copy__body${expanded ? '' : ' is-clamped'}`}>{body || '写下正文后，这里会显示发布后的文案。'}</p>
          {body.length > 120 && (
            <button className="pp-copy__more" onClick={() => setExpanded((v) => !v)}>{expanded ? '收起' : '展开'}</button>
          )}
          {tags.length > 0 && <div className="pp-copy__tags">{tags.map((tag) => <span key={tag}>#{tag}</span>)}</div>}
        </div>
      </div>

      <div className="pp-settings">
        <button className="pp-settings__toggle" onClick={() => setSettingsOpen((v) => !v)}>
          <SettingOutlined /> 图卡设置与排版顺序 <span>{settingsOpen ? '收起' : '展开'}</span>
        </button>
        {settingsOpen && (
          <div className="pp-settings__body">
            <div className="pp-order">
              <div className="pp-order__head">
                <strong>排版顺序</strong>
                <span>上移 / 下移调整，顺序随草稿保存；点缩略图可放大</span>
              </div>
              {slides.length === 0 && <div className="pp-order__empty">暂无图片素材</div>}
              <div className="pp-order__list">
                {slides.map((slide, i) => (
                  <div className="pp-order__item" key={slide.key}>
                    <span className="pp-order__index">{String(i + 1).padStart(2, '0')}</span>
                    <div
                      className="pp-order__thumb"
                      onClick={() => {
                        setSlideIdx(i)
                        if (slide.kind === 'card') setZoomCard(slide.cardIdx)
                        else setZoomImage(slide.url || null)
                      }}
                    >
                      {slide.kind === 'card' ? (
                        <div style={{ width: CARD_W * orderScale, height: CARD_H * orderScale, overflow: 'hidden' }}>
                          <div style={{ transform: `scale(${orderScale})`, transformOrigin: 'top left' }}>{renderCard(cards[slide.cardIdx])}</div>
                        </div>
                      ) : <img src={slide.url} alt={slide.name} />}
                    </div>
                    <div className="pp-order__meta">
                      <strong>{slide.kind === 'card' ? '生成图卡' : '上传图片'}</strong>
                      <span>{slide.name}</span>
                    </div>
                    <Button size="small" icon={<UpOutlined />} disabled={i === 0} onClick={() => moveItem(i, i - 1)} aria-label={`上移${slide.name}`} />
                    <Button size="small" icon={<DownOutlined />} disabled={i === slides.length - 1} onClick={() => moveItem(i, i + 1)} aria-label={`下移${slide.name}`} />
                  </div>
                ))}
              </div>
            </div>

            <div className={`card-studio__settings${generateCards ? '' : ' is-disabled'}`}>
              <div className="card-studio__setting">
                <label>主题</label>
                <div className="card-studio__themes">
                  {THEMES.map((t) => (
                    <Button key={t.id} size="small" type={t.id === themeId ? 'primary' : 'default'} onClick={() => onConfigChange({ theme: t.id })}>
                      <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 4, background: t.accent, marginRight: 6 }} />
                      {t.name}
                    </Button>
                  ))}
                </div>
              </div>
              <div className="card-studio__setting">
                <label>封面副标题</label>
                <Input size="small" value={coverSub} maxLength={40} onChange={(e) => onConfigChange({ cover_sub: e.target.value })} placeholder="一句话钩子，可留空" />
              </div>
              <div className="card-studio__setting">
                <label>署名</label>
                <Input size="small" value={brand} onChange={(e) => onConfigChange({ brand: e.target.value })} />
              </div>
              <div className="card-studio__toggles">
                <span>免责卡 <Switch size="small" checked={withDisclaimer} onChange={(v) => onConfigChange({ with_disclaimer: v })} /></span>
                <span>标签卡 <Switch size="small" checked={withTagsCard} onChange={(v) => onConfigChange({ with_tags_card: v })} /></span>
              </div>
              <div className="card-studio__actions">
                <Button size="small" type="primary" icon={<DownloadOutlined />} loading={exporting} onClick={exportAll}>导出图卡 PNG</Button>
                <Button size="small" icon={<CopyOutlined />} onClick={copyBodyText}>复制文案</Button>
              </div>
            </div>
            <div className="card-studio__meta">
              {slides.length > 18 && <span className="is-warning">已超过小红书 18 张上限，请精简后再发布。</span>}
              {slides.length <= 18 && `小红书上限 18 张 · 图卡 3:4（导出 1240×1654）· 图卡文字来自左侧表单`}
            </div>
            {!generateCards && <div className="pp-settings__note">已关闭按正文生成图卡：上方设置暂不生效，轮播只使用上传图片。</div>}
          </div>
        )}
      </div>

      {/* 导出用离屏卡片层：保证任何素材状态下 toPng 都有原始 620×827 节点 */}
      <div className="pp-export-layer" aria-hidden="true">
        {cards.map((spec, i) => (
          <div key={i} ref={(el) => { cardRefs.current[i] = el }}>{renderCard(spec)}</div>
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
                {renderCard(cards[zoomCard])}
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
    </div>
  )
}

export default CardStudio
