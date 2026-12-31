import React from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import '@testing-library/jest-dom';

vi.mock('../MyListing', () => ({ default: ({ idToken }) => <div data-testid="my-listing">{idToken}</div> }));
vi.mock('../MyListings', () => ({ default: ({ idToken }) => <div data-testid="my-listings">{idToken}</div> }));

import Main from '../Main';
import TileDeck from '../TileDeck';

afterEach(cleanup);

describe('idToken prop passing', () => {
  it.each([
    ['/realtor/new', 'my-listing'],
    ['/realtor/my-listing', 'my-listing'],
    ['/realtor/my-listings', 'my-listings'],
  ])('Main passes idToken to the component at %s', (path, testId) => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    render(
      <MemoryRouter initialEntries={[path]}>
        <Main loggedIn={true} user="u@ex.com" idToken="tok-main" />
      </MemoryRouter>
    );
    expect(screen.getByTestId(testId)).toHaveTextContent('tok-main');
  });

  it('TileDeck passes idToken to Tile writes', async () => {
    const fetchMock = vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) }));
    global.fetch = fetchMock;
    const card = { MLS: '1', Street1: 'a', Street2: '*', City: 'c', State: 's', 'Zip Code': 'z', deleted: 'false', 'Last Modified': String(Date.now()) };
    render(
      <MemoryRouter>
        <TileDeck cards={[card]} user="u@ex.com" idToken="tok-deck" />
      </MemoryRouter>
    );
    screen.getByText('Remove Listing').click();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer tok-deck');
  });
});
