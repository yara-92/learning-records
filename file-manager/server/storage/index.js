import { LocalFsProvider } from './LocalFsProvider.js'

/**
 * Provider 注册表：STORAGE_PROVIDER=<name> 选择实现。
 * 新增存储（S3 / Supabase / OSS ...）：实现 StorageProvider，再在这里 registerProvider。
 * 参考 S3Provider.example.js。
 */
const registry = new Map([['local', async (config) => new LocalFsProvider({ root: config.storageRoot })]])

export function registerProvider(name, factory) {
  registry.set(name, factory)
}

export async function createProvider(config) {
  const factory = registry.get(config.provider)
  if (!factory) {
    throw new Error(`未知的 STORAGE_PROVIDER="${config.provider}"，已注册：${[...registry.keys()].join(', ')}`)
  }
  const provider = await factory(config)
  await provider.init?.()
  return provider
}
