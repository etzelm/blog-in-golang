import React, { useRef, useEffect, useState, useCallback, useMemo } from 'react';
import { useLocation, useParams } from 'react-router';
import Card from 'react-bootstrap/Card';
import Carousel from 'react-bootstrap/Carousel';
import Col from 'react-bootstrap/Col';
import Row from 'react-bootstrap/Row';
import Form from 'react-bootstrap/Form';
import Button from 'react-bootstrap/Button';
import { useDropzone } from 'react-dropzone';
import { v4 as uuid } from 'uuid';
import { toast } from 'react-toastify';
import { photoAt } from '../photo';

// Error Boundary Component
class MyListingErrorBoundary extends React.Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error: error.message };
  }

  componentDidCatch(error, errorInfo) {
    console.error('ErrorBoundary caught error:', {
      error: error.message,
      stack: error.stack,
      componentStack: errorInfo.componentStack,
      timestamp: new Date().toISOString(),
    });
  }

  render() {
    if (this.state.error) {
      return (
        <div>
          <h3>Error rendering MyListing: {this.state.error}</h3>
          <p>Check the console for details.</p>
        </div>
      );
    }
    return this.props.children;
  }
}

// Structured logging function
const log = (message, data = {}) => {
  console.log(JSON.stringify({
    message,
    timestamp: new Date().toISOString(),
    ...data,
  }, null, 2));
};

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const ACCEPTED_IMAGES = {
  'image/jpeg': [],
  'image/png': [],
  'image/gif': [],
  'image/webp': [],
};

const UPLOAD_ERRORS = {
  401: 'Please sign in again',
  413: 'Image too large (10 MB max)',
  415: 'That file is not an image',
  429: 'Too many uploads, please wait and try again',
};

const uploadImage = async (file, idToken) => {
  const body = new FormData();
  body.append('file', file);
  try {
    const response = await fetch('/upload/image', {
      method: 'POST',
      headers: { Authorization: `Bearer ${idToken}` },
      body,
    });
    if (response.status === 200) {
      const json = await response.json();
      return json.url;
    }
    toast.error(UPLOAD_ERRORS[response.status] || 'Upload failed: Please try again');
  } catch (error) {
    log('Upload error', { error: error.message });
    toast.error('Upload failed: Please try again');
  }
  return null;
};

const MyListing = ({ loggedIn, user, idToken }) => {
  const location = useLocation();
  const params = useParams();
  const instanceId = useMemo(() => Math.random().toString(36).substr(2, 9), []);
  const formRef = useRef(null);
  const isMountedRef = useRef(true);

  const [state, setState] = useState(() => {
    const search = location?.search || '';
    const urlParams = new URLSearchParams(search);
    const listingId = urlParams.get('MLS');
    const isCreateMode = !listingId;
    log('Initializing state', { isCreateMode, loggedIn, user, instanceId, listingId });
    return {
      card: null,
      loaded: false, // Always start as not loaded to ensure proper fetch
    };
  });

  // Guarded state setter
  const safeSetState = useCallback((updater) => {
    if (isMountedRef.current) {
      setState((prev) => {
        const newState = typeof updater === 'function' ? updater(prev) : updater;
        log('State updated', { instanceId, newState });
        return newState;
      });
    } else {
      log('Blocked state update after unmount', { instanceId });
    }
  }, [instanceId]);

  // Fetch listing data
  useEffect(() => {
    // Reset mounted ref on each effect run
    isMountedRef.current = true;
    
    const search = location?.search || '';
    const urlParams = new URLSearchParams(search);
    const listingId = urlParams.get('MLS');

    if (!listingId) {
      log('Create mode, no fetch needed', { instanceId });
      safeSetState((prev) => ({ ...prev, loaded: true }));
      return;
    }

    const abortController = new AbortController();

    const fetchListing = async () => {
      log('fetchListing started', { instanceId, listingId });
      try {
        // With the token the server says whether the listing is this user's
        // ("mine") and sends its real photo addresses, which a save keeps.
        const response = await fetch(`/listing/${listingId}`, {
          signal: abortController.signal,
          ...(idToken ? { headers: { Authorization: `Bearer ${idToken}` } } : {}),
        });
        log('fetchListing response', { instanceId, listingId, status: response.status, ok: response.ok });
        if (!response.ok) throw new Error(`Failed to fetch listing: ${response.status}`);
        const data = await response.json();
        
        // Handle different response formats
        let firstListing = null;
        if (Array.isArray(data)) {
          // If data is an array, find the listing with matching MLS
          firstListing = data.find(listing => listing && listing.MLS === listingId);
          if (!firstListing && data.length > 0) {
            firstListing = data[0]; // Fallback to first item
          }
        } else if (data && typeof data === 'object') {
          // If data is a single object, use it if MLS matches or as fallback
          firstListing = data.MLS === listingId ? data : data;
        }
        
        log('fetchListing data', {
          instanceId,
          listingId,
          isArray: Array.isArray(data),
          dataLength: Array.isArray(data) ? data.length : (data ? 1 : 0),
          firstItem: firstListing ? { 
            MLS: firstListing.MLS, 
            Street1: firstListing.Street1,
            'Photo Array': Array.isArray(firstListing['Photo Array']) ? firstListing['Photo Array'].length : (firstListing['Photo Array'] || 0)
          } : null,
          isValidListing: !!firstListing,
          mlsMatch: firstListing?.MLS === listingId,
        });
        
        // Check if we have valid listing data and component is still mounted
        if (firstListing && isMountedRef.current) {
          log('Setting listing data', { instanceId, listingId, mls: firstListing.MLS });
          safeSetState((prev) => ({ ...prev, card: firstListing, loaded: true }));
        } else {
          log('No valid listing data found or component unmounted', { 
            instanceId, 
            listingId, 
            hasListing: !!firstListing,
            isMounted: isMountedRef.current 
          });
          if (isMountedRef.current) {
            safeSetState((prev) => ({ ...prev, loaded: true }));
          }
        }
      } catch (error) {
        if (error.name === 'AbortError') {
          log('fetchListing aborted', { instanceId, listingId });
          return;
        }
        log('fetchListing error', { instanceId, listingId, error: error.message });
        if (isMountedRef.current) {
          safeSetState((prev) => ({ ...prev, loaded: true }));
        }
      }
    };

    fetchListing();

    return () => {
      log('Fetch effect cleanup', { instanceId });
      abortController.abort();
    };
  }, [location, instanceId, safeSetState, idToken]);

  // Log mount/unmount and prop changes
  useEffect(() => {
    log('Component mounted', {
      instanceId,
      isClient: typeof window !== 'undefined',
      loggedIn,
      user,
      location: location.pathname + location.search,
      params,
    });

    return () => {
      isMountedRef.current = false;
      log('Component unmounted', {
        instanceId,
        loggedIn,
        user,
        cardExists: !!state.card,
        loaded: state.loaded,
      });
    };
  }, []); // Only run on initial mount/unmount

  // Separate effect to track prop changes
  useEffect(() => {
    log('Props changed', {
      instanceId,
      loggedIn,
      user,
      location: location.pathname + location.search,
    });
  }, [loggedIn, user, location, instanceId]);

  const onSubmit = async (event) => {
    event.preventDefault();
    log('Form submission started', { instanceId });
    const { card } = state;
    const elements = formRef.current?.elements;
    if (!elements) {
      log('Form elements missing', { instanceId });
      toast.warning('Form error: Please try again');
      return;
    }

    const sanitizeInput = (value) => (typeof value === 'string' ? value.trim() : '');
    const time = new Date().getTime();
    const firstTime = card?.['Date Listed'] || time;
    const newUuid = card?.['MLS'] || uuid();
    const status = card?.['deleted'] || 'false';

    const json = {
      Bathrooms: sanitizeInput(elements.Bathrooms.value),
      Bedrooms: sanitizeInput(elements.Bedrooms.value),
      City: sanitizeInput(elements.City.value),
      'Date Listed': `${firstTime}`,
      deleted: status,
      Description: sanitizeInput(elements.Description.value),
      'Garage Size': sanitizeInput(elements.GarageSize.value),
      'Last Modified': `${time}`,
      'List Photo': card?.['List Photo'] || '',
      'Lot Size': sanitizeInput(elements.LotSize.value),
      MLS: newUuid,
      Neighborhood: sanitizeInput(elements.Neighborhood.value),
      'Photo Array': Array.isArray(card?.['Photo Array']) ? card['Photo Array'] : [],
      'Sales Price': sanitizeInput(elements.Price.value),
      'Square Feet': sanitizeInput(elements.SquareFeet.value),
      State: sanitizeInput(elements.State.value),
      Street1: sanitizeInput(elements.Address.value),
      Street2: sanitizeInput(elements.Address2.value) || '*',
      User: user || '',
      'Zip Code': sanitizeInput(elements.ZipCode.value),
    };

    const requiredFields = [
      'Bathrooms',
      'Bedrooms',
      'City',
      'Description',
      'Garage Size',
      'Lot Size',
      'Neighborhood',
      'Sales Price',
      'Square Feet',
      'State',
      'Street1',
      'Zip Code',
    ];
    for (const field of requiredFields) {
      if (!json[field]) {
        log('Missing required field', { instanceId, field });
        toast.warning(`Missing required field: Please fill in ${field}`);
        return;
      }
    }

    try {
      log('Submitting listing', { instanceId, mls: newUuid, user });
      const rawResponse = await fetch('/listings/add', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify(json),
      });
      if (rawResponse.status === 401) {
        toast.warning('Please sign in again');
        return;
      }
      if (rawResponse.status === 403) {
        toast.warning('You can only edit your own listings');
        return;
      }
      if (rawResponse.status === 429) {
        toast.warning('Too many requests, please wait and try again');
        return;
      }
      const responseData = await rawResponse.json();
      log('Submission response', { instanceId, responseData, status: rawResponse.status, ok: rawResponse.ok });
      if (rawResponse.ok) {
        toast.success('Success: Listing submitted');
        log('Submission successful', { instanceId, mls: newUuid });
      } else {
        throw new Error(`Failed to submit listing: ${rawResponse.status}`);
      }
    } catch (error) {
      log('Submission error', { instanceId, error: error.message });
      toast.warning('Submission failed: Please try again');
    }
  };

  // photos being uploaded now, said next to the drop areas
  const [uploading, setUploading] = useState(0);

  const onListDrop = useCallback(async (acceptedFiles) => {
    log('onListDrop triggered', { instanceId, fileCount: acceptedFiles.length });
    if (!isMountedRef.current) {
      log('Blocked onListDrop after unmount', { instanceId });
      return;
    }
    if (acceptedFiles.length > 0) {
      setUploading((n) => n + 1);
      const url = await uploadImage(acceptedFiles[0], idToken);
      setUploading((n) => n - 1);
      if (!url) return;
      safeSetState((prev) => {
        const newCard = prev.card ? { ...prev.card } : {};
        newCard['List Photo'] = url;
        return { ...prev, card: newCard };
      });
    }
  }, [idToken, instanceId, safeSetState]);

  const onArrayDrop = useCallback(async (acceptedFiles) => {
    log('onArrayDrop triggered', { instanceId, fileCount: acceptedFiles.length });
    if (!isMountedRef.current) {
      log('Blocked onArrayDrop after unmount', { instanceId });
      return;
    }
    for (const file of acceptedFiles) {
      setUploading((n) => n + 1);
      const url = await uploadImage(file, idToken);
      setUploading((n) => n - 1);
      if (!url) continue;
      safeSetState((prev) => {
        const newCard = prev.card ? { ...prev.card } : { 'Photo Array': [] };
        const photoArr = Array.isArray(newCard['Photo Array']) ? [...newCard['Photo Array']] : [];
        photoArr.push(url);
        newCard['Photo Array'] = photoArr;
        return { ...prev, card: newCard };
      });
    }
  }, [idToken, instanceId, safeSetState]);

  const onDropRejected = useCallback(() => {
    toast.error('Only images up to 10 MB are allowed (jpeg, png, gif, webp)');
  }, []);

  const onRemove = useCallback((photo) => {
    log('onRemove triggered', { instanceId, photo });
    if (!isMountedRef.current) {
      log('Blocked onRemove after unmount', { instanceId });
      return;
    }
    safeSetState((prev) => {
      const newCard = prev.card ? { ...prev.card } : { 'Photo Array': [] };
      const photoArr = Array.isArray(newCard['Photo Array']) ? [...newCard['Photo Array']] : [];
      const index = photoArr.indexOf(photo);
      if (index !== -1) {
        photoArr.splice(index, 1);
      }
      newCard['Photo Array'] = photoArr;
      return { ...prev, card: newCard };
    });
  }, [instanceId, safeSetState]);

  const { getRootProps: getListRootProps, getInputProps: getListInputProps } = useDropzone({
    onDrop: onListDrop,
    onDropRejected,
    accept: ACCEPTED_IMAGES,
    maxSize: MAX_IMAGE_BYTES,
    maxFiles: 1,
  });

  const { getRootProps: getArrayRootProps, getInputProps: getArrayInputProps } = useDropzone({
    onDrop: onArrayDrop,
    onDropRejected,
    accept: ACCEPTED_IMAGES,
    maxSize: MAX_IMAGE_BYTES,
  });

  log('Rendering MyListing', {
    instanceId,
    isClient: typeof window !== 'undefined',
    loggedIn,
    loaded: state.loaded,
    cardExists: !!state.card,
    photoArrayLength: state.card?.['Photo Array']?.length || 0,
    location: location.pathname + location.search,
    params,
  });

  const photos = Array.isArray(state.card?.['Photo Array']) 
    ? state.card['Photo Array'] 
    : (typeof state.card?.['Photo Array'] === 'number' && state.card['Photo Array'] > 0)
      ? Array.from({ length: state.card['Photo Array'] }, (_, i) => 
          `https://realtor-site-images.s3-us-west-1.amazonaws.com/media/${user}/photo${i + 1}.jpg`)
      : [];
  log('Carousel data', { instanceId, photoCount: photos.length, photos: photos.slice(0, 3) });

  if (!state.loaded) {
    log('Rendering loading state', { instanceId });
    return (
      <div className="page" aria-busy="true">
        <p className="page-note" role="status">Loading...</p>
      </div>
    );
  }

  if (!loggedIn) {
    log('Rendering not logged in state', { instanceId });
    return (
      <div className="page page-center">
        <h1 className="h3">Please sign in above to list your property.</h1>
        <p>Use the Sign in button at the top (in the menu on a phone). Only you can change the listings you add.</p>
      </div>
    );
  }

  if (state.card?.mine === false) {
    return (
      <div className="page page-center">
        <h1 className="h3">You can only edit your own listings.</h1>
        <p>If this one is yours, your sign-in may have run out: sign out and sign in again. <a href="/realtor/my-listings">See your listings</a></p>
      </div>
    );
  }

  const isClient = typeof window !== 'undefined';
  let carouselContent = <div>Carousel placeholder</div>;
  if (isClient) {
    carouselContent = (
      <Carousel className="listing-carousel" interval={null} controls={photos.length > 1} indicators={photos.length > 1}>
        {photos.map((photo, i) => (
          <Carousel.Item key={photo}>
            <img className="d-block w-100" src={photoAt(photo, 1200)} width={1200} height={675} decoding="async" alt={`Photo ${i + 1} of ${photos.length}`} />
            <Carousel.Caption>
              <Button variant="primary" onClick={() => onRemove(photo)} aria-label={`Remove photo ${i + 1}`}>
                Remove
              </Button>
            </Carousel.Caption>
          </Carousel.Item>
        ))}
      </Carousel>
    );
  }

  log('Rendering main content', { instanceId });
  return (
    <MyListingErrorBoundary>
      <div className="page">
        <header className="page-head">
          <h1>{!state.card ? 'List your property with us.' : 'Edit your listing'}</h1>
          <p className="page-lead">Every box is needed. Photos upload as soon as you drop them; Submit saves the listing.</p>
        </header>
        <Card className="listing-card">
          <div className={`listing-photos${photos.length ? '' : ' is-empty'}`}>{carouselContent}</div>
          <Card className="form-card">
            <Form ref={formRef} onSubmit={onSubmit}>
              <Form.Group controlId="formGridAddress1">
                <Form.Label>Address</Form.Label>
                <Form.Control type="text" name="Address" required defaultValue={state.card?.Street1 || ''} />
              </Form.Group>

              <Form.Group controlId="formGridAddress2">
                <Form.Label>Address 2</Form.Label>
                <Form.Control
                  type="text"
                  name="Address2"
                  defaultValue={state.card?.Street2 === '*' ? '' : state.card?.Street2 || ''}
                />
              </Form.Group>

              <Row>
                <Form.Group as={Col} controlId="formGridCity">
                  <Form.Label>City</Form.Label>
                  <Form.Control type="text" name="City" required defaultValue={state.card?.City || ''} />
                </Form.Group>

                <Form.Group as={Col} controlId="formGridState">
                  <Form.Label>State</Form.Label>
                  <Form.Control type="text" name="State" required defaultValue={state.card?.State || ''} />
                </Form.Group>

                <Form.Group as={Col} controlId="formGridZipCode">
                  <Form.Label>Zip Code</Form.Label>
                  <Form.Control type="text" name="ZipCode" required defaultValue={state.card?.['Zip Code'] || ''} />
                </Form.Group>
              </Row>

              <Row>
                <Form.Group as={Col} controlId="formGridPrice">
                  <Form.Label>Sales Price</Form.Label>
                  <Form.Control type="text" name="Price" required defaultValue={state.card?.['Sales Price'] || ''} />
                </Form.Group>

                <Form.Group as={Col} controlId="formGridNeighborhood">
                  <Form.Label>Neighborhood</Form.Label>
                  <Form.Control
                    type="text"
                    name="Neighborhood"
                    required
                    defaultValue={state.card?.Neighborhood || ''}
                  />
                </Form.Group>
              </Row>

              <Row>
                <Form.Group as={Col} controlId="formGridBedrooms">
                  <Form.Label>Bedrooms</Form.Label>
                  <Form.Control type="text" name="Bedrooms" required defaultValue={state.card?.Bedrooms || ''} />
                </Form.Group>

                <Form.Group as={Col} controlId="formGridBathrooms">
                  <Form.Label>Bathrooms</Form.Label>
                  <Form.Control type="text" name="Bathrooms" required defaultValue={state.card?.Bathrooms || ''} />
                </Form.Group>
              </Row>

              <Row>
                <Form.Group as={Col} controlId="formGridSquareFeet">
                  <Form.Label>Square Feet</Form.Label>
                  <Form.Control
                    type="text"
                    name="SquareFeet"
                    required
                    defaultValue={state.card?.['Square Feet'] || ''}
                  />
                </Form.Group>

                <Form.Group as={Col} controlId="formGridLotSize">
                  <Form.Label>Lot Size</Form.Label>
                  <Form.Control type="text" name="LotSize" required defaultValue={state.card?.['Lot Size'] || ''} />
                </Form.Group>

                <Form.Group as={Col} controlId="formGridGarageSize">
                  <Form.Label>Garage Size</Form.Label>
                  <Form.Control
                    type="text"
                    name="GarageSize"
                    required
                    defaultValue={state.card?.['Garage Size'] || ''}
                  />
                </Form.Group>
              </Row>

              <Form.Group controlId="formGridDescription">
                <Form.Label>Description</Form.Label>
                <Form.Control
                  as="textarea"
                  rows={3}
                  name="Description"
                  required
                  defaultValue={state.card?.Description || ''}
                />
              </Form.Group>

              {isClient && (
                <>
                  <div className="form-label" id="list-photo-label">List Photo (Only One Image Please)</div>
                  <div className="dropzone-row">
                    {state.card?.['List Photo'] && (
                      <img className="dropzone-preview" src={photoAt(state.card['List Photo'], 480)} alt="The list photo now" width={160} height={120} />
                    )}
                    <div {...getListRootProps({ className: 'dropzone', role: 'group', 'aria-labelledby': 'list-photo-label list-photo-hint' })}>
                      <input {...getListInputProps()} />
                      <p id="list-photo-hint">Drag 'n' drop a single image here, or click to select</p>
                    </div>
                  </div>

                  <div className="form-label" id="photo-array-label">Photo Array</div>
                  <div {...getArrayRootProps({ className: 'dropzone', role: 'group', 'aria-labelledby': 'photo-array-label photo-array-hint' })}>
                    <input {...getArrayInputProps()} />
                    <p id="photo-array-hint">Drag 'n' drop images here, or click to select</p>
                  </div>
                  <p className="upload-status" role="status">{uploading > 0 ? 'Uploading the photos…' : ''}</p>
                </>
              )}

              <div className="form-buttons">
                <Button variant="primary" type="submit" disabled={uploading > 0}>
                  Submit
                </Button>
              </div>
            </Form>
          </Card>
        </Card>
      </div>
    </MyListingErrorBoundary>
  );
};

export default MyListing;