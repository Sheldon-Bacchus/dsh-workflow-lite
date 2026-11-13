import type { ComponentProps, ReactNode } from 'react'
import { ErrorBoundary } from './ErrorBoundary.tsx'
import { WorkflowView } from './WorkflowView.tsx'

type Props = ComponentProps<typeof WorkflowView>

/** 给工作流视图套错误边界：任何渲染期异常都显示成可读文本。 */
export function WorkflowViewSafe(props: Props): ReactNode {
  return (
    <ErrorBoundary>
      <WorkflowView {...props} />
    </ErrorBoundary>
  )
}
