export class ApiError extends Error {
  constructor(message, status, details = null) {
    super(message)
    this.name = "ApiError"
    this.status = status
    this.code = details?.code
    this.details = details
  }
}

export async function apiRequest(path, options = {}) {
  const isFormData =
    typeof FormData !== "undefined" && options.body instanceof FormData
  const response = await fetch(path, {
    ...options,
    credentials: "include",
    headers: {
      ...(options.body && !isFormData
        ? { "Content-Type": "application/json" }
        : {}),
      ...options.headers,
    },
  })
  const payload = await response.json().catch(() => null)

  if (!response.ok) {
    throw new ApiError(
      payload?.error || "Не удалось связаться с сервером. Попробуйте ещё раз.",
      response.status,
      payload,
    )
  }

  return payload
}
