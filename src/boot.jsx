import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import './index.css'
import './styles/utilities.css'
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
        <div className="u-background-var-bg-main-x0d1117 u-color-var-text-main-xe2e8f0 u-height-100vh u-display-flex u-align-items-center u-justify-content-center u-font-family-inter-system-ui-sans-serif u-padding-40px u-flex-direction-column u-gap-20px">
          <div className="u-background-var-bg-panel-x161b24 u-border-1px-solid-var-accent-red-xef4444 u-border-radius-12px u-padding-32px u-max-width-500px u-width-100pct">
            <h1 className="u-font-size-18px u-font-weight-700 u-margin-bottom-12px u-color-var-accent-red-xfca5a5">
              Something went wrong
            </h1>
            <p className="u-font-size-13px u-color-var-text-muted-x94a3b8 u-margin-bottom-20px u-line-height-1p5">
              The app encountered an unexpected error. Try again keeps your work. Reset clears everything this app has saved in this browser.
            </p>
            <p className="u-font-size-12px u-color-var-text-dim-x64748b u-margin-bottom-20px u-font-family-fira-code-monospace">
              {this.state.error.message}
            </p>
            <button
              onClick={() => {
                localStorage.clear()
                window.location.reload()
              }}
              className="u-background-accent-red u-border-none u-border-radius-6px u-padding-10px-20px u-color-xfff u-font-size-13px u-cursor-pointer u-font-weight-600"
            >
              Reset &amp; Reload
            </button>
            &nbsp;
            <button
              onClick={() => window.location.reload()}
              className="u-background-bg-surface u-border-1px-solid-border-color u-border-radius-6px u-padding-10px-20px u-color-text-main u-font-size-13px u-cursor-pointer u-font-weight-600"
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