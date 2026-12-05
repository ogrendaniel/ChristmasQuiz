function keyFor(quizId) {
  return 'quizTeamSession:' + quizId;
}

export function readTeamSession(quizId) {
  try {
    return JSON.parse(localStorage.getItem(keyFor(quizId))) || {};
  } catch {
    return {};
  }
}

export function getTeamToken(quizId) {
  const session = readTeamSession(quizId);
  if (session.token) return session.token;

  const bytes = window.crypto.getRandomValues(new Uint8Array(32));
  const token = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  localStorage.setItem(keyFor(quizId), JSON.stringify({ token }));
  return token;
}

export function saveTeamSession(player, token) {
  localStorage.setItem(keyFor(player.quiz_id), JSON.stringify({ player, token }));
}
