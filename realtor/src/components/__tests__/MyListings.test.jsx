import React from 'react';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import MyListings from '../MyListings';

// Mock fetch (not used, but included for consistency)
let fetchMock;
beforeEach(() => {
  fetchMock = vi.fn(() =>
    Promise.resolve({
      json: () => Promise.resolve([]),
      ok: true,
    })
  );
  global.fetch = fetchMock;
  fetchMock.mockClear();
  // Mock console to suppress logs
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks(); // Restore console mocks
});

describe('MyListings', () => {
  it('renders sign in message when not logged in', () => {
    render(
      <MemoryRouter>
        <MyListings loggedIn={false} user={null} />
      </MemoryRouter>
    );
    expect(screen.getByText('Please sign in above to see your listed properties.')).toBeInTheDocument();
  });
});

it('renders user listings when logged in with fetched data', async () => {
  const userEmail = 'test@example.com';
  const mockListings = [
    {
      MLS: '1234567890',
      Street1: '123 Real St',
      City: 'Bend',
      State: 'OR',
      ZipCode: '97701',
      mine: true,
      deleted: 'false',
    },
  ];
  fetchMock.mockImplementation(() =>
    Promise.resolve({
      json: () => Promise.resolve(mockListings),
      ok: true,
    })
  );

  render(
    <MemoryRouter>
      <MyListings loggedIn={true} user={userEmail} idToken="tok-read" />
    </MemoryRouter>
  );

  await waitFor(() => {
    // the server picks the caller's listings from the token
    expect(fetchMock).toHaveBeenCalledWith('/listings/mine', { headers: { Authorization: 'Bearer tok-read' } });
    expect(screen.getByTestId('tile-deck')).toBeInTheDocument();
    expect(screen.getByTestId('tile-1234567890')).toBeInTheDocument();
  });
});
it('passes idToken from MyListings down to the tiles', async () => {
  const userEmail = 'test@example.com';
  const card = { MLS: '77', Street1: 'a', Street2: '*', City: 'c', State: 's', 'Zip Code': 'z', User: userEmail, deleted: 'false', 'Last Modified': String(Date.now()) };
  fetchMock.mockImplementation(() =>
    Promise.resolve({ json: () => Promise.resolve([card]), ok: true, status: 200 })
  );
  render(
    <MemoryRouter>
      <MyListings loggedIn={true} user={userEmail} idToken="tok-ml" />
    </MemoryRouter>
  );
  const button = await screen.findByText('Remove Listing');
  button.click();
  await waitFor(() => {
    expect(fetchMock).toHaveBeenCalledWith('/listings/add', expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer tok-ml' }),
    }));
  });
});
