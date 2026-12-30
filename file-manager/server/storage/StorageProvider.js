/**
 * Storage Provider 抽象接口（后端）。
 *
 * v2 起职责更纯粹：Provider 只负责“字节与目录结构”的存取；列表 / 搜索 / 分页 / 统计由 SQLite 元数据索引负责
 * （见 metaIndex.js、fileService.js）。要接入新的存储，只需继承本类实现下列方法并在 storage/index.js 注册。
 *
 * 多用户隔离：根 Provider 通过 forUser(userId) 返回“只看得到该用户命名空间”的作用域 Provider。
 * 本地磁盘 = 每用户一个子目录；S3 = 每用户一个 key 前缀。作用域之外的路径在作用域 Provider 里根本无法表达，
 * 因此隔离是“按构造”成立的，而不是靠每个接口记得做权限判断。
 *
 * 约定：
 *  - 路径是以 "/" 开头的虚拟路径（"/" 为该用户的根），调用方已用 security.splitPath 校验；Provider 内部再校验一次。
 *  - Entry：{ name, path, parent, type: 'file'|'folder', size, mtime(ms), ext, category, preview }
 *  - 出错抛 FsError(status, code, message)。
 */
export class StorageProvider {
  get name() {
    return 'abstract'
  }

  /** 启动时调用一次 */
  async init() {}

  /** @returns {Promise<StorageProvider>} 返回某个用户的作用域 Provider（需已 init） */
  async forUser(_userId) {
    throw notImpl('forUser')
  }

  /** @returns {Promise<Entry>} 读取单个条目，不存在抛 404（"/" 表示作用域根） */
  async stat(_path) {
    throw notImpl('stat')
  }

  /** @returns {Promise<Entry>} 在 parentPath 下创建文件夹 */
  async mkdir(_parentPath, _name) {
    throw notImpl('mkdir')
  }

  /** @returns {Promise<Entry[]>} 逐级创建缺失的文件夹（mkdir -p），返回新建的那些 */
  async mkdirp(_path) {
    throw notImpl('mkdirp')
  }

  /** @returns {Promise<Entry>} 在同一目录内重命名（目标已存在抛 409） */
  async rename(_path, _newName) {
    throw notImpl('rename')
  }

  /** @returns {import('node:stream').Readable} 读取文件，range 为闭区间 {start,end} */
  openRead(_path, _range) {
    throw notImpl('openRead')
  }

  /** 把本地临时文件写入 dirPath/name，同名自动追加 " (1)"，返回最终 Entry */
  async put(_dirPath, _name, _srcPath) {
    throw notImpl('put')
  }

  /**
   * 把文件/文件夹移动到 destDirPath 下（名称冲突自动加 " (1)"），返回最终 Entry。
   * 目标在源文件夹内部时抛 FsError(400,'INVALID_MOVE')；已在目标文件夹时原样返回。
   * 对象存储可实现为 Copy + Delete（文件夹需按前缀批量处理）。
   */
  async move(_path, _destDirPath) {
    throw notImpl('move')
  }

  /**
   * 复制到 destDirPath 下（名称冲突自动加 " (1)"），返回新条目的 Entry。要求“全有或全无”：失败时不留半成品。
   * opts.maxEntries：最多复制的文件数。对象存储可用服务端 CopyObject，不经过本服务。
   */
  async copy(_path, _destDirPath, _opts) {
    throw notImpl('copy')
  }

  /**
   * 回收站三件套。对象存储可实现为“移动到 .trash/<id> 前缀”（Copy+Delete）。
   * trashId 是 32 位十六进制字符串。
   */
  async moveToTrash(_path, _trashId) {
    throw notImpl('moveToTrash')
  }
  /** @returns {Promise<Entry>} 还原到 parentPath/name，同名自动追加 " (1)" */
  async restoreFromTrash(_trashId, _parentPath, _name) {
    throw notImpl('restoreFromTrash')
  }
  async purgeTrash(_trashId) {
    throw notImpl('purgeTrash')
  }

  /** @returns {AsyncGenerator<Entry>} 遍历整个作用域（不含回收站），用于重建索引 */
  async *walk() {
    throw notImpl('walk')
  }

  /** 可选：清理实现内部产生的过期临时数据（如复制的暂存目录、未完成的 multipart 上传），返回清理的数量 */
  async sweepTemp(_maxAgeMs) {
    return 0
  }

  /** 根 Provider 可选：把 v1 遗留在存储根目录的文件移入 userId 的作用域，返回移动的条目数 */
  async adoptLegacy(_userId) {
    return 0
  }
}

function notImpl(m) {
  return new Error(`StorageProvider.${m}() 未实现`)
}
