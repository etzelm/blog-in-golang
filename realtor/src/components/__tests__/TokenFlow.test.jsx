import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import '@testing-library/jest-dom';

vi.mock('@react-oauth/google', () => ({
  GoogleOAuthProvider: ({ children }) => <div>{children}</div>,
  GoogleLogin: (props) => (
    <button data-testid="login" onClick={() => props.onSuccess({ credential: 'h.eyJlbWFpbCI6InRAZXguY29tIn0.sig' })}>
      Sign in with Google
    </button>
  ),
}));
vi.mock('react-toastify', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
  ToastContainer: () => null,
}));
vi.mock('../Main', () => ({
  default: ({ idToken }) => <div data-testid="main-token">{String(idToken)}</div>,
}));

import App, { tokenExpired } from '../../App';

const b64url = (o) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const tokenWith = (exp) => `h.${b64url({ email: 't@ex.com', exp })}.sig`;
const fresh = () => tokenWith(Math.floor(Date.now() / 1000) + 3600);

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const renderApp = () => render(<MemoryRouter><App /></MemoryRouter>);

describe('App Google ID token', () => {
  it('keeps the raw token on sign-in, passes it to Main and saves it', async () => {
    renderApp();
    expect(screen.getByTestId('main-token')).toHaveTextContent('null');
    fireEvent.click(screen.getByTestId('login'));
    await waitFor(() => expect(screen.getByTestId('main-token')).toHaveTextContent('h.eyJlbWFpbCI6InRAZXguY29tIn0.sig'));
    expect(localStorage.getItem('idToken')).toBe('h.eyJlbWFpbCI6InRAZXguY29tIn0.sig');
  });

  it('restores the token with the user on mount', async () => {
    const saved = fresh();
    localStorage.setItem('user', 't@ex.com');
    localStorage.setItem('idToken', saved);
    renderApp();
    await waitFor(() => expect(screen.getByTestId('main-token')).toHaveTextContent(saved));
  });

  it('starts signed out when the saved token has expired', async () => {
    localStorage.setItem('user', 't@ex.com');
    localStorage.setItem('idToken', tokenWith(Math.floor(Date.now() / 1000) - 60));
    renderApp();
    expect(screen.getByTestId('main-token')).toHaveTextContent('null');
    expect(screen.getByTestId('login')).toBeInTheDocument();
    expect(localStorage.getItem('user')).toBeNull();
    expect(localStorage.getItem('idToken')).toBeNull();
  });

  it('reads token expiry, treating unreadable tokens as expired', () => {
    expect(tokenExpired(fresh())).toBe(false);
    expect(tokenExpired(tokenWith(1))).toBe(true);
    expect(tokenExpired(`h.${b64url({ email: 'x' })}.s`)).toBe(true);
    expect(tokenExpired('not-a-token')).toBe(true);
    expect(tokenExpired('h.%%%.s')).toBe(true);
  });

  it('does not restore a token after an explicit sign-out', async () => {
    localStorage.setItem('user', 't@ex.com');
    localStorage.setItem('idToken', 'saved-token');
    localStorage.setItem('signedOut', 'true');
    renderApp();
    expect(screen.getByTestId('main-token')).toHaveTextContent('null');
  });

  it('removes the token on sign-out', async () => {
    renderApp();
    fireEvent.click(screen.getByTestId('login'));
    await waitFor(() => expect(localStorage.getItem('idToken')).not.toBeNull());
    fireEvent.click(screen.getByText('t@ex.com'));
    fireEvent.click(await screen.findByText('Sign Out'));
    await waitFor(() => expect(localStorage.getItem('idToken')).toBeNull());
    expect(screen.getByTestId('main-token')).toHaveTextContent('null');
  });
});
