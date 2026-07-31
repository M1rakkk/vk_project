import { apiRequest } from "./api.js"

export function getAccountHistory({ signal } = {}) {
  return apiRequest("/api/account/history", { signal })
}
