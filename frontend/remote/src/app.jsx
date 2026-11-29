import React, { Component, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { INITIAL_CONFIG } from "./api.js";
import { HostStudio } from "./components/HostStudio.jsx";
import { GuestCameraApp } from "./components/GuestCameraApp.jsx";
import { ReonicMark } from "./icons.jsx";

class RemoteErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="guest-shell guest-center">
          <div className="guest-card guest-error-card">
            <div className="guest-brand-row">
              <ReonicMark size={30} variant="dark" />
              <span className="guest-brand-title">Reonic</span>
            </div>
            <h1>Something went wrong</h1>
            <p className="guest-muted">
              {this.state.error?.message || "An unexpected display error occurred."}
            </p>
            <button
              type="button"
              className="btn-primary guest-full-btn"
              onClick={() => window.location.reload()}
            >
              Reload Page
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function AppRoot() {
  const isGuest = INITIAL_CONFIG.mode === "guest";

  useEffect(() => {
    document.title = isGuest
      ? "Reonic · Live Video Inspection"
      : "Reonic · Remote Video Call Studio";
  }, [isGuest]);

  return (
    <RemoteErrorBoundary>
      {isGuest ? <GuestCameraApp /> : <HostStudio />}
    </RemoteErrorBoundary>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<AppRoot />);
}
