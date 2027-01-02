import React, { useCallback, useEffect } from "react";
import TileDeck from "./TileDeck";
import { ListingsLoading, LoadFailed } from "./States";

const MyListings = (props) => {
  const [cards, setCards] = React.useState([]);
  // loading, ready, signin (the server did not take the sign-in) or failed
  const [status, setStatus] = React.useState('loading');

  // The server picks the signed-in user's listings from the Google token;
  // public reads carry no owner.
  const fetchMyListings = useCallback(async () => {
    if (props.loggedIn && props.user) {
      // a session saved before sign-in kept its token has none to send
      if (!props.idToken) {
        setStatus('signin');
        return;
      }
      setStatus('loading');
      try {
        const response = await fetch('/listings/mine', {
          headers: { Authorization: `Bearer ${props.idToken}` },
        });
        if (response.status === 401) {
          setCards([]);
          setStatus('signin');
          return;
        }
        if (response.ok === false) throw new Error(`Failed to fetch listings: ${response.status}`);
        const data = await response.json();
        setCards(Array.isArray(data) ? data : []);
        setStatus('ready');
      } catch (error) {
        console.error('Error fetching listings:', error);
        setStatus('failed');
      }
    }
  }, [props.loggedIn, props.user, props.idToken]);

  useEffect(() => {
    fetchMyListings();
  }, [fetchMyListings]);

  if (!props.loggedIn) {
    return (
      <div className="page page-center">
        <h1 className="h3">Please sign in above to see your listed properties.</h1>
        <p>Use the Sign in button at the top (in the menu on a phone) to edit or take down the homes you listed.</p>
      </div>
    );
  }

  if (status === 'signin') {
    return (
      <div className="page page-center">
        <h1 className="h3">Please sign in again to see your listed properties.</h1>
        <p>Your sign-in has run out. Sign out and sign in again at the top (in the menu on a phone).</p>
      </div>
    );
  }

  return (
    <div className="page">
      {status === 'ready' && cards.length === 0 ? (
        <div className="page-center">
          <h1 className="h3">You have no properties listed with us.</h1>
          <p><a href="/realtor/new">List your property</a></p>
        </div>
      ) : (
        <header className="page-head">
          <h1>Your listings</h1>
          <p className="page-lead">Edit a home, or take it off the market and put it back.</p>
        </header>
      )}
      {status === 'loading' && <ListingsLoading count={2} />}
      {status === 'failed' && <LoadFailed what="Your listings" onRetry={fetchMyListings} />}
      {cards.length > 0 && <TileDeck cards={cards} user={props.user} idToken={props.idToken} />}
    </div>
  );
};

export default MyListings;
