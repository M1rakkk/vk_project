import { createContext, useContext, useEffect, useMemo, useState } from "react"
import { ApiError, apiRequest } from "../lib/api.js"

const AuthContext = createContext(null)

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let active = true

    apiRequest("/api/auth/me")
      .then(({ user: currentUser }) => {
        if (active) {
          setUser(currentUser)
        }
      })
      .catch((error) => {
        if (active && !(error instanceof ApiError && error.status === 401)) {
          console.error("Не удалось проверить авторизацию.")
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false)
        }
      })

    return () => {
      active = false
    }
  }, [])

  const value = useMemo(
    () => ({
      loading,
      user,
      async login(credentials) {
        const result = await apiRequest("/api/auth/login", {
          method: "POST",
          body: JSON.stringify(credentials),
        })
        setUser(result.user)
        return result.user
      },
      async register(details) {
        const result = await apiRequest("/api/auth/register", {
          method: "POST",
          body: JSON.stringify(details),
        })
        setUser(result.user)
        return result.user
      },
      async logout() {
        await apiRequest("/api/auth/logout", { method: "POST" })
      },
    }),
    [loading, user],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const context = useContext(AuthContext)

  if (!context) {
    throw new Error("useAuth must be used inside AuthProvider")
  }

  return context
}
