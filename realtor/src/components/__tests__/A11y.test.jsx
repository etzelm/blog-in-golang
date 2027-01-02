// Screen reader structure of the demo: every page state has a level-one
// heading, and the tile's stand-in for a photo that failed reads at AA contrast.
import React from 'react';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { BrowserRouter } from 'react-router';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom';
import Tile from '../Tile';
import MyListing from '../MyListing';
import MyListings from '../MyListings';

const card = {
  MLS: 'a11y-1', Street1: '1 Main St', Street2: '*', City: 'Bend', State: 'OR', 'Zip Code': '97701',
  Bedrooms: '3', Bathrooms: '2', 'Square Feet': '1500', 'Lot Size': '3000', 'Sales Price': '250,000',
  'List Photo': 'https://example.invalid/photo.jpg', 'Last Modified': String(Date.now() - 86400000), deleted: 'false',
};

// WCAG relative luminance of "rgb(r, g, b)" or "#rrggbb"
const lum = (c) => {
  const v = c.startsWith('#') ? [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) : c.match(/\d+/g).slice(0, 3).map(Number);
  const [r, g, b] = v.map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const [h, l] = [lum(a), lum(b)].sort((x, y) => y - x); return (h + 0.05) / (l + 0.05); };

beforeEach(() => {
  global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve([]) }));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('demo page structure for screen readers', () => {
  it('the new listing page signed out has a level-one heading', () => {
    render(<BrowserRouter><MyListing loggedIn={false} user={null} /></BrowserRouter>);
    expect(screen.getByRole('heading', { level: 1, name: /please sign in above to list your property/i })).toBeInTheDocument();
  });

  it('my listings signed out has a level-one heading', () => {
    render(<BrowserRouter><MyListings loggedIn={false} user={null} /></BrowserRouter>);
    expect(screen.getByRole('heading', { level: 1, name: /please sign in above to see your listed properties/i })).toBeInTheDocument();
  });

  it('my listings with none listed has a level-one heading', async () => {
    render(<BrowserRouter><MyListings loggedIn user="a@example.com" idToken="t" /></BrowserRouter>);
    expect(await screen.findByRole('heading', { level: 1, name: /you have no properties listed/i })).toBeInTheDocument();
  });

  it('a tile whose photo failed says so at 4.5:1 or more', async () => {
    render(<BrowserRouter><Tile card={card} /></BrowserRouter>);
    fireEvent.error(screen.getByRole('img'));
    const note = await screen.findByText('Image failed to load');
    await waitFor(() => expect(note.style.color).not.toBe(''));
    expect(ratio(note.style.color, note.style.backgroundColor)).toBeGreaterThanOrEqual(4.5);
  });
});
