import { loadConfig } from './config.js'
import { createContext } from './context.js'
import { createApp } from './app.js'

const config = loadConfig()
const ctx = await createContext(config)
ctx.maintenance().catch((e) => console.error('maintenance', e))

const app = createApp(ctx)
const server = app.listen(config.port, config.host, () => {
  console.log(`文件管理器后端已启动  http://${config.host}:${config.port}`)
  console.log(`存储 Provider: ${ctx.provider.name}  存储目录: ${config.storageRoot}  数据库: ${config.dbPath}`)
  if (config.allowRegistration) console.log('提示：当前开放注册（ALLOW_REGISTRATION=false 可关闭；首个注册的用户始终允许）')
})
// 大文件合并/下载时不要被默认超时掐断
server.requestTimeout = 0
server.headersTimeout = 65_000

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close(() => {
      ctx.close()
      process.exit(0)
    })
    setTimeout(() => process.exit(0), 5000).unref()
  })
}
