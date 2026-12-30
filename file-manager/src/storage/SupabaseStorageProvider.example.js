/**
 * ⚠️ 示例骨架：浏览器直连 Supabase Storage（默认不启用）。
 *
 * 映射关系（虚拟路径 "/a/b.txt" ⇔ bucket 内对象 "a/b.txt"）：
 *   list      → storage.from(bucket).list(prefix)           （文件夹需要用 ".keep" 占位对象表示；也可只用 Supabase 的数据库表做索引）
 *   createFolder → upload(`${dir}/${name}/.keep`, new Blob([]))
 *   remove    → 前端 remove(paths) 语义为“移入回收站”：服务端 move 到 .trash/<id>，再由定时任务 remove 过期对象
 *   rename    → move(from, to)
 *   downloadUrl / previewUrl → createSignedUrl(key, 60)（需改成 async 或预取）
 *   upload    → 大文件使用 Supabase 的 TUS 断点续传端点：
 *               `https://<project>.supabase.co/storage/v1/upload/resumable`，配合 tus-js-client，
 *               支持 6MB 分片、暂停/恢复、跨会话续传。
 *   usage     → 数据库函数/表聚合 storage.objects 的 metadata->size；回收站同样计入
 *
 * 安全：路径校验、类型限制、配额要用 Storage RLS Policy + bucket 的 allowed_mime_types / file_size_limit 在服务端强制，
 * 前端校验只是体验优化，不能替代。
 */
import { StorageProvider } from './StorageProvider.js'

export class SupabaseStorageProvider extends StorageProvider {
  constructor(supabase, bucket) {
    super()
    this.sb = supabase
    this.bucket = bucket
  }
  // async list(path) { const { data } = await this.sb.storage.from(this.bucket).list(path.slice(1)); ... }
  // async upload(file, dir, { signal, onProgress }) { /* tus-js-client */ }
  // ... 实现 StorageProvider 中的全部方法
}
