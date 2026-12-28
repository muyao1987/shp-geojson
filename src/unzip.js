import { iter } from "but-unzip"

const BASE_EXTENSIONS = ["shp", "dbf", "json", "geojson", "prj", "cpg"]

function getExtension(filename) {
  const index = filename.lastIndexOf(".")
  if (index === -1) {
    return ""
  }
  return filename.slice(index + 1).toLowerCase()
}

/**
 * 解压 zip 压缩包，提取其中 shp 相关的文件（内部辅助函数）。
 * 默认保留 .shp/.dbf/.json/.geojson/.prj/.cpg 条目，也可通过 whiteList 追加其他扩展名。
 * @param {Uint8Array} buffer - zip 文件的二进制数据。
 * @param {Array<String>} [whiteList] - 额外允许提取的文件扩展名（不含点号）。
 * @returns {Promise<Object>} 以文件名为 key 的对象：.shp/.dbf 对应 DataView，其余对应解码后的文本字符串。
 */
export async function unzip(buffer, whiteList) {
  const extraExtensions = (whiteList || [])
    .map(function (ext) {
      return String(ext).replace(/^\./, "").trim().toLowerCase()
    })
    .filter(Boolean)
  const allowedExtensions = BASE_EXTENSIONS.concat(extraExtensions)
  const files = {}
  const proms = []
  const zipItem = iter(buffer)
  for (const entry of zipItem) {
    const filename = String(entry.filename).replace(/\\/g, "/")
    if (allowedExtensions.indexOf(getExtension(filename)) === -1) {
      continue
    }
    proms.push(
      Promise.resolve(entry.read()).then(async function (bytes) {
        const extension = getExtension(filename)
        if (extension === "shp" || extension === "dbf") {
          files[filename] = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        } else {
          const decoder = new TextDecoder()
          files[filename] = bytes instanceof Uint8Array ? decoder.decode(bytes) : String(bytes)
        }
      })
    )
  }
  await Promise.all(proms)
  return files
}
