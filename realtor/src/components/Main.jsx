import React, { lazy, memo, Suspense, useEffect, useRef } from 'react';
import { Routes, Route, useLocation } from 'react-router';
import Home from './Home';
import { PageLoading } from './States';

import MyListing from './MyListing';
import MyListings from './MyListings';

// Most visitors land on the listings; a listing (with its photo carousel)
// and the search form load when they are opened.
const Listing = lazy(() => import('./Listing'));
const Search = lazy(() => import('./Search'));

const log = (message, data = {}) => {
  console.log(JSON.stringify({
    message,
    timestamp: new Date().toISOString(),
    ...data,
  }, null, 2));
};

const Main = memo(({ loggedIn, user, idToken }) => {
  const location = useLocation();
  const mainRef = useRef(null);
  const firstPage = useRef(true);
  log('Main rendered', { loggedIn, user });

  // A page opened from the bar starts at its top, and a screen reader or
  // keyboard starts there too, as after a page load.
  useEffect(() => {
    if (firstPage.current) {
      firstPage.current = false;
      return;
    }
    window.scrollTo(0, 0);
    mainRef.current?.focus({ preventScroll: true });
  }, [location.pathname]);
  
  // Create a stable key for MyListing to prevent unnecessary re-mounts
  const getMyListingKey = () => {
    const urlParams = new URLSearchParams(location.search);
    const mlsId = urlParams.get('MLS') || 'new';
    return `${user || 'anonymous'}-${mlsId}`;
  };
  
  return (
    <main id="main" tabIndex={-1} ref={mainRef}>
      <Suspense fallback={<PageLoading />}>
        <Routes>
          <Route 
            path='/realtor' 
            element={<Home loggedIn={loggedIn} user={user} />}
          />
          <Route 
            path='/realtor/search' 
            element={<Search loggedIn={loggedIn} user={user} />}
          />
          <Route 
            path='/realtor/new' 
            element={<MyListing key={getMyListingKey()} loggedIn={loggedIn} user={user} idToken={idToken} />}
          />
          <Route 
            path='/realtor/listing' 
            element={<Listing loggedIn={loggedIn} user={user} />}
          />
          <Route 
            path='/realtor/my-listings' 
            element={<MyListings loggedIn={loggedIn} user={user} idToken={idToken} />}
          />
          <Route 
            path='/realtor/my-listing' 
            element={<MyListing key={getMyListingKey()} loggedIn={loggedIn} user={user} idToken={idToken} />}
          />
        </Routes>
      </Suspense>
    </main>
  );
});

export default Main;
