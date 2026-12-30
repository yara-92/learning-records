/**
 * 前端 Storage Provider 抽象接口。
 *
 * UI 层（composables / components）只通过这个接口操作文件，完全不知道文件存在哪里：
 *  - HttpStorageProvider：走本项目的 Node 后端（默认）
 *  - SupabaseStorageProvider.example.js：浏览器直连 Supabase Storage
 *  - 以后也可以做 S3 预签名 URL、WebDAV、IndexedDB（纯离线 Demo）等
 *
 * Entry: { name, path, parent, type:'file'|'folder', size, mtime, ext, category, preview }
 */
export class StorageProvider {
  /** @returns {Promise<{maxFileSize:number, chunkSize:number, quotaBytes:number, blockedExtensions:string[], provider:string}>} */
  async getConfig() {
    throw notImpl('getConfig')
  }
  /** @returns {Promise<{path:string, entries:Entry[], total:number, offset:number, limit:number, hasMore:boolean}>} 分页 + 服务端排序 */
  async list(_path, _opts /* { offset, limit, sortKey: 'name'|'size'|'mtime', sortDir: 'asc'|'desc', foldersOnly } */) {
    throw notImpl('list')
  }
  /** @returns {Promise<{entries:Entry[], total:number, offset:number, limit:number, hasMore:boolean}>} */
  async search(_opts /* { q, category, offset, limit, sortKey, sortDir } */) {
    throw notImpl('search')
  }
  /** @returns {Promise<Entry>} */
  async createFolder(_parentPath, _name) {
    throw notImpl('createFolder')
  }
  /** 批量移动到 dest 文件夹。@returns {Promise<{moved:{from:string,to:string,renamed:boolean}[], skipped:object[], failed:object[]}>} */
  async move(_paths, _dest) {
    throw notImpl('move')
  }
  /** 批量复制到 dest 文件夹。@returns {Promise<{copied:{from:string,to:string,renamed:boolean}[], failed:object[]}>} */
  async copy(_paths, _dest) {
    throw notImpl('copy')
  }
  /** 打包下载（两步）：prepareZip 得到票据 → 用 zipUrl(ticket) 让浏览器流式下载。@returns {Promise<{ticket:string, filename:string, count:number, totalSize:number, failed:object[]}>} */
  async prepareZip(_paths) {
    throw notImpl('prepareZip')
  }
  zipUrl(_ticket) {
    throw notImpl('zipUrl')
  }
  /** 批量 mkdir -p（幂等），上传整个文件夹前调用。@returns {Promise<{created:number, failed:{path:string,message:string}[]}>} */
  async ensureFolders(_paths) {
    throw notImpl('ensureFolders')
  }
  /** 删除 = 移入回收站。@returns {Promise<{deleted:string[], failed:{path:string,message:string}[], trashIds:string[]}>} */
  async remove(_paths) {
    throw notImpl('remove')
  }
  /** @returns {Promise<{items:TrashItem[], total:number, hasMore:boolean}>} */
  async listTrash(_opts) {
    throw notImpl('listTrash')
  }
  /** @returns {Promise<{restored:{id:string,path:string}[], failed:object[]}>} */
  async restoreTrash(_ids) {
    throw notImpl('restoreTrash')
  }
  /** 永久删除指定条目 */
  async purgeTrash(_ids) {
    throw notImpl('purgeTrash')
  }
  async emptyTrash() {
    throw notImpl('emptyTrash')
  }
  /** 以存储为准重建元数据索引（可选） */
  async reindex() {}
  /** @returns {Promise<Entry>} */
  async rename(_path, _newName) {
    throw notImpl('rename')
  }
  /** @returns {string} 可直接用于 <a href> 的下载地址 */
  downloadUrl(_path) {
    throw notImpl('downloadUrl')
  }
  /** @returns {string} 可用于 <img>/<video>/<iframe> 的预览地址 */
  previewUrl(_path, _version) {
    throw notImpl('previewUrl')
  }
  /** @returns {Promise<{text:string, truncated:boolean}>} 读取文本文件开头 maxBytes 字节 */
  async readText(_path, _maxBytes) {
    throw notImpl('readText')
  }
  /** @returns {Promise<{used:number, quota:number, free:number, filesSize:number, trashSize:number, trashCount:number, fileCount:number, folderCount:number, byCategory:object}>} */
  async usage() {
    throw notImpl('usage')
  }
  /**
   * 上传一个文件，返回最终 Entry。必须支持：
   *  - opts.signal 中断（暂停/取消）；再次调用同一文件应从断点继续
   *  - opts.onProgress(loadedBytes, totalBytes)
   *  - opts.onRetry({attempt, delay, waitingOnline, error})  网络异常重试通知
   *  - opts.onSession(uploadId) 会话建立通知（用于取消时清理）
   */
  async upload(_file, _dir, _opts) {
    throw notImpl('upload')
  }
  /** 取消并清理服务端未完成的上传（可选实现） */
  async abortUpload(_uploadId) {}
}

function notImpl(m) {
  return new Error(`StorageProvider.${m}() 未实现`)
}
