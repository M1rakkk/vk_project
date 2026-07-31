import {
  clearQuestionImage,
  deleteQuestion,
  findQuestion,
  findQuestionImage,
  listQuestionImageFilenames,
  setQuestionImage,
} from "../queries/questions.js"
import { deleteQuiz } from "../queries/quizzes.js"

function restorePreviousImage(database, quizId, questionId, previousImage) {
  if (previousImage?.filename) {
    setQuestionImage(database, quizId, questionId, {
      filename: previousImage.filename,
      mimeType: previousImage.mimeType,
      size: previousImage.size,
    })
    return
  }

  clearQuestionImage(database, quizId, questionId)
}

export function replaceQuestionImage({
  database,
  image,
  questionId,
  quizId,
  storage,
}) {
  const previousImage = findQuestionImage(database, quizId, questionId)
  const filename = storage.write(image.buffer, image.extension)
  let stagedPrevious = null

  try {
    stagedPrevious = storage.stageForDeletion(
      previousImage?.filename ? [previousImage.filename] : [],
    )

    if (
      !setQuestionImage(database, quizId, questionId, {
        filename,
        mimeType: image.mimeType,
        size: image.size,
      })
    ) {
      throw new Error("Question disappeared while saving its image")
    }
  } catch (error) {
    stagedPrevious?.restore()
    storage.remove(filename)
    throw error
  }

  try {
    stagedPrevious.commit()
  } catch (error) {
    restorePreviousImage(database, quizId, questionId, previousImage)
    stagedPrevious.restore()
    storage.remove(filename)
    throw error
  }

  return findQuestion(database, quizId, questionId)
}

export function removeQuestionImage({
  database,
  questionId,
  quizId,
  storage,
}) {
  const image = findQuestionImage(database, quizId, questionId)

  if (
    !image?.filename ||
    typeof image.mimeType !== "string" ||
    !Number.isInteger(image.size)
  ) {
    return null
  }

  const staged = storage.stageForDeletion([image.filename])

  try {
    if (!clearQuestionImage(database, quizId, questionId)) {
      staged.restore()
      return null
    }

    staged.commit()
    return {
      fileExisted: staged.fileCount === 1,
      question: findQuestion(database, quizId, questionId),
    }
  } catch (error) {
    restorePreviousImage(database, quizId, questionId, image)
    staged.restore()
    throw error
  }
}

export function deleteQuestionWithImage({
  database,
  questionId,
  quizId,
  storage,
}) {
  const image = findQuestionImage(database, quizId, questionId)
  const staged = storage.stageForDeletion(
    image?.filename ? [image.filename] : [],
  )

  try {
    const deleted = deleteQuestion(database, quizId, questionId)

    if (!deleted) {
      staged.restore()
      return false
    }

    staged.commit()
    return true
  } catch (error) {
    staged.restore()
    throw error
  }
}

export function deleteQuizWithImages({
  database,
  ownerId,
  quizId,
  storage,
}) {
  const filenames = listQuestionImageFilenames(database, quizId)
  const staged = storage.stageForDeletion(filenames)

  try {
    const deleted = deleteQuiz(database, quizId, ownerId)

    if (!deleted) {
      staged.restore()
      return false
    }

    staged.commit()
    return true
  } catch (error) {
    staged.restore()
    throw error
  }
}
