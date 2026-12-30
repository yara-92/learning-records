import zlib from 'node:zlib'
import assert from 'node:assert/strict'

/**
 * 测试用的最小 ZIP 读取器（按中央目录读取，不支持 Zip64）。
 * 会校验：EOCD、UTF-8 文件名标志、本地头与中央目录一致、CRC32、解压后大小。
 * @returns {Map<string, {data: Buffer, method: number, isDir: boolean, flags: number}>}
 */
export function readZip(buf) {
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  assert.ok(eocd >= 0, '找不到 End of Central Directory')
  const total = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const out = new Map()
  for (let i = 0; i < total; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50, '中央目录签名')
    const flags = buf.readUInt16LE(p + 8)
    const method = buf.readUInt16LE(p + 10)
    const crc = buf.readUInt32LE(p + 16)
    const csize = buf.readUInt32LE(p + 20)
    const usize = buf.readUInt32LE(p + 24)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const localOff = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen)
    assert.ok(flags & 0x800, `${name}: 应设置 UTF-8 文件名标志`)
    p += 46 + nameLen + extraLen + commentLen

    assert.equal(buf.readUInt32LE(localOff), 0x04034b50, '本地头签名')
    const lName = buf.toString('utf8', localOff + 30, localOff + 30 + buf.readUInt16LE(localOff + 26))
    assert.equal(lName, name, '本地头与中央目录的文件名一致')
    const dataStart = localOff + 30 + buf.readUInt16LE(localOff + 26) + buf.readUInt16LE(localOff + 28)
    let data = buf.subarray(dataStart, dataStart + csize)
    if (method === 8) data = zlib.inflateRawSync(data)
    else assert.equal(method, 0, `${name}: 不支持的压缩方式 ${method}`)
    const isDir = name.endsWith('/')
    if (!isDir) {
      assert.equal(data.length, usize, `${name}: 大小不符`)
      assert.equal(zlib.crc32(data), crc, `${name}: CRC32 不符`)
    }
    assert.ok(!out.has(name), `${name}: 压缩包内路径重复`)
    out.set(name, { data, method, isDir, flags })
  }
  return out
}
