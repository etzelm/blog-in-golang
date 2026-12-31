// src/components/__tests__/Listing.test.jsx

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import { BrowserRouter, MemoryRouter, Route, Routes } from 'react-router'; // Use react-router-dom for Routes and Route
import Listing from '../Listing';
import '@testing-library/jest-dom';

// Mock fetch
let fetchMock;

beforeEach(() => {
  fetchMock = vi.fn(); // Use let for reassignment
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

describe('Listing Component', () => {
  it('renders Listing component with listing prop without crashing', async () => {
    const { listings } = await import('../../../test-data');
    const listing = listings[0]; // listing1.json, MLS: 1234567890
    const { container } = render(<BrowserRouter><Listing listing={listing} /></BrowserRouter>);
    expect(fetchMock).not.toHaveBeenCalled();
    const card = container.querySelector('.card');
    expect(card).toBeInTheDocument();
    expect(screen.getByText(/last updated/i)).toBeInTheDocument();
  });

  it('handles no MLS ID in URL when no listing prop is provided', async () => {
    render(
      <MemoryRouter initialEntries={['/realtor/listing']}>
        <Routes>
          <Route path="/realtor/listing" element={<Listing />} />
        </Routes>
      </MemoryRouter>
    );

    // Wait for a common element to appear before checking fetch
    await waitFor(() => expect(screen.getByText(/last updated/i)).toBeInTheDocument());
    // No MLS in URL, fetch should not be called
    expect(fetchMock).not.toHaveBeenCalled();
    // No listing data, should not render listing details
    expect(screen.queryByText(/Price:/)).not.toBeInTheDocument();
  });

  it('does not render carousel images when Photo Array is null', async () => {
    const { listings } = await import('../../../test-data');
    const mockListing = { ...listings[0], 'Photo Array': null }; // Photo Array is null

    fetchMock.mockImplementationOnce((url) => {
      if (url === `/listing/${mockListing.MLS}`) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve([mockListing]),
        });
      }
      return Promise.resolve({ ok: false, json: () => Promise.resolve({}) });
    });

    const { container } = render(
      <MemoryRouter initialEntries={[`/realtor/listing?MLS=${mockListing.MLS}`]}>
        <Routes>
          <Route path="/realtor/listing" element={<Listing />} />
        </Routes>
      </MemoryRouter>
    );

    // Wait for a common element to appear before checking carousel
    await waitFor(() => expect(screen.getByText(/last updated/i)).toBeInTheDocument());
    await waitFor(() => {
      const carouselElement = container.querySelector('.carousel.slide');
      expect(carouselElement).toBeInTheDocument();
      const carouselImages = container.querySelectorAll('.carousel-item img');
      expect(carouselImages.length).toBe(0); // Should be 0 images
    });
  });

  it('does not render carousel images when Photo Array is an empty array', async () => {
    const { listings } = await import('../../../test-data');
    const mockListing = { ...listings[0], 'Photo Array': [] }; // Photo Array is empty

    fetchMock.mockImplementationOnce((url) => {
      if (url === `/listing/${mockListing.MLS}`) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve([mockListing]),
        });
      }
      return Promise.resolve({ ok: false, json: () => Promise.resolve({}) });
    });

    const { container } = render(
      <MemoryRouter initialEntries={[`/realtor/listing?MLS=${mockListing.MLS}`]}>
        <Routes>
          <Route path="/realtor/listing" element={<Listing />} />
        </Routes>
      </MemoryRouter>
    );

    // Wait for a common element to appear before checking carousel
    await waitFor(() => expect(screen.getByText(/last updated/i)).toBeInTheDocument());
    await waitFor(() => {
      const carouselElement = container.querySelector('.carousel.slide');
      expect(carouselElement).toBeInTheDocument();
      const carouselImages = container.querySelectorAll('.carousel-item img');
      expect(carouselImages.length).toBe(0); // Should be 0 images
    });
  });

  it('fetches and renders listing details when MLS ID is provided in URL', async () => {
    const { listings } = await import('../../../test-data');
    const mockListing = listings[1]; // Use listing2.json, MLS: 1234567891
    const mlsId = mockListing.MLS;

    // Mock the fetch call for this specific test
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve([mockListing]), // Return the mock data in an array
    });

    // --- Mock window.location for this test ---
    const originalLocation = window.location;
    delete window.location; // Necessary for mocking in jsdom with vitest
    window.location = {
      ...originalLocation, // Keep other properties if needed
      search: `?MLS=${mlsId}`, // Provide the mock search string
    };
    // --- End mock window.location ---

    render(
      <MemoryRouter initialEntries={[`/realtor/listing?MLS=${mlsId}`]}>
        <Routes>
          <Route path="/realtor/listing" element={<Listing />} />
        </Routes>
      </MemoryRouter>
    );

    // Wait for the fetch to be called
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(`/listing/${mlsId}`);
    });

    // Wait for the component to render the fetched data
    await waitFor(() => {
      // Check for specific details from listing2.json
      expect(screen.getByText('312 Fake Boulevard | Bend, OR 97702')).toBeInTheDocument();
      expect(screen.getByText('Price: $665,000')).toBeInTheDocument();
      expect(screen.getByText('Beds: 4 | Baths: 2.5')).toBeInTheDocument();
      expect(screen.getByText(/last updated/i)).toBeInTheDocument(); // Check a common element too
    });

    // --- Restore original window.location ---
    window.location = originalLocation;
    // --- End restore window.location ---
  });

  it('renders address with Street2 when Street2 is not "*"', async () => {
    const { listings } = await import('../../../test-data');
    const mockListing = { 
      ...listings[0], 
      Street2: 'Apt 101' // Set Street2 to something other than "*"
    };
    const mlsId = mockListing.MLS;

    // Mock the fetch call
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve([mockListing]),
    });

    // Mock window.location
    const originalLocation = window.location;
    delete window.location;
    window.location = {
      ...originalLocation,
      search: `?MLS=${mlsId}`,
    };

    render(
      <MemoryRouter initialEntries={[`/realtor/listing?MLS=${mlsId}`]}>
        <Routes>
          <Route path="/realtor/listing" element={<Listing />} />
        </Routes>
      </MemoryRouter>
    );

    // Wait for the component to render with Street2 included in address
    await waitFor(() => {
      // Should show Street2 in the address since it's not "*"
      expect(screen.getByText(/123 Real Avenue, Apt 101/)).toBeInTheDocument();
    });

    // Restore window.location
    window.location = originalLocation;
  });

  // TEST FOR ERROR HANDLING BRANCHES
  it('should handle fetch error when API request fails', async () => {
    const mlsId = '1234567890';
    
    // Mock fetch to return an error response
    fetchMock.mockRejectedValueOnce(new Error('Network error'));

    // Mock window.location
    const originalLocation = window.location;
    delete window.location;
    window.location = {
      ...originalLocation,
      search: `?MLS=${mlsId}`,
    };

    render(
      <MemoryRouter initialEntries={[`/realtor/listing?MLS=${mlsId}`]}>
        <Routes>
          <Route path="/realtor/listing" element={<Listing />} />
        </Routes>
      </MemoryRouter>
    );

    // Wait for fetch to be called and error to be handled
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(`/listing/${mlsId}`);
    });

    // Should still render basic structure despite error
    expect(screen.getByText(/last updated/i)).toBeInTheDocument();

    // Restore window.location
    window.location = originalLocation;
  });

  it('should handle fetch response with non-ok status', async () => {
    const mlsId = '1234567890';
    
    // Mock fetch to return non-ok response
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 404,
      statusText: 'Not Found'
    });

    // Mock window.location
    const originalLocation = window.location;
    delete window.location;
    window.location = {
      ...originalLocation,
      search: `?MLS=${mlsId}`,
    };

    render(
      <MemoryRouter initialEntries={[`/realtor/listing?MLS=${mlsId}`]}>
        <Routes>
          <Route path="/realtor/listing" element={<Listing />} />
        </Routes>
      </MemoryRouter>
    );

    // Wait for fetch to be called and error to be handled
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(`/listing/${mlsId}`);
    });

    // Should still render basic structure despite error
    expect(screen.getByText(/last updated/i)).toBeInTheDocument();

    // Restore window.location
    window.location = originalLocation;
  });

  it('should handle API response with empty data array', async () => {
    const mlsId = '1234567890';
    
    // Mock fetch to return empty array
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve([]) // Empty array
    });

    // Mock window.location
    const originalLocation = window.location;
    delete window.location;
    window.location = {
      ...originalLocation,
      search: `?MLS=${mlsId}`,
    };

    render(
      <MemoryRouter initialEntries={[`/realtor/listing?MLS=${mlsId}`]}>
        <Routes>
          <Route path="/realtor/listing" element={<Listing />} />
        </Routes>
      </MemoryRouter>
    );

    // Wait for fetch to be called
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(`/listing/${mlsId}`);
    });

    // No such home any more: the not-listed message replaces the empty card
    expect(await screen.findByText("This home isn't listed any more.")).toBeInTheDocument();
    expect(screen.queryByText(/Price:/)).not.toBeInTheDocument();

    // Restore window.location
    window.location = originalLocation;
  });
});
describe('Listing that is no longer listed', () => {
  const renderAt = (mlsId) => render(
    <MemoryRouter initialEntries={[`/realtor/listing?MLS=${mlsId}`]}>
      <Routes>
        <Route path="/realtor/listing" element={<Listing />} />
      </Routes>
    </MemoryRouter>
  );

  let originalLocation;
  const setSearch = (search) => {
    originalLocation = window.location;
    delete window.location;
    window.location = { ...originalLocation, search };
  };
  afterEach(() => {
    if (originalLocation) window.location = originalLocation;
    originalLocation = undefined;
  });

  it('says the home is not listed and links back to the listings when the API finds nothing', async () => {
    setSearch('?MLS=gone-0001');
    fetchMock.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve([]) });
    renderAt('gone-0001');

    const heading = await screen.findByRole('heading', { name: "This home isn't listed any more." });
    expect(heading).toBeInTheDocument();
    const back = screen.getByRole('link', { name: 'Back to the listings' });
    expect(back).toHaveAttribute('href', '/realtor/search');
    expect(screen.queryByText(/last updated/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Price:/)).not.toBeInTheDocument();
  });

  it('says the same for a home its owner has taken down', async () => {
    const { listings } = await import('../../../test-data');
    setSearch(`?MLS=${listings[0].MLS}`);
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve([{ ...listings[0], deleted: 'true' }]),
    });
    renderAt(listings[0].MLS);

    expect(await screen.findByText("This home isn't listed any more.")).toBeInTheDocument();
    expect(screen.queryByText(/Price:/)).not.toBeInTheDocument();
  });

  it('keeps showing a listed home', async () => {
    const { listings } = await import('../../../test-data');
    setSearch(`?MLS=${listings[1].MLS}`);
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve([{ ...listings[1], deleted: 'false' }]),
    });
    renderAt(listings[1].MLS);

    expect(await screen.findByText(/^Price:/)).toBeInTheDocument();
    expect(screen.queryByText("This home isn't listed any more.")).not.toBeInTheDocument();
  });

  it('does not call a failed request a removed home', async () => {
    setSearch('?MLS=1234567890');
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500, statusText: 'Server Error' });
    renderAt('1234567890');

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/listing/1234567890'));
    expect(screen.queryByText("This home isn't listed any more.")).not.toBeInTheDocument();
  });
});
