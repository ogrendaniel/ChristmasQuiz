import { render, screen } from '@testing-library/react';
import App from './App';

test('shows the host login form to signed-out visitors', async () => {
  render(<App />);

  expect(await screen.findByRole('heading', { name: /login to your account/i })).toBeVisible();
  expect(screen.getByLabelText(/email/i)).toBeVisible();
  expect(screen.getByLabelText(/password/i)).toBeVisible();
  expect(screen.getByRole('button', { name: /^login$/i })).toBeEnabled();
});
