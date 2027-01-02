import React, { useCallback, useEffect } from "react";
import TileDeck from "./TileDeck";
import { ListingsLoading, LoadFailed } from "./States";

const MyListings = (props) => {
  const [cards, setCards] = React.useState([]);
  // loading, ready or failed
  const [status, setStatus] = React.useState('loading');

  const fetchMyListings = useCallback(async () => {
    if (props.loggedIn && props.user) {
      setStatus('loading');
      try {
        const response = await fetch('/listings');
        if (response.ok === false) throw new Error(`Failed to fetch listings: ${response.status}`);
        const data = await response.json();

        const myListings = data.filter(card => card.User === props.user);
        setCards(myListings);
        setStatus('ready');
      } catch (error) {
        console.error('Error fetching listings:', error);
        setStatus('failed');
      }
    }
  }, [props.loggedIn, props.user]);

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
