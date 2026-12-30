/**
 * ⚠️ 示例骨架，默认不会被加载。演示如何把 S3 / MinIO / 阿里云 OSS（S3 兼容）接入。
 *
 * 1. npm i @aws-sdk/client-s3 @aws-sdk/lib-storage
 * 2. 把本文件改名为 S3Provider.js，补全 TODO
 * 3. 在 storage/index.js:
 *      import { S3Provider } from './S3Provider.js'
 *      registerProvider('s3', async () => new S3Provider({ bucket: process.env.S3_BUCKET, prefix: '', ... }))
 * 4. STORAGE_PROVIDER=s3 npm start
 *
 * v2 起 Provider 只负责“字节与目录结构”，列表/搜索/分页/统计由 SQLite 索引完成，所以 S3 实现不必再做
 * ListObjects 分页、遍历求和这些昂贵操作，只需实现下面这些方法：
 *
 *   forUser(id)   → 返回 new S3Provider({ ...同一个 client, prefix: `users/${id}/` })    （隔离 = key 前缀）
 *   stat          → HeadObject（文件）/ ListObjectsV2(Prefix, MaxKeys:1)（文件夹）
 *   mkdir/mkdirp  → PutObject(Key: 'a/b/', Body: '')（零字节占位对象）
 *   rename        → CopyObject + DeleteObject（目录需按前缀批量；S3 没有原子 rename）
 *   openRead      → GetObject({ Range: `bytes=${start}-${end}` }).Body
 *   put           → @aws-sdk/lib-storage 的 Upload（自动 multipart）；同名自动加 " (1)" 需先 HeadObject 判断
 *   moveToTrash   → 把 key（或整个前缀）Copy 到 `${prefix}.trash/${trashId}/...` 后删除原对象
 *   restoreFromTrash / purgeTrash → 反向 Copy / 按前缀 DeleteObjects
 *   walk          → ListObjectsV2 分页遍历 prefix（跳过 .trash/），用于“重建索引”
 *
 * 想省掉服务器中转：把 uploads.js 的分片协议换成 S3 预签名 multipart（前端直传），complete 时调用
 * CompleteMultipartUpload 并 upsert 索引，前端 Provider 接口不变。
 *
 * 注意：无论哪种后端，都要继续用 security.js 的 splitPath / validateFileName 校验路径与文件名，
 * 不要把用户输入直接拼进 Prefix / Key。
 */
import { StorageProvider } from './StorageProvider.js'

export class S3Provider extends StorageProvider {
  constructor({ bucket, region, endpoint, credentials, prefix = '' }) {
    super()
    Object.assign(this, { bucket, region, endpoint, credentials, prefix })
    // this.s3 = new S3Client({ region, endpoint, credentials, forcePathStyle: !!endpoint })
  }

  get name() {
    return 's3'
  }

  // 实现 StorageProvider.js 中声明的全部方法
}
