import { createApp } from 'vue'
import './style.css'
import './styles/markdown.css'
import './styles/action-cards.css'
import App from './App.vue'
import router from './router'
import { initTheme } from './composables/useTheme'
import { APP_VERSION } from './version'

// 主题偏好先于挂载应用（审计②）：写 data-theme，避免内容渲染后主题跳变
initTheme()

// 版本单一来源（SF4）：页面标题随发版自动跟随，杜绝 index.html 手改漂移
document.title = `OC-WebUI v${APP_VERSION}`

const app = createApp(App)
app.use(router)
app.mount('#app')
