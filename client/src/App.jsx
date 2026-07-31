import AccountPage from "./pages/AccountPage.jsx"
import DashboardPage from "./pages/DashboardPage.jsx"
import EditQuizPage from "./pages/EditQuizPage.jsx"
import HomePage from "./pages/HomePage.jsx"
import LoginPage from "./pages/LoginPage.jsx"
import JoinRoomPage from "./pages/JoinRoomPage.jsx"
import NewQuizPage from "./pages/NewQuizPage.jsx"
import PlaceholderPage from "./pages/PlaceholderPage.jsx"
import QuestionsPage from "./pages/QuestionsPage.jsx"
import RegisterPage from "./pages/RegisterPage.jsx"
import RoomLobbyPage from "./pages/RoomLobbyPage.jsx"

export default function App() {
  const currentPath = window.location.pathname.replace(/\/+$/, "") || "/"

  if (currentPath === "/") {
    return <HomePage />
  }

  if (currentPath === "/login") {
    return <LoginPage />
  }

  if (currentPath === "/register") {
    return <RegisterPage />
  }

  if (currentPath === "/dashboard") {
    return <DashboardPage />
  }

  if (currentPath === "/account") {
    return <AccountPage />
  }

  if (currentPath === "/join") {
    return <JoinRoomPage />
  }

  if (currentPath === "/quizzes/new") {
    return <NewQuizPage />
  }

  const editQuizMatch = currentPath.match(/^\/quizzes\/([1-9]\d*)\/edit$/)

  if (editQuizMatch) {
    return <EditQuizPage quizId={Number(editQuizMatch[1])} />
  }

  const questionsMatch = currentPath.match(/^\/quizzes\/([1-9]\d*)\/questions$/)

  if (questionsMatch) {
    return <QuestionsPage quizId={Number(questionsMatch[1])} />
  }

  const roomMatch = currentPath.match(/^\/rooms\/([A-Za-z0-9]{6})$/)

  if (roomMatch) {
    return <RoomLobbyPage code={roomMatch[1].toUpperCase()} />
  }

  return (
    <PlaceholderPage
      eyebrow="404"
      title="Такой страницы пока нет"
      description="Вернитесь на стартовую страницу QuizWave."
    />
  )
}
