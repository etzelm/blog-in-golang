import React from "react";
import Card from 'react-bootstrap/Card';
import Button from 'react-bootstrap/Button';
import { toast } from 'react-toastify';
import { isStored, photoAt, photoSrcSet } from '../photo';

// the deck shows 1 column on a phone, 2 from 768px, 3 from 992px, 4 from 1400px
const TILE_SIZES = '(min-width: 1400px) 25vw, (min-width: 992px) 33vw, (min-width: 768px) 50vw, 100vw';

export default class Tile extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      card: this.props.card || null,
      imageError: false,
      imageLoaded: false,
      // the scaled photo failed: try the stored one before giving up
      storedPhoto: false
    };
    this.onStateChange = this.onStateChange.bind(this);
    this.onImageError = this.onImageError.bind(this);
    this.onImageLoad = this.onImageLoad.bind(this);
  }

  static timeDifference(current, previous) {
    var msPerMinute = 60 * 1000;
    var msPerHour = msPerMinute * 60;
    var msPerDay = msPerHour * 24;
    var msPerMonth = msPerDay * 30;
    var msPerYear = msPerDay * 365;
    var elapsed = current - previous;

    if (elapsed < msPerMinute) {
      return Math.round(elapsed/1000) + ' seconds ago';   
    } else if (elapsed < msPerHour) {
      return Math.round(elapsed/msPerMinute) + ' minutes ago';   
    } else if (elapsed < msPerDay ) {
      return Math.round(elapsed/msPerHour ) + ' hours ago';   
    } else if (elapsed < msPerMonth) {
      return Math.round(elapsed/msPerDay) + ' days ago';   
    } else if (elapsed < msPerYear) {
      return Math.round(elapsed/msPerMonth) + ' months ago';   
    } else {
      return Math.round(elapsed/msPerYear ) + ' years ago';   
    }
  }

  async onStateChange(event) {
    event.preventDefault();
    console.log("submitted");

    var newCard = this.props.card;
    const previousDeleted = newCard['deleted'];
    if (this.props.card['deleted'] === "true") {
      newCard['deleted'] = "false";
    } else {
      newCard['deleted'] = "true";
    }

    const rawResponse = await fetch('/listings/add', {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.props.idToken}`
      },
      body: JSON.stringify(newCard)
    });
    if (!rawResponse.ok) {
      newCard['deleted'] = previousDeleted;
      toast.error(rawResponse.status === 401
        ? 'Please sign in again'
        : 'Could not update the listing. Please try again.');
      return;
    }
    const content = await rawResponse.json();

    console.log(content);

    this.setState({
      card: newCard,
    });
  }

  onImageError(event) {
    if (isStored(this.props.card['List Photo']) && !this.state.storedPhoto) {
      this.setState({ storedPhoto: true });
      return;
    }
    console.error("Image failed to load:", event.target.src);
    this.setState({ imageError: true });
  }

  onImageLoad(event) {
    console.log("Image loaded successfully:", event.target.src);
  }

  render() {
    const street = (this.props.card['Street2'] !== "*") ?
      `${this.props.card['Street1']}, ${this.props.card['Street2']} | ` :
      `${this.props.card['Street1']} | `;
    const addr = street + 
      `${this.props.card['City']}, ${this.props.card['State']} ` + 
      `${this.props.card['Zip Code']}`;
    const desc1 = `Beds: ${this.props.card['Bedrooms']} | ` + 
      `Baths: ${this.props.card['Bathrooms']}`; 
    const desc2 = `Square Feet: ${this.props.card['Square Feet']} | ` + 
      `Lot Size: ${this.props.card['Lot Size']}`;
    const time = new Date().getTime();
    const ago = Tile.timeDifference(time, this.props.card['Last Modified']);
    const price = `Price: $${this.props.card['Sales Price']}`;
    const photo = this.props.card['List Photo'];
    const scaled = !this.state.storedPhoto;

    return (
      <Card className="tile h-100">
        <a className="tile-link" href={"/realtor/listing?MLS=" + this.props.card['MLS']} data-testid={`tile-${this.props.card['MLS']}`}>
          <div className="tile-photo">
            {this.state.imageError ? (
              <div className="tile-photo-missing" style={{backgroundColor: '#f8f9fa', color: '#565e64'}}>
                Image failed to load
              </div>
            ) : (
              <Card.Img 
                variant="top" 
                src={scaled ? photoAt(photo, 800) : photo}
                srcSet={scaled ? photoSrcSet(photo) : undefined}
                sizes={scaled && isStored(photo) ? TILE_SIZES : undefined}
                width={800}
                height={600}
                decoding="async"
                fetchPriority={this.props.first ? 'high' : undefined}
                onError={this.onImageError}
                onLoad={this.onImageLoad}
                alt={`Property at ${this.props.card['Street1']}`}
              />
            )}
          </div>
          <Card.Body>
            <Card.Title role="heading" aria-level={2}>{addr}</Card.Title>
            <Card.Text className="tile-price">{price}</Card.Text>
            <Card.Text>{desc2}</Card.Text>
            <Card.Text>{desc1}</Card.Text>
          </Card.Body>
        </a>
        {this.props.user && (
          <div className="tile-actions">
            <Button variant="primary" href={"/realtor/my-listing?MLS=" + this.props.card['MLS']}>Edit Listing</Button>
            {this.state.card["deleted"] === "true" && (
              <Button variant="primary" onClick={this.onStateChange}>Publish Listing</Button>
            )}
            {this.state.card["deleted"] === "false" && (
              <Button variant="secondary" onClick={this.onStateChange}>Remove Listing</Button>
            )}
          </div>
        )}
        <Card.Footer>
          <small className="text-muted">Last updated: {ago}</small>
        </Card.Footer>
      </Card>
    );
  }
}
