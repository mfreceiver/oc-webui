import { createApp } from 'vue'
import './style.css'
import './styles/markdown.css'
import App from './App.vue'
import router from './router'
import { APP_VERSION } from './version'

// 版本单一来源（SF4）：页面标题随发版自动跟随，杜绝 index.html 手改漂移
document.title = `OC-WebUI v${APP_VERSION}`

const app = createApp(App)
app.use(router)
app.mount('#app')
