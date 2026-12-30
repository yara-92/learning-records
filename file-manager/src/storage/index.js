import { HttpStorageProvider } from './HttpStorageProvider.js'

/**
 * 应用使用的 Provider 实例。切换存储后端只改这一行，例如：
 *   import { SupabaseStorageProvider } from './SupabaseStorageProvider.example.js'
 *   export default new SupabaseStorageProvider(createClient(url, anonKey), 'files')
 */
export default new HttpStorageProvider('/api')
