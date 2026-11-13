import { Component, type ErrorInfo, type ReactNode } from 'react'

interface ErrorBoundaryState {
  error: Error | null
  info: string
}

/** 画布顶层错误边界：渲染期异常直接显示消息与栈，不再白屏。 */
export class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null, info: '' }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error, info: '' }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    this.setState({ error, info: info.componentStack ?? '' })
  }

  render(): ReactNode {
    if (this.state.error !== null) {
      return (
        <div
          style={{
            padding: 16,
            fontFamily: 'monospace',
            fontSize: 12,
            whiteSpace: 'pre-wrap',
            overflow: 'auto',
          }}
        >
          <b>画布出错：</b>
          {this.state.error.message}
          {'\n\n'}
          {this.state.info}
          {'\n\n'}
          {this.state.error.stack}
        </div>
      )
    }
    return this.props.children
  }
}
