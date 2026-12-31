import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import '@testing-library/jest-dom';
import { toast } from 'react-toastify';
import MyListing from '../MyListing';

vi.mock('react-toastify', () => ({
  toast: { success: vi.fn(), warning: vi.fn(), info: vi.fn(), error: vi.fn() },
  ToastContainer: () => <div data-testid="toast-container" />,
}));

// Capture the options each dropzone is created with.
const zones = { list: null, array: null };
vi.mock('react-dropzone', () => ({
  useDropzone: (options) => {
    if (options.maxFiles === 1) zones.list = options;
    else zones.array = options;
    return {
      getRootProps: () => ({ 'data-testid': 'dropzone' }),
      getInputProps: () => ({}),
    };
  },
}));

const fields = [
  ['Address', '123 Test St'],
  ['City', 'Test City'],
  ['State', 'CA'],
  ['Zip Code', '12345'],
  ['Sales Price', '100000'],
  ['Neighborhood', 'Test Hood'],
  ['Bedrooms', '3'],
  ['Bathrooms', '2'],
  ['Square Feet', '1500'],
  ['Lot Size', '5000'],
  ['Garage Size', '2 car'],
  ['Description', 'Test description'],
];

const jpg = (name) => new File(['x'], name, { type: 'image/jpeg' });
const uploadCalls = (fetchMock) => fetchMock.mock.calls.filter(([url]) => url === '/upload/image');
const reply = (status, json = {}) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(json) });

let fetchMock;
let uploadReply;
let addReply;

const renderForm = (idToken = 'tok-abc') =>
  render(
    <MemoryRouter initialEntries={['/realtor/new']}>
      <Routes>
        <Route path="/realtor/new" element={<MyListing loggedIn={true} user="me@example.com" idToken={idToken} />} />
      </Routes>
    </MemoryRouter>
  );

const submitForm = async () => {
  await screen.findByLabelText('Address');
  fields.forEach(([label, value]) => fireEvent.change(screen.getByLabelText(label), { target: { value } }));
  fireEvent.click(screen.getByRole('button', { name: /submit/i }));
};

const addBody = () => {
  const call = fetchMock.mock.calls.find(([url]) => url === '/listings/add');
  return JSON.parse(call[1].body);
};

beforeEach(() => {
  vi.clearAllMocks();
  zones.list = null;
  zones.array = null;
  uploadReply = () => reply(200, { url: 'https://files.example.com/one.jpg' });
  addReply = () => reply(200, {});
  fetchMock = vi.fn((url) => (url === '/upload/image' ? uploadReply() : addReply()));
  global.fetch = fetchMock;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('MyListing listing writes', () => {
  it('posts to /listings/add with the bearer token and no key in the URL', async () => {
    renderForm();
    await submitForm();
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Success: Listing submitted'));
    const call = fetchMock.mock.calls.find(([url]) => url === '/listings/add');
    expect(call[1].method).toBe('POST');
    expect(call[1].headers.Authorization).toBe('Bearer tok-abc');
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('HowMuch'))).toBe(false);
  });

  it.each([
    [401, 'Please sign in again'],
    [403, 'You can only edit your own listings'],
    [429, 'Too many requests, please wait and try again'],
  ])('shows a toast for %i on save', async (status, message) => {
    addReply = () => reply(status);
    renderForm();
    await submitForm();
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(message));
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe('MyListing uploads', () => {
  it('sends one FormData file with the bearer token and no Content-Type', async () => {
    renderForm();
    await screen.findByRole('heading', { name: /list your property with us/i });
    const file = jpg('a.jpg');
    await act(async () => { await zones.list.onDrop([file]); });
    const calls = uploadCalls(fetchMock);
    expect(calls).toHaveLength(1);
    const init = calls[0][1];
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ Authorization: 'Bearer tok-abc' });
    expect(init.body).toBeInstanceOf(FormData);
    expect([...init.body.keys()]).toEqual(['file']);
    expect(init.body.get('file')).toBe(file);
  });

  it('uses the returned URL as List Photo and Photo Array entries', async () => {
    let n = 0;
    uploadReply = () => reply(200, { url: `https://files.example.com/${++n}.jpg` });
    renderForm();
    await screen.findByRole('heading', { name: /list your property with us/i });
    await act(async () => { await zones.list.onDrop([jpg('a.jpg')]); });
    await act(async () => { await zones.array.onDrop([jpg('b.jpg'), jpg('c.jpg')]); });
    await submitForm();
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const body = addBody();
    expect(body['List Photo']).toBe('https://files.example.com/1.jpg');
    expect(body['Photo Array']).toEqual(['https://files.example.com/2.jpg', 'https://files.example.com/3.jpg']);
  });

  it.each([
    [401, 'Please sign in again'],
    [413, 'Image too large (10 MB max)'],
    [415, 'That file is not an image'],
    [429, 'Too many uploads, please wait and try again'],
    [502, 'Upload failed: Please try again'],
  ])('shows a toast for upload status %i and keeps the photo empty', async (status, message) => {
    uploadReply = () => reply(status);
    renderForm();
    await screen.findByRole('heading', { name: /list your property with us/i });
    await act(async () => { await zones.list.onDrop([jpg('a.jpg')]); });
    await act(async () => { await zones.array.onDrop([jpg('b.jpg')]); });
    expect(toast.error).toHaveBeenCalledWith(message);
    await submitForm();
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(addBody()['List Photo']).toBe('');
    expect(addBody()['Photo Array']).toEqual([]);
  });

  it('shows a toast when the upload request itself fails', async () => {
    uploadReply = () => Promise.reject(new Error('network down'));
    renderForm();
    await screen.findByRole('heading', { name: /list your property with us/i });
    await act(async () => { await zones.list.onDrop([jpg('a.jpg')]); });
    expect(toast.error).toHaveBeenCalledWith('Upload failed: Please try again');
  });

  it('ignores an empty drop and drops after unmount', async () => {
    const { unmount } = renderForm();
    await screen.findByRole('heading', { name: /list your property with us/i });
    await act(async () => { await zones.list.onDrop([]); });
    expect(uploadCalls(fetchMock)).toHaveLength(0);
    unmount();
    await act(async () => { await zones.list.onDrop([jpg('a.jpg')]); });
    await act(async () => { await zones.array.onDrop([jpg('b.jpg')]); });
    expect(uploadCalls(fetchMock)).toHaveLength(0);
  });
});

describe('MyListing dropzone config', () => {
  it('accepts only the four image types up to 10 MiB and toasts on rejection', async () => {
    renderForm();
    await screen.findByRole('heading', { name: /list your property with us/i });
    for (const zone of [zones.list, zones.array]) {
      expect(Object.keys(zone.accept).sort()).toEqual(['image/gif', 'image/jpeg', 'image/png', 'image/webp']);
      expect(zone.maxSize).toBe(10 * 1024 * 1024);
      zone.onDropRejected();
    }
    expect(toast.error).toHaveBeenCalledTimes(2);
    expect(toast.error).toHaveBeenCalledWith('Only images up to 10 MB are allowed (jpeg, png, gif, webp)');
  });
});
