import React from 'react';

// Placeholder tiles while the listings load, the shape of the real ones so
// the page does not jump when they arrive.
export const ListingsLoading = ({ count = 3 }) => (
  <div className="tile-deck" aria-busy="true">
    <p className="visually-hidden" role="status">Loading the listings…</p>
    <div className="skeleton-row" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <div className="skeleton-tile" key={i}>
          <div className="skeleton-photo" />
          <div className="skeleton-line" />
          <div className="skeleton-line short" />
        </div>
      ))}
    </div>
  </div>
);

// A request that failed: say so in words and offer to try again.
export const LoadFailed = ({ what, onRetry }) => (
  <div className="page-note load-failed" role="alert">
    <p>{what} could not be loaded. Check your connection and try again.</p>
    {onRetry && (
      <button type="button" className="btn btn-primary" onClick={onRetry}>Try again</button>
    )}
  </div>
);

// Shown while the code for a page loads.
export const PageLoading = () => (
  <div className="page" aria-busy="true">
    <p className="page-note" role="status">Loading…</p>
  </div>
);
