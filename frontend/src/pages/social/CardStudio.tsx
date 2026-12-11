import React, { useEffect, useMemo, useRef, useState } from 'react'
import { toPng } from 'html-to-image'
import {
  Alert,
  Button,
  Card,
  Input,
  Select,
  Space,
  Switch,
  Tag,
  Typography,
  message,
} from 'antd'
import { CopyOutlined, DownloadOutlined, PictureOutlined } from '@ant-design/icons'

const { Title, Text } = Typography
const { TextArea } = Input

// ==================== 类型（与 SocialHub 共用结构） ====================

export interface PersonaLite {
  id: number
  name: string
  bio: string | null
  disclaimer: string | null
  content_pillars: { name: string; ratio: number }[]
}

export interface PostLite {
  id: number
  persona_id: number
  title: string
  body: string
  tags: string[]
  status: string
}

export interface CardSeed {
  persona_id?: number
  title: string
  body: string
  tags: string[]
  seq: number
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

// ==================== 主组件 ====================

interface CardStudioProps {
  personas: PersonaLite[]
  posts: PostLite[]
  seed: CardSeed | null
}

const CardStudio: React.FC<CardStudioProps> = ({ personas, posts, seed }) => {
  const [personaId, setPersonaId] = useState<number | undefined>(undefined)
  const [coverTitle, setCoverTitle] = useState('')
  const [coverSub, setCoverSub] = useState('')
  const [body, setBody] = useState('')
  const [tagsText, setTagsText] = useState('')
  const [brand, setBrand] = useState('Founder of OptionsOnSpot')
  const [themeId, setThemeId] = useState('midnight')
  const [withDisclaimer, setWithDisclaimer] = useState(true)
  const [withTagsCard, setWithTagsCard] = useState(true)
  const [exporting, setExporting] = useState(false)
  const [zoomIdx, setZoomIdx] = useState<number | null>(null)

  const cardRefs = useRef<(HTMLDivElement | null)[]>([])
  const seededRef = useRef(0)

  // 首次进入：默认选第一个人设
  useEffect(() => {
    if (personaId === undefined && personas.length > 0) {
      setPersonaId(personas[0].id)
    }
  }, [personas, personaId])

  // 从内容工作台「图卡」按钮带入草稿
  useEffect(() => {
    if (!seed || seed.seq === seededRef.current) return
    seededRef.current = seed.seq
    if (seed.persona_id) setPersonaId(seed.persona_id)
    setCoverTitle(seed.title || '')
    setBody(seed.body || '')
    setTagsText(seed.tags.join(' '))
    if (seed.title) {
      setCoverSub('')
      setBrand('Founder of OptionsOnSpot')
    }
  }, [seed])

  const persona = personas.find((p) => p.id === personaId)
  const theme = THEMES.find((t) => t.id === themeId) ?? THEMES[0]
  const tags = tagsText.split(/[\s,，#]+/).map((t) => t.trim()).filter(Boolean)

  const cards = useMemo<CardSpec[]>(() => {
    const list: CardSpec[] = [{ kind: 'cover', text: coverTitle || '标题待填写' }]
    splitBody(body).forEach((text, i) => list.push({ kind: 'content', index: i, text }))
    if (withTagsCard && tags.length > 0) list.push({ kind: 'tags' })
    if (withDisclaimer) list.push({ kind: 'disclaimer' })
    return list
  }, [coverTitle, body, tags, withTagsCard, withDisclaimer])

  const personaName = persona?.name ?? '未选人设'
  const disclaimer = persona?.disclaimer ?? '仅为个人记录，不构成投资建议。'

  const fileNameBase = (personaName || 'cards').replace(/[^\w\u4e00-\u9fff-]+/g, '_')

  const exportOne = async (idx: number) => {
    const node = cardRefs.current[idx]
    if (!node) return
    const dataUrl = await toPng(node, { pixelRatio: 2, backgroundColor: theme.bg })
    const a = document.createElement('a')
    a.download = `${fileNameBase}-${String(idx + 1).padStart(2, '0')}.png`
    a.href = dataUrl
    a.click()
  }

  const exportAll = async () => {
    if (cards.length > 18) {
      message.warning('图卡超过 18 张（小红书上限），请精简正文')
      return
    }
    setExporting(true)
    try {
      for (let i = 0; i < cards.length; i++) {
        await exportOne(i)
        await new Promise((r) => setTimeout(r, 350))
      }
      message.success(`已导出 ${cards.length} 张图卡，直接上传小红书即可`)
    } catch (e) {
      message.error(`导出失败：${(e as Error).message}`)
    } finally {
      setExporting(false)
    }
  }

  const copyBodyText = () => {
    const text = `${coverTitle}\n\n${body}${tags.length ? `\n\n${tags.map((t) => `#${t}`).join(' ')}` : ''}`
    navigator.clipboard
      .writeText(text)
      .then(() => message.success('已复制标题+正文+标签'))
      .catch(() => message.error('复制失败'))
  }

  const thumbScale = 0.42
  const zoomScale = 0.72

  return (
    <div className="card-studio" style={{ display: 'flex', gap: 16, alignItems: 'flex-start' }}>
      {/* 左：编辑区 */}
      <Card className="card-studio__controls" size="small" style={{ width: 400, flexShrink: 0 }}>
        <Space direction="vertical" style={{ width: '100%' }} size={12}>
          <div>
            <Text strong>人设</Text>
            <Select
              style={{ width: '100%', marginTop: 4 }}
              value={personaId}
              onChange={setPersonaId}
              options={personas.map((p) => ({ label: p.name, value: p.id }))}
              placeholder="选择人设"
            />
          </div>
          <div>
            <Text strong>封面标题（大字）</Text>
            <Input
              style={{ marginTop: 4 }}
              value={coverTitle}
              maxLength={30}
              onChange={(e) => setCoverTitle(e.target.value)}
              placeholder="如：灯下码农札记，今天开更"
            />
          </div>
          <div>
            <Text strong>封面副标题</Text>
            <Input
              style={{ marginTop: 4 }}
              value={coverSub}
              maxLength={40}
              onChange={(e) => setCoverSub(e.target.value)}
              placeholder="一句话钩子，可留空"
            />
          </div>
          <div>
            <Text strong>正文（空行分段，自动分卡）</Text>
            <TextArea
              style={{ marginTop: 4 }}
              rows={9}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={'第一段会进第 1 张内容卡\n\n空行开启下一张卡\n\n长段会按句号自动拆分'}
            />
            <Text type="secondary" style={{ fontSize: 12 }}>
              当前将生成 {cards.length} 张卡（小红书上限 18）
            </Text>
          </div>
          <div>
            <Text strong>标签（空格或逗号分隔）</Text>
            <Input
              style={{ marginTop: 4 }}
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="期权 被动收入 记账"
            />
          </div>
          <div>
            <Text strong>署名（页脚品牌行）</Text>
            <Input style={{ marginTop: 4 }} value={brand} onChange={(e) => setBrand(e.target.value)} />
          </div>
          <div>
            <Text strong>主题</Text>
            <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
              {THEMES.map((t) => (
                <Button
                  key={t.id}
                  size="small"
                  type={t.id === themeId ? 'primary' : 'default'}
                  onClick={() => setThemeId(t.id)}
                >
                  <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 4, background: t.accent, marginRight: 6 }} />
                  {t.name}
                </Button>
              ))}
            </div>
          </div>
          <Space split="：" style={{ fontSize: 13 }}>
            <span>
              免责卡 <Switch size="small" checked={withDisclaimer} onChange={setWithDisclaimer} />
            </span>
            <span>
              标签卡 <Switch size="small" checked={withTagsCard} onChange={setWithTagsCard} />
            </span>
          </Space>
          <Space wrap>
            <Button type="primary" icon={<DownloadOutlined />} loading={exporting} onClick={exportAll}>
              导出全部 PNG
            </Button>
            <Button icon={<CopyOutlined />} onClick={copyBodyText}>
              复制文案
            </Button>
          </Space>
          <Alert
            type="info"
            showIcon
            message="发布流：导出 PNG → 小红书上传图卡 → 粘贴文案 → 发布后回内容工作台标记"
            style={{ fontSize: 12 }}
          />
        </Space>
      </Card>

      {/* 右：预览区 */}
      <div className="card-studio__preview-wrap" style={{ flex: 1, minWidth: 0 }}>
        <Card
          className="card-studio__preview"
          size="small"
          title={
            <Space>
              <PictureOutlined />
              <span>图卡预览（{cards.length} 张 · 3:4 · 导出 1240×1654）</span>
            </Space>
          }
        >
          <div
            style={{
              display: 'flex',
              gap: 18,
              overflowX: 'auto',
              paddingBottom: 12,
            }}
          >
            {cards.map((spec, i) => (
              <div
                key={i}
                onClick={() => setZoomIdx(i)}
                style={{ cursor: 'zoom-in', flexShrink: 0 }}
                title="点击放大预览"
              >
                <div style={{ width: CARD_W * thumbScale, height: CARD_H * thumbScale, overflow: 'hidden' }}>
                  <div style={{ transform: `scale(${thumbScale})`, transformOrigin: 'top left' }}>
                    <div ref={(el) => { cardRefs.current[i] = el }}>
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
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>

      {/* 放大预览弹层 */}
      {zoomIdx !== null && cards[zoomIdx] && (
        <div
          onClick={() => setZoomIdx(null)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.72)',
            zIndex: 1100,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 16,
          }}
        >
          <div style={{ width: CARD_W * zoomScale, height: CARD_H * zoomScale, overflow: 'hidden' }}>
            <div style={{ transform: `scale(${zoomScale})`, transformOrigin: 'top left' }}>
              <CardView
                spec={cards[zoomIdx]}
                total={cards.length}
                theme={theme}
                personaName={personaName}
                brand={brand}
                coverSub={coverSub}
                tags={tags}
                disclaimer={disclaimer}
              />
            </div>
          </div>
          <Space>
            <Button
              icon={<DownloadOutlined />}
              onClick={(e) => {
                e.stopPropagation()
                exportOne(zoomIdx)
              }}
            >
              导出第 {zoomIdx + 1} 张
            </Button>
            <Button onClick={() => setZoomIdx(null)}>关闭</Button>
          </Space>
        </div>
      )}
    </div>
  )
}

export default CardStudio
