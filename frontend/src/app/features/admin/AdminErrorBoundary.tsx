import { Component, ErrorInfo, ReactNode } from "react";

/**
 * AdminErrorBoundary — stops a single render throw from white-screening the
 * entire /admin portal. Without this, any unguarded access (e.g. a claim whose
 * API payload is shaped differently than a page expects) unmounts the whole
 * React tree and leaves a blank page with no clue as to what failed.
 *
 * Instead we catch the error, show it (message + stack) so it can be diagnosed
 * on the spot, and offer a way back. `resetKey` lets a parent force a remount
 * after navigating away from the offending page.
 */
interface Props {
  children: ReactNode;
  resetKey?: string | number;
  onReset?: () => void;
}
interface State {
  error: Error | null;
}

export class AdminErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Surface in the console for the full component stack too.
    // eslint-disable-next-line no-console
    console.error("[AdminErrorBoundary] caught render error:", error, info.componentStack);
  }

  componentDidUpdate(prev: Props) {
    // When the parent changes resetKey (e.g. user navigates to another page),
    // clear the error so the new page gets a fresh mount.
    if (prev.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div
        style={{
          minHeight: "100vh",
          background: "#faf6ef",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "40px",
          fontFamily: "'Inter', system-ui, sans-serif",
        }}
      >
        <div
          style={{
            maxWidth: "760px",
            width: "100%",
            background: "#fff",
            border: "1px solid #f5b5b5",
            borderRadius: "16px",
            boxShadow: "0 12px 32px rgba(35,35,35,0.10)",
            padding: "28px 30px",
          }}
        >
          <div style={{ fontSize: "13px", fontWeight: 700, color: "#b91c1c", letterSpacing: "0.06em", textTransform: "uppercase", marginBottom: "8px" }}>
            This admin page hit an error
          </div>
          <div style={{ fontSize: "18px", fontWeight: 700, color: "#232323", marginBottom: "14px" }}>
            {error.message || String(error)}
          </div>
          <pre
            style={{
              background: "#1e1e1e",
              color: "#e6e6e6",
              fontSize: "11.5px",
              lineHeight: 1.55,
              padding: "14px 16px",
              borderRadius: "10px",
              overflow: "auto",
              maxHeight: "280px",
              margin: "0 0 18px",
            }}
          >
            {error.stack || "(no stack)"}
          </pre>
          <div style={{ display: "flex", gap: "10px" }}>
            <button
              onClick={() => {
                this.setState({ error: null });
                this.props.onReset?.();
              }}
              style={{ background: "#232323", color: "#fff", border: "none", borderRadius: "999px", padding: "9px 18px", fontSize: "13px", fontWeight: 700, cursor: "pointer" }}
            >
              Back to overview
            </button>
            <button
              onClick={() => window.location.reload()}
              style={{ background: "#efe8dc", color: "#232323", border: "1px solid #eae0d2", borderRadius: "999px", padding: "9px 18px", fontSize: "13px", fontWeight: 700, cursor: "pointer" }}
            >
              Reload
            </button>
          </div>
        </div>
      </div>
    );
  }
}
