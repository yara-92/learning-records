import { BLOCKED_EXT_LIST } from './blocked.js'

/** 带 HTTP 状态码的业务错误，由统一错误中间件输出 */
export class FsError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

const bad = (code, msg, status = 400) => new FsError(status, code, msg)

export const BLOCKED_EXTENSIONS = new Set(BLOCKED_EXT_LIST)

// 非法字符：Windows 保留符、控制字符、双向文本控制符（防文件名伪装，如 "evil\u202Egpj.exe"）
const ILLEGAL_CHARS = /[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i

/** 校验单个文件/文件夹名称，返回 NFC 规范化后的名称 */
export function validateName(name) {
  if (typeof name !== 'string') throw bad('INVALID_NAME', '名称必须是字符串')
  const n = name.normalize('NFC')
  if (!n) throw bad('INVALID_NAME', '名称不能为空')
  if (n.length > 255 || Buffer.byteLength(n) > 255) throw bad('INVALID_NAME', '名称过长（最多 255 字节）')
  if (n === '.' || n === '..') throw bad('INVALID_NAME', '名称不合法')
  if (ILLEGAL_CHARS.test(n)) throw bad('INVALID_NAME', '名称包含非法字符：< > : " / \\ | ? * 及控制字符')
  if (n.startsWith('.')) throw bad('INVALID_NAME', '名称不能以“.”开头')
  if (/[. ]$/.test(n)) throw bad('INVALID_NAME', '名称不能以点或空格结尾')
  if (RESERVED.test(n)) throw bad('INVALID_NAME', '名称是系统保留名')
  return n
}

export function extOf(name) {
  const i = name.lastIndexOf('.')
  return i > 0 ? name.slice(i + 1).toLowerCase() : ''
}

/** 校验文件名：在 validateName 基础上拦截危险扩展名（含 a.php.jpg 这类多重扩展名） */
export function validateFileName(name) {
  const n = validateName(name)
  const parts = n.toLowerCase().split('.').slice(1)
  const hit = parts.find((p) => BLOCKED_EXTENSIONS.has(p))
  if (hit) throw bad('FORBIDDEN_TYPE', `不允许的文件类型：.${hit}`, 415)
  return n
}

/**
 * 把虚拟路径拆成安全的段数组。
 * 不做“解析 ..”，而是直接拒绝，杜绝任何穿越尝试；同时拒绝反斜杠与 NUL。
 */
export function splitPath(p = '/') {
  if (typeof p !== 'string' || p.length > 2048) throw bad('INVALID_PATH', '路径无效')
  if (p.includes('\0') || p.includes('\\')) throw bad('INVALID_PATH', '路径包含非法字符')
  return p
    .split('/')
    .filter((s) => s !== '')
    .map((s) => {
      if (s === '.' || s === '..') throw bad('PATH_TRAVERSAL', '检测到路径穿越，已拒绝', 403)
      return validateName(s)
    })
}

export const toVirtual = (segs) => '/' + segs.join('/')

// ---- 文件内容嗅探（魔数）----
const startsWith = (buf, sig, offset = 0) => sig.every((b, i) => buf[offset + i] === b)

const ZIP_SIGS = [
  [0x50, 0x4b, 0x03, 0x04],
  [0x50, 0x4b, 0x05, 0x06]
]
const EXPECT = {
  png: [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  jpg: [[0xff, 0xd8, 0xff]],
  jpeg: [[0xff, 0xd8, 0xff]],
  gif: [[0x47, 0x49, 0x46, 0x38]],
  pdf: [[0x25, 0x50, 0x44, 0x46]],
  zip: ZIP_SIGS,
  docx: ZIP_SIGS,
  xlsx: ZIP_SIGS,
  pptx: ZIP_SIGS
}
const MACHO = [
  [0xfe, 0xed, 0xfa, 0xce],
  [0xfe, 0xed, 0xfa, 0xcf],
  [0xce, 0xfa, 0xed, 0xfe],
  [0xcf, 0xfa, 0xed, 0xfe],
  [0xca, 0xfe, 0xba, 0xbe]
]

function looksLikeExecutable(head) {
  if (startsWith(head, [0x7f, 0x45, 0x4c, 0x46])) return true // ELF
  if (MACHO.some((s) => startsWith(head, s))) return true
  if (startsWith(head, [0x4d, 0x5a]) && head.length >= 64) {
    const lfanew = head.readUInt32LE(0x3c) // PE 头偏移；纯文本以 "MZ" 开头时该值会很大
    if (lfanew > 0 && lfanew < 4096) return true
  }
  return false
}

/**
 * 内容嗅探：拒绝伪装成其它扩展名的可执行文件；常见格式要求魔数与扩展名一致。
 * @param {Buffer} head 文件开头至少 64 字节（不足则为整个文件）
 */
export function sniffFile(head, name) {
  if (looksLikeExecutable(head)) throw bad('FORBIDDEN_CONTENT', '检测到可执行文件内容，已拒绝', 415)
  const ext = extOf(name)
  if (ext === 'webp') {
    const ok = head.length >= 12 && head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP'
    if (!ok) throw bad('CONTENT_MISMATCH', `文件内容与扩展名 .${ext} 不符`, 415)
  } else if (EXPECT[ext] && !EXPECT[ext].some((s) => startsWith(head, s))) {
    throw bad('CONTENT_MISMATCH', `文件内容与扩展名 .${ext} 不符`, 415)
  }
}
