import Brand from "./Brand.jsx"

export default function AuthLayout({ children, eyebrow, title, description }) {
  return (
    <main className="auth-page">
      <div className="auth-page__header">
        <Brand />
        <a className="text-link" href="/">
          На главную
        </a>
      </div>

      <section className="auth-shell">
        <aside className="auth-intro">
          <p className="eyebrow eyebrow--light">{eyebrow}</p>
          <h1>{title}</h1>
          <p>{description}</p>
          <div className="auth-intro__wave" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
        </aside>
        <div className="auth-card">{children}</div>
      </section>
    </main>
  )
}
