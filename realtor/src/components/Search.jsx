import React from "react";
import Card from 'react-bootstrap/Card';
import Col from 'react-bootstrap/Col';
import Form from 'react-bootstrap/Form';
import Row from 'react-bootstrap/Row';
import Button from 'react-bootstrap/Button';
import TileDeck from "./TileDeck";
import { ListingsLoading, LoadFailed } from "./States";

export default class Search extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            loggedIn: props.loggedIn || null,
            user: props.user || null,
            cards: [],
            orgCards: [],
            noResults: false,
            // loading, ready or failed
            status: 'loading',
            // how many homes the last search found (null before one)
            found: null
        };
        
        // Create refs
        this.cityRef = React.createRef();
        this.stateRef = React.createRef();
        this.zipCodeRef = React.createRef();
        this.bedroomsRef = React.createRef();
        this.bathroomsRef = React.createRef();
        this.mlsRef = React.createRef();
        this.squareFeetRef = React.createRef();
        this.load = this.load.bind(this);
    }

    componentDidMount() {
        this.load();
    }

    async load() {
        this.setState({ status: 'loading' });
        try {
            const response = await fetch('/listings');
            if (response.ok === false) throw new Error(`Failed to fetch listings: ${response.status}`);
            const data = await response.json();
            console.log('Raw API response:', data);
            const listings = data.filter(card => card.deleted === "false" || card.deleted === false);
            const excludedListings = data.filter(card => !(card.deleted === "false" || card.deleted === false));
            console.log('Filtered listings (deleted=false):', listings);
            console.log('Excluded listings (deleted=true):', excludedListings);
            this.setState({ 
                cards: listings,
                orgCards: listings,
                status: 'ready'
            });
        } catch (error) {
            console.error("Error fetching listings:", error);
            this.setState({ status: 'failed' });
        }
    }

    onSubmit = async (event) => {
        event.preventDefault();
        const { orgCards } = this.state;

        // Get filter values and normalize them
        const filters = {
            City: this.cityRef.current?.value?.trim().toLowerCase() || null,
            State: this.stateRef.current?.value?.trim().toLowerCase() || null,
            "Zip Code": this.zipCodeRef.current?.value?.trim() || null,
            Bedrooms: this.bedroomsRef.current?.value ? Number(this.bedroomsRef.current.value) : null,
            Bathrooms: this.bathroomsRef.current?.value ? Number(this.bathroomsRef.current.value) : null,
            MLS: this.mlsRef.current?.value?.trim() || null,
            "Square Feet": this.squareFeetRef.current?.value ? Number(this.squareFeetRef.current.value) : null,
        };

        console.log('Filter values:', filters);

        // Filter cards based on provided values
        const filteredCards = orgCards.filter((card, index) => {
            const result = Object.keys(filters).every((field) => {
                // Skip if filter value is empty or null
                if (!filters[field]) return true;

                // Normalize card data for comparison
                let cardValue = card[field];
                let filterValue = filters[field];

                // Handle string fields (City, State, MLS)
                if (['City', 'State', 'MLS'].includes(field)) {
                    cardValue = cardValue ? String(cardValue).toLowerCase() : '';
                    filterValue = String(filterValue).toLowerCase();
                }

                // Handle Zip Code (strip extra characters like - for ZIP+4)
                if (field === 'Zip Code') {
                    cardValue = cardValue ? String(cardValue).replace(/[^0-9]/g, '') : '';
                    filterValue = String(filterValue).replace(/[^0-9]/g, '');
                }

                // Handle numeric fields (Bedrooms, Bathrooms, Square Feet). A size is
                // stored as people write it, "1200 sqft" or "1,200".
                if (['Bedrooms', 'Bathrooms', 'Square Feet'].includes(field)) {
                    cardValue = cardValue ? parseFloat(String(cardValue).replace(/,/g, '')) : null;
                    filterValue = Number(filterValue);
                }

                const match = cardValue === filterValue;
                if (!match) {
                    console.log(`Card ${index} failed filter: ${field} (card: ${cardValue}, filter: ${filterValue})`);
                }
                return match;
            });

            return result;
        });

        console.log('Filtered cards:', filteredCards);
        this.setState({ 
            cards: filteredCards,
            noResults: filteredCards.length === 0,
            found: filteredCards.length
        });
    }

    resetForm = () => {
        // Clear form inputs
        this.cityRef.current.value = '';
        this.stateRef.current.value = '';
        this.zipCodeRef.current.value = '';
        this.bedroomsRef.current.value = '';
        this.bathroomsRef.current.value = '';
        this.mlsRef.current.value = '';
        this.squareFeetRef.current.value = '';
        // Restore original cards
        this.setState({ 
            cards: this.state.orgCards,
            noResults: false,
            found: null
        });
        console.log('Form reset, restored original cards');
    }

    render() {
        const { found, noResults, status } = this.state;
        return (
            <div className="page">
                <header className="page-head">
                    <h1>Search Listings</h1>
                    <p className="page-lead">Fill in any of the boxes; a home has to match all of them.</p>
                </header>
                <Card className="search-card">
                    <Form onSubmit={this.onSubmit}>
                        <Row className="mb-3">
                            <Form.Group as={Col} xs={12} sm={4} controlId="formGridCity">
                                <Form.Label>City</Form.Label>
                                <Form.Control type="text" ref={this.cityRef} autoComplete="address-level2" />
                            </Form.Group>

                            <Form.Group as={Col} xs={6} sm={4} controlId="formGridState">
                                <Form.Label>State</Form.Label>
                                <Form.Control type="text" ref={this.stateRef} autoComplete="address-level1" />
                            </Form.Group>

                            <Form.Group as={Col} xs={6} sm={4} controlId="formGridZip">
                                <Form.Label>Zip Code</Form.Label>
                                <Form.Control type="text" inputMode="numeric" ref={this.zipCodeRef} autoComplete="postal-code" />
                            </Form.Group>
                        </Row>

                        <Row className="mb-3">
                            <Form.Group as={Col} controlId="formGridBedrooms">
                                <Form.Label>Bedrooms</Form.Label>
                                <Form.Control type="number" min="0" ref={this.bedroomsRef} />
                            </Form.Group>

                            <Form.Group as={Col} controlId="formGridBathrooms">
                                <Form.Label>Bathrooms</Form.Label>
                                <Form.Control type="number" min="0" step="any" ref={this.bathroomsRef} />
                            </Form.Group>
                        </Row>

                        <Row className="mb-3">
                            <Form.Group as={Col} controlId="formGridMLS">
                                <Form.Label>MLS</Form.Label>
                                <Form.Control type="text" ref={this.mlsRef} />
                            </Form.Group>

                            <Form.Group as={Col} controlId="formGridSquareFeet">
                                <Form.Label>Square Feet</Form.Label>
                                <Form.Control type="number" min="0" ref={this.squareFeetRef} />
                            </Form.Group>
                        </Row>

                        <div className="form-buttons">
                            <Button variant="primary" type="submit">
                                Submit
                            </Button>
                            <Button variant="secondary" onClick={this.resetForm}>
                                Reset
                            </Button>
                        </div>
                    </Form>
                </Card>
                <div className="search-result" role="status">
                    {noResults && (
                        <p className="page-note">No listings match your criteria.</p>
                    )}
                    {!noResults && found !== null && (
                        <p className="page-count">{found === 1 ? '1 home matches.' : `${found} homes match.`}</p>
                    )}
                </div>
                {status === 'loading' && <ListingsLoading />}
                {status === 'failed' && <LoadFailed what="The listings" onRetry={this.load} />}
                <TileDeck cards={this.state.cards} />
            </div>
        );
    }
}
