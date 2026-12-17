import React from 'react'
import ReactDOM from 'react-dom/client'
import { ConfigProvider, theme } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import App from './App'

// 明亮主题：白底、深色正文、清晰边界
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ConfigProvider
      locale={zhCN}
      theme={{
        algorithm: theme.defaultAlgorithm,
        token: {
          colorPrimary: '#0f9f76',
          colorInfo: '#2563eb',
          colorSuccess: '#16845b',
          colorWarning: '#b7791f',
          colorError: '#c2413b',
          colorText: '#24332d',
          colorTextSecondary: '#66736d',
          colorTextTertiary: '#84908b',
          colorBorder: '#dce5e0',
          colorBorderSecondary: '#e8eeeb',
          colorBgContainer: '#ffffff',
          colorBgElevated: '#ffffff',
          colorBgLayout: '#f4f7f5',
          borderRadius: 8,
        },
      }}
    >
      <App />
    </ConfigProvider>
  </React.StrictMode>,
)
