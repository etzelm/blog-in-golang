import React from "react";
import TileDeck from "./TileDeck";
import { ListingsLoading, LoadFailed } from "./States";

export default class Home extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      cards: [],
      // loading, ready or failed
      status: 'loading'
    };
    this.load = this.load.bind(this);
  }

  componentDidMount() {
    this.load();
  }

  async load() {
    this.setState({ status: 'loading' });
    try {
      const response = await fetch('/listings');
      if (!response.ok) {
        throw new Error(`Failed to fetch listings: ${response.status}`);
      }
      const data = await response.json();
      console.log('Raw data:', data);

      // Filter non-deleted listings and deduplicate by MLS
      const listings = data.filter(card => card && card.deleted === "false");
      const uniqueListings = Array.from(
        new Map(listings.map(item => [item.MLS, item])).values()
      );
      console.log('Filtered listings:', uniqueListings.map(l => ({ MLS: l.MLS, deleted: l.deleted })));
      this.setState({ cards: uniqueListings, status: 'ready' });
    } catch (error) {
      console.error('Error fetching listings:', error);
      this.setState({ cards: [], status: 'failed' });
    }
  }

  render() {
    const { cards, status } = this.state;
    const count = cards.length === 1 ? '1 home' : `${cards.length} homes`;
    return (
      <div className="page">
        <header className="page-head">
          <h1>Listings</h1>
          <p className="page-lead">
            A made-up market in Bend, Oregon. Open a home to see its photos,
            or <a href="/realtor/search">search by city, size and rooms</a>.
          </p>
          <p className="page-count" role="status">
            {status === 'ready' && cards.length > 0 ? `${count} for sale, newest first.` : ''}
          </p>
        </header>
        {status === 'loading' && <ListingsLoading />}
        {status === 'failed' && <LoadFailed what="The listings" onRetry={this.load} />}
        {status === 'ready' && cards.length === 0 && (
          <div className="page-note">
            <p>No homes are listed right now.</p>
            <p><a href="/realtor/new">List your property</a> to be the first.</p>
          </div>
        )}
        <TileDeck cards={cards} />
      </div>
    );
  }
}
