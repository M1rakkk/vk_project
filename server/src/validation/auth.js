const ALLOWED_ROLES = new Set(["organizer", "participant"])
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function requiredString(value) {
  return typeof value === "string" && value.trim().length > 0
}

export function validateRegistration(input) {
  if (
    !input ||
    !requiredString(input.name) ||
    !requiredString(input.email) ||
    !requiredString(input.password) ||
    !requiredString(input.role)
  ) {
    return { error: "Заполните имя, email, пароль и роль." }
  }

  const name = input.name.trim()
  const email = input.email.trim().toLowerCase()
  const password = input.password
  const role = input.role.trim()

  if (name.length > 100) {
    return { error: "Имя должно быть не длиннее 100 символов." }
  }

  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    return { error: "Введите корректный email." }
  }

  if (password.length < 6) {
    return { error: "Пароль должен содержать не менее 6 символов." }
  }

  if (password.length > 128) {
    return { error: "Пароль должен быть не длиннее 128 символов." }
  }

  if (!ALLOWED_ROLES.has(role)) {
    return { error: "Выберите роль организатора или участника." }
  }

  return {
    data: {
      name,
      email,
      password,
      role,
    },
  }
}

export function validateLogin(input) {
  if (!input || !requiredString(input.email) || !requiredString(input.password)) {
    return { error: "Введите email и пароль." }
  }

  const email = input.email.trim().toLowerCase()
  const password = input.password

  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    return { error: "Введите корректный email." }
  }

  return {
    data: {
      email,
      password,
    },
  }
}
