import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { vi } from 'vitest';
import NavBar from '../NavBar';

// Mock @react-oauth/google
vi.mock('@react-oauth/google', () => ({
  GoogleLogin: ({ onSuccess, onError }) => (
    <button 
      data-testid="google-login-button"
      onClick={() => {
        const mockCredential = {
          credential: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJlbWFpbCI6InRlc3RAZXhhbXBsZS5jb20ifQ.test'
        };
        onSuccess(mockCredential);
      }}
    >
      Sign in with Google
    </button>
  ),
}));

beforeEach(() => {
  // Mock console to suppress logs
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('NavBar', () => {
  it('points the menu button at the menu it opens', () => {
    const { container } = render(
      <MemoryRouter>
        <NavBar loggedIn={false} user={null} onLoginSuccess={() => {}} onLoginError={() => {}} onSignOut={() => {}} authLoading={false} />
      </MemoryRouter>
    );
    const button = container.querySelector('.navbar-toggler');
    expect(container.querySelector(`#${button.getAttribute('aria-controls')}`)).toHaveClass('navbar-collapse');
  });

  it('says it is a demo and links back to the site it belongs to', () => {
    const { container } = render(
      <MemoryRouter>
        <NavBar loggedIn={false} user={null} onLoginSuccess={() => {}} onLoginError={() => {}} onSignOut={() => {}} authLoading={false} />
      </MemoryRouter>
    );
    expect(screen.getByRole('link', { name: "Mitchell Etzel's site" })).toHaveAttribute('href', '/');
    // outside the part that folds away on a phone
    expect(screen.getByText('Demo site. These homes are made up.').closest('.navbar-collapse')).toBeNull();
    expect(container.querySelector('.navbar-collapse')).not.toBeNull();
  });

  it('renders Google Login button when not logged in', () => {
    render(
      <MemoryRouter>
        <NavBar 
          loggedIn={false} 
          user={null} 
          onLoginSuccess={() => {}} 
          onLoginError={() => {}} 
          onSignOut={() => {}} 
          authLoading={false} 
        />
      </MemoryRouter>
    );
    expect(screen.getByTestId('google-login-button')).toBeInTheDocument();
    expect(screen.getByText('Sign in with Google')).toBeInTheDocument();
  });

  it('renders user dropdown when logged in', () => {
    render(
      <MemoryRouter>
        <NavBar 
          loggedIn={true} 
          user="test@example.com" 
          onLoginSuccess={() => {}} 
          onLoginError={() => {}} 
          onSignOut={() => {}} 
          authLoading={false} 
        />
      </MemoryRouter>
    );
    expect(screen.getByText('test@example.com')).toBeInTheDocument();
    expect(screen.getByText('List Your Property')).toBeInTheDocument();
    // Don't test for dropdown items as they're not visible until clicked
  });

  it('shows user email in dropdown when logged in', () => {
    render(
      <MemoryRouter>
        <NavBar 
          loggedIn={true} 
          user="test@example.com" 
          onLoginSuccess={() => {}} 
          onLoginError={() => {}} 
          onSignOut={() => {}} 
          authLoading={false} 
        />
      </MemoryRouter>
    );
    expect(screen.getByText('test@example.com')).toBeInTheDocument();
  });

  it('renders navigation links', () => {
    render(
      <MemoryRouter>
        <NavBar 
          loggedIn={false} 
          user={null} 
          onLoginSuccess={() => {}} 
          onLoginError={() => {}} 
          onSignOut={() => {}} 
          authLoading={false} 
        />
      </MemoryRouter>
    );
    expect(screen.getByText('Search Listings')).toBeInTheDocument();
    expect(screen.getByText('List Your Property')).toBeInTheDocument();
  });

  it('renders a link to the reactRealtor article at "/article/3"', () => {
    render(
      <MemoryRouter>
        <NavBar
          loggedIn={false}
          user={null}
          onLoginSuccess={() => {}}
          onLoginError={() => {}}
          onSignOut={() => {}}
          authLoading={false}
        />
      </MemoryRouter>
    );
    expect(screen.getByRole('link', { name: 'Blog' })).toHaveAttribute('href', '/article/3');
  });
});
