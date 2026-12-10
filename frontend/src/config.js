// Production serves the frontend and API together. setupProxy.js handles local development.
export const API_URL = '';

// Helper function for API calls that bypasses ngrok warning
export const fetchAPI = (url, options = {}) => {
  return fetch(url, {
    ...options,
    headers: {
      'ngrok-skip-browser-warning': 'true',
      ...options.headers
    }
  });
};

// Helper function for authenticated API calls
export const fetchAuthAPI = (url, options = {}) => {
  const token = localStorage.getItem('authToken');
  return fetchAPI(url, {
    ...options,
    headers: {
      'Authorization': token ? `Bearer ${token}` : '',
      ...(options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...options.headers
    }
  });
};


