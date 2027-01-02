import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import '@testing-library/jest-dom';
import MyListings from '../MyListings';
import MyListing from '../MyListing';
import Tile from '../Tile';
import { isStored, photoAt, photoSrcSet } from '../../photo';

vi.mock('react-toastify', () => ({
  toast: { success: vi.fn(), warning: vi.fn(), info: vi.fn(), error: vi.fn() },
  ToastContainer: () => <div />,
}));

const STAND_IN = '/realtor/photo?id=0123456789abcdef0123456789abcdef';
const home = (over = {}) => ({
  MLS: '1234567890', Street1: '123 Real Avenue', Street2: '*', City: 'Bend', State: 'OR', 'Zip Code': '97701',
  Neighborhood: 'Wells Acres', 'Sales Price': '503,000', Bedrooms: '3', Bathrooms: '1', 'Garage Size': '1 car',
  'Square Feet': '1200', 'Lot Size': '1600', Description: 'A house', deleted: 'false',
  'Last Modified': String(Date.now()), 'List Photo': STAND_IN, 'Photo Array': [STAND_IN], mine: false, ...over,
});
const reply = (status, json = []) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(json) });

let fetchMock;
beforeEach(() => {
  fetchMock = vi.fn(() => reply(200, []));
  global.fetch = fetchMock;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('photo stand-ins', () => {
  it('asks the server for the stand-in at a width', () => {
    expect(isStored(STAND_IN)).toBe(true);
    expect(photoAt(STAND_IN, 800)).toBe(`${STAND_IN}&w=800`);
    expect(photoSrcSet(STAND_IN)).toBe(`${STAND_IN}&w=480 480w, ${STAND_IN}&w=800 800w, ${STAND_IN}&w=1200 1200w`);
  });

  it('a tile draws the stand-in scaled', () => {
    render(<Tile card={home()} />);
    const img = screen.getByAltText('Property at 123 Real Avenue');
    expect(img).toHaveAttribute('src', `${STAND_IN}&w=800`);
    expect(img.getAttribute('srcset')).toContain(`${STAND_IN}&w=480 480w`);
  });
});

describe('MyListings reads the caller\u2019s listings from the server', () => {
  it('asks /listings/mine with the token and shows every listing it gets', async () => {
    fetchMock.mockImplementation(() => reply(200, [home({ mine: true }), home({ MLS: '2', mine: true, deleted: 'true' })]));
    render(<MemoryRouter><MyListings loggedIn user="me@example.com" idToken="tok-1" /></MemoryRouter>);
    expect(await screen.findByTestId('tile-1234567890')).toBeInTheDocument();
    expect(screen.getByTestId('tile-2')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/listings/mine', { headers: { Authorization: 'Bearer tok-1' } });
  });

  it('a refused token asks to sign in again', async () => {
    fetchMock.mockImplementation(() => reply(401, { error: 'sign in required' }));
    render(<MemoryRouter><MyListings loggedIn user="me@example.com" idToken="old" /></MemoryRouter>);
    expect(await screen.findByText('Please sign in again to see your listed properties.')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('a session without a token asks to sign in again without a request', async () => {
    render(<MemoryRouter><MyListings loggedIn user="me@example.com" idToken={null} /></MemoryRouter>);
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Please sign in again to see your listed properties.');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('MyListing edits only the caller\u2019s listing', () => {
  const renderEdit = (idToken) =>
    render(
      <MemoryRouter initialEntries={['/realtor/my-listing?MLS=1234567890']}>
        <Routes>
          <Route path="/realtor/my-listing" element={<MyListing loggedIn user="me@example.com" idToken={idToken} />} />
        </Routes>
      </MemoryRouter>
    );

  it('sends the token when it loads the listing', async () => {
    fetchMock.mockImplementation(() => reply(200, [home({ mine: true })]));
    renderEdit('tok-2');
    expect(await screen.findByLabelText('Address')).toHaveValue('123 Real Avenue');
    expect(fetchMock).toHaveBeenCalledWith('/listing/1234567890', expect.objectContaining({
      headers: { Authorization: 'Bearer tok-2' },
    }));
  });

  it('loads without a header when there is no token', async () => {
    fetchMock.mockImplementation(() => reply(200, [home({ mine: true })]));
    renderEdit(null);
    await screen.findByLabelText('Address');
    expect(fetchMock.mock.calls[0][1]).not.toHaveProperty('headers');
  });

  it('someone else\u2019s listing shows no form', async () => {
    fetchMock.mockImplementation(() => reply(200, [home({ mine: false })]));
    renderEdit('tok-3');
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('You can only edit your own listings.');
    expect(screen.queryByLabelText('Address')).not.toBeInTheDocument();
  });
});
