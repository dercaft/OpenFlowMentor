# Opening a Web Page

## User
What happens after entering https://learn.example.org in a browser?

## Assistant
The browser parses the URL and uses DNS to find an address for the host name. A resolver may answer from cache, or query another DNS server when the cached record has expired.

## User
What happens before the browser sends a request?

## Assistant
The browser establishes a TLS connection and checks the server certificate. It then sends an HTTP request over that connection and reads the response status, headers and body.

## User
How does the page appear?

## Assistant
The browser parses the returned HTML, loads referenced styles and scripts, and builds the page for display. The request, response and rendering steps may overlap while the page loads.
