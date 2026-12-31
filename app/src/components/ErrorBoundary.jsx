import React from 'react';
import StatusPage from './StatusPage.jsx';

// Last line of defence: an unexpected error while drawing a page shows a calm message with
// a way back, instead of a blank white screen.
export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error, info) {
    console.error('Room Booking page error', error, info && info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <StatusPage
        kind="crashed"
        actions={[
          { label: 'Reload', onClick: () => window.location.reload() },
          { label: 'Go to Today', onClick: () => { window.location.href = '/app/'; } },
        ]}
      />
    );
  }
}
