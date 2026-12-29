import { copyFileSync, mkdirSync } from 'node:fs'
import { defineConfig, type Plugin } from 'vite'

// Swagger UI is served by the app itself, so the docs work without internet access.
const apiDocs: Plugin = {
  name: 'api-docs',
  apply: 'build',
  closeBundle() {
    mkdirSync('dist/docs', { recursive: true })
    for (const f of ['swagger-ui-bundle.js', 'swagger-ui.css']) copyFileSync(`node_modules/swagger-ui-dist/${f}`, `dist/docs/${f}`)
    for (const f of ['index.html', 'init.js', 'theme.css']) copyFileSync(`docs/${f}`, `dist/docs/${f}`)
  },
}

export default defineConfig({
  plugins: [apiDocs],
  build: { target: 'es2022', assetsInlineLimit: 0, modulePreload: { polyfill: false } },
  server: { proxy: { '/api': 'http://127.0.0.1:8080', '/docs': 'http://127.0.0.1:8080' } },
})
