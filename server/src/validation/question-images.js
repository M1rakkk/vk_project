export const MAX_QUESTION_IMAGE_SIZE = 5 * 1024 * 1024

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
])

const FORMATS = {
  jpeg: {
    extension: "jpg",
    mimeType: "image/jpeg",
  },
  png: {
    extension: "png",
    mimeType: "image/png",
  },
  webp: {
    extension: "webp",
    mimeType: "image/webp",
  },
}

function hasPrefix(buffer, prefix) {
  return (
    buffer.length >= prefix.length &&
    prefix.every((byte, index) => buffer[index] === byte)
  )
}

function isValidPng(buffer) {
  if (buffer.length < 45) {
    return false
  }

  const hasHeader =
    buffer.readUInt32BE(8) === 13 &&
    buffer.toString("ascii", 12, 16) === "IHDR" &&
    buffer.readUInt32BE(16) > 0 &&
    buffer.readUInt32BE(20) > 0
  const lastChunkOffset = buffer.length - 12
  const hasEnd =
    buffer.readUInt32BE(lastChunkOffset) === 0 &&
    buffer.toString("ascii", lastChunkOffset + 4, lastChunkOffset + 8) ===
      "IEND"

  return hasHeader && hasEnd
}

function isStartOfFrame(marker) {
  return [
    0xc0,
    0xc1,
    0xc2,
    0xc3,
    0xc5,
    0xc6,
    0xc7,
    0xc9,
    0xca,
    0xcb,
    0xcd,
    0xce,
    0xcf,
  ].includes(marker)
}

function isValidJpeg(buffer) {
  if (
    buffer.length < 12 ||
    buffer[0] !== 0xff ||
    buffer[1] !== 0xd8 ||
    buffer.at(-2) !== 0xff ||
    buffer.at(-1) !== 0xd9
  ) {
    return false
  }

  let offset = 2
  let hasDimensions = false

  while (offset < buffer.length - 2) {
    if (buffer[offset] !== 0xff) {
      return false
    }

    while (buffer[offset] === 0xff) {
      offset += 1
    }

    const marker = buffer[offset]
    offset += 1

    if (marker === 0xd9) {
      break
    }

    if (marker === 0xda) {
      return hasDimensions
    }

    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue
    }

    if (offset + 2 > buffer.length) {
      return false
    }

    const segmentLength = buffer.readUInt16BE(offset)

    if (
      segmentLength < 2 ||
      offset + segmentLength > buffer.length
    ) {
      return false
    }

    if (isStartOfFrame(marker)) {
      if (
        segmentLength < 8 ||
        buffer.readUInt16BE(offset + 3) === 0 ||
        buffer.readUInt16BE(offset + 5) === 0
      ) {
        return false
      }

      hasDimensions = true
    }

    offset += segmentLength
  }

  return hasDimensions
}

function isValidWebp(buffer) {
  if (
    buffer.length < 30 ||
    buffer.toString("ascii", 0, 4) !== "RIFF" ||
    buffer.toString("ascii", 8, 12) !== "WEBP" ||
    buffer.readUInt32LE(4) + 8 !== buffer.length
  ) {
    return false
  }

  const chunkType = buffer.toString("ascii", 12, 16)
  const chunkLength = buffer.readUInt32LE(16)

  if (20 + chunkLength > buffer.length) {
    return false
  }

  if (chunkType === "VP8 ") {
    return (
      chunkLength >= 10 &&
      buffer[23] === 0x9d &&
      buffer[24] === 0x01 &&
      buffer[25] === 0x2a &&
      (buffer.readUInt16LE(26) & 0x3fff) > 0 &&
      (buffer.readUInt16LE(28) & 0x3fff) > 0
    )
  }

  if (chunkType === "VP8L") {
    return chunkLength >= 5 && buffer[20] === 0x2f
  }

  if (chunkType === "VP8X") {
    return (
      chunkLength >= 10 &&
      buffer.readUIntLE(24, 3) + 1 > 0 &&
      buffer.readUIntLE(27, 3) + 1 > 0
    )
  }

  return false
}

export function inspectQuestionImage(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { error: "Файл изображения пуст или повреждён.", status: 400 }
  }

  if (buffer.length > MAX_QUESTION_IMAGE_SIZE) {
    return { error: "Изображение не должно превышать 5 МБ.", status: 413 }
  }

  if (hasPrefix(buffer, PNG_SIGNATURE)) {
    return isValidPng(buffer)
      ? { format: FORMATS.png }
      : { error: "PNG-файл повреждён.", status: 400 }
  }

  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    return isValidJpeg(buffer)
      ? { format: FORMATS.jpeg }
      : { error: "JPEG-файл повреждён.", status: 400 }
  }

  if (
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return isValidWebp(buffer)
      ? { format: FORMATS.webp }
      : { error: "WebP-файл повреждён.", status: 400 }
  }

  return {
    error: "Разрешены только изображения JPEG, PNG и WebP.",
    status: 415,
  }
}

export function validateQuestionImageUpload(file) {
  if (!file) {
    return { error: "Добавьте файл в поле «image».", status: 400 }
  }

  const inspection = inspectQuestionImage(file.buffer)

  if (inspection.error) {
    return inspection
  }

  if (file.mimetype !== inspection.format.mimeType) {
    return {
      error: "Тип файла не соответствует содержимому изображения.",
      status: 415,
    }
  }

  return {
    data: {
      buffer: file.buffer,
      extension: inspection.format.extension,
      mimeType: inspection.format.mimeType,
      size: file.size,
    },
  }
}
