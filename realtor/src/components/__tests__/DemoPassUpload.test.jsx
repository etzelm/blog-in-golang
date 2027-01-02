// The listing form while photos upload (demo pass, 2027-01).
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, act, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import '@testing-library/jest-dom';
import MyListing from '../MyListing';

vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }));

const zones = { list: null, array: null, rootArgs: [] };
vi.mock('react-dropzone', () => ({
  useDropzone: (options) => {
    if (options.maxFiles === 1) zones.list = options;
    else zones.array = options;
    return {
      getRootProps: (args) => { zones.rootArgs.push(args); return { ...args, tabIndex: 0 }; },
      getInputProps: () => ({}),
    };
  },
}));

const STORED = 'https://files.mitchelletzel.com/media/me@example.com/abc.jpg';
let fetchMock;
beforeEach(() => {
  zones.rootArgs = [];
  fetchMock = vi.fn();
  global.fetch = fetchMock;
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const renderForm = () => render(
  <MemoryRouter initialEntries={['/realtor/new']}>
    <Routes>
      <Route path="/realtor/new" element={<MyListing loggedIn user="me@example.com" idToken="tok" />} />
    </Routes>
  </MemoryRouter>
);

describe('listing form photos', () => {
  it('names each drop area for a screen reader', async () => {
    renderForm();
    await screen.findByRole('heading', { level: 1, name: /list your property/i });
    const groups = screen.getAllByRole('group');
    expect(groups.map((g) => g.textContent)).toEqual([
      expect.stringContaining('single image'),
      expect.stringContaining('images here'),
    ]);
    expect(groups[0]).toHaveAccessibleName("List Photo (Only One Image Please) Drag 'n' drop a single image here, or click to select");
    expect(groups[1]).toHaveAccessibleName("Photo Array Drag 'n' drop images here, or click to select");
  });

  it('says a photo is uploading, holds Submit until it is done, then shows the list photo', async () => {
    let answer;
    fetchMock.mockImplementation(() => new Promise((r) => { answer = r; }));
    renderForm();
    await screen.findByRole('heading', { level: 1, name: /list your property/i });
    expect(screen.queryByRole('img', { name: 'The list photo now' })).not.toBeInTheDocument();
    let drop;
    act(() => { drop = zones.list.onDrop([new File(['x'], 'a.jpg', { type: 'image/jpeg' })]); });
    expect(await screen.findByText('Uploading the photos…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /submit/i })).toBeDisabled();
    await act(async () => {
      answer({ ok: true, status: 200, json: () => Promise.resolve({ url: STORED }) });
      await drop;
    });
    await waitFor(() => expect(screen.queryByText('Uploading the photos…')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: /submit/i })).toBeEnabled();
    expect(screen.getByRole('img', { name: 'The list photo now' })).toHaveAttribute('src', `/realtor/photo?w=480&src=${encodeURIComponent(STORED)}`);
  });

  it('counts each photo of the array while it uploads', async () => {
    const answers = [];
    fetchMock.mockImplementation(() => new Promise((r) => { answers.push(r); }));
    renderForm();
    await screen.findByRole('heading', { level: 1, name: /list your property/i });
    let drop;
    act(() => { drop = zones.array.onDrop([new File(['x'], 'a.jpg', { type: 'image/jpeg' }), new File(['y'], 'b.jpg', { type: 'image/jpeg' })]); });
    expect(await screen.findByText('Uploading the photos…')).toBeInTheDocument();
    await act(async () => { answers[0]({ ok: false, status: 415, json: () => Promise.resolve({}) }); });
    await waitFor(() => expect(answers).toHaveLength(2));
    expect(screen.getByText('Uploading the photos…')).toBeInTheDocument();
    await act(async () => {
      answers[1]({ ok: true, status: 200, json: () => Promise.resolve({ url: STORED }) });
      await drop;
    });
    await waitFor(() => expect(screen.queryByText('Uploading the photos…')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Remove photo 1' })).toBeInTheDocument();
  });
});
