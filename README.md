# SocialHub — 自托管社交内容工作室

从 quanterm 拆出的独立项目：多平台（小红书/Reddit 等）内容人设、选题规划、AI 草稿、
图卡工坊（3:4 小红书规格 PNG 导出）、红线词检查与发布留档。

与交易系统（quanterm）零耦合，独立发版。

## 结构

```
backend/          FastAPI（app/main.py 入口，app/api.py 全部路由，app/models.py 9 张表）
frontend/         Vite + React + antd（SocialHub 工作台 + CardStudio 图卡工坊）
deploy/           部署脚本与 compose
```

## 本地开发

```bash
# 后端（默认 SQLite，无认证开发模式）
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --port 8800 --reload

# 前端（Vite 代理 /api -> 8800）
cd frontend
npm install
npm run dev   # http://127.0.0.1:5174
```

## 环境变量

| 变量 | 说明 |
|---|---|
| `DATABASE_URL` | 生产用 PostgreSQL DSN；缺省回退本地 SQLite |
| `SOCIAL_AUTH_TOKEN` | 写操作 Bearer 令牌；未配置 = 无认证开发模式 |
| `SOCIAL_LLM_API_KEY` / `SOCIAL_LLM_BASE_URL` / `SOCIAL_LLM_MODEL` | AI 生成（OpenAI 兼容）；未配置回退模板生成 |
| `SOCIAL_CORS_ORIGINS` | 逗号分隔的允许来源，默认 `*` |

## 数据说明

表（`social_*`）首次启动自动创建。生产环境直连现有 quanterm postgres 时，
存量 `social_*` 表数据（人设/草稿）直接复用，无需迁移。
