import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import './index.css'
import { SchemaProvider } from './contexts/SchemaContext.jsx'
import AuthGate from './components/AuthGate.jsx'

class AppErrorBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }
  static getDerivedStateFromError(error) {
    return { error }
  }
  componentDidCatch(error) {
    console.error('PLC Schema App Error:', error)
  }
  render() {
    if (this.state.error) {
      return (
        <div style={{
          background: 'var(--bg-main, #0d1117)',
          color: 'var(--text-main, #e2e8f0)',
          height: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontFamily: "'Inter', system-ui, sans-serif",
          padding: 40,
          flexDirection: 'column',
          gap: 20
        }}>
          <div style={{
            background: 'var(--bg-panel, #161b24)',
            border: '1px solid var(--accent-red, #ef4444)',
            borderRadius: 12,
            padding: 32,
            maxWidth: 500,
            width: '100%'
          }}>
            <h1 style={{ fontSize: 18, fontWeight: 700, marginBottom: 12, color: 'var(--accent-red, #fca5a5)' }}>
              Something went wrong
            </h1>
            <p style={{ fontSize: 13, color: 'var(--text-muted, #94a3b8)', marginBottom: 20, lineHeight: 1.5 }}>
              The app encountered an unexpected error. Try again keeps your work. Reset clears everything this app has saved in this browser.
            </p>
            <p style={{ fontSize: 12, color: 'var(--text-dim, #64748b)', marginBottom: 20, fontFamily: "'Fira Code', monospace" }}>
              {this.state.error.message}
            </p>
            <button
              onClick={() => {
                localStorage.clear()
                window.location.reload()
              }}
              style={{
                background: 'var(--accent-red)',
                border: 'none',
                borderRadius: 6,
                padding: '10px 20px',
                color: '#fff',
                fontSize: 13,
                cursor: 'pointer',
                fontWeight: 600
              }}
            >
              Reset &amp; Reload
            </button>
            &nbsp;
            <button
              onClick={() => window.location.reload()}
              style={{
                background: 'var(--bg-surface)',
                border: '1px solid var(--border-color)',
                borderRadius: 6,
                padding: '10px 20px',
                color: 'var(--text-main)',
                fontSize: 13,
                cursor: 'pointer',
                fontWeight: 600
              }}
            >
              Try Again
            </button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <AuthGate>
        <SchemaProvider>
          <App />
        </SchemaProvider>
      </AuthGate>
    </AppErrorBoundary>
  </React.StrictMode>,
)