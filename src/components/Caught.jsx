import { Component } from 'react';

/** A screen that does not open shows this, and the rest of the app stays. */
export class Caught extends Component {
  state = { bad: false };
  static getDerivedStateFromError() { return { bad: true }; }
  componentDidUpdate(prev) { if (this.state.bad && prev.at !== this.props.at) this.setState({ bad: false }); }
  render() {
    if (!this.state.bad) return this.props.children;
    return <div className="caught" role="alert"><p>This screen did not open.</p>
      <button type="button" className="btn-primary" onClick={() => window.location.reload()}>Open the app again</button></div>;
  }
}
