import { createApp } from 'vue'
import App from './App.vue'
import './style.css'

createApp(App).mount('#app')

if (new URLSearchParams(location.search).has('debug')) import('./lib/debug.js').then(m => m.startDebug())
