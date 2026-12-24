/**
 * dsh-workflow-lite — 全局待决定提示：应用内任何视图、选中对象或右栏状态下都能看到的失败决策浮层。
 *
 * 它挂在应用外壳的 `shell.overlay` 槽位上，不依赖工作流视图（RunView/Overview）是否渲染：
 * 定时从 `run/list` 找出处于待决定态的实例，再用 `run/load` 读状态，用与总览相同的
 * `pendingFailureDecisions` 口径列出待决定失败；点击按钮与总览共用 `run/decide`。
 * 页面重新聚焦/回到前台时立即刷新，不等定时轮询。
 *
 * @module @xiaoso/dsh-workflow-lite/client/ui/run/RunDecisionsGlobal
 */

import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  DECISION_CHOICES,
  type DecisionChoice,
  type InstanceView,
} from '../../../shared/runState.ts'
import type { LocaleKey, NS } from '../../i18n.ts'
import { errorCode, errorMessage, type WorkflowLiteRpc } from '../../rpc.ts'
import { cx } from '../kit/cx.ts'
import { globalCardsOf } from './globalCards.ts'
import { createGlobalPoll, type GlobalPoll } from './globalPoll.ts'
import css from './runDecisionsGlobal.module.css'

/** 挂在 `shell.overlay` 槽位上的注入面。 */
export interface RunDecisionsGlobalInjected {
  rpc: WorkflowLiteRpc
}

/** 槽位给这个组件的 props。 */
export type RunDecisionsGlobalProps = PropsLocale<typeof NS> & RunDecisionsGlobalInjected

const DECISION_TEXT: Record<DecisionChoice, LocaleKey> = {
  continue: 'run.decision.continue',
  retry: 'run.decision.retry',
  stop: 'run.decision.stop',
}

/** 提交反馈保留多久。 */
const FLASH_MS = 6000

/**
 * 全局待决定提示：有待决定失败或提交反馈时显示在右上角，其余时候不渲染。
 * @param props - 槽位给的注入面（RPC）与词典。
 * @returns 浮层，或 null。
 */
export function RunDecisionsGlobal(props: RunDecisionsGlobalProps): ReactNode {
  const { rpc, t } = props
  const [views, setViews] = useState<Record<string, InstanceView>>({})
  const [deciding, setDeciding] = useState<string | null>(null)
  const [flash, setFlash] = useState<{ tone: 'ok' | 'error'; text: string; at: number } | null>(
    null,
  )
  const mountedRef = useRef(true)
  const pollRef = useRef<GlobalPoll | null>(null)
  const decidingRef = useRef<string | null>(null)

  // 刷新调度交给控制器：首次立即刷新；周期轮询只在页面可见时跑；
  // 窗口重新聚焦、页面回到前台、任意界面提交决定后都立即刷新，不等周期。
  useEffect(() => {
    mountedRef.current = true
    const poll = createGlobalPoll({ rpc, onViews: setViews })
    pollRef.current = poll
    poll.start()
    return () => {
      mountedRef.current = false
      pollRef.current = null
      poll.stop()
    }
  }, [rpc])

  // 提交反馈过几秒自己收掉，避免一直挂在屏幕上。
  useEffect(() => {
    if (flash === null) return
    const at = flash.at
    const timer = window.setTimeout(() => {
      setFlash((current) => (current !== null && current.at === at ? null : current))
    }, FLASH_MS)
    return () => window.clearTimeout(timer)
  }, [flash])

  const decide = useCallback(
    async (
      view: InstanceView,
      node: string,
      round: number,
      choice: DecisionChoice,
    ): Promise<void> => {
      if (decidingRef.current !== null) return
      const key = `${view.summary.id}\u0000${node}\u0000${round}`
      decidingRef.current = key
      setDeciding(key)
      try {
        const result = await rpc.call('run/decide', {
          id: view.summary.id,
          ...(view.summary.session === undefined ? {} : { session: view.summary.session }),
          decision: { node, round, choice },
        })
        const text =
          result.replayed === true
            ? t('run.decideReplay')
            : result.notified
              ? t('run.decideNotified')
              : result.noticeTo === undefined
                ? t('run.decideNoSession')
                : t('run.decidePending')
        if (mountedRef.current) setFlash({ tone: 'ok', text, at: Date.now() })
        await pollRef.current?.refresh(true)
      } catch (caught) {
        if (errorCode(caught) === 'conflict') await pollRef.current?.refresh(true)
        if (mountedRef.current) {
          setFlash({ tone: 'error', text: errorMessage(caught), at: Date.now() })
        }
      } finally {
        decidingRef.current = null
        if (mountedRef.current) setDeciding(null)
      }
    },
    [rpc, t],
  )

  const cards = useMemo(() => globalCardsOf(views), [views])

  if (cards.length === 0 && flash === null) return null

  return (
    <div
      className={css.panel}
      data-testid="wl-run-global-decisions"
      role="region"
      aria-label={t('run.global.region')}
    >
      {flash !== null && (
        <div
          className={css.flash}
          data-tone={flash.tone}
          role={flash.tone === 'error' ? 'alert' : 'status'}
        >
          <span>{flash.text}</span>
        </div>
      )}
      {cards.map((card) => {
        const key = `${card.view.summary.id}\u0000${card.node}\u0000${card.round}`
        return (
          <section
            key={key}
            className={css.card}
            data-testid="wl-run-global-decision"
            data-instance={card.view.summary.id}
            data-node={card.node}
            data-round={card.round}
            role="alert"
          >
            <p className={css.instance}>
              {t('run.global.instance')
                .replace('{workflow}', () => card.view.summary.workflow)
                .replace('{id}', () => card.view.summary.id)}
            </p>
            <p className={css.what}>
              {t('run.decision.what')
                .replace('{step}', () => card.label)
                .replace('{round}', () => String(card.round))}
            </p>
            {card.error !== undefined && card.error !== '' && (
              <p className={css.error}>{card.error}</p>
            )}
            <div className={css.actions}>
              {DECISION_CHOICES.filter((choice) => card.choices.includes(choice)).map((choice) => (
                <button
                  key={choice}
                  type="button"
                  className={cx(css.btn, choice === 'continue' ? css.primary : css.soft)}
                  data-testid="wl-run-decide"
                  data-choice={choice}
                  disabled={deciding !== null}
                  onClick={() => void decide(card.view, card.node, card.round, choice)}
                >
                  {t(DECISION_TEXT[choice])}
                </button>
              ))}
            </div>
          </section>
        )
      })}
    </div>
  )
}
