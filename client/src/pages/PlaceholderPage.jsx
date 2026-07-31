import Brand from "../components/Brand.jsx"

export default function PlaceholderPage({ eyebrow, title, description }) {
  return (
    <main className="placeholder-page">
      <div className="placeholder-page__header">
        <Brand />
      </div>
      <section className="placeholder-card">
        <p className="eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
        <p>{description}</p>
        <div className="placeholder-card__line" aria-hidden="true" />
        <a className="button" href="/">
          Вернуться на главную
          <span aria-hidden="true">→</span>
        </a>
      </section>
    </main>
  )
}
