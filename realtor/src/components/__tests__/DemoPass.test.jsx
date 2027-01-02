// First impression and loading states of the demo (demo pass, 2027-01).
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router';
import '@testing-library/jest-dom';
import Home from '../Home';
import Listing from '../Listing';
import Search from '../Search';
import MyListings from '../MyListings';
import Main from '../Main';
import NavBar from '../NavBar';
import Tile from '../Tile';
import TileDeck from '../TileDeck';
import { ListingsLoading, LoadFailed, PageLoading } from '../States';
import { isStored, photoAt, photoSrcSet } from '../../photo';

vi.mock('react-toastify', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@react-oauth/google', () => ({ GoogleLogin: () => <button type="button">Sign in with Google</button> }));

const STORED = 'https://files.mitchelletzel.com/media/me@example.com/big-house.jpg';
const home = (over = {}) => ({
  MLS: '1234567890', Street1: '123 Real Avenue', Street2: '*', City: 'Bend', State: 'OR', 'Zip Code': '97701',
  'Sales Price': '503,000', Bedrooms: '3', Bathrooms: '1', 'Square Feet': '1200 sqft', 'Lot Size': '1600 sqft',
  'Garage Size': '1 car', Neighborhood: 'Wells Acres', Description: 'A house.', 'Date Listed': '1559161257428',
  'Last Modified': String(Date.now() - 86400000), 'List Photo': STORED, 'Photo Array': [STORED, 'https://example.com/b.jpg'],
  deleted: 'false', User: 'me@example.com', ...over,
});
const ok = (json) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(json) });
const down = () => Promise.resolve({ ok: false, status: 503, statusText: 'down', json: () => Promise.resolve({}) });

let fetchMock;
beforeEach(() => {
  fetchMock = vi.fn();
  global.fetch = fetchMock;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  window.scrollTo = vi.fn();
  window.history.pushState({}, '', '/realtor');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('photo addresses', () => {
  it('asks the server for stored photos at a width and leaves others alone', () => {
    expect(isStored(STORED)).toBe(true);
    expect(isStored('https://files.mitchelletzel.com/full-house.jpg')).toBe(false);
    expect(isStored(undefined)).toBe(false);
    expect(photoAt(STORED, 480)).toBe(`/realtor/photo?w=480&src=${encodeURIComponent(STORED)}`);
    expect(photoAt('https://example.com/a.jpg', 480)).toBe('https://example.com/a.jpg');
    expect(photoSrcSet(STORED).split(', ').map((s) => s.split(' ')[1])).toEqual(['480w', '800w', '1200w']);
    expect(photoSrcSet('https://example.com/a.jpg')).toBeUndefined();
  });
});

describe('loading and failure states', () => {
  it('placeholders say what is loading without showing fake tiles to a screen reader', () => {
    const { container } = render(<ListingsLoading count={2} />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading the listings');
    expect(container.querySelectorAll('.skeleton-tile')).toHaveLength(2);
    expect(container.querySelector('.skeleton-row')).toHaveAttribute('aria-hidden', 'true');
    cleanup();
    render(<PageLoading />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
  });

  it('a failed request says so and can be tried again', () => {
    const retry = vi.fn();
    render(<LoadFailed what="The listings" onRetry={retry} />);
    expect(screen.getByRole('alert')).toHaveTextContent('The listings could not be loaded.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledTimes(1);
    cleanup();
    render(<LoadFailed what="x" />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('Home', () => {
  it('tells a visitor what the demo is and how many homes it lists', async () => {
    fetchMock.mockReturnValueOnce(ok([home(), home({ MLS: '2' })]));
    render(<MemoryRouter><Home /></MemoryRouter>);
    expect(screen.getByText(/made-up market in Bend/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /search by city/ })).toHaveAttribute('href', '/realtor/search');
    expect(screen.getByText('Loading the listings…')).toBeInTheDocument();
    expect(await screen.findByText('2 homes for sale, newest first.')).toBeInTheDocument();
    expect(screen.queryByText('Loading the listings…')).not.toBeInTheDocument();
  });

  it('counts one home in the singular', async () => {
    fetchMock.mockReturnValueOnce(ok([home()]));
    render(<MemoryRouter><Home /></MemoryRouter>);
    expect(await screen.findByText('1 home for sale, newest first.')).toBeInTheDocument();
  });

  it('says when no home is listed', async () => {
    fetchMock.mockReturnValueOnce(ok([home({ deleted: 'true' })]));
    render(<MemoryRouter><Home /></MemoryRouter>);
    expect(await screen.findByText('No homes are listed right now.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'List your property' })).toHaveAttribute('href', '/realtor/new');
  });

  it('says when the listings fail and loads them again on Try again', async () => {
    fetchMock.mockReturnValueOnce(down()).mockReturnValueOnce(ok([home()]));
    render(<MemoryRouter><Home /></MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent('The listings could not be loaded.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('tile-1234567890')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('Tile', () => {
  it('draws a stored photo at the width of the tile, the first one first', () => {
    render(<Tile card={home()} first />);
    const img = screen.getByRole('img');
    expect(img).toHaveAttribute('src', photoAt(STORED, 800));
    expect(img.getAttribute('srcset')).toContain('480w');
    expect(img.getAttribute('sizes')).toContain('100vw');
    expect(img).toHaveAttribute('width', '800');
    expect(img).toHaveAttribute('height', '600');
    expect(img).toHaveAttribute('fetchpriority', 'high');
  });

  it('falls back to the stored photo, then to the note, when pictures fail', () => {
    render(<Tile card={home()} />);
    fireEvent.error(screen.getByRole('img'));
    const img = screen.getByRole('img');
    expect(img).toHaveAttribute('src', STORED);
    expect(img).not.toHaveAttribute('srcset');
    expect(img).not.toHaveAttribute('fetchpriority');
    fireEvent.error(img);
    expect(screen.getByText('Image failed to load')).toBeInTheDocument();
  });

  it('keeps the owner buttons out of the link to the home', () => {
    render(<Tile card={home()} user="me@example.com" idToken="t" />);
    const link = screen.getByTestId('tile-1234567890');
    expect(within(link).queryByRole('button')).not.toBeInTheDocument();
    expect(within(link).queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit Listing' }).closest('a')).toHaveAttribute('href', '/realtor/my-listing?MLS=1234567890');
    expect(link).toHaveTextContent('Price: $503,000');
  });
});

describe('Listing', () => {
  it('shows the photos at the width of the page, later ones when they are reached', async () => {
    window.history.pushState({}, '', '/realtor/listing?MLS=1234567890');
    fetchMock.mockReturnValueOnce(ok([home({ 'Photo Array': [STORED, STORED + '2', STORED + '3'] })]));
    const { container } = render(<MemoryRouter><Listing /></MemoryRouter>);
    expect(container.querySelector('.listing-card')).toHaveAttribute('aria-busy', 'true');
    // the rows of details keep their room while loading, so the footer does not jump
    expect(container.querySelectorAll('.list-group[aria-hidden="true"] .list-group-item .skeleton-line')).toHaveLength(5);
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('123 Real Avenue');
    expect(container.querySelector('.list-group[aria-hidden="true"]')).toBeNull();
    const imgs = container.querySelectorAll('.carousel-item img');
    expect(imgs[0]).toHaveAttribute('src', photoAt(STORED, 1200));
    expect(imgs[0]).toHaveAttribute('alt', 'Photo 1 of 3, 123 Real Avenue');
    expect(imgs[0]).toHaveAttribute('fetchpriority', 'high');
    expect(imgs[2]).toHaveAttribute('loading', 'lazy');
    expect(screen.getByText(/^First Listed: May \d+, 2019$/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'All listings' })).toHaveAttribute('href', '/realtor');
  });

  it('falls back to the stored photo once when the scaled one fails', async () => {
    window.history.pushState({}, '', '/realtor/listing?MLS=1234567890');
    fetchMock.mockReturnValueOnce(ok([home({ 'Photo Array': [STORED, 'https://example.com/b.jpg'] })]));
    const { container } = render(<MemoryRouter><Listing /></MemoryRouter>);
    await screen.findByRole('heading', { level: 1 });
    const [first, other] = container.querySelectorAll('.carousel-item img');
    fireEvent.error(first);
    expect(first.getAttribute('src')).toBe(STORED);
    expect(first.hasAttribute('srcset')).toBe(false);
    fireEvent.error(first);
    expect(first.getAttribute('src')).toBe(STORED);
    fireEvent.error(other);
    expect(other.getAttribute('src')).toBe('https://example.com/b.jpg');
  });

  it('says when a home has no photos', async () => {
    window.history.pushState({}, '', '/realtor/listing?MLS=1234567890');
    fetchMock.mockReturnValueOnce(ok([home({ 'Photo Array': null })]));
    render(<MemoryRouter><Listing /></MemoryRouter>);
    expect(await screen.findByText('No photos of this home yet.')).toBeInTheDocument();
  });

  it('says when the home could not be loaded and tries again', async () => {
    window.history.pushState({}, '', '/realtor/listing?MLS=1234567890');
    fetchMock.mockReturnValueOnce(down()).mockReturnValueOnce(ok([home()]));
    render(<MemoryRouter><Listing /></MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent('This home could not be loaded.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('123 Real Avenue');
  });

  it('says so when the address names no home', async () => {
    window.history.pushState({}, '', '/realtor/listing');
    render(<MemoryRouter><Listing /></MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent('This address does not name a home.');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('Search', () => {
  it('says how many homes a search found, and that none did', async () => {
    fetchMock.mockReturnValueOnce(ok([home(), home({ MLS: '2', City: 'Redmond' })]));
    render(<MemoryRouter><Search /></MemoryRouter>);
    await screen.findByTestId('tile-1234567890');
    fireEvent.change(screen.getByLabelText('City'), { target: { value: 'bend' } });
    fireEvent.click(screen.getByRole('button', { name: /submit/i }));
    expect(await screen.findByText('1 home matches.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('City'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /submit/i }));
    expect(await screen.findByText('2 homes match.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /reset/i }));
    await waitFor(() => expect(screen.queryByText(/homes? match/)).not.toBeInTheDocument());
  });

  it('says when the listings fail to load and tries again', async () => {
    fetchMock.mockReturnValueOnce(down()).mockReturnValueOnce(ok([home()]));
    render(<MemoryRouter><Search /></MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent('The listings could not be loaded.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('tile-1234567890')).toBeInTheDocument();
  });
});

describe('MyListings', () => {
  it('shows placeholders, then the owner\u2019s homes under a level-one heading', async () => {
    let answer;
    fetchMock.mockReturnValueOnce(new Promise((r) => { answer = r; }));
    render(<MemoryRouter><MyListings loggedIn user="me@example.com" idToken="t" /></MemoryRouter>);
    expect(screen.getByText('Loading the listings…')).toBeInTheDocument();
    expect(screen.queryByText(/no properties listed/)).not.toBeInTheDocument();
    // the server answers the caller's listings only; the page shows what it gets
    expect(fetchMock).toHaveBeenCalledWith('/listings/mine', { headers: { Authorization: 'Bearer t' } });
    answer({ ok: true, json: () => Promise.resolve([home({ mine: true })]) });
    expect(await screen.findByTestId('tile-1234567890')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Your listings' })).toBeInTheDocument();
  });

  it('says when the owner\u2019s homes fail to load and tries again', async () => {
    fetchMock.mockReturnValueOnce(down()).mockReturnValueOnce(ok([home()]));
    render(<MemoryRouter><MyListings loggedIn user="me@example.com" idToken="t" /></MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent('Your listings could not be loaded.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('tile-1234567890')).toBeInTheDocument();
  });
});

const Go = ({ to }) => {
  const navigate = useNavigate();
  return <button type="button" onClick={() => navigate(to)}>go</button>;
};

describe('Main', () => {
  it('loads the search and listing pages when they are opened', async () => {
    fetchMock.mockImplementation(() => ok([home()]));
    render(<MemoryRouter initialEntries={['/realtor/search']}><Main loggedIn={false} user={null} /></MemoryRouter>);
    expect(await screen.findByRole('heading', { level: 1, name: 'Search Listings' })).toBeInTheDocument();
    cleanup();
    window.history.pushState({}, '', '/realtor/listing?MLS=1234567890');
    render(<MemoryRouter initialEntries={['/realtor/listing?MLS=1234567890']}><Main loggedIn={false} user={null} /></MemoryRouter>);
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('123 Real Avenue');
  });

  it('a page opened inside the demo starts at the top, with the keyboard there', async () => {
    fetchMock.mockImplementation(() => ok([home()]));
    render(<MemoryRouter initialEntries={['/realtor']}><Go to="/realtor/search" /><Main loggedIn={false} user={null} /></MemoryRouter>);
    await screen.findByTestId('tile-1234567890');
    expect(window.scrollTo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'go' }));
    await screen.findByRole('heading', { level: 1, name: 'Search Listings' });
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
    expect(document.activeElement).toBe(document.getElementById('main'));
  });
});

describe('TileDeck', () => {
  it('puts homes without a readable date last, whichever side they are on', () => {
    const cards = [
      home({ MLS: 'bad1', Street1: 'No Date 1', 'Last Modified': 'soon' }),
      home({ MLS: 'new', Street1: 'Newest', 'Last Modified': String(Date.now()) }),
      home({ MLS: 'old', Street1: 'Oldest', 'Last Modified': String(Date.now() - 9e9) }),
      home({ MLS: 'bad2', Street1: 'No Date 2', 'Last Modified': 'never' }),
    ];
    render(<MemoryRouter><TileDeck cards={cards} /></MemoryRouter>);
    const order = screen.getAllByTestId(/^tile-(?!deck)/).map((t) => t.dataset.testid);
    expect(order.slice(0, 2)).toEqual(['tile-new', 'tile-old']);
    expect(order.slice(2).sort()).toEqual(['tile-bad1', 'tile-bad2']);
  });
});

describe('NavBar', () => {
  it('says it is signing out while it does', () => {
    render(<MemoryRouter><NavBar loggedIn user="me@example.com" onSignOut={() => {}} authLoading /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'me@example.com' }));
    expect(screen.getByRole('button', { name: 'Signing Out...' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('opens the demo\u2019s pages inside it and signs out with a button', () => {
    const signOut = vi.fn();
    render(<MemoryRouter><NavBar loggedIn user="me@example.com" onSignOut={signOut} authLoading={false} /></MemoryRouter>);
    expect(screen.getByRole('link', { name: 'realtor webpage.' })).toHaveAttribute('href', '/realtor');
    expect(screen.getByRole('link', { name: 'Search Listings' })).toHaveAttribute('href', '/realtor/search');
    fireEvent.click(screen.getByRole('button', { name: 'me@example.com' }));
    expect(screen.getByRole('button', { name: 'Sign Out' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign Out' }));
    expect(signOut).toHaveBeenCalled();
  });
});
