import SiteHeader from "./SiteHeader.jsx"

export default function QuizEditorLayout({
  children,
  eyebrow,
  title,
  description,
  step = "Метаданные",
}) {
  return (
    <div className="page-shell quiz-editor-page">
      <SiteHeader />
      <main className="quiz-editor">
        <header className="quiz-editor__heading">
          <div>
            <p className="eyebrow">{eyebrow}</p>
            <h1>{title}</h1>
            <p>{description}</p>
          </div>
          <span className="quiz-editor__step">{step}</span>
        </header>
        <section className="quiz-editor__card">{children}</section>
      </main>
    </div>
  )
}
