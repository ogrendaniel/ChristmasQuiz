import React, { useState, useEffect } from 'react';
import './App.css';
import LoginPage from './components/LoginPage';
import RegisterPage from './components/RegisterPage';
import DashboardPage from './components/DashboardPage';
import QuestionManager from './components/QuestionManager';
import QuizHistory from './components/QuizHistory';
import WaitingRoom, { PlayerWaitingRoom } from './components/WaitingRoom';
import JoinPage from './components/JoinPage';
import QuizPage from './components/QuizPage';
import HostControl from './components/HostControl';
import { API_URL, fetchAPI, fetchAuthAPI } from './config';
import { readTeamSession } from './teamSession';

const hostRoute = /^\/host\/([a-zA-Z0-9-]+)(\/control)?\/?$/;

function App() {
  const [page, setPage] = useState('loading'); // loading, login, register, dashboard, questions, history, waiting, join, quiz
  const [userData, setUserData] = useState(null);
  const [quizData, setQuizData] = useState(null);
  const [playerData, setPlayerData] = useState(null);
  const [isHost, setIsHost] = useState(false);

  useEffect(() => {
    checkAuthentication();
  }, []);

  const checkAuthentication = async () => {
    const token = localStorage.getItem('authToken');
    const savedUserData = localStorage.getItem('userData');
    
    // Check if this is a join link (unauthenticated access allowed)
    const path = window.location.pathname;
    const hostMatch = path.match(hostRoute);
    const joinMatch = path.match(/^\/join\/([a-zA-Z0-9]+)$/);
    
    if (joinMatch) {
      const quizId = joinMatch[1];
      
      try {
        const { player, token: teamToken } = readTeamSession(quizId);
        const savedSolo = localStorage.getItem('quizPlayerData');
        const playerInfo = player || (savedSolo ? JSON.parse(savedSolo) : null);
        if (playerInfo?.quiz_id === quizId) {
          const response = await fetchAPI(API_URL + '/api/quiz/' + quizId + '/check');
          if (response.ok) {
            const currentQuiz = await response.json();
            const canResume = currentQuiz.mode === 'team' ? player && teamToken : !player;
            if (canResume) {
              setPlayerData(player ? { ...player, teamToken } : playerInfo);
              setQuizData({ quiz_id: quizId, mode: currentQuiz.mode });
              setIsHost(false);
              setPage(currentQuiz.started ? 'quiz' : 'player-waiting');
              return;
            }
          }
        }
      } catch {
        // Fall back to the join form if the saved session can't be loaded.
      }
      
      // New join
      setPage('join');
      setQuizData({ quiz_id: quizId });
      return;
    }
    
    // Check for authenticated user
    if (!token || !savedUserData) {
      setPage('login');
      return;
    }

    try {
      // Verify token is still valid
      const response = await fetchAuthAPI(`${API_URL}/api/auth/me`);
      if (response.ok) {
        const data = await response.json();
        setUserData(data);
        
        if (hostMatch) {
          const urlQuizId = hostMatch[1];
          
          try {
            const quizResponse = await fetchAuthAPI(`${API_URL}/api/quiz/${urlQuizId}`);
            if (quizResponse.ok) {
              const quizData = await quizResponse.json();
              setQuizData({ quiz_id: urlQuizId, ...quizData });
              setIsHost(true);
              setPage(hostMatch[2] ? 'host-control' : quizData.started ? 'quiz' : 'waiting');
              // Save to localStorage
              localStorage.setItem('quizData', JSON.stringify({ quiz_id: urlQuizId, ...quizData }));
              localStorage.setItem('isHost', 'true');
              return;
            } else {
              // Quiz not found or not owned by user
              console.error('Quiz not found or access denied');
              setPage('dashboard');
              window.history.pushState({}, '', '/');
            }
          } catch (error) {
            console.error('Error fetching quiz:', error);
            setPage('dashboard');
            window.history.pushState({}, '', '/');
          }
        } else if (path === '/' || path === '') {
          // At root path, go to dashboard
          setPage('dashboard');
        } else {
          // Unknown path, redirect to dashboard
          setPage('dashboard');
          window.history.pushState({}, '', '/');
        }
      } else {
        // Token invalid, clear and show login
        handleLogout({ keepHostLink: Boolean(hostMatch) });
      }
    } catch (err) {
      console.error('Auth check failed:', err);
      handleLogout({ keepHostLink: Boolean(hostMatch) });
    }
  };

  const handleLogin = (data) => {
    setUserData(data);
    if (hostRoute.test(window.location.pathname)) {
      setPage('loading');
      checkAuthentication();
      return;
    }
    setPage('dashboard');
    window.history.pushState({}, '', '/');
  };

  const handleRegister = (data) => {
    setUserData(data);
    setPage('dashboard');
    window.history.pushState({}, '', '/');
  };

  const handleLogout = ({ keepHostLink = false } = {}) => {
    localStorage.removeItem('authToken');
    localStorage.removeItem('userData');
    localStorage.removeItem('quizData');
    localStorage.removeItem('isHost');
    setUserData(null);
    setQuizData(null);
    setIsHost(false);
    setPage('login');
    if (!keepHostLink) window.history.pushState({}, '', '/');
  };

  const handleCreateQuiz = (data) => {
    setQuizData(data);
    setIsHost(true);
    setPage('waiting');
    // Save to localStorage
    localStorage.setItem('quizData', JSON.stringify(data));
    localStorage.setItem('isHost', 'true');
    // Update URL without reloading
    window.history.pushState({}, '', `/host/${data.quiz_id}`);
  };

  const handleJoinSuccess = (data) => {
    setPlayerData(data);
    setIsHost(false);
    // Save to localStorage
    if (data.mode !== 'team') localStorage.setItem('quizPlayerData', JSON.stringify(data));
    localStorage.setItem('isHost', 'false');
    setPage(data.started ? 'quiz' : 'player-waiting');
  };

  const handleStartQuiz = () => {
    setPage('quiz');
    // Maintain the URL for both host and player
    if (isHost && quizData?.quiz_id) {
      window.history.pushState({}, '', `/host/${quizData.quiz_id}`);
    } else if (!isHost && playerData?.quiz_id) {
      window.history.pushState({}, '', `/join/${playerData.quiz_id}`);
    }
  };

  const handleBackToDashboard = () => {
    setPage('dashboard');
    // Clear quiz data when explicitly going back to dashboard
    localStorage.removeItem('quizData');
    localStorage.removeItem('isHost');
    setQuizData(null);
    setIsHost(false);
    window.history.pushState({}, '', '/');
  };

  if (page === 'loading') {
    return (
      <div className="App" style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: '100vh',
        background: 'linear-gradient(135deg, #c92a2a 0%, #8b1a1a 100%)'
      }}>
        <div style={{ color: 'white', fontSize: '1.5em' }}>Loading...</div>
      </div>
    );
  }

  return (
    <div className="App">
      {page === 'login' && (
        <LoginPage 
          onLogin={handleLogin}
          onSwitchToRegister={() => setPage('register')}
        />
      )}
      
      {page === 'register' && (
        <RegisterPage 
          onRegister={handleRegister}
          onSwitchToLogin={() => setPage('login')}
        />
      )}
      
      {page === 'dashboard' && userData && (
        <DashboardPage 
          userData={userData}
          onCreateQuiz={handleCreateQuiz}
          onNavigateToQuestions={() => setPage('questions')}
          onNavigateToHistory={() => setPage('history')}
          onLogout={handleLogout}
        />
      )}
      
      {page === 'questions' && userData && (
        <QuestionManager onBack={handleBackToDashboard} />
      )}
      
      {page === 'history' && userData && (
        <QuizHistory onBack={handleBackToDashboard} />
      )}
      
      {page === 'waiting' && quizData && (
        <WaitingRoom 
          quizData={quizData} 
          onStartQuiz={handleStartQuiz} 
        />
      )}
      {page === 'host-control' && quizData && <HostControl quizId={quizData.quiz_id} />}
      
      {page === 'join' && quizData && (
        <JoinPage 
          quizId={quizData.quiz_id} 
          onJoinSuccess={handleJoinSuccess} 
        />
      )}
      
      {page === 'player-waiting' && playerData && (
        <PlayerWaitingRoom 
          playerData={playerData} 
          onQuizStart={handleStartQuiz}
        />
      )}
      
      {page === 'quiz' && (
        <QuizPage 
          quizData={quizData} 
          playerData={playerData}
          isHost={isHost}
        />
      )}
    </div>
  );
}

export default App;
