import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  DatePicker,
  Drawer,
  Form,
  Input,
  InputNumber,
  Progress,
  message,
  Modal,
  Popconfirm,
  Select,
  Segmented,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  Upload,
} from 'antd'
import type { InputRef } from 'antd'
import dayjs from 'dayjs'
import './SocialHub.css'
import CardStudio, { DEFAULT_CARD_CONFIG, FONTS, FONT_SCALES, TEMPLATES, normalizeCardConfig, THEMES, type CardConfig, type CardStudioHandle } from './social/CardStudio'
import {
  CheckOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  FolderOpenOutlined,
  PlusOutlined,
  RocketOutlined,
  SendOutlined,
  ShareAltOutlined,
  ReloadOutlined,
  FileTextOutlined,
  CalendarOutlined,
  CheckCircleOutlined,
  PictureOutlined,
  KeyOutlined,
  HomeOutlined,
  SearchOutlined,
  ScheduleOutlined,
  UserOutlined,
  HistoryOutlined,
  WarningOutlined,
  VideoCameraOutlined,
  FileImageOutlined,
  BarChartOutlined,
  DownloadOutlined,
  SaveOutlined,
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'

const { Title, Text } = Typography
const { TextArea } = Input

// ==================== 类型定义 ====================

interface Platform {
  id: number
  code: string
  name: string
  publish_mode: 'api' | 'manual'
  publish_constraints: Record<string, unknown>
  enabled: boolean
}

interface Account {
  id: number
  platform_id: number
  nickname: string
  status: string
  notes: string | null
}

export interface Persona {
  id: number
  account_id: number
  name: string
  positioning: string | null
  language: 'zh' | 'en'
  tone_prompt: string | null
  taboo_words: string[]
  disclaimer: string | null
  content_pillars: { name: string; ratio: number }[]
  bio: string | null
  enabled: boolean
}

type NoteType = 'video' | 'image_text' | 'long_text' | 'trade_review'
type MediaType = 'image' | 'video'

interface MediaAsset {
  id: string
  name: string
  media_type: MediaType
  mime_type: string
  size: number
}

export interface Post {
  id: number
  persona_id: number
  plan_item_id: number | null
  title: string
  note_type: NoteType
  body: string
  caption: string | null
  tags: string[]
  media_assets: MediaAsset[]
  card_config: CardConfig | null
  cover_note: string | null
  pillar: string | null
  pillar_seq: number | null
  source: string
  status: string
  scheduled_at: string | null
  taboo_hits: string[]
  version: number
  updated_at: string | null
}

interface TradeReviewSnapshot {
  week_start: string
  week_end: string
  generated_at: string | null
  updated_at: string | null
}

interface TradeDetailRow {
  market: string
  currency: string
  underlying: string
  option_type: string | null
  side: string | null
  strike: number | null
  expiry: string | null
  qty: number
  premium_native: number
  option_pnl_native: number
  stock_pnl_native: number
  pnl_native: number
  pnl_cny: number
  fees_native: number
  status: string | null
  open_date: string | null
  close_date: string | null
  stock_leg_open: boolean
  assigned_shares: number | null
  assigned_direction: 'buy' | 'sell' | null
  assigned_price: number | null
  stock_mark_price: number | null
  stock_mark_date: string | null
  stock_float_estimated: boolean
}

interface TradeDetailGroup {
  outcome: string
  contracts: number
  qty: number
  pnl_cny: number
  realized_pnl_cny: number
  fees_cny: number
  rows: TradeDetailRow[]
}

interface TradeOpenRow {
  market: string
  currency: string
  underlying: string
  option_type: string | null
  side: string | null
  strike: number | null
  expiry: string | null
  qty: number
  premium_native: number
  premium_cny: number
  fees_native: number
  open_date: string | null
  status: string | null
}

interface TradeDetailsData {
  week_start: string
  week_end: string
  fx: { USD_TO_CNY: number; HKD_TO_CNY: number }
  groups: TradeDetailGroup[]
  open_positions?: TradeOpenRow[]
  open_summary?: { contracts: number; qty: number; premium_cny: number }
}

interface TradeReviewDefaults {
  persona_id: number | null
  tags: string[]
  card_config: CardConfig | null
  source_post_id: number | null
  updated_at: string | null
}

const TRADE_OUTCOME_LABELS: Record<string, string> = {
  assigned: '被指派',
  expired_otm: '到期作废',
  closed_profit: '提前平仓（盈利）',
  closed_loss: '提前平仓（亏损）',
}

interface PublishRecord {
  id: number
  post_id: number
  platform_id: number
  mode: string
  status: string
  platform_url: string | null
  published_at: string | null
  notes: string | null
  metrics: Record<string, number>
}

interface PlanItem {
  id: number
  persona_id: number
  plan_id: number | null
  topic: string
  pillar: string | null
  planned_date: string
  status: string
  post_id: number | null
}

interface ContentPlan {
  id: number
  persona_id: number
  name: string
  period_start: string
  period_end: string
  status: string
  notes: string | null
  item_count: number
  done_count: number
}

// ==================== API ====================

// 访问令牌：后端 SOCIAL_AUTH_TOKEN 配置后，登录框输入一次存本地
const AUTH_TOKEN_KEY = 'socialhub.authToken'
const UNAUTHORIZED_EVENT = 'socialhub:unauthorized'
const UNAUTHORIZED_MESSAGE = '访问令牌缺失或不正确，请在弹窗中填入服务器令牌后重试'

const readAuthToken = (): string => localStorage.getItem(AUTH_TOKEN_KEY) || ''

// 带超时的 fetch：请求挂死（如部署重启窗口连接被截断）时中止并报错，而不是永远转圈
const fetchWithTimeout = (url: string, options: RequestInit = {}, timeoutMs = 45000): Promise<Response> => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(timer))
}

const TIMEOUT_MESSAGE = '请求超时，请检查网络后重试'

const api = async <T,>(url: string, options?: RequestInit & { timeoutMs?: number }): Promise<T> => {
  const token = readAuthToken()
  const { timeoutMs, ...rest } = options || {}
  let res: Response
  let data: { detail?: string; message?: string }
  try {
    res = await fetchWithTimeout(url, {
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...rest,
    }, timeoutMs ?? 45000)
    try {
      data = await res.json()
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw new Error(TIMEOUT_MESSAGE)
      throw new Error('响应异常（网络中断），请重试')
    }
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw new Error(TIMEOUT_MESSAGE)
    throw e
  }
  if (!res.ok) {
    if (res.status === 401) {
      window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT))
      throw new Error(UNAUTHORIZED_MESSAGE)
    }
    throw new Error(data.detail || data.message || `请求失败 ${res.status}`)
  }
  return data as T
}

// ==================== 常量 ====================

const NOTE_TYPE_META: Record<NoteType, { label: string; icon: React.ReactNode }> = {
  image_text: { label: '图文', icon: <FileImageOutlined /> },
  long_text: { label: '长文', icon: <FileTextOutlined /> },
  video: { label: '视频', icon: <VideoCameraOutlined /> },
  trade_review: { label: '交易复盘', icon: <BarChartOutlined /> },
}

// 交易复盘底层就是图文：素材要求、图卡与预览全部按图文处理
const isImageNoteType = (noteType?: string | null) => (noteType || 'image_text') === 'image_text' || noteType === 'trade_review'

const isVideoFile = (file: File): boolean => file.type.startsWith('video/') || /\.(mp4|mov|webm)$/i.test(file.name)

const STATUS_TAG: Record<string, { color: string; label: string }> = {
  draft: { color: 'default', label: '草稿' },
  scheduled: { color: 'blue', label: '已排期' },
  published: { color: 'green', label: '已发布' },
  archived: { color: 'orange', label: '已归档' },
}

const PLAN_STATUS_TAG: Record<string, { color: string; label: string }> = {
  planned: { color: 'blue', label: '已规划' },
  drafted: { color: 'purple', label: '已出稿' },
  done: { color: 'green', label: '已完成' },
  skipped: { color: 'default', label: '已跳过' },
}

// 规划页默认账号：记录上次选择，进入页面自动带入
const PLAN_PERSONA_STORAGE_KEY = 'socialHub.planPersonaId'

const readStoredPlanPersona = (): number | null => {
  const stored = Number(localStorage.getItem(PLAN_PERSONA_STORAGE_KEY))
  return Number.isFinite(stored) && stored > 0 ? stored : null
}

// 规划分组排序：进行中/未来分组按开始时间由近至远排前，已过期的排最后
const sortPlanGroups = (groups: ContentPlan[]): ContentPlan[] => {
  const today = dayjs().format('YYYY-MM-DD')
  return [...groups].sort((a, b) => {
    const aPast = a.period_end < today ? 1 : 0
    const bPast = b.period_end < today ? 1 : 0
    if (aPast !== bPast) return aPast - bPast
    return a.period_start.localeCompare(b.period_start)
  })
}

// ==================== 主组件 ====================

const SocialHub: React.FC = () => {
  useEffect(() => { document.title = 'SocialHub | 社交内容工作室' }, [])
  const [platforms, setPlatforms] = useState<Platform[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [personas, setPersonas] = useState<Persona[]>([])
  const [posts, setPosts] = useState<Post[]>([])
  const [records, setRecords] = useState<PublishRecord[]>([])
  const [planItems, setPlanItems] = useState<PlanItem[]>([])
  const [contentPlans, setContentPlans] = useState<ContentPlan[]>([])
  const [activePlan, setActivePlan] = useState<ContentPlan | null>(null)
  const [planGroupModal, setPlanGroupModal] = useState<Partial<ContentPlan> | null>(null)
  const [planSelectedKeys, setPlanSelectedKeys] = useState<React.Key[]>([])
  const [postSearch, setPostSearch] = useState('')
  const [postStatus, setPostStatus] = useState('all')
  const [accountSearch, setAccountSearch] = useState('')
  const [accountPlatform, setAccountPlatform] = useState('all')
  const [loading, setLoading] = useState(false)

  // 弹窗状态
  const [accountModal, setAccountModal] = useState<Partial<Account> | null>(null)
  const [personaModal, setPersonaModal] = useState<Partial<Persona> | null>(null)
  const [postDrawer, setPostDrawer] = useState<Partial<Post> | null>(null)
  const [generateModal, setGenerateModal] = useState(false)
  const [recordModal, setRecordModal] = useState<PublishRecord | null>(null)
  const [planModal, setPlanModal] = useState<Partial<PlanItem> | null>(null)

  // 工作区导航与统一创作编辑器
  const [activeTab, setActiveTab] = useState('overview')
  const [pendingMedia, setPendingMedia] = useState<File[]>([])
  const [mediaPreviewUrls, setMediaPreviewUrls] = useState<Record<string, string>>({})
  const [savingPost, setSavingPost] = useState(false)
  const [summarizing, setSummarizing] = useState(false)
  const [publishSaving, setPublishSaving] = useState(false)
  const [publishUrl, setPublishUrl] = useState('')
  const [publishNotes, setPublishNotes] = useState('')
  const [postRecords, setPostRecords] = useState<PublishRecord[]>([])
  const [bundlePacking, setBundlePacking] = useState(false)
  const cardStudioRef = useRef<CardStudioHandle>(null)

  // 交易复盘：周选择 + 生成状态 + 已落库的快照信息
  const [reviewWeek, setReviewWeek] = useState<dayjs.Dayjs | null>(null)
  const [reviewLoading, setReviewLoading] = useState(false)
  const [reviewSnapshot, setReviewSnapshot] = useState<TradeReviewSnapshot | null>(null)
  // 周交易明细弹窗 + 交易复盘默认配置
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [detailsLoading, setDetailsLoading] = useState(false)
  const [detailsData, setDetailsData] = useState<TradeDetailsData | null>(null)
  const [tradeDefaults, setTradeDefaults] = useState<TradeReviewDefaults | null>(null)

  // 访问令牌弹窗
  const [tokenModal, setTokenModal] = useState(false)
  const [tokenForm] = Form.useForm()

  const [accountForm] = Form.useForm()
  const [personaForm] = Form.useForm()
  const [generateForm] = Form.useForm()
  const [planForm] = Form.useForm()
  const [planGroupForm] = Form.useForm()
  const initialPostSnapshot = useRef('')

  const snapshotPost = (post: Partial<Post> | null) => JSON.stringify({
    persona_id: post?.persona_id,
    title: post?.title || '',
    note_type: post?.note_type || 'image_text',
    body: post?.body || '',
    caption: post?.caption || '',
    tags: post?.tags || [],
    media_assets: post?.media_assets || [],
    card_config: normalizeCardConfig(post?.card_config),
    cover_note: post?.cover_note || '',
    pillar: post?.pillar || '',
    plan_item_id: post?.plan_item_id || null,
  })

  // 401 自助恢复：写操作被门禁拒绝时自动打开令牌弹窗（1 秒内只触发一次）
  const unauthorizedGuard = useRef(0)
  const openTokenModal = useCallback(() => {
    tokenForm.setFieldsValue({ token: readAuthToken() })
    setTokenModal(true)
  }, [tokenForm])

  useEffect(() => {
    const onUnauthorized = () => {
      const now = Date.now()
      if (now - unauthorizedGuard.current < 1000) return
      unauthorizedGuard.current = now
      openTokenModal()
    }
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized)
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized)
  }, [openTokenModal])

  // 发布效果预览使用真实图片素材（已保存 + 待上传），无素材时回退到图卡
  const previewImages = useMemo(() => {
    const list: { key: string; url: string; name: string }[] = []
    for (const asset of postDrawer?.media_assets || []) {
      if (asset.media_type === 'image' && mediaPreviewUrls[asset.id]) {
        list.push({ key: asset.id, url: mediaPreviewUrls[asset.id], name: asset.name })
      }
    }
    for (const [index, file] of pendingMedia.entries()) {
      if (isVideoFile(file)) continue
      const key = `pending-${index}-${file.name}-${file.lastModified}`
      if (mediaPreviewUrls[key]) list.push({ key, url: mediaPreviewUrls[key], name: file.name })
    }
    return list
  }, [postDrawer?.media_assets, pendingMedia, mediaPreviewUrls])

  // 选题规划页签：账号总入口（默认账号自动带入，仅此处可切换）
  const [planPersonaId, setPlanPersonaId] = useState<number | null>(readStoredPlanPersona)
  const [planGenDays, setPlanGenDays] = useState<number>(14)

  const platformName = useCallback(
    (id: number) => platforms.find((p) => p.id === id)?.name || `#${id}`,
    [platforms],
  )
  const personaName = useCallback(
    (id: number) => personas.find((p) => p.id === id)?.name || `#${id}`,
    [personas],
  )
  const defaultPersona = personas.find((persona) => {
    const account = accounts.find((item) => item.id === persona.account_id)
    return platforms.find((item) => item.id === account?.platform_id)?.code === 'xhs'
  }) || personas[0]

  // ==================== 数据加载 ====================

  const loadAll = useCallback(async () => {
    // 依赖 activePlan：打开/关闭规划分组后刷新计数
    setLoading(true)
    try {
      const [p, a, pe, po, r, pi, cp] = await Promise.all([
        api<{ data: Platform[] }>('/api/social/platforms'),
        api<{ data: Account[] }>('/api/social/accounts'),
        api<{ data: Persona[] }>('/api/social/personas'),
        api<{ data: Post[] }>('/api/social/posts'),
        api<{ data: PublishRecord[] }>('/api/social/publish-records'),
        api<{ data: PlanItem[] }>('/api/social/plan-items'),
        api<{ data: ContentPlan[] }>('/api/social/plans'),
      ])
      setPlatforms(p.data)
      setAccounts(a.data)
      setPersonas(pe.data)
      setPosts(po.data)
      setRecords(r.data)
      setPlanItems(pi.data)
      setContentPlans(cp.data)
      // 当前打开的规划若已不存在（被删除），回到分组列表
      if (activePlan && !cp.data.some((c) => c.id === activePlan.id)) {
        setActivePlan(null)
      }
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setLoading(false)
    }
  }, [activePlan])

  useEffect(() => {
    loadAll()
  }, [loadAll])

  // ==================== 账号操作 ====================

  const saveAccount = async () => {
    const values = await accountForm.validateFields()
    try {
      if (accountModal?.id) {
        await api(`/api/social/accounts/${accountModal.id}`, {
          method: 'PATCH',
          body: JSON.stringify(values),
        })
      } else {
        await api('/api/social/accounts', { method: 'POST', body: JSON.stringify(values) })
      }
      message.success('账号已保存')
      setAccountModal(null)
      loadAll()
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const deleteAccount = async (id: number) => {
    try {
      await api(`/api/social/accounts/${id}`, { method: 'DELETE' })
      message.success('已删除')
      loadAll()
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  // ==================== 人设操作 ====================

  const savePersona = async () => {
    const values = await personaForm.validateFields()
    const payload = {
      ...values,
      taboo_words: (values.taboo_words_text || '')
        .split(/[,，\n]/)
        .map((s: string) => s.trim())
        .filter(Boolean),
      content_pillars: (values.pillars_text || '')
        .split('\n')
        .map((line: string) => line.trim())
        .filter(Boolean)
        .map((line: string) => {
          const [name, ratio] = line.split(/[:：]/)
          return { name: name?.trim(), ratio: Number(ratio) || 0 }
        }),
    }
    delete payload.taboo_words_text
    delete payload.pillars_text
    try {
      if (personaModal?.id) {
        await api(`/api/social/personas/${personaModal.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        })
      } else {
        await api('/api/social/personas', { method: 'POST', body: JSON.stringify(payload) })
      }
      message.success('人设已保存')
      setPersonaModal(null)
      loadAll()
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const seedTemplates = async () => {
    try {
      const res = await api<{ data: { created: string[] } }>(
        '/api/social/personas/seed-templates',
        { method: 'POST' },
      )
      message.success(
        res.data.created.length > 0
          ? `已创建模板: ${res.data.created.join('、')}`
          : '模板已存在，无需重复创建',
      )
      loadAll()
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  // ==================== 帖子操作 ====================

  // 复制发布文案：标题 + 空行 + 发布文案（AI 总结，留空回退正文全文）+ 空行 + 话题标签，直接可粘进小红书输入框
  const copyPublishCaption = () => {
    if (!postDrawer) return
    // 回退正文时剥离图卡硬分页标记（单独成行的 ---），发布文本里不需要
    const fallback = (postDrawer.body || '').replace(/\n\s*-{3,}\s*\n/g, '\n\n').replace(/^\s*-{3,}\s*\n/, '').trim()
    const main = postDrawer.caption || fallback
    const text = `${postDrawer.title || ''}\n\n${main}${(postDrawer.tags || []).length ? `\n\n${(postDrawer.tags || []).map((t) => `#${t}`).join(' ')}` : ''}`
    navigator.clipboard
      .writeText(text)
      .then(() => message.success(postDrawer.caption ? '已复制标题+发布文案+标签' : '尚未生成发布文案，已复制正文全文（建议先「AI 总结」）'))
      .catch(() => message.error('复制失败'))
  }

  // AI 把正文浓缩成「发布文案」：图卡承载细节，笔记正文只放钩子 + 要点 + 互动引导
  const summarizeCaption = async () => {
    if (!postDrawer || summarizing) return
    if (!(postDrawer.body || '').trim()) {
      message.info('先写正文，再生成发布文案')
      return
    }
    setSummarizing(true)
    try {
      const res = await api<{ data: { caption: string }; meta: { llm_used: boolean } }>(
        '/api/social/posts/summarize',
        {
          method: 'POST',
          body: JSON.stringify({
            persona_id: postDrawer.persona_id,
            title: postDrawer.title || '',
            body: postDrawer.body || '',
            tags: postDrawer.tags || [],
          }),
          timeoutMs: 120000,
        },
      )
      setPostDrawer({ ...postDrawer, caption: res.data.caption })
      message.success(res.meta.llm_used ? '发布文案已生成，可直接修改' : 'LLM 未配置，已按模板生成摘要（可编辑）')
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setSummarizing(false)
    }
  }

  // 上传前给图片烘焙平铺斜纹水印（与图卡水印同风格：-20°、交错平铺、低透明度）
  const applyImageWatermark = async (file: File, text: string): Promise<File> => {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions)
      const scale = Math.min(1, 4096 / Math.max(bitmap.width, bitmap.height))
      const w = Math.max(1, Math.round(bitmap.width * scale))
      const h = Math.max(1, Math.round(bitmap.height * scale))
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')
      if (!ctx) return file
      ctx.drawImage(bitmap, 0, 0, w, h)
      const fontSize = Math.max(16, Math.round(w / 26))
      ctx.font = `600 ${fontSize}px -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif`
      ctx.fillStyle = 'rgba(255, 255, 255, 0.14)'
      ctx.textBaseline = 'middle'
      const angle = (-20 * Math.PI) / 180
      ctx.translate(w / 2, h / 2)
      ctx.rotate(angle)
      const diag = Math.sqrt(w * w + h * h)
      const stepX = fontSize * (text.length + 4)
      const stepY = fontSize * 5
      let row = 0
      for (let y = -diag / 2; y <= diag / 2; y += stepY) {
        const offset = row % 2 ? stepX / 2 : 0
        for (let x = -diag / 2; x <= diag / 2; x += stepX) {
          ctx.fillText(text, x + offset, y)
        }
        row += 1
      }
      const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg'
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.92))
      if (!blob) return file
      const base = file.name.replace(/\.[^.]+$/, '')
      return new File([blob], `${base}.${type === 'image/png' ? 'png' : 'jpg'}`, { type })
    } catch {
      // 解码失败（HEIC 等）回退原图
      return file
    }
  }

  const uploadMedia = async (rawFile: File): Promise<MediaAsset> => {
    let file = rawFile
    const watermarkText = editingPersona?.name || ''
    if (
      isXhsNote &&
      editorCardConfig.with_watermark &&
      watermarkText &&
      rawFile.type.startsWith('image/') &&
      rawFile.type !== 'image/gif'
    ) {
      file = await applyImageWatermark(rawFile, watermarkText)
    }
    const formData = new FormData()
    formData.append('file', file)
    const token = readAuthToken()
    // 上传走超时 fetch；瞬时网络故障（非超时）自动重试一次，超时不重试避免重复上传
    let response: Response
    try {
      response = await fetchWithTimeout('/api/social/media', {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      })
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw new Error(`上传“${rawFile.name}”超时，请检查网络后重试`)
      response = await fetchWithTimeout('/api/social/media', {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      }).catch((e2: Error) => {
        throw new Error(`上传“${rawFile.name}”失败：${e2.name === 'AbortError' ? '超时，请检查网络后重试' : e2.message}`)
      })
    }
    let data: { data?: MediaAsset; detail?: string }
    try {
      data = await response.json()
    } catch {
      throw new Error(`上传“${rawFile.name}”响应异常（网络中断），请重试`)
    }
    if (!response.ok) {
      if (response.status === 401) window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT))
      throw new Error(`上传“${rawFile.name}”失败：${data.detail || `媒体上传失败 ${response.status}`}`)
    }
    return data.data as MediaAsset
  }

  const savePost = async () => {
    if (!postDrawer || savingPost) return
    setSavingPost(true)
    const uploaded: MediaAsset[] = []
    try {
      for (const file of pendingMedia) uploaded.push(await uploadMedia(file))
      // 待上传图片的临时 key 在上传后换成真实 asset id，避免排版顺序丢失
      const pendingKeyMap = new Map<string, string>()
      pendingMedia.forEach((file, index) => {
        const asset = uploaded[index]
        if (asset) pendingKeyMap.set(`img:pending-${index}-${file.name}-${file.lastModified}`, `img:${asset.id}`)
      })
      const config = normalizeCardConfig(postDrawer.card_config)
      const payload = {
        persona_id: postDrawer.persona_id,
        title: postDrawer.title || '',
        note_type: postDrawer.note_type || 'image_text',
        body: postDrawer.body || '',
        caption: postDrawer.caption || null,
        tags: postDrawer.tags || [],
        media_assets: [...(postDrawer.media_assets || []), ...uploaded],
        card_config: { ...config, order: config.order.map((key) => pendingKeyMap.get(key) || key) },
        cover_note: postDrawer.cover_note,
        pillar: postDrawer.pillar,
        plan_item_id: postDrawer.plan_item_id,
      }
      let savedId = postDrawer.id
      let savedVersion = postDrawer.version
      let savedPillarSeq = postDrawer.pillar_seq ?? null
      if (postDrawer.id) {
        const res = await api<{ data?: { version?: number; pillar_seq?: number | null } }>(`/api/social/posts/${postDrawer.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        })
        savedVersion = res.data?.version ?? postDrawer.version
        savedPillarSeq = res.data?.pillar_seq ?? null
      } else {
        const res = await api<{ data?: { id?: number; version?: number; pillar_seq?: number | null } }>('/api/social/posts', { method: 'POST', body: JSON.stringify(payload) })
        savedId = res.data?.id ?? savedId
        savedVersion = res.data?.version ?? postDrawer.version
        savedPillarSeq = res.data?.pillar_seq ?? null
      }
      // 保存后留在编辑器继续改：回填 id/版本/分类编号/已上传素材，并把基线快照刷新为已保存状态
      message.success('已保存')
      const nextDrawer = {
        ...postDrawer,
        id: savedId,
        version: savedVersion,
        pillar_seq: savedPillarSeq,
        media_assets: [...(postDrawer.media_assets || []), ...uploaded],
        card_config: payload.card_config,
      }
      setPendingMedia([])
      initialPostSnapshot.current = snapshotPost(nextDrawer)
      setPostDrawer(nextDrawer)
      loadAll()
    } catch (e) {
      await Promise.all(uploaded.map((asset) => api(`/api/social/media/${asset.id}`, { method: 'DELETE' }).catch(() => undefined)))
      message.error((e as Error).message)
    } finally {
      setSavingPost(false)
    }
  }

  // 交易复盘：拉取某周聚合数据 -> 服务端落快照并回填标题/正文/标签
  const generateTradeReview = async () => {
    if (!postDrawer || reviewLoading) return
    if (!postDrawer.id) {
      message.warning('请先保存草稿，再生成周交易数据')
      return
    }
    const week = reviewWeek ?? dayjs().subtract(1, 'week')
    setReviewLoading(true)
    try {
      const res = await api<{ data?: Post; review?: TradeReviewSnapshot }>(
        `/api/social/posts/${postDrawer.id}/trade-review`,
        { method: 'POST', body: JSON.stringify({ week_start: week.format('YYYY-MM-DD') }) },
      )
      if (res.data) {
        const server = res.data
        // 服务端只写标题/正文/标签/笔记类型；其余字段（尤其图卡配置）必须保留本地未保存的编辑，
        // 否则「改了字号还没保存草稿」会被服务端旧配置顶掉。本地有值（含显式 null）就以本地为准。
        const keep = <T,>(local: T | undefined, fallback: T): T => (local === undefined ? fallback : local)
        const next: Post = {
          ...postDrawer,
          ...server,
          caption: keep(postDrawer.caption, server.caption ?? null),
          card_config: keep(postDrawer.card_config, server.card_config ?? null),
          cover_note: keep(postDrawer.cover_note, server.cover_note ?? null),
          pillar: keep(postDrawer.pillar, server.pillar ?? null),
          plan_item_id: keep(postDrawer.plan_item_id, server.plan_item_id ?? null),
          media_assets: keep(postDrawer.media_assets, server.media_assets ?? []),
        }
        setPostDrawer(next)
        // 基线对齐服务端状态：本地与服务器不一致的字段仍算未保存，关闭编辑器会正常提示
        initialPostSnapshot.current = snapshotPost(server)
        setReviewSnapshot(res.review || null)
        const cardDirty = JSON.stringify(normalizeCardConfig(postDrawer.card_config))
          !== JSON.stringify(normalizeCardConfig(server.card_config))
        message.success(cardDirty
          ? '已生成周交易数据；图卡配置有未保存的修改，记得点「保存草稿」'
          : '已生成周交易数据并回填标题/正文/标签')
        loadAll()
      }
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setReviewLoading(false)
    }
  }

  // 打开已生成的交易复盘笔记时，回显快照覆盖的周区间
  useEffect(() => {
    const postId = postDrawer?.id
    if (!postId || postDrawer?.note_type !== 'trade_review') {
      setReviewSnapshot(null)
      return
    }
    let cancelled = false
    api<{ data?: TradeReviewSnapshot }>(`/api/social/posts/${postId}/trade-review`)
      .then((res) => { if (!cancelled) setReviewSnapshot(res.data || null) })
      .catch(() => { if (!cancelled) setReviewSnapshot(null) })
    return () => { cancelled = true }
  }, [postDrawer?.id, postDrawer?.note_type])

  // 页面加载后拉一次交易复盘默认配置（供新建交易复盘帖自动套用）
  useEffect(() => {
    let cancelled = false
    api<{ data?: TradeReviewDefaults | null }>('/api/social/trade-reviews/defaults')
      .then((res) => { if (!cancelled) setTradeDefaults(res.data || null) })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [])

  // 周交易明细：查看某周逐笔（被指派/到期作废/提前平仓 分组），供核对聚合数
  const openTradeDetails = async () => {
    if (detailsLoading) return
    const week = reviewWeek
      ?? (reviewSnapshot?.week_start ? dayjs(reviewSnapshot.week_start) : null)
      ?? dayjs().subtract(1, 'week')
    setDetailsLoading(true)
    try {
      const res = await api<{ data?: TradeDetailsData }>(
        `/api/social/trade-reviews/details?week_start=${week.format('YYYY-MM-DD')}`,
      )
      setDetailsData(res.data || null)
      setDetailsOpen(true)
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setDetailsLoading(false)
    }
  }

  // 把当前编辑器里的 persona/标签/图卡配置存为交易复盘默认配置
  const saveTradeDefaults = async () => {
    if (!postDrawer) return
    try {
      const res = await api<{ data?: TradeReviewDefaults }>('/api/social/trade-reviews/defaults', {
        method: 'PUT',
        body: JSON.stringify({
          persona_id: postDrawer.persona_id,
          tags: postDrawer.tags || [],
          card_config: postDrawer.card_config || null,
        }),
      })
      setTradeDefaults(res.data || null)
      message.success('已存为交易复盘默认配置，新建交易复盘帖会自动套用')
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  // 把默认配置套到当前编辑器（人设/标签/图卡配置）
  const applyTradeDefaults = () => {
    if (!postDrawer || !tradeDefaults) return
    setPostDrawer((prev) => prev ? {
      ...prev,
      persona_id: tradeDefaults.persona_id ?? prev.persona_id,
      tags: tradeDefaults.tags?.length ? [...tradeDefaults.tags] : prev.tags,
      card_config: tradeDefaults.card_config ? { ...normalizeCardConfig(tradeDefaults.card_config) } : prev.card_config,
    } : prev)
    message.success('已载入交易复盘默认配置')
  }

  // 切到交易复盘且是未保存的新草稿时，自动套用默认配置（persona/标签/图卡）
  const tradeDefaultsRef = useRef<TradeReviewDefaults | null>(null)
  tradeDefaultsRef.current = tradeDefaults
  const changeNoteTypeWithDefaults = (noteType: NoteType) => {
    if (!postDrawer) return
    if (noteType === 'trade_review' && !postDrawer.id && tradeDefaultsRef.current) {
      const defaults = tradeDefaultsRef.current
      setPostDrawer({
        ...postDrawer,
        persona_id: defaults.persona_id ?? postDrawer.persona_id,
        tags: defaults.tags?.length ? [...defaults.tags] : postDrawer.tags,
        card_config: defaults.card_config ? { ...normalizeCardConfig(defaults.card_config) } : postDrawer.card_config,
      })
      message.info('已按交易复盘默认配置填好人设/标签/图卡')
    }
    changeNoteType(noteType)
  }

  const openPostEditor = (post: Post) => {
    setPendingMedia([])
    const normalized = { ...post, note_type: post.note_type || 'image_text', media_assets: post.media_assets || [] }
    initialPostSnapshot.current = snapshotPost(normalized)
    setPostDrawer(normalized)
  }

  const requestCloseEditor = () => {
    if (!postDrawer || savingPost) return
    const pendingSignature = pendingMedia.map((file) => `${file.name}:${file.size}:${file.lastModified}`).join('|')
    const changed = snapshotPost(postDrawer) !== initialPostSnapshot.current || pendingSignature.length > 0
    if (!changed) {
      setPendingMedia([])
      setPostDrawer(null)
      return
    }
    Modal.confirm({
      title: '放弃未保存的修改？',
      content: '文案、笔记形式或附件有未保存更改，关闭后这些修改将丢失。',
      okText: '放弃修改',
      cancelText: '继续编辑',
      okButtonProps: { danger: true },
      onOk: () => {
        setPendingMedia([])
        setPostDrawer(null)
      },
    })
  }

  const changeEditorPersona = (personaId: number) => {
    if (!postDrawer) return
    const persona = personas.find((item) => item.id === personaId)
    const account = accounts.find((item) => item.id === persona?.account_id)
    const nextIsXhs = platforms.find((item) => item.id === account?.platform_id)?.code === 'xhs'
    const hasMedia = (postDrawer.media_assets || []).length > 0 || pendingMedia.length > 0
    const applyChange = () => {
      setPostDrawer({
        ...postDrawer,
        persona_id: personaId,
        note_type: nextIsXhs ? (postDrawer.note_type || 'image_text') : 'image_text',
        ...(nextIsXhs ? {} : { media_assets: [] }),
      })
      if (!nextIsXhs) {
        setPendingMedia([])
          }
    }
    if (!nextIsXhs && hasMedia) {
      Modal.confirm({
        title: '切换到非小红书账号？',
        content: '该账号不支持小红书笔记附件，继续后会从当前草稿移除媒体素材。',
        okText: '切换账号',
        cancelText: '保留当前账号',
        onOk: applyChange,
      })
    } else {
      applyChange()
    }
  }

  const changeNoteType = (noteType: NoteType) => {
    if (!postDrawer || noteType === postDrawer.note_type) return
    const desiredType: MediaType = noteType === 'video' ? 'video' : 'image'
    const incompatibleExisting = (postDrawer.media_assets || []).filter((asset) => asset.media_type !== desiredType)
    const incompatiblePending = pendingMedia.filter((file) => (isVideoFile(file) ? 'video' : 'image') !== desiredType)
    const applyChange = () => {
      setPostDrawer({
        ...postDrawer,
        note_type: noteType,
        media_assets: (postDrawer.media_assets || []).filter((asset) => asset.media_type === desiredType),
      })
      setPendingMedia(pendingMedia.filter((file) => (isVideoFile(file) ? 'video' : 'image') === desiredType))
    }
    if (incompatibleExisting.length || incompatiblePending.length) {
      Modal.confirm({
        title: '切换笔记形式？',
        content: '当前附件与新形式不匹配。继续后会从草稿中移除这些附件；保存笔记后，未被其它笔记使用的旧媒体文件会自动清理。',
        okText: '切换形式',
        cancelText: '保留当前形式',
        onOk: applyChange,
      })
    } else {
      applyChange()
    }
  }

  const removeExistingMedia = (id: string) => {
    if (!postDrawer) return
    setPostDrawer({ ...postDrawer, media_assets: (postDrawer.media_assets || []).filter((asset) => asset.id !== id) })
  }

  const removePendingMedia = (index: number) => {
    setPendingMedia((current) => current.filter((_, itemIndex) => itemIndex !== index))
  }

  const queueMedia = (file: File) => {
    if (!postDrawer) return false
    const isVideo = isVideoFile(file)
    const expectedVideo = postDrawer.note_type === 'video'
    if (isVideo !== expectedVideo) {
      message.warning(expectedVideo ? '视频笔记请选择视频文件' : '当前形式请选择图片文件')
      return false
    }
    const sizeLimit = isVideo ? 300 : 20
    if (file.size > sizeLimit * 1024 * 1024) {
      message.warning(`${isVideo ? '视频' : '图片'}不能超过 ${sizeLimit} MB`)
      return false
    }
    const existing = postDrawer.media_assets || []
    const pendingCount = pendingMedia.length
    if (isVideo && (existing.some((asset) => asset.media_type === 'video') || pendingCount > 0)) {
      message.warning('视频笔记仅支持上传一个视频')
      return false
    }
    if (!isVideo && existing.filter((asset) => asset.media_type === 'image').length + pendingCount >= 18) {
      message.warning('最多添加 18 张图片')
      return false
    }
    if (!isVideo) {
      const existingBytes = existing.filter((asset) => asset.media_type === 'image').reduce((total, asset) => total + asset.size, 0)
      const pendingBytes = pendingMedia.reduce((total, pending) => total + pending.size, 0)
      if (existingBytes + pendingBytes + file.size > 100 * 1024 * 1024) {
        message.warning('笔记图片总大小不能超过 100 MB')
        return false
      }
    }
    setPendingMedia((current) => [...current, file])
    return false
  }

  const generatePost = async () => {
    const values = await generateForm.validateFields()
    try {
      const res = await api<{ data: Post; meta: { llm_used: boolean } }>(
        '/api/social/posts/generate',
        { method: 'POST', body: JSON.stringify(values), timeoutMs: 120000 },
      )
      message.success(
        res.meta.llm_used ? 'AI 草稿已生成' : 'LLM 未配置，已生成模板草稿（可编辑）',
      )
      setGenerateModal(false)
        setPendingMedia([])
      const generated = { ...res.data, note_type: res.data.note_type || 'image_text', media_assets: res.data.media_assets || [] }
      initialPostSnapshot.current = snapshotPost(generated)
      setPostDrawer(generated)
      loadAll()
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const createDraft = () => {
    if (personas.length === 0) {
      message.info('请先在「账号与人设」中创建人设')
      setActiveTab('accounts')
      return
    }
    setPendingMedia([])
    const draft = {
      persona_id: (defaultPersona || personas[0]).id,
      title: '',
      note_type: 'image_text' as NoteType,
      body: '',
      caption: '',
      tags: [],
      media_assets: [],
      card_config: { ...DEFAULT_CARD_CONFIG },
      taboo_hits: [],
      status: 'draft',
      source: 'manual',
      plan_item_id: null,
    }
    initialPostSnapshot.current = snapshotPost(draft)
    setPostDrawer(draft)
  }

  const openGenerate = (values?: Partial<{ persona_id: number; topic: string; pillar: string; plan_item_id: number }>) => {
    generateForm.resetFields()
    generateForm.setFieldsValue({ persona_id: defaultPersona?.id, ...values })
    setGenerateModal(true)
  }

  const copyPost = (post: Post) => {
    const tagsText = post.tags.length > 0 ? `\n\n${post.tags.map((t) => `#${t}`).join(' ')}` : ''
    const main = post.caption || post.body
    navigator.clipboard
      .writeText(`${post.title}\n\n${main}${tagsText}`)
      .then(() => message.success(post.caption ? '已复制，可直接粘贴到小红书' : '已复制正文全文（可在编辑器用「AI 总结」生成发布文案）'))
      .catch(() => message.error('复制失败'))
  }

  const markPublished = async (post: Post) => {
    try {
      await api(`/api/social/posts/${post.id}/publish`, { method: 'POST', body: '{}' })
      message.success('已创建发布待办，发布后请在「发布记录」回填链接')
      loadAll()
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const deletePost = async (id: number) => {
    try {
      await api(`/api/social/posts/${id}`, { method: 'DELETE' })
      message.success('已删除')
      loadAll()
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  // ==================== 发布记录操作 ====================

  const saveRecord = async () => {
    if (!recordModal) return
    try {
      await api(`/api/social/publish-records/${recordModal.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          platform_url: recordModal.platform_url,
          notes: recordModal.notes,
        }),
      })
      message.success('已回填')
      setRecordModal(null)
      loadAll()
      refreshPostRecords()
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  // 编辑器内登记发布信息：有待发布记录就回填到该记录，否则新建发布记录；
  // 填了链接即自动把帖子状态更新为已发布（后端联动）
  const savePublishInfo = async () => {
    if (!postDrawer?.id || publishSaving) return
    const url = publishUrl.trim()
    const notes = publishNotes.trim() || null
    setPublishSaving(true)
    try {
      const pending = postRecords.find((record) => record.status !== 'published')
      if (pending) {
        await api(`/api/social/publish-records/${pending.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ platform_url: url || null, notes }),
        })
      } else {
        await api(`/api/social/posts/${postDrawer.id}/publish`, {
          method: 'POST',
          body: JSON.stringify({ platform_url: url || null, notes }),
        })
      }
      message.success(url ? '已登记发布，状态已更新为已发布' : '已创建发布待办，发布后粘贴链接再登记')
      setPublishUrl('')
      setPublishNotes('')
      if (url) setPostDrawer((prev) => (prev ? { ...prev, status: 'published' } : prev))
      await refreshPostRecords()
      loadAll()
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setPublishSaving(false)
    }
  }

  // ==================== 选题规划 ====================

  const generatePlan = async (appendToCurrent = Boolean(activePlan)) => {
    if (!planPersonaId) {
      message.warning('请先选择账号')
      return
    }
    try {
      const planIdParam = appendToCurrent && activePlan
        ? `&plan_id=${activePlan.id}`
        : ''
      const res = await api<{ data: PlanItem[]; plan: ContentPlan }>(
        `/api/social/personas/${planPersonaId}/plan/generate?days=${planGenDays}${planIdParam}`,
        { method: 'POST' },
      )
      setActivePlan(res.plan)
      message.success(`已生成 ${res.data.length} 条选题，归入「${res.plan.name}」`)
      loadAll()
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const savePlanGroup = async () => {
    const values = await planGroupForm.validateFields()
    const periodStart = values.period[0].format('YYYY-MM-DD')
    const periodEnd = values.period[1].format('YYYY-MM-DD')
    // 前端先做周期重叠校验（后端同样强校验）
    const overlap = contentPlans.find(
      (c) =>
        c.persona_id === planPersonaId &&
        c.id !== planGroupModal?.id &&
        c.period_start <= periodEnd &&
        c.period_end >= periodStart,
    )
    if (overlap) {
      message.error(
        `周期与「${overlap.name}」（${overlap.period_start} ~ ${overlap.period_end}）重叠，请调整周期`,
      )
      return
    }
    const payload = {
      persona_id: planPersonaId,
      name: values.name,
      period_start: periodStart,
      period_end: periodEnd,
      notes: values.notes || null,
    }
    try {
      if (planGroupModal?.id) {
        const res = await api<{ data: ContentPlan }>(`/api/social/plans/${planGroupModal.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        })
        if (activePlan?.id === res.data.id) setActivePlan(res.data)
      } else {
        const res = await api<{ data: ContentPlan }>('/api/social/plans', {
          method: 'POST',
          body: JSON.stringify(payload),
        })
        setActivePlan(res.data)
      }
      message.success('规划已保存')
      setPlanGroupModal(null)
      loadAll()
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const deletePlanGroup = async (id: number) => {
    try {
      await api(`/api/social/plans/${id}`, { method: 'DELETE' })
      message.success('规划及其选题已删除')
      if (activePlan?.id === id) setActivePlan(null)
      loadAll()
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const savePlanItem = async () => {
    if (!activePlan) return
    const values = await planForm.validateFields()
    const payload = {
      topic: values.topic,
      pillar: values.pillar || null,
      planned_date: values.planned_date.format('YYYY-MM-DD'),
    }
    try {
      if (planModal?.id) {
        await api(`/api/social/plan-items/${planModal.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        })
      } else {
        await api('/api/social/plan-items', {
          method: 'POST',
          body: JSON.stringify({
            persona_id: activePlan.persona_id,
            plan_id: activePlan.id,
            ...payload,
          }),
        })
      }
      message.success('选题已保存')
      setPlanModal(null)
      loadAll()
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  // 切换账号：持久化为默认账号，并清空当前打开的分组与勾选
  const switchPlanPersona = (id: number | undefined) => {
    const next = id ?? null
    setPlanPersonaId(next)
    if (next) {
      localStorage.setItem(PLAN_PERSONA_STORAGE_KEY, String(next))
    } else {
      localStorage.removeItem(PLAN_PERSONA_STORAGE_KEY)
    }
    setActivePlan(null)
    setPlanSelectedKeys([])
    setPlanModal(null)
  }

  const deletePlanItem = async (id: number) => {
    try {
      await api(`/api/social/plan-items/${id}`, { method: 'DELETE' })
      message.success('已删除')
      loadAll()
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const skipPlanItem = async (id: number) => {
    await api(`/api/social/plan-items/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'skipped' }),
    })
    loadAll()
  }

  const batchSkipPlanItems = async () => {
    if (planSelectedKeys.length === 0) return
    await api('/api/social/plan-items/batch-status', {
      method: 'PATCH',
      body: JSON.stringify({ ids: planSelectedKeys, status: 'skipped' }),
    })
    message.success(`已批量跳过 ${planSelectedKeys.length} 条`)
    setPlanSelectedKeys([])
    loadAll()
  }

  const batchDeletePlanItems = async () => {
    if (planSelectedKeys.length === 0) return
    await api('/api/social/plan-items/batch-delete', {
      method: 'POST',
      body: JSON.stringify({ ids: planSelectedKeys }),
    })
    message.success(`已批量删除 ${planSelectedKeys.length} 条`)
    setPlanSelectedKeys([])
    loadAll()
  }

  const watchPlanPersona = Form.useWatch('persona_id', planForm)
  const planPillarOptions =
    personas
      .find((p) => p.id === (activePlan?.persona_id ?? watchPlanPersona))
      ?.content_pillars.map((p) => ({
        label: p.name,
        value: p.name,
      })) ?? []

  // 默认账号：人设加载后校验记忆的账号是否仍有效，无效则回落到第一个
  useEffect(() => {
    if (personas.length === 0) return
    if (planPersonaId && personas.some((p) => p.id === planPersonaId)) return
    const stored = readStoredPlanPersona()
    const fallback =
      stored && personas.some((p) => p.id === stored) ? stored : personas[0].id
    setPlanPersonaId(fallback)
    localStorage.setItem(PLAN_PERSONA_STORAGE_KEY, String(fallback))
  }, [personas, planPersonaId])

  // 当前账号的规划分组（周期由近至远排序）
  const sortedPersonaGroups = useMemo(() => {
    const groups = contentPlans.filter((c) => c.persona_id === planPersonaId)
    return sortPlanGroups(groups)
  }, [contentPlans, planPersonaId])

  // 默认选中第一个分组；账号/分组变化时保持选中有效
  useEffect(() => {
    if (!planPersonaId) {
      setActivePlan(null)
      return
    }
    const stillValid =
      activePlan &&
      activePlan.persona_id === planPersonaId &&
      sortedPersonaGroups.some((g) => g.id === activePlan.id)
    if (stillValid) return
    setActivePlan(sortedPersonaGroups[0] ?? null)
    setPlanSelectedKeys([])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planPersonaId, sortedPersonaGroups])

  // ==================== 表格列 ====================

  // 账号与人设合并视图：一行 = 一个账号及其人设（1:1 场景下避免两张表割裂）
  const personaOf = (accountId: number) => personas.find((p) => p.account_id === accountId)
  const postMissingRequiredMedia = (post: Post) => {
    const persona = personas.find((item) => item.id === post.persona_id)
    const account = accounts.find((item) => item.id === persona?.account_id)
    const platform = platforms.find((item) => item.id === account?.platform_id)
    if (platform?.code !== 'xhs') return false
    const mediaTypes = new Set((post.media_assets || []).map((asset) => asset.media_type))
    return post.note_type === 'video' ? !mediaTypes.has('video') : post.note_type !== 'long_text' && !mediaTypes.has('image')
  }

  const accountColumns: ColumnsType<Account> = [
    {
      title: '账号',
      dataIndex: 'nickname',
      width: 180,
      render: (nickname: string, row) => (
        <Space direction="vertical" size={0}>
          <Text strong>{nickname}</Text>
          <Text type="secondary" style={{ fontSize: 12 }}>{platformName(row.platform_id)}</Text>
        </Space>
      ),
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 80,
      render: (s: string) => (
        <Tag color={s === 'active' ? 'green' : 'default'}>
          {s === 'active' ? '使用中' : '已暂停'}
        </Tag>
      ),
    },
    {
      title: '人设',
      key: 'persona',
      width: 150,
      render: (_, row) =>
        personaOf(row.id)?.name || (
          <Text type="secondary" style={{ fontSize: 12 }}>未配置</Text>
        ),
    },
    {
      title: '定位',
      key: 'positioning',
      ellipsis: true,
      render: (_, row) =>
        personaOf(row.id)?.positioning || (
          <Text type="secondary" style={{ fontSize: 12 }}>—</Text>
        ),
    },
    {
      title: '简介',
      key: 'bio',
      width: 230,
      render: (_, row) => {
        const bio = personaOf(row.id)?.bio
        return bio ? (
          <Space size={4}>
            <Text type="secondary" style={{ fontSize: 12 }} ellipsis>
              {bio.replace(/\n/g, ' / ')}
            </Text>
            <Button
              size="small"
              type="text"
              icon={<CopyOutlined />}
              title="复制简介（可直接粘贴到平台）"
              onClick={() =>
                navigator.clipboard
                  .writeText(bio)
                  .then(() => message.success('简介已复制'))
                  .catch(() => message.error('复制失败'))
              }
            />
          </Space>
        ) : (
          <Text type="secondary" style={{ fontSize: 12 }}>未填写</Text>
        )
      },
    },
    {
      title: '支柱',
      key: 'pillars',
      width: 200,
      render: (_, row) =>
        (personaOf(row.id)?.content_pillars ?? []).map((p) => (
          <Tag key={p.name} style={{ marginBottom: 2 }}>
            {p.name} {p.ratio}%
          </Tag>
        )),
    },
    {
      title: '操作',
      width: 210,
      render: (_, row) => {
        const persona = personaOf(row.id)
        return (
          <Space wrap>
            {persona ? (
              <Button
                size="small"
                icon={<EditOutlined />}
                title="编辑人设"
                onClick={() => {
                  setPersonaModal(persona)
                  personaForm.setFieldsValue({
                    ...persona,
                    taboo_words_text: persona.taboo_words.join('，'),
                    pillars_text: persona.content_pillars.map((p) => `${p.name}:${p.ratio}`).join('\n'),
                  })
                }}
              >
                人设
              </Button>
            ) : (
              <Button
                size="small"
                icon={<PlusOutlined />}
                title="为该账号配置人设"
                onClick={() => {
                  setPersonaModal({ account_id: row.id })
                  personaForm.resetFields()
                  personaForm.setFieldsValue({ account_id: row.id })
                }}
              >
                人设
              </Button>
            )}
            <Button
              size="small"
              icon={<EditOutlined />}
              title="编辑账号（平台/昵称/备注）"
              onClick={() => {
                setAccountModal(row)
                accountForm.setFieldsValue(row)
              }}
            >
              账号
            </Button>
            <Popconfirm title="确认删除？" onConfirm={() => deleteAccount(row.id)}>
              <Button size="small" danger icon={<DeleteOutlined />} />
            </Popconfirm>
          </Space>
        )
      },
    },
  ]

  const postColumns: ColumnsType<Post> = [
    {
      title: '标题',
      dataIndex: 'title',
      ellipsis: true,
      render: (t, row) => (
        <Space direction="vertical" size={2}>
          <Text strong>{t || '(无标题)'}</Text>
          <Space size={4} wrap>
            <Tag className="post-format-tag" icon={NOTE_TYPE_META[row.note_type || 'image_text'].icon}>{NOTE_TYPE_META[row.note_type || 'image_text'].label}</Tag>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {personaName(row.persona_id)} · v{row.version} · {row.source === 'ai' ? 'AI生成' : row.source === 'data' ? '模板' : '手动'}
            </Text>
          </Space>
        </Space>
      ),
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      render: (s) => {
        const tag = STATUS_TAG[s] || { color: 'default', label: s }
        return <Tag color={tag.color}>{tag.label}</Tag>
      },
    },
    {
      title: '红线词',
      dataIndex: 'taboo_hits',
      width: 130,
      render: (hits: string[]) =>
        hits.length > 0 ? (
          <Tag color="red">命中 {hits.length} 词</Tag>
        ) : (
          <Tag color="green">
            <CheckOutlined /> 通过
          </Tag>
        ),
    },
    {
      title: '操作',
      width: 270,
      render: (_, row) => (
        <Space wrap>
          <Button size="small" icon={<EditOutlined />} onClick={() => openPostEditor(row)}>
            编辑
          </Button>
          <Button size="small" icon={<CopyOutlined />} onClick={() => copyPost(row)}>
            复制
          </Button>
          {row.status === 'draft' && (
            <Button
              size="small"
              type="primary"
              ghost
              icon={<SendOutlined />}
              title={postMissingRequiredMedia(row) ? (row.note_type === 'video' ? '视频笔记请先添加视频素材' : '图文笔记请先添加图片') : undefined}
              disabled={row.taboo_hits.length > 0 || postMissingRequiredMedia(row)}
              onClick={() => markPublished(row)}
            >
              发布
            </Button>
          )}
          <Popconfirm title="确认删除？" onConfirm={() => deletePost(row.id)}>
            <Button size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ]

  const planColumns: ColumnsType<PlanItem> = [
    { title: '日期', dataIndex: 'planned_date', width: 110 },
    { title: '人设', dataIndex: 'persona_id', width: 140, render: (id) => personaName(id) },
    { title: '支柱', dataIndex: 'pillar', width: 150, render: (p) => p && <Tag>{p}</Tag> },
    { title: '选题', dataIndex: 'topic', ellipsis: true },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      render: (s) => {
        const tag = PLAN_STATUS_TAG[s] || { color: 'default', label: s }
        return <Tag color={tag.color}>{tag.label}</Tag>
      },
    },
    {
      title: '操作',
      width: 280,
      render: (_, row) => (
        <Space>
          {row.status === 'planned' && (
            <>
              <Button
                size="small"
                type="primary"
                ghost
                icon={<RocketOutlined />}
                onClick={() => {
                  setGenerateModal(true)
                  generateForm.setFieldsValue({
                    persona_id: row.persona_id,
                    topic: row.topic,
                    pillar: row.pillar,
                    plan_item_id: row.id,
                  })
                }}
              >
                生成
              </Button>
              <Button size="small" onClick={() => skipPlanItem(row.id)}>
                跳过
              </Button>
            </>
          )}
          {row.post_id && (
            <Button
              size="small"
              onClick={() => {
                const post = posts.find((p) => p.id === row.post_id)
                if (post) openPostEditor(post)
              }}
            >
              看稿
            </Button>
          )}
          <Button
            size="small"
            icon={<EditOutlined />}
            onClick={() => {
              setPlanModal(row)
              planForm.setFieldsValue({
                persona_id: row.persona_id,
                topic: row.topic,
                pillar: row.pillar,
                planned_date: dayjs(row.planned_date),
              })
            }}
          />
          <Popconfirm title="确认删除该选题？" onConfirm={() => deletePlanItem(row.id)}>
            <Button size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ]

  const PLAN_GROUP_STATUS_TAG: Record<string, { color: string; label: string }> = {
    active: { color: 'blue', label: '进行中' },
    completed: { color: 'green', label: '已完成' },
    archived: { color: 'default', label: '已归档' },
  }

  const openPlanGroupEditor = (plan: ContentPlan) => {
    setPlanGroupModal(plan)
    planGroupForm.setFieldsValue({
      name: plan.name,
      period: [dayjs(plan.period_start), dayjs(plan.period_end)],
      notes: plan.notes,
    })
  }

  const recordColumns: ColumnsType<PublishRecord> = [
    { title: 'ID', dataIndex: 'id', width: 60 },
    { title: '帖子', dataIndex: 'post_id', width: 200, render: (id) => posts.find((p) => p.id === id)?.title || `#${id}` },
    { title: '平台', dataIndex: 'platform_id', width: 90, render: (id) => platformName(id) },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      render: (s) => (
        <Tag color={s === 'published' ? 'green' : s === 'failed' ? 'red' : 'blue'}>
          {s === 'published' ? '已发布' : s === 'failed' ? '失败' : '待发布'}
        </Tag>
      ),
    },
    {
      title: '链接',
      dataIndex: 'platform_url',
      ellipsis: true,
      render: (url) =>
        url ? (
          <a href={url} target="_blank" rel="noreferrer">
            {url}
          </a>
        ) : (
          <Text type="secondary">待回填</Text>
        ),
    },
    {
      title: '操作',
      width: 100,
      render: (_, row) => (
        <Button size="small" icon={<EditOutlined />} onClick={() => setRecordModal({ ...row })}>
          回填
        </Button>
      ),
    },
  ]

  // ==================== 渲染 ====================

  const draftCount = posts.filter((post) => post.status === 'draft').length
  const publishedCount = posts.filter((post) => post.status === 'published').length
  const activePlanCount = contentPlans.filter((plan) => plan.status === 'active').length
  const activePlanItems = activePlan
    ? planItems.filter((item) => item.plan_id === activePlan.id)
    : []
  const plannedItemCount = activePlanItems.filter((item) => item.status === 'planned').length
  const draftedItemCount = activePlanItems.filter((item) => item.status === 'drafted').length
  const doneItemCount = activePlanItems.filter((item) => item.status === 'done').length
  const selectedPlanPersona = personas.find((persona) => persona.id === planPersonaId)
  const selectedPlanAccount = accounts.find(
    (account) => account.id === selectedPlanPersona?.account_id,
  )
  const sortedDrafts = [...posts]
    .filter((post) => post.status === 'draft')
    .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''))
  const upcomingTopics = [...planItems]
    .filter((item) => item.status === 'planned')
    .sort((a, b) => a.planned_date.localeCompare(b.planned_date))
  const filteredPosts = posts.filter((post) => {
    const query = postSearch.trim().toLowerCase()
    const matchesQuery = !query || `${post.title} ${post.body} ${post.tags.join(' ')} ${personaName(post.persona_id)}`.toLowerCase().includes(query)
    return matchesQuery && (postStatus === 'all' || post.status === postStatus)
  })
  const filteredAccounts = accounts.filter((account) => {
    const persona = personaOf(account.id)
    const query = accountSearch.trim().toLowerCase()
    const matchesQuery = !query || `${account.nickname} ${persona?.name || ''} ${persona?.positioning || ''} ${persona?.bio || ''}`.toLowerCase().includes(query)
    return matchesQuery && (accountPlatform === 'all' || String(account.platform_id) === accountPlatform)
  })
  const configuredAccountCount = accounts.filter((account) => Boolean(personaOf(account.id))).length
  const activeAccountCount = accounts.filter((account) => account.status === 'active').length
  const accountPillarCount = personas.reduce((total, persona) => total + persona.content_pillars.length, 0)
  const redlineCount = posts.filter((post) => post.taboo_hits.length > 0).length
  const pageTitles: Record<string, string> = {
    overview: '创作总览', posts: '内容库', plan: '选题规划', records: '发布记录', accounts: '账号与人设',
  }
  const editingPersona = personas.find((persona) => persona.id === postDrawer?.persona_id)
  const editorCardConfig = normalizeCardConfig(postDrawer?.card_config)
  const updateCardConfig = (patch: Partial<CardConfig>) => setPostDrawer((prev) => prev ? { ...prev, card_config: { ...normalizeCardConfig(prev.card_config), ...patch } } : prev)
  const editingAccount = accounts.find((account) => account.id === editingPersona?.account_id)
  const editingPlatform = platforms.find((platform) => platform.id === editingAccount?.platform_id)
  const isXhsNote = editingPlatform?.code === 'xhs'

  // 媒体预览加载：已保存素材从服务器取（已烘焙水印）；待上传文件用本地原文件，
  // 但满足水印条件时先烘焙再预览——预览与保存后的产物一致，
  // 避免「刚上传看预览没水印、导出却有」的困惑
  useEffect(() => {
    let cancelled = false
    const objectUrls: string[] = []
    const loadPreviews = async () => {
      const urls: Record<string, string> = {}
      for (const [index, file] of pendingMedia.entries()) {
        const key = `pending-${index}-${file.name}-${file.lastModified}`
        const watermarkText = editingPersona?.name || ''
        let previewSource: Blob | File = file
        if (
          isXhsNote &&
          editorCardConfig.with_watermark &&
          watermarkText &&
          file.type.startsWith('image/') &&
          file.type !== 'image/gif'
        ) {
          previewSource = await applyImageWatermark(file, watermarkText)
        }
        const url = URL.createObjectURL(previewSource)
        objectUrls.push(url)
        urls[key] = url
      }
      for (const asset of postDrawer?.media_assets || []) {
        try {
          const response = await fetch(`/api/social/media/${asset.id}`, {
            headers: { Authorization: `Bearer ${readAuthToken()}` },
          })
          if (response.status === 401) {
            window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT))
            continue
          }
          if (!response.ok) continue
          const url = URL.createObjectURL(await response.blob())
          objectUrls.push(url)
          urls[asset.id] = url
        } catch {
          continue
        }
      }
      if (!cancelled) setMediaPreviewUrls(urls)
    }
    loadPreviews()
    return () => {
      cancelled = true
      objectUrls.forEach((url) => URL.revokeObjectURL(url))
    }
  }, [postDrawer?.id, postDrawer?.media_assets, pendingMedia, isXhsNote, editorCardConfig.with_watermark, editingPersona?.name])

  // 编辑器内的发布记录：按当前帖子拉取，登记/回填后手动刷新
  const refreshPostRecords = useCallback(async () => {
    if (!postDrawer?.id) {
      setPostRecords([])
      return
    }
    try {
      const res = await api<{ data: PublishRecord[] }>(`/api/social/publish-records?post_id=${postDrawer.id}`)
      setPostRecords(res.data)
    } catch {
      // 预览性质的数据，加载失败不打断编辑
    }
  }, [postDrawer?.id])
  useEffect(() => {
    refreshPostRecords()
  }, [refreshPostRecords])

  const liveTabooHits = editingPersona?.taboo_words.filter((word) =>
    `${postDrawer?.title || ''} ${postDrawer?.body || ''}`.toLowerCase().includes(word.toLowerCase()),
  ) ?? []
  const tabooCursor = useRef<Record<string, number>>({})

  // 点击命中词：在标题/正文中定位该词，选中并滚动到可见；连续点击在多处出现间循环
  const focusTabooWord = (word: string) => {
    if (!postDrawer) return
    const title = postDrawer.title || ''
    const body = postDrawer.body || ''
    const lower = word.toLowerCase()
    const start = tabooCursor.current[word] ?? 0
    let field: 'title' | 'body' = 'title'
    let index = title.toLowerCase().indexOf(lower, Math.min(start, title.length))
    if (index === -1) index = title.toLowerCase().indexOf(lower)
    if (index === -1) {
      field = 'body'
      index = body.toLowerCase().indexOf(lower, Math.max(0, start - title.length - 1))
      if (index === -1) index = body.toLowerCase().indexOf(lower)
    }
    if (index === -1) return
    const input = document.querySelector(
      field === 'title' ? '.editor-fields input.ant-input' : '.editor-fields textarea.editor-body-input',
    ) as HTMLInputElement | HTMLTextAreaElement | null
    if (!input) return
    input.focus()
    input.setSelectionRange(index, index + word.length)
    tabooCursor.current[word] = field === 'title' ? index + 1 : title.length + 1 + index + 1
  }

  const renderTabooHits = () => liveTabooHits.map((word) => (
    <button key={word} type="button" className="taboo-hit" title="点击定位到该词" onClick={() => focusTabooWord(word)}>{word}</button>
  ))

  // 输入框内原位标记：textarea 无法渲染彩色文字，在其下方叠一层高亮层。
  // 命中词只画双下划线（文字仍由输入框层显示）；高亮层的字体排版逐项复制输入框的计算样式，保证线落在词的正下方
  const titleInputRef = useRef<InputRef | null>(null)
  const titleBackdropRef = useRef<HTMLDivElement | null>(null)
  const bodyTextareaRef = useRef<{ resizableTextArea?: { textArea: HTMLTextAreaElement } | null; nativeElement?: HTMLTextAreaElement | null } | null>(null)
  const bodyBackdropRef = useRef<HTMLDivElement | null>(null)

  const syncBackdropStyle = (source: HTMLElement | null | undefined, backdrop: HTMLDivElement | null) => {
    try {
      if (!(source instanceof HTMLElement) || !(backdrop instanceof HTMLElement)) return
      const style = backdrop.style
      const computed = getComputedStyle(source)
      for (const key of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight', 'padding', 'borderWidth', 'boxSizing', 'whiteSpace', 'wordBreak', 'overflowWrap', 'tabSize'] as const) {
        ;(style as unknown as Record<string, string>)[key] = computed[key]
      }
    } catch {
      /* 样式同步失败不影响编辑 */
    }
  }

  const syncBackdrops = () => {
    if (titleInputRef.current && titleBackdropRef.current) {
      syncBackdropStyle(titleInputRef.current.input || null, titleBackdropRef.current)
    }
    const bodyEl = bodyTextareaRef.current?.resizableTextArea?.textArea || bodyTextareaRef.current?.nativeElement || null
    if (bodyEl && bodyBackdropRef.current) {
      syncBackdropStyle(bodyEl, bodyBackdropRef.current)
      bodyBackdropRef.current.scrollTop = bodyEl.scrollTop
      bodyBackdropRef.current.scrollLeft = bodyEl.scrollLeft
    }
  }
  useEffect(() => {
    try { syncBackdrops() } catch { /* ignore */ }
    // Drawer 内容懒挂载：挂载完成后再校准一次
    requestAnimationFrame(() => { try { syncBackdrops() } catch { /* ignore */ } })
    // 字体加载完成后字宽可能变化，再校准一次
    document.fonts?.ready.then(() => { try { syncBackdrops() } catch { /* ignore */ } }).catch(() => undefined)
  }, [postDrawer?.body, postDrawer?.title, liveTabooHits.join('|'), postDrawer?.note_type, isXhsNote])

  const renderHighlightedText = (text: string) => {
    const words = [...liveTabooHits].sort((a, b) => b.length - a.length)
    if (!words.length) return text
    return text.split(new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi')).map((part, i) => (
      words.some((w) => w.toLowerCase() === part.toLowerCase())
        ? <mark key={i} className="taboo-mark">{part}</mark>
        : <React.Fragment key={i}>{part}</React.Fragment>
    ))
  }

  return (
    <div className="studio-shell">
      <aside className="studio-sidebar">
        <button className="studio-brand" onClick={() => setActiveTab('overview')}>
          <span className="studio-brand__mark"><ShareAltOutlined /></span>
          <span><strong>SocialHub</strong><small>CONTENT STUDIO</small></span>
        </button>
        <div className="studio-sidebar__label">工作区</div>
        <nav className="studio-nav" aria-label="主导航">
          <button className={activeTab === 'overview' ? 'is-active' : ''} onClick={() => setActiveTab('overview')}><HomeOutlined /><span className="studio-nav__text">创作总览</span></button>
          <button className={activeTab === 'posts' ? 'is-active' : ''} onClick={() => setActiveTab('posts')}><FileTextOutlined /><span className="studio-nav__text">内容库</span><em>{posts.length}</em></button>
          <button className={activeTab === 'plan' ? 'is-active' : ''} onClick={() => setActiveTab('plan')}><ScheduleOutlined /><span className="studio-nav__text">选题规划</span><em>{upcomingTopics.length}</em></button>
          <button className={activeTab === 'records' ? 'is-active' : ''} onClick={() => setActiveTab('records')}><HistoryOutlined /><span className="studio-nav__text">发布记录</span><em>{records.length}</em></button>
        </nav>
        <div className="studio-sidebar__label studio-sidebar__label--manage">管理</div>
        <nav className="studio-nav studio-nav--manage">
          <button className={activeTab === 'accounts' ? 'is-active' : ''} onClick={() => setActiveTab('accounts')}><UserOutlined /><span className="studio-nav__text">账号与人设</span></button>
        </nav>
        <div className="studio-sidebar__spacer" />
        <div className="studio-sidebar__profile">
          <span className="studio-avatar">{(defaultPersona?.name || 'S').slice(0, 1)}</span>
          <span className="studio-sidebar__profile-copy"><strong>{defaultPersona?.name || '欢迎使用'}</strong><small>{accounts.length} 个社交账号</small></span>
        </div>
        <Button className="studio-token-button" type="text" icon={<KeyOutlined />} onClick={openTokenModal}>访问令牌</Button>
      </aside>

      <main className="social-hub">
        <header className="social-hub__header">
          <div className="social-hub__heading">
            <div>
              <div className="studio-breadcrumb">SOCIALHUB <span>/</span> WORKSPACE</div>
              <Title level={4} className="social-hub__title">{pageTitles[activeTab] || '创作工作台'}</Title>
            </div>
          </div>
          <Space>
            <span className="studio-date">{dayjs().format('YYYY年M月D日')}</span>
            <Button className="studio-header-token" type="text" icon={<KeyOutlined />} onClick={openTokenModal}>令牌</Button>
            <Button icon={<ReloadOutlined />} onClick={loadAll} loading={loading}>刷新</Button>
          </Space>
        </header>

        {activeTab === 'overview' && (
          <div className="studio-dashboard">
            <section className="studio-hero">
              <div className="studio-hero__copy">
                <span className="studio-eyebrow">CONTENT, WITH INTENTION</span>
                <h1>让每个好想法，<br />都有下一步。</h1>
                <p>从选题、起草到图卡和发布记录，把内容创作变成一条清晰的工作流。</p>
                <div className="studio-hero__actions">
                  <Button type="primary" icon={<PlusOutlined />} onClick={createDraft}>新建草稿</Button>
                  <Button className="studio-hero__secondary" icon={<RocketOutlined />} onClick={() => openGenerate()}>AI 起草</Button>
                  <Button className="studio-hero__text-button" onClick={() => setActiveTab('plan')}>规划选题 <span>→</span></Button>
                </div>
              </div>
              <div className="studio-hero__art" aria-hidden="true">
                <div className="studio-orbit studio-orbit--one" /><div className="studio-orbit studio-orbit--two" />
                <span className="studio-art-card studio-art-card--back">IDEA<br /><b>→</b></span>
                <span className="studio-art-card studio-art-card--front"><FileTextOutlined /><b>MAKE<br />IT CLEAR</b><i>01 / 03</i></span>
                <span className="studio-art-spark">✳</span>
              </div>
            </section>

            <section className="studio-metrics" aria-label="内容概览">
              <button className="studio-metric" onClick={() => { setPostStatus('draft'); setActiveTab('posts') }}><span className="studio-metric__icon studio-metric__icon--mint"><FileTextOutlined /></span><span><small>待处理草稿</small><strong>{draftCount}</strong></span><i>查看内容 →</i></button>
              <button className="studio-metric" onClick={() => setActiveTab('plan')}><span className="studio-metric__icon studio-metric__icon--amber"><CalendarOutlined /></span><span><small>待推进选题</small><strong>{upcomingTopics.length}</strong></span><i>打开规划 →</i></button>
              <button className="studio-metric" onClick={() => { setPostStatus('all'); setPostSearch(''); setActiveTab('posts') }}><span className="studio-metric__icon studio-metric__icon--rose"><CheckCircleOutlined /></span><span><small>已发布内容</small><strong>{publishedCount}</strong></span><i>内容归档 →</i></button>
              <div className="studio-metric"><span className="studio-metric__icon studio-metric__icon--violet"><ShareAltOutlined /></span><span><small>活跃内容规划</small><strong>{activePlanCount}</strong></span><i>{redlineCount ? `${redlineCount} 篇需检查` : '状态良好'}</i></div>
            </section>

            <div className="studio-dashboard__grid">
              <section className="studio-panel">
                <div className="studio-panel__heading"><div><span className="studio-eyebrow">NEXT UP</span><h2>继续完善</h2></div><Button type="link" onClick={() => { setPostStatus('draft'); setActiveTab('posts') }}>查看全部 <span>→</span></Button></div>
                {sortedDrafts.length ? <div className="studio-task-list">{sortedDrafts.slice(0, 5).map((post) => <button className="studio-task" key={post.id} onClick={() => openPostEditor(post)}><span className="studio-task__marker"><FileTextOutlined /></span><span className="studio-task__copy"><strong>{post.title || '未命名草稿'}</strong><small>{personaName(post.persona_id)} · {post.updated_at ? dayjs(post.updated_at).format('M月D日更新') : '尚未编辑'}</small></span><span className={post.taboo_hits.length ? 'studio-task__status is-warning' : 'studio-task__status'}>{post.taboo_hits.length ? `检查 ${post.taboo_hits.length} 项` : '继续编辑'} <b>→</b></span></button>)}</div> : <div className="studio-empty"><span>✳</span><strong>你的创作空间已就绪</strong><small>创建一篇草稿，开始把想法变成内容。</small><Button type="primary" onClick={createDraft}>新建第一篇</Button></div>}
              </section>

              <section className="studio-panel studio-panel--topics">
                <div className="studio-panel__heading"><div><span className="studio-eyebrow">IDEA QUEUE</span><h2>待推进选题</h2></div><Button type="link" onClick={() => setActiveTab('plan')}>规划中心 <span>→</span></Button></div>
                {upcomingTopics.length ? <div className="studio-topic-list">{upcomingTopics.slice(0, 4).map((item) => <div className="studio-topic" key={item.id}><div className="studio-topic__date"><b>{dayjs(item.planned_date).format('DD')}</b><small>{dayjs(item.planned_date).format('MMM')}</small></div><div className="studio-topic__copy"><strong>{item.topic}</strong><small>{personaName(item.persona_id)}{item.pillar ? ` · ${item.pillar}` : ''}</small></div><Button type="text" icon={<RocketOutlined />} aria-label={`为${item.topic}生成草稿`} onClick={() => openGenerate({ persona_id: item.persona_id, topic: item.topic, pillar: item.pillar || undefined, plan_item_id: item.id })} /></div>)}</div> : <div className="studio-empty studio-empty--compact"><strong>还没有待办选题</strong><small>建立一份轻量计划，为创作准备灵感。</small><Button onClick={() => setActiveTab('plan')}>创建选题计划</Button></div>}
              </section>
            </div>
            <div className="studio-workflow-note"><span><b>01</b> 规划选题</span><i>→</i><span><b>02</b> 打磨文案</span><i>→</i><span><b>03</b> 制作图卡</span><i>→</i><span><b>04</b> 记录发布</span><small>把每一步连起来，而不是多开几个工具。</small></div>
          </div>
        )}
        <div className={`workspace-tabs${activeTab === 'overview' ? ' workspace-tabs--hidden' : ''}`}>
          <Tabs
            className="social-hub__tabs"
            activeKey={activeTab}
            onChange={setActiveTab}
            items={[
          {
            key: 'posts',
            label: `内容库 (${posts.length})`,
            children: (
              <Card className="content-library" bordered={false}>
                <div className="content-library__toolbar">
                  <div><span className="studio-eyebrow">YOUR CONTENT</span><h2>内容库</h2><p>集中管理草稿、检查文案并整理发布素材。</p></div>
                  <Space wrap>
                    <Input className="content-library__search" prefix={<SearchOutlined />} placeholder="搜索标题、正文或标签" value={postSearch} onChange={(event) => setPostSearch(event.target.value)} allowClear />
                    <Select value={postStatus} onChange={setPostStatus} options={[{ label: '全部状态', value: 'all' }, ...Object.entries(STATUS_TAG).map(([value, item]) => ({ label: item.label, value }))]} />
                    <Button icon={<PlusOutlined />} onClick={createDraft}>新建草稿</Button>
                    <Button type="primary" icon={<RocketOutlined />} onClick={() => openGenerate()}>AI 起草</Button>
                  </Space>
                </div>
                <Table
                  rowKey="id"
                  size="middle"
                  loading={loading}
                  columns={postColumns}
                  dataSource={filteredPosts}
                  pagination={{ pageSize: 12, showSizeChanger: true, showTotal: (total) => `共 ${total} 篇内容` }}
                />
              </Card>
            ),
          },
          {
            key: 'plan',
            label: `选题规划 (${contentPlans.length} 组)`,
            children: !planPersonaId ? (
              // ============ 账号总入口：先确认账号 ============
              <Card className="social-hub__account-gate" size="small">
                <span className="social-hub__account-gate-icon">
                  <ShareAltOutlined />
                </span>
                <Title level={5}>先选择一个账号</Title>
                <Text type="secondary">
                  选定后，规划分组、选题明细和批量生成都会锁定到该账号。切换账号只需使用工作区左侧的账号切换器。
                </Text>
                <Select
                  size="large"
                  placeholder="选择账号（人设）"
                  value={planPersonaId}
                  onChange={switchPlanPersona}
                  options={personas.map((p) => ({
                    label: `${p.name}（${p.language === 'zh' ? '中文' : '英文'}）`,
                    value: p.id,
                  }))}
                />
              </Card>
            ) : (
              // ============ 左右分栏：左侧分组列表 / 右侧组内明细 ============
              <div className="social-hub__plan-layout">
                <aside className="social-hub__plan-sidebar">
                  <Card
                    className="social-hub__account-card"
                    size="small"
                    title="当前账号"
                    extra={
                      <Select
                        size="small"
                        value={planPersonaId}
                        onChange={switchPlanPersona}
                        className="social-hub__account-switcher"
                        options={personas.map((p) => ({
                          label: p.name,
                          value: p.id,
                        }))}
                      />
                    }
                  >
                    <Text type="secondary" className="social-hub__account-platform">
                      {platformName(selectedPlanAccount?.platform_id || 0)} ·{' '}
                      {selectedPlanAccount?.nickname || selectedPlanPersona?.name} ·{' '}
                      {selectedPlanPersona?.language === 'zh' ? '中文内容' : 'English content'}
                    </Text>
                    <Space wrap className="social-hub__sidebar-actions">
                      <Select
                        size="small"
                        value={planGenDays}
                        onChange={setPlanGenDays}
                        style={{ width: 100 }}
                        options={[
                          { label: '未来 7 天', value: 7 },
                          { label: '未来 14 天', value: 14 },
                          { label: '未来 30 天', value: 30 },
                        ]}
                      />
                      <Button size="small" onClick={() => generatePlan(false)}>
                        快速生成新规划
                      </Button>
                    </Space>
                    <Button
                      block
                      type="primary"
                      icon={<PlusOutlined />}
                      onClick={() => {
                        setPlanGroupModal({})
                        planGroupForm.resetFields()
                      }}
                    >
                      新建规划分组
                    </Button>
                  </Card>

                  <Card
                    className="social-hub__group-card"
                    size="small"
                    title={
                      <span>
                        规划分组
                        <Tag className="social-hub__group-count">
                          {sortedPersonaGroups.length}
                        </Tag>
                      </span>
                    }
                  >
                    <div className="social-hub__group-list">
                      {loading ? (
                        <Text type="secondary">正在加载规划…</Text>
                      ) : sortedPersonaGroups.length > 0 ? (
                        sortedPersonaGroups
                          .map((plan) => {
                            const status = PLAN_GROUP_STATUS_TAG[plan.status] || {
                              color: 'default',
                              label: plan.status,
                            }
                            const percent = plan.item_count
                              ? Math.round((plan.done_count / plan.item_count) * 100)
                              : 0
                            return (
                              <Card
                                key={plan.id}
                                size="small"
                                hoverable
                                className={`social-hub__plan-card${activePlan?.id === plan.id ? ' social-hub__plan-card--active' : ''}`}
                                onClick={() => {
                                  setActivePlan(plan)
                                  setPlanSelectedKeys([])
                                }}
                              >
                                <div className="social-hub__plan-card-heading">
                                  <Text strong ellipsis>{plan.name}</Text>
                                  <Tag color={status.color}>{status.label}</Tag>
                                </div>
                                <Text type="secondary" className="social-hub__plan-card-dates">
                                  {plan.period_start} — {plan.period_end}
                                </Text>
                                <Progress
                                  percent={percent}
                                  size="small"
                                  showInfo={false}
                                  className="social-hub__plan-progress"
                                />
                                <div className="social-hub__plan-card-footer">
                                  <Text type="secondary">
                                    {plan.done_count}/{plan.item_count} 条完成
                                  </Text>
                                  <Space size={0} onClick={(event) => event.stopPropagation()}>
                                    <Button
                                      type="link"
                                      size="small"
                                      onClick={() => {
                                        setActivePlan(plan)
                                        setPlanSelectedKeys([])
                                      }}
                                    >
                                      打开
                                    </Button>
                                    <Button
                                      type="text"
                                      size="small"
                                      icon={<EditOutlined />}
                                      aria-label={`编辑${plan.name}`}
                                      onClick={() => openPlanGroupEditor(plan)}
                                    />
                                    <Popconfirm
                                      title="删除规划将同时删除组内全部选题，确认？"
                                      onConfirm={() => deletePlanGroup(plan.id)}
                                    >
                                      <Button
                                        type="text"
                                        size="small"
                                        danger
                                        icon={<DeleteOutlined />}
                                        aria-label={`删除${plan.name}`}
                                      />
                                    </Popconfirm>
                                  </Space>
                                </div>
                              </Card>
                            )
                          })
                      ) : (
                        <div className="social-hub__empty-groups">
                          <CalendarOutlined />
                          <Text type="secondary">还没有规划分组</Text>
                          <Text type="secondary">新建分组，或快速生成未来选题</Text>
                        </div>
                      )}
                    </div>
                  </Card>
                </aside>

                {/* 右侧：选中分组的选题明细 */}
                <Card
                  className="social-hub__plan-detail"
                  size="small"
                  title={
                    activePlan ? (
                      <Space wrap>
                        <Text strong>{activePlan.name}</Text>
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {activePlan.period_start} ~ {activePlan.period_end}
                        </Text>
                      </Space>
                    ) : (
                      <Text type="secondary">选题明细</Text>
                    )
                  }
                  extra={
                    activePlan && (
                      <Space wrap>
                        <Select
                          size="small"
                          value={planGenDays}
                          onChange={setPlanGenDays}
                          style={{ width: 100 }}
                          options={[
                            { label: '未来 7 天', value: 7 },
                            { label: '未来 14 天', value: 14 },
                            { label: '未来 30 天', value: 30 },
                          ]}
                        />
                        <Button size="small" onClick={() => generatePlan(true)}>
                          批量生成到本组
                        </Button>
                        <Button
                          size="small"
                          type="primary"
                          icon={<PlusOutlined />}
                          onClick={() => {
                            setPlanModal({})
                            planForm.resetFields()
                          }}
                        >
                          新增选题
                        </Button>
                        {planSelectedKeys.length > 0 && (
                          <>
                            <Button size="small" onClick={batchSkipPlanItems}>
                              批量跳过 ({planSelectedKeys.length})
                            </Button>
                            <Popconfirm
                              title={`确认删除选中的 ${planSelectedKeys.length} 条选题？`}
                              onConfirm={batchDeletePlanItems}
                            >
                              <Button size="small" danger>
                                批量删除
                              </Button>
                            </Popconfirm>
                          </>
                        )}
                      </Space>
                    )
                  }
                >
                  {activePlan ? (
                    <>
                      <div className="social-hub__plan-summary">
                        <span className="social-hub__summary-chip">
                          <strong>{activePlanItems.length}</strong> 条选题
                        </span>
                        <span className="social-hub__summary-chip">
                          <strong>{plannedItemCount}</strong> 待处理
                        </span>
                        <span className="social-hub__summary-chip">
                          <strong>{draftedItemCount}</strong> 已出稿
                        </span>
                        <span className="social-hub__summary-chip">
                          <strong>{doneItemCount}</strong> 已完成
                        </span>
                      </div>
                      <Table
                        rowKey="id"
                        size="small"
                        loading={loading}
                        columns={planColumns}
                        dataSource={activePlanItems}
                        pagination={{ pageSize: 20 }}
                        scroll={{ x: 980 }}
                        rowSelection={{
                          selectedRowKeys: planSelectedKeys,
                          onChange: setPlanSelectedKeys,
                        }}
                      />
                    </>
                  ) : (
                    <div className="social-hub__empty-detail">
                      <span className="social-hub__empty-detail-icon">
                        <CalendarOutlined />
                      </span>
                      <Text strong>选择一个规划开始管理</Text>
                      <Text type="secondary">
                        从左侧打开分组后，可以查看选题、批量生成草稿和调整排期。
                      </Text>
                    </div>
                  )}
                </Card>
              </div>
            ),
          },
          {
            key: 'records',
            label: `发布记录 (${records.length})`,
            children: (
              <Card size="small">
                <Table
                  rowKey="id"
                  size="small"
                  loading={loading}
                  columns={recordColumns}
                  dataSource={records}
                  pagination={{ pageSize: 20 }}
                />
              </Card>
            ),
          },
          {
            key: 'accounts',
            label: '账号与人设',
            children: (
              <div className="account-hub">
                <section className="account-hub__intro">
                  <div>
                    <span className="studio-eyebrow">CHANNELS & PERSONAS</span>
                    <h2>账号与人设</h2>
                    <p>把每个平台的表达方式、内容边界和创作方向，整理成可复用的内容身份。</p>
                  </div>
                  <Space wrap>
                    <Button icon={<CopyOutlined />} onClick={seedTemplates}>使用预置模板</Button>
                    <Button type="primary" icon={<PlusOutlined />} onClick={() => {
                      setAccountModal({})
                      accountForm.resetFields()
                    }}>新增账号</Button>
                  </Space>
                </section>

                <section className="account-hub__stats" aria-label="账号概览">
                  <div className="account-stat"><span className="account-stat__icon account-stat__icon--mint"><UserOutlined /></span><span><small>社交账号</small><strong>{accounts.length}</strong></span><em>已连接渠道</em></div>
                  <div className="account-stat"><span className="account-stat__icon account-stat__icon--violet"><ShareAltOutlined /></span><span><small>已配置人设</small><strong>{configuredAccountCount}<b> / {accounts.length}</b></strong></span><em>{accounts.length - configuredAccountCount ? `${accounts.length - configuredAccountCount} 个待完善` : '全部就绪'}</em></div>
                  <div className="account-stat"><span className="account-stat__icon account-stat__icon--amber"><CheckCircleOutlined /></span><span><small>活跃账号</small><strong>{activeAccountCount}</strong></span><em>当前可用于创作</em></div>
                  <div className="account-stat"><span className="account-stat__icon account-stat__icon--rose"><FileTextOutlined /></span><span><small>内容支柱</small><strong>{accountPillarCount}</strong></span><em>定义创作方向</em></div>
                </section>

                <section className="account-hub__directory">
                  <div className="account-hub__toolbar">
                    <div><h3>你的内容身份</h3><span>{filteredAccounts.length} 个账号 · 每个平台可以拥有独立的人设</span></div>
                    <Space wrap>
                      <Input className="account-hub__search" prefix={<SearchOutlined />} placeholder="搜索账号、人设或定位" value={accountSearch} onChange={(event) => setAccountSearch(event.target.value)} allowClear />
                      <Select value={accountPlatform} onChange={setAccountPlatform} options={[{ label: '全部平台', value: 'all' }, ...platforms.map((platform) => ({ label: platform.name, value: String(platform.id) }))]} />
                    </Space>
                  </div>
                  {loading ? <div className="account-hub__loading">正在加载账号信息…</div> : filteredAccounts.length > 0 ? (
                    <div className="account-card-grid">
                      {filteredAccounts.map((account) => {
                        const persona = personaOf(account.id)
                        return (
                          <article className={`account-profile-card${persona ? '' : ' account-profile-card--empty'}`} key={account.id}>
                            <div className="account-profile-card__top">
                              <div className="account-profile-card__identity"><span className="account-profile-card__avatar">{(persona?.name || account.nickname || '?').slice(0, 1)}</span><div><strong>{account.nickname}</strong><small>{platformName(account.platform_id)} · {persona?.language === 'en' ? 'English' : '中文'} 内容</small></div></div>
                              <Tag color={account.status === 'active' ? 'green' : 'default'}>{account.status === 'active' ? '使用中' : '已暂停'}</Tag>
                            </div>
                            {persona ? <>
                              <div className="account-profile-card__persona"><div className="account-profile-card__persona-label"><span>CONTENT PERSONA</span><Button type="text" size="small" icon={<EditOutlined />} aria-label={`编辑${persona.name}`} onClick={() => {
                                setPersonaModal(persona)
                                personaForm.setFieldsValue({ ...persona, taboo_words_text: persona.taboo_words.join('，'), pillars_text: persona.content_pillars.map((p) => `${p.name}:${p.ratio}`).join('\\n') })
                              }} /></div><h3>{persona.name}</h3><p>{persona.positioning || '还没有填写一句话定位'}</p></div>
                              <div className="account-profile-card__details"><div><span>内容支柱</span><div className="account-profile-card__tags">{persona.content_pillars.length > 0 ? persona.content_pillars.map((pillar) => <Tag key={pillar.name}>{pillar.name} <b>{pillar.ratio}%</b></Tag>) : <em>待添加</em>}</div></div><div><span>红线词</span><strong className={persona.taboo_words.length ? 'is-alert' : ''}>{persona.taboo_words.length ? `${persona.taboo_words.length} 个已设置` : '尚未设置'}</strong></div></div>
                              <div className="account-profile-card__footer"><Button type="text" icon={<CopyOutlined />} onClick={() => persona.bio && navigator.clipboard.writeText(persona.bio).then(() => message.success('简介已复制')).catch(() => message.error('复制失败'))} disabled={!persona.bio}>复制账号简介</Button><Button type="link" onClick={() => { setPlanPersonaId(persona.id); setActiveTab('plan') }}>进入内容规划 <span>→</span></Button></div>
                            </> : <div className="account-profile-card__empty"><span className="account-profile-card__empty-icon"><UserOutlined /></span><div><strong>还没有内容人设</strong><p>添加人设后，AI 才能按照这个账号的语气生成内容。</p></div><Button type="primary" ghost icon={<PlusOutlined />} onClick={() => { setPersonaModal({ account_id: account.id }); personaForm.resetFields(); personaForm.setFieldsValue({ account_id: account.id }) }}>配置人设</Button></div>}
                            <div className="account-profile-card__account-actions"><Button type="text" size="small" icon={<EditOutlined />} onClick={() => { setAccountModal(account); accountForm.setFieldsValue(account) }}>编辑账号</Button><Popconfirm title="确认删除这个账号？" description="关联的人设和内容可能无法继续使用。" onConfirm={() => deleteAccount(account.id)}><Button type="text" size="small" danger icon={<DeleteOutlined />}>删除</Button></Popconfirm></div>
                          </article>
                        )
                      })}
                    </div>
                  ) : <div className="account-hub__empty"><span>✳</span><h3>{accounts.length ? '没有匹配的账号' : '还没有社交账号'}</h3><p>{accounts.length ? '试试更换搜索关键词或平台筛选。' : '先添加一个账号，再为它定义清晰的内容身份。'}</p>{accounts.length ? <Button onClick={() => { setAccountSearch(''); setAccountPlatform('all') }}>清除筛选</Button> : <Button type="primary" icon={<PlusOutlined />} onClick={() => { setAccountModal({}); accountForm.resetFields() }}>新增第一个账号</Button>}</div>}
                </section>
              </div>
            ),
          },
        ]}
          />
        </div>
      </main>

      {/* 账号编辑弹窗 */}
      <Modal
        title={accountModal?.id ? '编辑账号' : '新增账号'}
        open={accountModal !== null}
        onOk={saveAccount}
        onCancel={() => setAccountModal(null)}
        destroyOnHidden
      >
        <Form form={accountForm} layout="vertical">
          <Form.Item name="platform_id" label="平台" rules={[{ required: true }]}>
            <Select options={platforms.map((p) => ({ label: p.name, value: p.id }))} />
          </Form.Item>
          <Form.Item name="nickname" label="昵称" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="notes" label="备注">
            <TextArea rows={2} />
          </Form.Item>
        </Form>
      </Modal>

      {/* 人设编辑弹窗 */}
      <Modal
        title={personaModal?.id ? '编辑人设' : '新增人设'}
        open={personaModal !== null}
        onOk={savePersona}
        onCancel={() => setPersonaModal(null)}
        width={640}
        destroyOnHidden
      >
        <Form form={personaForm} layout="vertical" initialValues={{ language: 'zh' }}>
          <Form.Item name="account_id" label="所属账号" rules={[{ required: true }]}>
            <Select options={accounts.map((a) => ({ label: a.nickname, value: a.id }))} />
          </Form.Item>
          <Form.Item name="name" label="人设名称" rules={[{ required: true }]}>
            <Input placeholder="如：期权副业收租" />
          </Form.Item>
          <Form.Item name="positioning" label="一句话定位">
            <Input placeholder="白天上班，晚上收租——期权卖方赚第二份工资" />
          </Form.Item>
          <Form.Item name="language" label="内容语言" rules={[{ required: true }]}>
            <Select
              options={[
                { label: '中文（小红书）', value: 'zh' },
                { label: '英文（Reddit）', value: 'en' },
              ]}
            />
          </Form.Item>
          <Form.Item name="tone_prompt" label="语气 prompt（生成时拼入 system prompt）">
            <TextArea rows={3} />
          </Form.Item>
          <Form.Item
            name="taboo_words_text"
            label="红线词（逗号或换行分隔）"
            extra="命中红线词的帖子禁止标记为已发布"
          >
            <TextArea rows={2} placeholder="稳赚，保底，躺赚" />
          </Form.Item>
          <Form.Item
            name="pillars_text"
            label="内容支柱（每行一条，格式 名称:占比）"
            extra="如：月度现金流账单:30"
          >
            <TextArea rows={4} />
          </Form.Item>
          <Form.Item name="disclaimer" label="免责声明（自动追加到正文末尾）">
            <TextArea rows={2} />
          </Form.Item>
          <Form.Item name="bio" label="账号简介">
            <TextArea rows={2} />
          </Form.Item>
        </Form>
      </Modal>

      {/* AI 生成弹窗 */}
      <Modal
        title="AI 生成草稿"
        open={generateModal}
        onOk={generatePost}
        onCancel={() => setGenerateModal(false)}
        destroyOnHidden
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message="未配置 SOCIAL_LLM_API_KEY 时会生成可编辑的模板草稿"
        />
        <Form form={generateForm} layout="vertical">
          <Form.Item name="persona_id" label="人设" rules={[{ required: true }]}>
            <Select
              options={personas.map((p) => ({
                label: `${p.name}（${p.language}）`,
                value: p.id,
              }))}
            />
          </Form.Item>
          <Form.Item name="topic" label="选题" rules={[{ required: true }]}>
            <TextArea rows={2} placeholder="如：10 月期权账单，权利金收入 XXX" />
          </Form.Item>
          <Form.Item name="pillar" label="内容支柱">
            <Input placeholder="可选，如：月度现金流账单" />
          </Form.Item>
          <Form.Item name="plan_item_id" hidden>
            <InputNumber />
          </Form.Item>
        </Form>
      </Modal>

      {/* 统一笔记编辑器：左侧内容表单，右侧按手机/电脑视图预览图文排布 */}
      <Drawer
        title={<div className="editor-drawer-title"><strong>{postDrawer?.id ? `编辑${isXhsNote ? '笔记' : '帖子'} v${postDrawer.version}` : `新建${isXhsNote ? '笔记' : '帖子'}`}</strong>{postDrawer && postDrawer.id && <Tag color={STATUS_TAG[postDrawer.status || 'draft']?.color ?? 'default'}>{STATUS_TAG[postDrawer.status || 'draft']?.label ?? postDrawer.status}</Tag>}<small>{editingPersona?.name}</small></div>}
        open={postDrawer !== null}
        onClose={requestCloseEditor}
        width={1360}
        className="post-editor-drawer"
        extra={<Space>{liveTabooHits.length > 0 && <Tag color="red">红线词 {liveTabooHits.length}</Tag>}<Tooltip title={postDrawer?.id ? '按轮播顺序归档素材+文案到服务器并下载 zip' : '请先保存草稿'}><Button icon={<FolderOpenOutlined />} loading={bundlePacking} disabled={!postDrawer?.id} onClick={async () => { setBundlePacking(true); try { await cardStudioRef.current?.createPublishBundle() } finally { setBundlePacking(false) } }}>一键发布包</Button></Tooltip><Button type="primary" icon={<CheckOutlined />} loading={savingPost} onClick={savePost}>保存草稿</Button></Space>}
      >
        {postDrawer && (
          <div className="unified-editor">
            <div className="unified-editor__toolbar">
              {isXhsNote && <div className="unified-editor__format-block">
                <span className="unified-editor__label">笔记形式</span>
                <Segmented
                  value={postDrawer.note_type || 'image_text'}
                  onChange={(value) => changeNoteTypeWithDefaults(value as NoteType)}
                  options={[
                    { label: <span><FileImageOutlined /> 上传图文</span>, value: 'image_text' },
                    { label: <span><VideoCameraOutlined /> 上传视频</span>, value: 'video' },
                    { label: <span><FileTextOutlined /> 写长文</span>, value: 'long_text' },
                    { label: <span><BarChartOutlined /> 交易复盘</span>, value: 'trade_review' },
                  ]}
                />
              </div>}
              <p>{!isXhsNote ? '编辑常规社交帖子，保存后可复制文案并在对应平台发布。' : postDrawer.note_type === 'video' ? '上传视频素材，填写标题和描述；发布仍需前往小红书手动完成。' : postDrawer.note_type === 'long_text' ? '撰写长篇内容，可附图片；长文暂不提供图卡拆分导出。' : postDrawer.note_type === 'trade_review' ? '底层是图文笔记，额外可按周拉取交易数据自动生成标题/正文/标签。' : '在左侧填写内容，右侧可切换手机（图文上下）/ 电脑（图文左右）视图。'}</p>
            </div>

            {liveTabooHits.length > 0 && <Alert type="error" showIcon message={<span>检测到可能的红线词（点击词可直接定位）：{renderTabooHits()}</span>} description="调整内容后再保存；发布前服务端仍会执行最终校验。" />}
            {postDrawer.status === 'published' && <Alert type="info" showIcon message="该笔记已发布：此处编辑只更新本地存档，不会改动平台上已发布的内容；如需修改或删除请前往平台操作。" />}

            <div className="editor-layout">
              <section className="editor-fields">
                {postDrawer.note_type === 'trade_review' && (
                  <div className="editor-field editor-trade-review">
                    <label>周交易数据 <span>按周拉取聚合数据（了结日口径），自动生成标题/正文/标签</span></label>
                    <Space wrap>
                      <DatePicker picker="week" value={reviewWeek} onChange={(value) => setReviewWeek(value)} placeholder="默认上周" />
                      <Button type="primary" ghost icon={<BarChartOutlined />} loading={reviewLoading} disabled={!postDrawer.id} onClick={generateTradeReview}>生成周数据</Button>
                      <Button icon={<SearchOutlined />} loading={detailsLoading} onClick={openTradeDetails}>查看上周明细</Button>
                    </Space>
                    {!postDrawer.id && <small className="editor-long-note">先保存草稿，才能生成周数据</small>}
                    {reviewSnapshot && <small className="editor-long-note">当前快照：{reviewSnapshot.week_start} ~ {reviewSnapshot.week_end}{reviewSnapshot.generated_at ? ` · 数据生成于 ${dayjs(reviewSnapshot.generated_at).format('YYYY-MM-DD HH:mm')}` : ''}</small>}
                    <Space wrap className="editor-trade-review__defaults">
                      <Tooltip title="新建交易复盘草稿时自动套用已存的默认人设/标签/图卡配置">
                        <Button size="small" icon={<DownloadOutlined />} disabled={!tradeDefaults} onClick={applyTradeDefaults}>载入默认配置</Button>
                      </Tooltip>
                      <Tooltip title="把当前这篇的人设/标签/图卡配置保存为交易复盘默认值">
                        <Button size="small" icon={<SaveOutlined />} onClick={saveTradeDefaults}>存为默认配置</Button>
                      </Tooltip>
                      {tradeDefaults?.updated_at && <small>默认配置更新于 {dayjs(tradeDefaults.updated_at).format('YYYY-MM-DD HH:mm')}</small>}
                    </Space>
                    <small className="editor-long-note">聚合数据只含金额与笔数（含标的名称/分标的盈亏），不含行权价、到期日、成交价等价位要素；逐笔明细仅在「查看上周明细」弹窗展示，不会写入对外内容。</small>
                  </div>
                )}
                <div className="editor-field"><label>内容人设</label><Select value={postDrawer.persona_id} onChange={changeEditorPersona} options={personas.map((persona) => ({ label: persona.name, value: persona.id }))} /></div>
                {isXhsNote && <div className="editor-field"><label>文章分类 <span>{(() => { if (!postDrawer.pillar) return '来自账号的内容支柱，可在账号设置维护'; const n = posts.filter((p) => p.persona_id === postDrawer.persona_id && p.pillar === postDrawer.pillar).length; const seq = postDrawer.id ? postDrawer.pillar_seq : null; return seq ? `该分类已有 ${n} 篇 · 本篇编号 ${String(seq).padStart(2, '0')}` : `该分类已有 ${n} 篇 · 保存后自动编号` })()}</span></label><Select allowClear placeholder="可选" value={postDrawer.pillar || undefined} options={(editingPersona?.content_pillars || []).map((pillar) => ({ label: pillar.name, value: pillar.name }))} onChange={(value) => setPostDrawer({ ...postDrawer, pillar: value || null, pillar_seq: null })} /></div>}
                <div className="editor-field"><label>标题 <span>{isXhsNote ? '小红书建议 20 字以内' : '清晰简洁地表达主题'}</span></label>
                  <div className="editor-highlightwrap" onScroll={syncBackdrops}>
                    <div className="editor-highlight-backdrop editor-highlight-backdrop--title" ref={(el) => { titleBackdropRef.current = el; requestAnimationFrame(() => syncBackdrops()) }} aria-hidden="true">{renderHighlightedText(postDrawer.title || '')}</div>
                    <Input ref={(el) => { titleInputRef.current = el; requestAnimationFrame(() => syncBackdrops()) }} size="large" placeholder="写一个让人想点开的标题" value={postDrawer.title} onChange={(event) => setPostDrawer({ ...postDrawer, title: event.target.value })} maxLength={isXhsNote ? 20 : 255} showCount={isXhsNote} />
                  </div>
                </div>

                <div className="editor-field"><label>{postDrawer.note_type === 'video' ? '视频描述' : postDrawer.note_type === 'long_text' ? '长文正文' : '正文'} <span>{(postDrawer.body || '').length} 字</span></label>
                  <div className="editor-highlightwrap">
                    <div className={`editor-highlight-backdrop editor-highlight-backdrop--body${postDrawer.note_type === 'long_text' ? ' editor-highlight-backdrop--long' : ''}`} ref={(el) => { bodyBackdropRef.current = el; requestAnimationFrame(() => syncBackdrops()) }} aria-hidden="true">{renderHighlightedText(postDrawer.body || '')}</div>
                    <TextArea ref={(el) => { bodyTextareaRef.current = el; requestAnimationFrame(() => syncBackdrops()) }} className={`editor-body-input ${postDrawer.note_type === 'long_text' ? 'editor-body-input--long' : ''}`} placeholder={postDrawer.note_type === 'video' ? '补充视频说明、拍摄背景或内容摘要' : '写下你的内容。空行可以分段，让阅读更轻松。'} value={postDrawer.body} onChange={(event) => setPostDrawer({ ...postDrawer, body: event.target.value })} onScroll={syncBackdrops} rows={postDrawer.note_type === 'long_text' ? 28 : postDrawer.note_type === 'video' ? 8 : 14} />
                  </div>
                  {postDrawer.note_type === 'long_text' && <small className="editor-long-note">长文内容按纯文本保存；当前不提供富文本排版和博客发布功能。</small>}
                </div>
                <div className="editor-field"><label>发布文案 <span>粘贴到平台笔记正文；图卡承载细节，这里放钩子和总结</span><Tooltip title="AI 把正文浓缩成发布文案（可再手动修改）"><Button type="text" size="small" icon={<RocketOutlined />} loading={summarizing} onClick={summarizeCaption}>{postDrawer.caption ? '重新总结' : 'AI 总结'}</Button></Tooltip><Tooltip title="复制发布文案（标题+发布文案+标签）"><Button type="text" size="small" icon={<CopyOutlined />} aria-label="复制发布文案" onClick={copyPublishCaption} /></Tooltip></label>
                  <TextArea
                    placeholder="点上方「AI 总结」自动生成：开头一句钩子，中间 2-4 条要点，结尾引导互动；也可以直接手写，生成后可自由修改"
                    value={postDrawer.caption || ''}
                    onChange={(event) => setPostDrawer({ ...postDrawer, caption: event.target.value })}
                    rows={5}
                    maxLength={1000}
                  />
                  <small className="editor-long-note">{(postDrawer.caption || '').length} / 1000 字{postDrawer.caption ? '' : ' · 留空时「复制发布文案」会回退为正文全文'}</small>
                </div>
                <div className="editor-field"><label>话题标签</label><Select mode="tags" tokenSeparators={[',', '，', ' ', '\n', '#']} placeholder="回车添加；粘贴多个标签可用空格 / 逗号 / # 分隔" value={postDrawer.tags || []} onChange={(tags) => setPostDrawer({ ...postDrawer, tags: [...new Set(tags.map((tag) => tag.trim().replace(/^#+/, '')).filter(Boolean))] })} open={false} suffixIcon={null} /></div>

                {isXhsNote && <div className="editor-field editor-media-field">
                  <label>{postDrawer.note_type === 'video' ? '视频素材' : '图片素材'} <span>{postDrawer.note_type === 'video' ? 'MP4 / MOV / WebM · 单个不超过 300 MB' : 'JPG / PNG / WebP · 单张 20 MB，最多 18 张，合计 100 MB'}</span></label>
                  <Upload
                    accept={postDrawer.note_type === 'video' ? 'video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm' : 'image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp'}
                    multiple={postDrawer.note_type !== 'video'}
                    showUploadList={false}
                    beforeUpload={(file) => queueMedia(file)}
                    className="editor-media-uploader"
                  >
                    <Button icon={postDrawer.note_type === 'video' ? <VideoCameraOutlined /> : <PictureOutlined />}>
                      添加{postDrawer.note_type === 'video' ? '视频' : '图片'}
                    </Button>
                  </Upload>
                  <small className="editor-media-hint">可多次添加，保存草稿时统一上传并关联到笔记</small>
                  <div className="editor-media-grid">
                    {(postDrawer.media_assets || []).map((asset) => (
                      <div className="editor-media-item" key={asset.id}>
                        {asset.media_type === 'video' ? (mediaPreviewUrls[asset.id] ? <video src={mediaPreviewUrls[asset.id]} controls /> : <span className="editor-media-placeholder"><VideoCameraOutlined /></span>) : (mediaPreviewUrls[asset.id] ? <img src={mediaPreviewUrls[asset.id]} alt={asset.name} /> : <span className="editor-media-placeholder"><PictureOutlined /></span>)}
                        <div><span title={asset.name}>{asset.name}</span><small>{(asset.size / (1024 * 1024)).toFixed(1)} MB</small></div>
                        <Button type="text" danger size="small" icon={<DeleteOutlined />} aria-label={`移除${asset.name}`} onClick={() => removeExistingMedia(asset.id)} />
                      </div>
                    ))}
                    {pendingMedia.map((file, index) => {
                      const previewKey = `pending-${index}-${file.name}-${file.lastModified}`
                      const previewUrl = mediaPreviewUrls[previewKey]
                      return <div className="editor-media-item" key={previewKey}>
                        {isVideoFile(file) ? (previewUrl ? <video src={previewUrl} controls /> : <span className="editor-media-placeholder"><VideoCameraOutlined /></span>) : (previewUrl ? <img src={previewUrl} alt={file.name} /> : <span className="editor-media-placeholder"><PictureOutlined /></span>)}
                        <div><span title={file.name}>{file.name}</span><small>{(file.size / (1024 * 1024)).toFixed(1)} MB · 待上传</small></div>
                        <Button type="text" danger size="small" icon={<DeleteOutlined />} aria-label={`移除${file.name}`} onClick={() => removePendingMedia(index)} />
                      </div>
                    })}
                  </div>
                </div>}
                {isXhsNote && isImageNoteType(postDrawer.note_type) && <>
                  <div className="editor-field"><label>封面主标题 <span>印在封面图卡上的钩子，留空则用笔记标题</span></label><Input placeholder="留空则用笔记标题" maxLength={40} value={editorCardConfig.cover_title} onChange={(e) => updateCardConfig({ cover_title: e.target.value })} /></div>
                  <div className="editor-field"><label>封面副标题 <span>印在封面图卡上，可留空</span></label><Input placeholder="一句话钩子" maxLength={40} value={editorCardConfig.cover_sub} onChange={(e) => updateCardConfig({ cover_sub: e.target.value })} /></div>
                  <div className="editor-field"><label>图卡主题</label><div className="card-studio__themes">{THEMES.map((t) => <Button key={t.id} size="small" type={t.id === editorCardConfig.theme ? 'primary' : 'default'} title={`纸张版式推荐搭配：${FONTS.find((f) => f.id === t.fontHint)?.name ?? ''}`} onClick={() => updateCardConfig({ theme: t.id })}><span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 4, background: t.accent, marginRight: 6 }} />{t.name}</Button>)}</div></div>
                  <div className="editor-field"><label>版式 <span>便签/备忘自带纸张底纹，正文容量略小</span></label><div className="card-studio__themes">{TEMPLATES.map((t) => <Button key={t.id} size="small" type={t.id === editorCardConfig.template ? 'primary' : 'default'} title={t.hint} onClick={() => updateCardConfig({ template: t.id })}>{t.name}</Button>)}</div></div>
                  <div className="editor-field"><label>字号 <span>正文与封面主标同比例缩放，每张卡容量自动重算</span></label><div className="card-studio__themes">{FONT_SCALES.map((s) => <Button key={s.id} size="small" type={s.id === editorCardConfig.font_scale ? 'primary' : 'default'} onClick={() => updateCardConfig({ font_scale: s.id })}>{s.name}</Button>)}</div></div>
                  <div className="editor-field"><label>字体 <span>手写体均为开源可商用字体；带「推荐」的是当前主题最搭的一款</span></label><div className="card-studio__themes">{FONTS.map((f) => <Button key={f.id} size="small" type={f.id === editorCardConfig.font ? 'primary' : 'default'} title={f.id === THEMES.find((t) => t.id === editorCardConfig.theme)?.fontHint ? '当前主题推荐搭配' : undefined} onClick={() => updateCardConfig({ font: f.id })}>{f.name}{f.id === THEMES.find((t) => t.id === editorCardConfig.theme)?.fontHint ? ' · 推荐' : ''}</Button>)}</div></div>
                  <div className="editor-field"><label>署名 <span>图卡页脚</span></label><Input maxLength={120} value={editorCardConfig.brand} onChange={(e) => updateCardConfig({ brand: e.target.value })} /></div>
                  <div className="editor-field"><label>附加图卡</label><div className="card-studio__toggles"><span>封面卡 <Switch size="small" checked={editorCardConfig.with_cover} onChange={(v) => updateCardConfig({ with_cover: v })} /></span><span>免责卡 <Switch size="small" checked={editorCardConfig.with_disclaimer} onChange={(v) => updateCardConfig({ with_disclaimer: v })} /></span><span>标签卡 <Switch size="small" checked={editorCardConfig.with_tags_card} onChange={(v) => updateCardConfig({ with_tags_card: v })} /></span><span>水印 <Switch size="small" checked={editorCardConfig.with_watermark} onChange={(v) => updateCardConfig({ with_watermark: v })} /></span></div></div>
                </>}
                <div className="editor-field editor-publish-field">
                  <label>发布信息 <span>人工发布到平台后，回填链接即自动更新状态为已发布</span></label>
                  {!postDrawer.id ? (
                    <small className="editor-long-note">先保存草稿，才能登记发布信息</small>
                  ) : (
                    <>
                      {postRecords.map((record) => (
                        <div className="editor-publish-record" key={record.id}>
                          <Tag color={record.status === 'published' ? 'green' : 'blue'}>{record.status === 'published' ? '已发布' : '待发布'}</Tag>
                          <span className="editor-publish-record__meta">{platformName(record.platform_id)} · {record.published_at ? dayjs(record.published_at).format('M月D日 HH:mm') : '链接待回填'}</span>
                          {record.platform_url && <a href={record.platform_url} target="_blank" rel="noreferrer">查看</a>}
                          {record.status !== 'published' && <Button size="small" type="link" onClick={() => setRecordModal({ ...record })}>回填</Button>}
                        </div>
                      ))}
                      {postRecords.length === 0 && <small className="editor-long-note">尚未登记发布记录</small>}
                      <Input placeholder="平台帖子链接（发布后粘贴；留空则只创建发布待办）" value={publishUrl} onChange={(e) => setPublishUrl(e.target.value)} />
                      <Input placeholder="备注（可选，如首日数据表现）" value={publishNotes} onChange={(e) => setPublishNotes(e.target.value)} />
                      <div className="editor-publish-actions">
                        <Button size="small" type="primary" ghost loading={publishSaving} onClick={savePublishInfo}>登记发布信息</Button>
                        {postRecords.some((record) => record.status !== 'published') && <small className="editor-long-note">有待发布记录，登记会回填到该记录</small>}
                      </div>
                    </>
                  )}
                </div>
                <div className="editor-review"><strong>发布前快速检查</strong><div><CheckCircleOutlined /> 标题清晰易读</div><div className={liveTabooHits.length ? 'is-warning' : ''}>{liveTabooHits.length ? <WarningOutlined /> : <CheckCircleOutlined />} {liveTabooHits.length ? <>检查红线词（点击定位）：{renderTabooHits()}</> : '未命中当前人设红线词'}</div><div>{postDrawer.note_type === 'video' ? <VideoCameraOutlined /> : <PictureOutlined />} {postDrawer.note_type === 'video' ? '视频素材已就绪' : postDrawer.note_type === 'long_text' ? '长文以纯文本保存' : '图卡与排版顺序见右侧「排版顺序与导出」'}</div></div>
              </section>
              <aside className="editor-preview-column">
                <div className="editor-preview-heading"><div><span className="studio-eyebrow">LIVE PREVIEW</span><h3>{!isXhsNote ? '帖子预览' : postDrawer.note_type === 'video' ? '视频笔记预览' : postDrawer.note_type === 'long_text' ? '长文阅读预览' : '发布效果预览'}</h3></div><span className={liveTabooHits.length ? 'editor-check is-warning' : 'editor-check'}><i />{liveTabooHits.length ? '需检查' : '文案检查通过'}</span></div>
                {isXhsNote && isImageNoteType(postDrawer.note_type) ? (
                  <CardStudio
                    ref={cardStudioRef}
                    key={`${postDrawer.id || 'new'}-${postDrawer.persona_id}`}
                    personas={personas}
                    value={{ persona_id: postDrawer.persona_id || defaultPersona?.id || 0, post_id: postDrawer.id ?? null, title: postDrawer.title || '', body: postDrawer.body || '', caption: postDrawer.caption || null, tags: postDrawer.tags || [], pillar: postDrawer.pillar || null, pillar_seq: postDrawer.pillar_seq ?? null }}
                    images={previewImages}
                    config={editorCardConfig}
                    onConfigChange={updateCardConfig}
                  />
                ) : (
                  <div className="editor-phone">
                    <div className="editor-phone__top"><span className="editor-phone__avatar">{editingPersona?.name?.slice(0, 1) || 'S'}</span><strong>{editingPersona?.name || '你的账号'}</strong><span>关注</span></div>
                    {isXhsNote && postDrawer.note_type === 'video' && (postDrawer.media_assets || []).filter((asset) => asset.media_type === 'video').map((asset) => mediaPreviewUrls[asset.id] ? <video key={asset.id} className="editor-phone__video" src={mediaPreviewUrls[asset.id]} controls /> : null)}
                    {isXhsNote && pendingMedia.filter(isVideoFile).map((file, index) => { const key = `pending-${index}-${file.name}-${file.lastModified}`; return mediaPreviewUrls[key] ? <video key={key} className="editor-phone__video" src={mediaPreviewUrls[key]} controls /> : null })}
                    <div className="editor-phone__content"><h3>{postDrawer.title || '内容标题预览'}</h3><p className={postDrawer.note_type === 'long_text' ? 'editor-phone__long-copy' : ''}>{postDrawer.note_type === 'long_text' ? (postDrawer.body || '写下正文后，你的内容预览会显示在这里。') : ((postDrawer.caption || postDrawer.body) || (postDrawer.note_type === 'video' ? '添加视频说明，预览将显示在这里。' : '写下正文后，你的内容预览会显示在这里。'))}</p>{(postDrawer.tags || []).length > 0 && <div className="editor-phone__tags">{postDrawer.tags?.map((tag) => <span key={tag}>#{tag}</span>)}</div>}</div>
                    <div className="editor-phone__footer"><span>♡　评论　↗</span><small>{isXhsNote ? '最终发布请在小红书内完成' : '发布效果请以平台实际展示为准'}</small></div>
                  </div>
                )}
              </aside>
            </div>
          </div>
        )}
      </Drawer>

      {/* 周交易明细弹窗：属主核对用，逐笔含标的/行权价，绝不写入对外内容 */}
      <Modal
        title={detailsData ? `周交易明细 ${detailsData.week_start} ~ ${detailsData.week_end}` : '周交易明细'}
        open={detailsOpen}
        onCancel={() => setDetailsOpen(false)}
        footer={null}
        width={960}
        destroyOnHidden
      >
        {detailsLoading && <p style={{ textAlign: 'center' }}>加载中…</p>}
        {!detailsLoading && detailsData && (
          <>
            <p style={{ marginBottom: 12 }}>
              <small>汇率：USD→CNY {detailsData.fx.USD_TO_CNY} · HKD→CNY {detailsData.fx.HKD_TO_CNY}；盈亏为人民币折算（了结日归属）。被指派未平股票腿的「股票盈亏」按了结日收盘价估算（标「估」）并已计入合计，仅用于核对，勿截图外传。</small>
            </p>
            {detailsData.groups.map((group) => {
              const label = TRADE_OUTCOME_LABELS[group.outcome] || group.outcome
              const hasFloatEstimate = group.rows.some((row) => row.stock_float_estimated)
              const columns: ColumnsType<TradeDetailRow> = [
                { title: '市场', dataIndex: 'market', width: 60 },
                { title: '标的', dataIndex: 'underlying', width: 110 },
                { title: '类型', dataIndex: 'option_type', width: 60 },
                { title: '方向', dataIndex: 'side', width: 70 },
                { title: '行权价', dataIndex: 'strike', width: 80, render: (v: number | null) => v ?? '—' },
                { title: '到期', dataIndex: 'expiry', width: 100 },
                { title: '张数', dataIndex: 'qty', width: 60, align: 'right' },
                { title: '权利金', dataIndex: 'premium_native', width: 90, align: 'right', render: (v: number) => v.toLocaleString() },
                { title: '期权盈亏', dataIndex: 'option_pnl_native', width: 95, align: 'right', render: (v: number) => v.toLocaleString() },
                { title: '股票盈亏', dataIndex: 'stock_pnl_native', width: 110, align: 'right', render: (v: number, row: TradeDetailRow) => (
                  <span>
                    {v.toLocaleString()}
                    {row.stock_float_estimated && (
                      <Tooltip title={`按了结日收盘价 ${row.stock_mark_price}（${row.stock_mark_date}）× ${row.assigned_shares} 股估算，已计入合计`}>
                        <Tag style={{ marginLeft: 4 }} color="orange">估</Tag>
                      </Tooltip>
                    )}
                  </span>
                ) },
                { title: '盈亏(¥)', dataIndex: 'pnl_cny', width: 100, align: 'right', render: (v: number) => <span style={{ color: v >= 0 ? '#cf1322' : '#3f8600' }}>{v.toLocaleString()}</span> },
                { title: '手续费', dataIndex: 'fees_native', width: 80, align: 'right', render: (v: number) => v.toLocaleString() },
                { title: '开仓日', dataIndex: 'open_date', width: 100 },
                { title: '了结日', dataIndex: 'close_date', width: 100 },
              ]
              if (group.outcome === 'assigned') {
                columns.push({
                  title: '股票腿',
                  dataIndex: 'assigned_shares',
                  width: 140,
                  render: (_: unknown, row: TradeDetailRow) => row.assigned_shares
                    ? <Tag color="orange">{row.assigned_direction === 'sell' ? '卖出' : '买入'} {row.assigned_shares} 股{row.stock_leg_open ? '未平' : '已平'}</Tag>
                    : '—',
                })
              }
              return (
                <div key={group.outcome} style={{ marginBottom: 20 }}>
                  <p style={{ marginBottom: 6 }}>
                    <strong>{label}</strong>
                    <span style={{ marginLeft: 8 }}>{group.contracts} 笔 · {group.qty} 张 · </span>
                    <span style={{ color: group.pnl_cny >= 0 ? '#cf1322' : '#3f8600' }}>{group.pnl_cny >= 0 ? '+' : ''}{group.pnl_cny.toLocaleString()} 元</span>
                    {hasFloatEstimate && Math.abs(group.pnl_cny - group.realized_pnl_cny) > 0.005 && (
                      <span style={{ marginLeft: 6, color: '#999' }}>（含股票浮盈估算，已实现 {group.realized_pnl_cny.toLocaleString()} 元）</span>
                    )}
                    <span style={{ marginLeft: 8, color: '#999' }}>手续费 {group.fees_cny.toLocaleString()} 元</span>
                  </p>
                  <Table<TradeDetailRow>
                    size="small"
                    rowKey={(row) => `${row.underlying}-${row.expiry}-${row.strike}-${row.option_type}-${row.close_date}-${row.qty}`}
                    columns={columns}
                    dataSource={group.rows}
                    pagination={group.rows.length > 10 ? { pageSize: 10, size: 'small' } : false}
                  />
                </div>
              )
            })}
            {detailsData.groups.length === 0 && <p>该周没有已了结的交易。</p>}
            {/* 未了结（在持）明细：与周窗口无关，取当前全部在持合约，权利金为开仓收到、尚未实现 */}
            {(detailsData.open_positions || []).length > 0 && (
              <div style={{ marginTop: 8 }}>
                <p style={{ marginBottom: 6 }}>
                  <strong>未了结（在持）</strong>
                  <span style={{ marginLeft: 8 }}>{detailsData.open_summary?.contracts ?? detailsData.open_positions?.length} 笔 · {detailsData.open_summary?.qty ?? 0} 张 · </span>
                  <span>权利金 {(detailsData.open_summary?.premium_cny ?? 0).toLocaleString()} 元</span>
                  <span style={{ marginLeft: 8, color: '#999' }}>开仓收到、尚未实现，不计入上面的合计</span>
                </p>
                <Table<TradeOpenRow>
                  size="small"
                  rowKey={(row) => `${row.underlying}-${row.expiry}-${row.strike}-${row.option_type}-${row.open_date}-${row.qty}`}
                  columns={[
                    { title: '市场', dataIndex: 'market', width: 60 },
                    { title: '标的', dataIndex: 'underlying', width: 110 },
                    { title: '类型', dataIndex: 'option_type', width: 60 },
                    { title: '方向', dataIndex: 'side', width: 70 },
                    { title: '行权价', dataIndex: 'strike', width: 80, render: (v: number | null) => v ?? '—' },
                    { title: '到期', dataIndex: 'expiry', width: 100 },
                    { title: '张数', dataIndex: 'qty', width: 60, align: 'right' },
                    { title: '权利金', dataIndex: 'premium_native', width: 90, align: 'right', render: (v: number) => v.toLocaleString() },
                    { title: '权利金(¥)', dataIndex: 'premium_cny', width: 100, align: 'right', render: (v: number) => v.toLocaleString() },
                    { title: '手续费', dataIndex: 'fees_native', width: 80, align: 'right', render: (v: number) => v.toLocaleString() },
                    { title: '开仓日', dataIndex: 'open_date', width: 100 },
                  ] as ColumnsType<TradeOpenRow>}
                  dataSource={detailsData.open_positions}
                  pagination={(detailsData.open_positions || []).length > 10 ? { pageSize: 10, size: 'small' } : false}
                />
              </div>
            )}
          </>
        )}
        {!detailsLoading && !detailsData && <p>暂无数据</p>}
      </Modal>

      {/* 规划分组编辑弹窗 */}
      <Modal
        title={planGroupModal?.id ? '编辑规划' : '新建规划'}
        open={planGroupModal !== null}
        onOk={savePlanGroup}
        onCancel={() => setPlanGroupModal(null)}
        destroyOnHidden
      >
        <Form form={planGroupForm} layout="vertical">
          <Form.Item label="所属账号">
            <Input
              disabled
              value={personas.find((p) => p.id === planPersonaId)?.name || ''}
            />
          </Form.Item>
          <Form.Item name="name" label="规划名称" rules={[{ required: true }]}>
            <Input placeholder="如：2026-11 月度规划" />
          </Form.Item>
          <Form.Item name="period" label="周期" rules={[{ required: true }]}>
            <DatePicker.RangePicker style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="notes" label="备注">
            <TextArea rows={2} />
          </Form.Item>
        </Form>
      </Modal>

      {/* 选题编辑弹窗 */}
      <Modal
        title={planModal?.id ? '编辑选题' : '新增选题'}
        open={planModal !== null}
        onOk={savePlanItem}
        onCancel={() => setPlanModal(null)}
        destroyOnHidden
      >
        <Form form={planForm} layout="vertical">
          <Form.Item name="planned_date" label="计划发布日期" rules={[{ required: true }]}>
            <DatePicker style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item
            name="pillar"
            label="内容支柱"
            extra="选项来自所选人设的支柱配置"
          >
            <Select allowClear placeholder="可选" options={planPillarOptions} />
          </Form.Item>
          <Form.Item name="topic" label="选题" rules={[{ required: true }]}>
            <TextArea rows={2} placeholder="如：为什么我 40+ 才开始做期权卖方" />
          </Form.Item>
        </Form>
      </Modal>

      {/* 发布记录回填弹窗 */}
      <Modal
        title="回填发布结果"
        open={recordModal !== null}
        onOk={saveRecord}
        onCancel={() => setRecordModal(null)}
        destroyOnHidden
      >
        {recordModal && (
          <Space direction="vertical" style={{ width: '100%' }}>
            <Input
              placeholder="平台帖子链接（粘贴后自动标记为已发布）"
              value={recordModal.platform_url || ''}
              onChange={(e) => setRecordModal({ ...recordModal, platform_url: e.target.value })}
            />
            <TextArea
              rows={2}
              placeholder="备注"
              value={recordModal.notes || ''}
              onChange={(e) => setRecordModal({ ...recordModal, notes: e.target.value })}
            />
          </Space>
        )}
      </Modal>

      {/* 访问令牌弹窗 */}
      <Modal
        title="访问令牌"
        open={tokenModal}
        okText="保存并生效"
        onOk={() => {
          const value = (tokenForm.getFieldValue('token') as string || '').trim()
          if (value) {
            localStorage.setItem(AUTH_TOKEN_KEY, value)
            message.success('令牌已保存，请重试刚才的操作')
          } else {
            localStorage.removeItem(AUTH_TOKEN_KEY)
            message.info('令牌已清除（开发模式）')
          }
          setTokenModal(false)
          loadAll()
        }}
        onCancel={() => setTokenModal(false)}
        destroyOnHidden
      >
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          message="写操作需要访问令牌"
          description="令牌与服务器 ~/socialhub/deploy/.env 中的 SOCIAL_AUTH_TOKEN 一致；仅按浏览器保存在本地，换浏览器或清除站点数据后需重新填入。"
        />
        <Form form={tokenForm} layout="vertical">
          <Form.Item
            name="token"
            label="访问令牌"
            extra="与服务器 SOCIAL_AUTH_TOKEN 一致；留空保存则清除令牌（仅限后端未启用认证时）"
          >
            <Input.Password placeholder="粘贴访问令牌" autoComplete="off" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}

export default SocialHub
