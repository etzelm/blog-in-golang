import { GoogleLogin } from '@react-oauth/google';
import { Link } from 'react-router';
import { Nav, Navbar, NavDropdown, Container } from 'react-bootstrap';

// Pages of the demo open inside it (no reload); the blog and the site are
// other pages.
const NavBar = ({ loggedIn, user, onLoginSuccess, onLoginError, onSignOut, authLoading }) => {
  return (
    <Navbar collapseOnSelect expand="lg" bg="dark" variant="dark" fixed="top">
      <Container>
        <Navbar.Brand as={Link} to="/realtor">realtor webpage.</Navbar.Brand>
        <Navbar.Text className="demo-note">Demo site. These homes are made up.</Navbar.Text>
        <Navbar.Toggle aria-controls="responsive-navbar-nav" />
        <Navbar.Collapse id="responsive-navbar-nav">
          <Nav>
            <Nav.Link as={Link} to="/realtor/search" eventKey="search">Search Listings</Nav.Link>
            <Nav.Link as={Link} to="/realtor/new" eventKey="new">List Your Property</Nav.Link>
            <Nav.Link href="/article/3">Blog</Nav.Link>
            <Nav.Link href="/">Mitchell Etzel's site</Nav.Link>
          </Nav>
          <Nav className="ml-auto">
            {loggedIn ? (
              <NavDropdown title={user} id="collapsible-nav-dropdown">
                <NavDropdown.Item as={Link} to="/realtor/my-listings" eventKey="mine">View/Modify Listings</NavDropdown.Item>
                <NavDropdown.Item as="button" onClick={onSignOut} disabled={authLoading}>
                  {authLoading ? 'Signing Out...' : 'Sign Out'}
                </NavDropdown.Item>
              </NavDropdown>
            ) : (
              <div id="loginButton">
                <GoogleLogin
                  onSuccess={onLoginSuccess}
                  onError={onLoginError}
                  text="signin"
                  shape="rectangular"
                  theme="filled_blue"
                  size="medium"
                />
              </div>
            )}
          </Nav>
        </Navbar.Collapse>
      </Container>
    </Navbar>
  );
};

export default NavBar;
