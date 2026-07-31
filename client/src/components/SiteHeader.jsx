import { useState } from "react"
import { useAuth } from "../auth/AuthContext.jsx"
import Brand from "./Brand.jsx"

export default function SiteHeader() {
  const { loading, logout, user } = useAuth()
  const [isLoggingOut, setIsLoggingOut] = useState(false)
  const [logoutError, setLogoutError] = useState("")

  async function handleLogout() {
    setLogoutError("")
    setIsLoggingOut(true)

    try {
      await logout()
      window.location.assign("/login")
    } catch {
      setLogoutError("Не удалось выйти")
    } finally {
      setIsLoggingOut(false)
    }
  }

  return (
    <header className="site-header">
      <Brand />
      <nav className="site-nav" aria-label="Основная навигация">
        <a href="/#features">Возможности</a>
        {loading ? (
          <span className="site-nav__loading">Проверяем вход…</span>
        ) : user ? (
          <>
            <a href="/dashboard">Кабинет</a>
            <a href="/account">Мои игры</a>
            {logoutError && (
              <span className="site-nav__error" role="alert">
                {logoutError}
              </span>
            )}
            <button
              className="button button--small"
              disabled={isLoggingOut}
              onClick={handleLogout}
              type="button"
            >
              {isLoggingOut ? "Выходим…" : "Выйти"}
            </button>
          </>
        ) : (
          <>
            <a href="/login">Войти</a>
            <a className="button button--small" href="/register">
              Регистрация
            </a>
          </>
        )}
      </nav>
    </header>
  )
}
