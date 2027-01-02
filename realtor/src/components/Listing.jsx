import React from "react";
import Card from 'react-bootstrap/Card';
import Carousel from 'react-bootstrap/Carousel';
import ListGroup from 'react-bootstrap/ListGroup';
import ListGroupItem from 'react-bootstrap/ListGroupItem';
import Tile from "./Tile";
import { LoadFailed } from "./States";
import { isStored, photoAt, photoSrcSet } from '../photo';

// the photo frame is the card's width: all of a phone, at most 960px
const PHOTO_SIZES = '(min-width: 1000px) 960px, 100vw';

// a scaled photo that fails falls back to the stored file once
const onPhotoError = (photo) => (event) => {
    const img = event.currentTarget;
    if (isStored(photo) && img.dataset.stored !== '1') {
        img.dataset.stored = '1';
        img.removeAttribute('srcset');
        img.src = photo;
    }
};

export default class Listing extends React.Component {

    constructor(props) {
        super(props);
        this.state = {
            MLS: "",
            card: null, // Initialize card to null for clarity
            unlisted: false, // The home was taken down or no longer exists
            // loading, ready, failed (the request did not work) or missing (no MLS in the address)
            status: 'loading'
        };
        this.load = this.load.bind(this);
    }

    componentDidMount() {
        this.load();
    }

    async load() {
        try {
            const search = window.location.search; // Use window.location instead of this.props.location
            const regex = /(?:\x3d)([^\x26]*)/i;
            const found = search.match(regex);

            if (!found || !found[1]) {
                console.error("No MLS ID found in URL");
                this.setState({ status: 'missing' });
                return;
            }

            this.setState({ status: 'loading' });
            const response = await fetch(`/listing/${found[1]}`);

            if (!response.ok) {
                console.error(`Fetch failed: ${response.status} ${response.statusText}`);
                this.setState({ status: 'failed' });
                return;
            }

            const data = await response.json();
            console.log("API response:", data);

            if (data && data.length > 0 && data[0]['deleted'] !== "true") {
                this.setState({ card: data[0], status: 'ready' });
            } else {
                this.setState({ unlisted: true, status: 'ready' });
            }
        } catch (error) {
            console.error("Error fetching listing:", error);
            this.setState({ status: 'failed' });
        }
    }

    render() {
        if (this.state.unlisted) {
            return (
                <div className="page">
                    <Card className="listing-card">
                        <Card.Body>
                            <Card.Title role="heading" aria-level={1}>This home isn't listed any more.</Card.Title>
                            <Card.Text>
                                <a href="/realtor/search">Back to the listings</a>
                            </Card.Text>
                        </Card.Body>
                    </Card>
                </div>
            );
        }

        const { card, status } = this.state;
        const photos = !(card == null) && Array.isArray(card['Photo Array']) ? card['Photo Array'] : [];
        var addr = null, desc1 = null, desc2 = null, price = null, 
            ago = null, listed = null, desc3 = null, d = new Date(0);

        if (!(card == null)) {
            const street = (card['Street2'] !== "*") ?
                        `${card['Street1']}, ${card['Street2']} | ` :
                        `${card['Street1']} | `;
            addr = street + 
                        `${card['City']}, ${card['State']} ` + 
                        `${card['Zip Code']}`; 
            desc1 = `Square Feet: ${card['Square Feet']} | ` + 
                        `Lot Size: ${card['Lot Size']}`;
            desc2 = `Beds: ${card['Bedrooms']} | ` + 
                        `Baths: ${card['Bathrooms']}`;
            const time = new Date().getTime();
            ago = Tile.timeDifference(time, card['Last Modified']);
            price = `Price: $${card['Sales Price']}`;
            d.setUTCSeconds(card['Date Listed']/1000);
            listed = `First Listed: ${d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}`;
            desc3 = `Garage Size: ${card['Garage Size']} | ` + 
                    `Neighborhood: ${card['Neighborhood']}`;
        }
        const loading = status === 'loading';
        const many = photos.length > 1;

        return (
            <div className="page">
                <p className="back-row"><a href="/realtor">All listings</a></p>
                {status === 'failed' && <LoadFailed what="This home" onRetry={this.load} />}
                {status === 'missing' && (
                    <div className="page-note" role="alert">
                        <p>This address does not name a home. <a href="/realtor/search">Search the listings</a> to pick one.</p>
                    </div>
                )}
                <Card className="listing-card" aria-busy={loading}>
                    <div className={`listing-photos${loading ? ' skeleton-photo' : ''}`}>
                        <Carousel className="listing-carousel" controls={many} indicators={many} interval={null}>
                            {photos.map((photo, i) => (
                                <Carousel.Item key={`${i}-${photo}`}>
                                    <img
                                        className="d-block w-100"
                                        src={photoAt(photo, 1200)}
                                        srcSet={photoSrcSet(photo)}
                                        sizes={isStored(photo) ? PHOTO_SIZES : undefined}
                                        width={1200}
                                        height={675}
                                        loading={i < 2 ? undefined : 'lazy'}
                                        fetchPriority={i === 0 ? 'high' : undefined}
                                        decoding="async"
                                        onError={onPhotoError(photo)}
                                        alt={`Photo ${i + 1} of ${photos.length}, ${card['Street1']}`}
                                    />
                                </Carousel.Item>
                            ))}
                        </Carousel>
                        {status === 'ready' && photos.length === 0 && <p className="listing-no-photos">No photos of this home yet.</p>}
                    </div>
                    <Card.Body>
                        {loading && <div aria-hidden="true"><div className="skeleton-line" /><div className="skeleton-line short" /></div>}
                        {addr && <Card.Title role="heading" aria-level={1}>{addr}</Card.Title>}
                        <Card.Text>
                            { card && card['Description']}
                        </Card.Text>
                    </Card.Body>
                    {loading && (
                        <ListGroup className="list-group-flush" aria-hidden="true">
                            {[0, 1, 2, 3, 4].map((i) => (
                                <ListGroupItem key={i}><div className="skeleton-line" /></ListGroupItem>
                            ))}
                        </ListGroup>
                    )}
                    {card && (
                        <ListGroup className="list-group-flush">
                            <ListGroupItem className="listing-price">{price}</ListGroupItem>
                            <ListGroupItem>{desc1}</ListGroupItem>
                            <ListGroupItem>{desc2}</ListGroupItem>
                            <ListGroupItem>{desc3}</ListGroupItem>
                            <ListGroupItem>{listed}</ListGroupItem>
                        </ListGroup>
                    )}
                    <Card.Footer>
                        <small className="text-muted">Last updated: {ago}</small>
                    </Card.Footer>
                </Card>
            </div>
        );
    }

}
