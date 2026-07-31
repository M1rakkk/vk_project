import multer from "multer"
import { MAX_QUESTION_IMAGE_SIZE } from "../validation/question-images.js"

const uploadImage = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_QUESTION_IMAGE_SIZE,
    files: 1,
    fields: 0,
  },
}).single("image")

export function receiveQuestionImage(request, response, next) {
  uploadImage(request, response, (error) => {
    if (!error) {
      next()
      return
    }

    if (error instanceof multer.MulterError) {
      if (error.code === "LIMIT_FILE_SIZE") {
        response.status(413).json({ error: "Изображение не должно превышать 5 МБ." })
        return
      }

      response.status(400).json({
        error:
          error.code === "LIMIT_UNEXPECTED_FILE" ||
          error.code === "LIMIT_FILE_COUNT"
            ? "Передайте только один файл в поле «image»."
            : "Проверьте multipart-запрос с изображением.",
      })
      return
    }

    response.status(400).json({ error: "Не удалось прочитать загруженный файл." })
  })
}
