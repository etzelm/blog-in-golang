import React from 'react';
import { Row, Col } from 'react-bootstrap';
import Tile from './Tile';

const TileDeck = ({ cards, user, idToken }) => {
  if (!Array.isArray(cards) || cards.length === 0) {
    return <div data-testid="tile-deck" className="tile-deck" />;
  }

  // Last Modified is stored as milliseconds in a string ("1589161257428"),
  // which new Date() cannot read as it is
  const when = (v) => new Date(/^\d+$/.test(String(v).trim()) ? Number(v) : v);
  const sortedCards = [...cards].sort((a, b) => {
    const dateA = when(a['Last Modified']);
    const dateB = when(b['Last Modified']);
    if (isNaN(dateA.getTime())) return 1;
    if (isNaN(dateB.getTime())) return -1;
    return dateB - dateA;
  });

  return (
    <div data-testid="tile-deck" className="tile-deck">
      <Row className="g-4" xs={1} md={2} lg={3} xxl={4}>
        {sortedCards.map((card, i) => (
          <Col key={card.MLS} className="mb-4">
            <Tile card={card} user={user} idToken={idToken} first={i === 0} />
          </Col>
        ))}
      </Row>
    </div>
  );
};

export default TileDeck;
