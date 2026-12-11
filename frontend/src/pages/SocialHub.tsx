import React, { useCallback, useEffect, useMemo, useState } from 'react'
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
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd'
import dayjs from 'dayjs'
import './SocialHub.css'
import CardStudio, { type CardSeed } from './social/CardStudio'
import {
  CheckOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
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

export interface Post {
  id: number
  persona_id: number
  plan_item_id: number | null
  title: string
  body: string
  tags: string[]
  cover_note: string | null
  pillar: string | null
  source: string
  status: string
  scheduled_at: string | null
  taboo_hits: string[]
  version: number
  updated_at: string | null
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

const readAuthToken = (): string => localStorage.getItem(AUTH_TOKEN_KEY) || ''

const api = async <T,>(url: string, options?: RequestInit): Promise<T> => {
  const token = readAuthToken()
  const res = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...options,
  })
  const data = await res.json()
  if (!res.ok) {
    throw new Error(data.detail || data.message || `请求失败 ${res.status}`)
  }
  return data
}

// ==================== 常量 ====================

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
  const [loading, setLoading] = useState(false)

  // 弹窗状态
  const [accountModal, setAccountModal] = useState<Partial<Account> | null>(null)
  const [personaModal, setPersonaModal] = useState<Partial<Persona> | null>(null)
  const [postDrawer, setPostDrawer] = useState<Partial<Post> | null>(null)
  const [generateModal, setGenerateModal] = useState(false)
  const [recordModal, setRecordModal] = useState<PublishRecord | null>(null)
  const [planModal, setPlanModal] = useState<Partial<PlanItem> | null>(null)

  // 图卡工坊：当前激活页签 + 从内容工作台带入的草稿种子
  const [activeTab, setActiveTab] = useState('posts')
  const [cardSeed, setCardSeed] = useState<CardSeed | null>(null)

  // 访问令牌弹窗
  const [tokenModal, setTokenModal] = useState(false)
  const [tokenForm] = Form.useForm()

  const [accountForm] = Form.useForm()
  const [personaForm] = Form.useForm()
  const [generateForm] = Form.useForm()
  const [planForm] = Form.useForm()
  const [planGroupForm] = Form.useForm()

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

  const savePost = async () => {
    if (!postDrawer) return
    const payload = {
      persona_id: postDrawer.persona_id,
      title: postDrawer.title || '',
      body: postDrawer.body || '',
      tags: postDrawer.tags || [],
      cover_note: postDrawer.cover_note,
      pillar: postDrawer.pillar,
      plan_item_id: postDrawer.plan_item_id,
    }
    try {
      if (postDrawer.id) {
        await api(`/api/social/posts/${postDrawer.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        })
      } else {
        await api('/api/social/posts', { method: 'POST', body: JSON.stringify(payload) })
      }
      message.success('已保存')
      setPostDrawer(null)
      loadAll()
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const generatePost = async () => {
    const values = await generateForm.validateFields()
    try {
      const res = await api<{ data: Post; meta: { llm_used: boolean } }>(
        '/api/social/posts/generate',
        { method: 'POST', body: JSON.stringify(values) },
      )
      message.success(
        res.meta.llm_used ? 'AI 草稿已生成' : 'LLM 未配置，已生成模板草稿（可编辑）',
      )
      setGenerateModal(false)
      setPostDrawer(res.data)
      loadAll()
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const copyPost = (post: Post) => {
    const tagsText = post.tags.length > 0 ? `\n\n${post.tags.map((t) => `#${t}`).join(' ')}` : ''
    navigator.clipboard
      .writeText(`${post.title}\n\n${post.body}${tagsText}`)
      .then(() => message.success('已复制，可直接粘贴到小红书'))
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
    } catch (e) {
      message.error((e as Error).message)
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
        <Space direction="vertical" size={0}>
          <Text strong>{t || '(无标题)'}</Text>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {personaName(row.persona_id)} · v{row.version} ·{' '}
            {row.source === 'ai' ? 'AI生成' : row.source === 'data' ? '模板' : '手动'}
          </Text>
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
      width: 330,
      render: (_, row) => (
        <Space wrap>
          <Button size="small" icon={<EditOutlined />} onClick={() => setPostDrawer(row)}>
            编辑
          </Button>
          <Button size="small" icon={<CopyOutlined />} onClick={() => copyPost(row)}>
            复制
          </Button>
          <Button
            size="small"
            icon={<PictureOutlined />}
            title="用此草稿生成小红书图卡"
            onClick={() => {
              setCardSeed({
                persona_id: row.persona_id,
                title: row.title,
                body: row.body,
                tags: row.tags,
                seq: Date.now(),
              })
              setActiveTab('cards')
            }}
          >
            图卡
          </Button>
          {row.status === 'draft' && (
            <Button
              size="small"
              type="primary"
              ghost
              icon={<SendOutlined />}
              disabled={row.taboo_hits.length > 0}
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
                if (post) setPostDrawer(post)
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

  return (
    <div className="social-hub">
      <header className="social-hub__header">
        <div className="social-hub__heading">
          <span className="social-hub__brand-icon">
            <ShareAltOutlined />
          </span>
          <div>
            <Title level={4} className="social-hub__title">
              社交分享中心
            </Title>
            <Text type="secondary">
              从账号人设、选题规划到发帖留档，一站式管理多平台内容
            </Text>
          </div>
        </div>
        <Space>
          <Button
            icon={<KeyOutlined />}
            title="配置访问令牌（后端 SOCIAL_AUTH_TOKEN）"
            onClick={() => {
              tokenForm.setFieldsValue({ token: readAuthToken() })
              setTokenModal(true)
            }}
          >
            令牌
          </Button>
          <Button icon={<ReloadOutlined />} onClick={loadAll} loading={loading}>
            刷新
          </Button>
        </Space>
      </header>

      <section className="social-hub__overview" aria-label="内容概览">
        <div className="social-hub__overview-item">
          <span className="social-hub__overview-label"><FileTextOutlined /> 待处理草稿</span>
          <strong>{draftCount}</strong>
        </div>
        <div className="social-hub__overview-item">
          <span className="social-hub__overview-label"><CalendarOutlined /> 进行中规划</span>
          <strong>{activePlanCount}</strong>
        </div>
        <div className="social-hub__overview-item">
          <span className="social-hub__overview-label"><CheckCircleOutlined /> 已发布内容</span>
          <strong>{publishedCount}</strong>
        </div>
      </section>

      <Tabs
        className="social-hub__tabs"
        activeKey={activeTab}
        onChange={setActiveTab}
        items={[
          {
            key: 'posts',
            label: `内容工作台 (${posts.length})`,
            children: (
              <Card
                size="small"
                extra={
                  <Button
                    type="primary"
                    icon={<RocketOutlined />}
                    onClick={() => {
                      setGenerateModal(true)
                      generateForm.resetFields()
                    }}
                  >
                    AI 生成草稿
                  </Button>
                }
              >
                <Table
                  rowKey="id"
                  size="small"
                  loading={loading}
                  columns={postColumns}
                  dataSource={posts}
                  pagination={{ pageSize: 20 }}
                />
              </Card>
            ),
          },
          {
            key: 'cards',
            label: '图卡工坊',
            children: <CardStudio personas={personas} posts={posts} seed={cardSeed} />,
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
              <Card
                size="small"
                title="账号与人设（一行 = 一个账号及其人设）"
                extra={
                  <Space>
                    <Button size="small" onClick={seedTemplates}>
                      生成预置模板
                    </Button>
                    <Button
                      size="small"
                      type="primary"
                      icon={<PlusOutlined />}
                      onClick={() => {
                        setAccountModal({})
                        accountForm.resetFields()
                      }}
                    >
                      新增账号
                    </Button>
                  </Space>
                }
              >
                <Table
                  rowKey="id"
                  size="small"
                  loading={loading}
                  columns={accountColumns}
                  dataSource={accounts}
                  pagination={false}
                />
              </Card>
            ),
          },
        ]}
      />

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

      {/* 帖子编辑抽屉 */}
      <Drawer
        title={postDrawer?.id ? `编辑草稿 v${postDrawer.version}` : '新建草稿'}
        open={postDrawer !== null}
        onClose={() => setPostDrawer(null)}
        width={720}
        extra={
          <Button type="primary" onClick={savePost}>
            保存
          </Button>
        }
      >
        {postDrawer && (
          <Space direction="vertical" style={{ width: '100%' }} size={12}>
            {postDrawer.taboo_hits && postDrawer.taboo_hits.length > 0 && (
              <Alert
                type="error"
                showIcon
                message={`命中红线词: ${postDrawer.taboo_hits.join('、')}`}
                description="保存后会重新检测；命中状态下禁止标记为已发布"
              />
            )}
            <Input
              placeholder="标题（小红书 ≤20 字）"
              value={postDrawer.title}
              onChange={(e) => setPostDrawer({ ...postDrawer, title: e.target.value })}
              count={{ show: true, max: 20 }}
            />
            <TextArea
              placeholder="正文"
              value={postDrawer.body}
              onChange={(e) => setPostDrawer({ ...postDrawer, body: e.target.value })}
              rows={16}
            />
            <Select
              mode="tags"
              placeholder="标签（回车添加）"
              value={postDrawer.tags}
              onChange={(tags) => setPostDrawer({ ...postDrawer, tags })}
              open={false}
              suffixIcon={null}
            />
            <Input
              placeholder="封面建议（可选）"
              value={postDrawer.cover_note || ''}
              onChange={(e) => setPostDrawer({ ...postDrawer, cover_note: e.target.value })}
            />
          </Space>
        )}
      </Drawer>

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
        onOk={() => {
          const value = (tokenForm.getFieldValue('token') as string || '').trim()
          if (value) {
            localStorage.setItem(AUTH_TOKEN_KEY, value)
            message.success('令牌已保存')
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
