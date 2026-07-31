import fs from "node:fs"
import path from "node:path"
import { randomUUID } from "node:crypto"

const SAFE_IMAGE_FILENAME =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:jpg|png|webp)$/i

function safeFilePath(directory, filename) {
  if (!SAFE_IMAGE_FILENAME.test(filename)) {
    return null
  }

  const filePath = path.resolve(directory, filename)

  if (path.dirname(filePath) !== directory) {
    return null
  }

  return filePath
}

export function isSafeQuestionImageFilename(filename) {
  return typeof filename === "string" && SAFE_IMAGE_FILENAME.test(filename)
}

export function createQuestionImageStorage(directory) {
  const rootDirectory = path.resolve(directory)
  fs.mkdirSync(rootDirectory, { recursive: true, mode: 0o750 })

  return {
    directory: rootDirectory,

    write(buffer, extension) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const filename = `${randomUUID()}.${extension}`
        const filePath = safeFilePath(rootDirectory, filename)

        try {
          fs.writeFileSync(filePath, buffer, {
            flag: "wx",
            mode: 0o640,
          })
          return filename
        } catch (error) {
          if (error?.code !== "EEXIST") {
            throw error
          }
        }
      }

      throw new Error("Could not allocate an image filename")
    },

    read(filename) {
      const filePath = safeFilePath(rootDirectory, filename)

      if (!filePath) {
        return null
      }

      try {
        return fs.readFileSync(filePath)
      } catch (error) {
        if (error?.code === "ENOENT") {
          return null
        }

        throw error
      }
    },

    remove(filename) {
      const filePath = safeFilePath(rootDirectory, filename)

      if (!filePath) {
        return false
      }

      try {
        fs.unlinkSync(filePath)
        return true
      } catch (error) {
        if (error?.code === "ENOENT") {
          return false
        }

        throw error
      }
    },

    stageForDeletion(filenames) {
      const stagedFiles = []

      function restore() {
        for (const staged of [...stagedFiles].reverse()) {
          if (fs.existsSync(staged.stagedPath)) {
            fs.renameSync(staged.stagedPath, staged.originalPath)
          }
        }
      }

      try {
        for (const filename of new Set(filenames)) {
          const originalPath = safeFilePath(rootDirectory, filename)

          if (!originalPath || !fs.existsSync(originalPath)) {
            continue
          }

          const stagedPath = path.join(
            rootDirectory,
            `.deleting-${randomUUID()}`,
          )
          fs.renameSync(originalPath, stagedPath)
          stagedFiles.push({ originalPath, stagedPath })
        }
      } catch (error) {
        restore()
        throw error
      }

      return {
        fileCount: stagedFiles.length,
        commit() {
          for (const staged of stagedFiles) {
            fs.unlinkSync(staged.stagedPath)
          }
        },
        restore,
      }
    },
  }
}
