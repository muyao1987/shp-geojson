/**
 * 解析 .shp 二进制文件为 GeoJSON geometry 数组（内部模块，对外经 index.js 的 parseShp 调用）。
 * 支持 Point/LineString/Polygon/MultiPoint 及带 Z 值的变体（shp 类型码 1/3/5/8/11/13/15/18 及其 +20 变体）。
 */

/**
 * 判断环的方向（鞋带公式），同时计算环的外包矩形。
 * @param {Array<Array<number>>} array - 环的坐标点数组。
 * @returns {{ring: Array<Array<number>>, clockWise: boolean, bbox: number[], children: Array}} 环信息：顺时针为外环，逆时针为内环。
 */
function isClockWise(array) {
  let sum = 0
  let i = 1
  const len = array.length
  let prev, cur
  const bbox = [array[0][0], array[0][1], array[0][0], array[0][1]]
  while (i < len) {
    prev = cur || array[0]
    cur = array[i]
    sum += (cur[0] - prev[0]) * (cur[1] + prev[1])
    i++
    if (cur[0] < bbox[0]) {
      bbox[0] = cur[0]
    }
    if (cur[1] < bbox[1]) {
      bbox[1] = cur[1]
    }
    if (cur[0] > bbox[2]) {
      bbox[2] = cur[0]
    }
    if (cur[1] > bbox[3]) {
      bbox[3] = cur[1]
    }
  }
  return {
    ring: array,
    clockWise: sum > 0,
    bbox,
    children: []
  }
}

/* 通过外包矩形快速判断 outer 是否可能包含 inner（内部辅助函数）。 */
function contains(outer, inner) {
  if (outer.bbox[0] > inner.bbox[0]) {
    return false
  }
  if (outer.bbox[1] > inner.bbox[1]) {
    return false
  }
  if (outer.bbox[2] < inner.bbox[2]) {
    return false
  }
  if (outer.bbox[3] < inner.bbox[3]) {
    return false
  }
  return true
}

function closeRing(ring) {
  if (!ring.length) {
    return ring
  }
  const first = ring[0]
  const last = ring[ring.length - 1]
  if (first[0] !== last[0] || first[1] !== last[1]) {
    return ring.concat([first.slice()])
  }
  return ring
}

/**
 * 区分多边形的外环（顺时针）与内环（逆时针/岛洞），并将内环挂到包含它的外环下，组装为 GeoJSON polygon 坐标结构（内部辅助函数）。
 * @param {Array<Array<Array<number>>>} rings - 原始环数组。
 * @returns {Array<Array<Array<Array<number>>>>} 组装后的坐标数组，每个元素为 [外环, 内环...]。
 */
function handleRings(rings) {
  const outers = []
  const inners = []
  for (const ring of rings) {
    if (!Array.isArray(ring) || ring.length < 3) {
      continue
    }
    const processed = isClockWise(closeRing(ring))
    if (processed.clockWise) {
      outers.push(processed)
    } else {
      inners.push(processed)
    }
  }
  if (!outers.length) {
    return rings
      .filter((ring) => Array.isArray(ring) && ring.length >= 3)
      .map((ring) => [closeRing(ring)])
  }
  // this is an optimization,
  // but it would also put in weird bad rings that would otherwise get left out
  // if (outers.length === 1) {
  //   const out = [outers[0].ring]
  //   for (const inner of inners) {
  //     out.push(inner.ring);

  //   }
  //   return [out];
  // }
  for (const inner of inners) {
    for (const outer of outers) {
      if (contains(outer, inner)) {
        outer.children.push(inner.ring)
        break
      }
    }
  }
  const out = []
  for (const outer of outers) {
    out.push([outer.ring].concat(outer.children))
  }
  return out
}
function polyReduce(a, b) {
  if (isClockWise(b) || !a.length) {
    a.push([b])
  } else {
    a[a.length - 1].push(b)
  }
  return a
}
ParseShp.prototype.parsePoint = function (data) {
  return {
    type: "Point",
    coordinates: this.parseCoord(data, 0)
  }
}
ParseShp.prototype.parseZPoint = function (data) {
  const pointXY = this.parsePoint(data)
  pointXY.coordinates.push(data.getFloat64(16, true))
  return pointXY
}
ParseShp.prototype.parsePointArray = function (data, offset, num) {
  const out = []
  let done = 0
  while (done < num) {
    out.push(this.parseCoord(data, offset))
    offset += 16
    done++
  }
  return out
}
ParseShp.prototype.parseZPointArray = function (data, zOffset, num, coordinates) {
  let i = 0
  while (i < num) {
    coordinates[i].push(data.getFloat64(zOffset, true))
    i++
    zOffset += 8
  }
  return coordinates
}
ParseShp.prototype.parseArrayGroup = function (data, offset, partOffset, num, tot) {
  const out = []
  let done = 0
  let curNum
  let nextNum = 0
  let pointNumber
  while (done < num) {
    done++
    partOffset += 4
    curNum = nextNum
    if (done === num) {
      nextNum = tot
    } else {
      nextNum = data.getInt32(partOffset, true)
    }
    pointNumber = nextNum - curNum
    if (!pointNumber) {
      continue
    }
    out.push(this.parsePointArray(data, offset, pointNumber))
    offset += pointNumber << 4
  }
  return out
}
ParseShp.prototype.parseZArrayGroup = function (data, zOffset, num, coordinates) {
  let i = 0
  while (i < num) {
    coordinates[i] = this.parseZPointArray(data, zOffset, coordinates[i].length, coordinates[i])
    zOffset += coordinates[i].length << 3
    i++
  }
  return coordinates
}
ParseShp.prototype.parseMultiPoint = function (data) {
  const out = {}
  const num = data.getInt32(32, true)
  if (!num || num < 0) {
    return null
  }
  const mins = this.parseCoord(data, 0)
  const maxs = this.parseCoord(data, 16)
  out.bbox = [mins[0], mins[1], maxs[0], maxs[1]]
  const offset = 36
  if (num === 1) {
    out.type = "Point"
    out.coordinates = this.parseCoord(data, offset)
  } else {
    out.type = "MultiPoint"
    out.coordinates = this.parsePointArray(data, offset, num)
  }
  return out
}
ParseShp.prototype.parseZMultiPoint = function (data) {
  const geoJson = this.parseMultiPoint(data)
  if (!geoJson) {
    return null
  }
  const num = data.getInt32(32, true)
  const zOffset = 52 + (num << 4)
  if (geoJson.type === "Point") {
    geoJson.coordinates.push(data.getFloat64(zOffset, true))
    return geoJson
  }
  geoJson.coordinates = this.parseZPointArray(data, zOffset, num, geoJson.coordinates)
  return geoJson
}
ParseShp.prototype.parsePolyline = function (data) {
  const out = {}
  const numParts = data.getInt32(32, true)
  if (!numParts) {
    return null
  }
  const mins = this.parseCoord(data, 0)
  const maxs = this.parseCoord(data, 16)
  out.bbox = [mins[0], mins[1], maxs[0], maxs[1]]
  const num = data.getInt32(36, true)
  if (!num || num < 0) {
    return null
  }
  let offset, partOffset
  if (numParts === 1) {
    out.type = "LineString"
    offset = 44
    out.coordinates = this.parsePointArray(data, offset, num)
  } else {
    out.type = "MultiLineString"
    offset = 40 + (numParts << 2)
    partOffset = 40
    out.coordinates = this.parseArrayGroup(data, offset, partOffset, numParts, num)
  }
  return out
}
ParseShp.prototype.parseZPolyline = function (data) {
  const geoJson = this.parsePolyline(data)
  if (!geoJson) {
    return null
  }
  const num = geoJson.coordinates.length
  let zOffset
  if (geoJson.type === "LineString") {
    zOffset = 60 + (num << 4)
    geoJson.coordinates = this.parseZPointArray(data, zOffset, num, geoJson.coordinates)
    return geoJson
  } else {
    const totalPoints = geoJson.coordinates.reduce(function (a, v) {
      return a + v.length
    }, 0)
    zOffset = 56 + (totalPoints << 4) + (num << 2)
    geoJson.coordinates = this.parseZArrayGroup(data, zOffset, num, geoJson.coordinates)
    return geoJson
  }
}
ParseShp.prototype.polyFuncs = function (out) {
  if (!out || !Array.isArray(out.coordinates) || !out.coordinates.length) {
    return out
  }
  if (out.type === "LineString") {
    out.type = "Polygon"
    out.coordinates = [out.coordinates]
    return out
  } else {
    out.coordinates = handleRings(out.coordinates)
    if (!out.coordinates.length) {
      return null
    }
    if (out.coordinates.length === 1) {
      out.type = "Polygon"
      out.coordinates = out.coordinates[0]
      return out
    } else {
      out.type = "MultiPolygon"
      return out
    }
  }
}
ParseShp.prototype.parsePolygon = function (data) {
  return this.polyFuncs(this.parsePolyline(data))
}
ParseShp.prototype.parseZPolygon = function (data) {
  return this.polyFuncs(this.parseZPolyline(data))
}
const shpFuncObj = {
  1: "parsePoint",
  3: "parsePolyline",
  5: "parsePolygon",
  8: "parseMultiPoint",
  11: "parseZPoint",
  13: "parseZPolyline",
  15: "parseZPolygon",
  18: "parseZMultiPoint",
  21: "parsePoint",
  23: "parsePolyline",
  25: "parsePolygon",
  28: "parseMultiPoint"
}

function makeParseCoord(trans) {
  if (trans) {
    return function (data, offset) {
      const args = [data.getFloat64(offset, true), data.getFloat64(offset + 8, true)]
      return trans.inverse(args)
    }
  } else {
    return function (data, offset) {
      return [data.getFloat64(offset, true), data.getFloat64(offset + 8, true)]
    }
  }
}

/**
 * ParseShp 解析器构造函数：读取文件头、按几何类型绑定解析函数并解析全部记录（内部辅助函数）。
 * @param {DataView} buffer - .shp 文件的二进制数据。
 * @param {Object|boolean} [trans] - proj4 坐标转换对象（false 或省略时不做投影转换）。
 * @returns {ParseShp} 解析器实例，rows 属性即为解析出的 geometry 数组。
 */
function ParseShp(buffer, trans) {
  if (!(this instanceof ParseShp)) {
    return new ParseShp(buffer, trans)
  }
  if (!buffer || buffer.byteLength < 100) {
    throw new Error("invalid shp file")
  }
  this.buffer = buffer
  this.headers = this.parseHeader()
  this.shpFuncs(trans)
  this.rows = this.getRows()
}
ParseShp.prototype.shpFuncs = function (tran) {
  const num = this.headers.shpCode
  if (!(num in shpFuncObj)) {
    throw new Error(`I don't know shp type "${num}"`)
  }
  this.parseFunc = this[shpFuncObj[num]]
  this.parseCoord = makeParseCoord(tran)
}
ParseShp.prototype.getShpCode = function () {
  return this.parseHeader().shpCode
}
ParseShp.prototype.parseHeader = function () {
  const view = this.buffer
  return {
    length: view.getInt32(6 << 2) << 1,
    version: view.getInt32(7 << 2, true),
    shpCode: view.getInt32(8 << 2, true),
    bbox: [view.getFloat64(9 << 2, true), view.getFloat64(11 << 2, true), view.getFloat64(13 << 2, true), view.getFloat64(15 << 2, true)]
  }
}
ParseShp.prototype.getRows = function () {
  let offset = 100
  const len = this.buffer.byteLength - 8
  const out = []
  let current
  while (offset <= len) {
    current = this.getRow(offset)
    if (!current) {
      break
    }
    offset += 8
    offset += current.len
    if (current.type) {
      out.push(this.parseFunc(current.data))
    } else {
      out.push(null)
    }
  }
  return out
}
ParseShp.prototype.getRow = function (offset) {
  const id = this.buffer.getInt32(offset)
  const len = this.buffer.getInt32(offset + 4) << 1
  if (len < 4) {
    return {
      id: id,
      len: len,
      type: 0
    }
  }

  if (offset + len + 8 > this.buffer.byteLength) {
    return
  }
  return {
    id: id,
    len: len,
    data: new DataView(this.buffer.buffer, this.buffer.byteOffset + offset + 12, len - 4),
    type: this.buffer.getInt32(offset + 8, true)
  }
}
/**
 * 解析 .shp 二进制数据。
 * @param {DataView} buffer - .shp 文件的二进制数据（DataView）。
 * @param {Object|boolean} [trans] - proj4 坐标转换对象；false 或省略时不做投影转换。
 * @returns {Array<Object|null>} GeoJSON geometry 对象数组，空记录对应 null。
 */
export default function (buffer, trans) {
  return new ParseShp(buffer, trans).rows
}
