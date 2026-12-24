/**
 * dsh-workflow-lite — 实例视图右栏什么都没选时的概览：总状态与进度、执行位置、说明、基本信息、时间线；
 * 不记运行状态的实例只讲清楚为什么看不到进度。
 *
 * @module @xiaoso/dsh-workflow-lite/client/ui/run/RunOverview
 */

import { isStep } from '../../../shared/model.ts'
import type { RunCursor } from '../../../shared/runCursor.ts'
import {
  DECISION_CHOICES,
  type DecisionChoice,
  graphFacts,
  type InstanceSummary,
  type OriginDetail,
  pendingFailureDecisions,
  progressOf,
  RUN_STATUSES,
  type RunState,
} from '../../../shared/runState.ts'
import type { WorkflowDocument } from '../../../shared/types.ts'
import type { Run } from '../../app/useRuns.ts'
import type { LocaleKey, T } from '../../i18n.ts'
import { shortTime } from '../../model/time.ts'
import { RUN_STATUS_TEXT } from '../chrome/RunStatusBadge.tsx'
import badge from '../chrome/runStatus.module.css'
import { cx } from '../kit/cx.ts'
import { TextArea } from '../kit/TextArea.tsx'
import ui from '../kit/ui.module.css'
import { SwapText } from '../motion/swapText.tsx'
import css from '../panel/panel.module.css'
import { EventList, RunEvent } from './RunEvent.tsx'
import { Choices, EditedDot, isEdited } from './RunNodeState.tsx'
import { OriginRows } from './RunOrigin.tsx'
import { RunPosition } from './RunPosition.tsx'
import shared from './run.module.css'
import own from './runOverview.module.css'

const DECISION_TEXT: Record<DecisionChoice, LocaleKey> = {
  continue: 'run.decision.continue',
  retry: 'run.decision.retry',
  stop: 'run.decision.stop',
}

/** 不记运行状态的实例：右栏只讲清楚为什么看不到进度，再列几样基本信息。 */
export function Untracked(props: {
  t: T
  summary: InstanceSummary
  snapshot: WorkflowDocument
  /** 这个实例是怎么发起的。 */
  origin: OriginDetail | undefined
}): React.JSX.Element {
  const { t, summary } = props
  return (
    <>
      <p className={css.help} data-testid="wl-run-untracked">
        {t('run.untrackedBanner')}
      </p>
      <section className={shared.section}>
        <dl className={shared.facts}>
          <dt>{t('run.mode')}</dt>
          <dd>{t(`settings.mode.${summary.mode}` as LocaleKey)}</dd>
          <dt>{t('run.started')}</dt>
          <dd>{shortTime(summary.createdAt)}</dd>
          <dt>{t('run.steps')}</dt>
          <dd>{props.snapshot.nodes.filter(isStep).length}</dd>
          <OriginRows t={t} origin={props.origin} />
        </dl>
      </section>
    </>
  )
}

export function Overview(props: {
  t: T
  current: Run
  snapshot: WorkflowDocument
  state: RunState
  cursor: RunCursor | null
  summary: InstanceSummary | undefined
  labelOf(id: string): string
  onSelect(id: string | null): void
}): React.JSX.Element {
  const { t, current, state, summary } = props
  const progress = progressOf(state)
  const log = [...state.log].reverse()
  // 按文件里的状态算：按钮直接改文件（不走草稿），草稿改了什么不影响这里的清单。
  const pending = pendingFailureDecisions(current.lastGood ?? state, graphFacts(props.snapshot))
  return (
    <>
      <section className={shared.section}>
        <p className={shared.sectionTitle}>
          <span>
            {t('run.overall')}
            <EditedDot on={isEdited(current.draft, ['status'])} />
          </span>
          <span className={shared.progress}>
            <SwapText pop text={`${progress.done}/${progress.total}`} />
          </span>
        </p>
        <div className={own.bar} aria-hidden="true">
          <div
            className={own.barFill}
            style={{
              transform: `scaleX(${progress.total === 0 ? 0 : progress.done / progress.total})`,
            }}
          />
        </div>
        <Choices
          label={t('run.overall')}
          value={state.status}
          options={RUN_STATUSES.map((status) => ({
            value: status,
            text: t(RUN_STATUS_TEXT[status]),
            status,
            mark: <span className={badge.dot} />,
            tip: t(`run.hint.${status}` as LocaleKey),
            testId: 'wl-run-overall',
          }))}
          onPick={(status) => current.setField(['status'], status)}
        />
      </section>

      {pending.length > 0 && (
        <section className={shared.section} data-testid="wl-run-decisions">
          <p className={shared.sectionTitle}>
            <span>{t('run.decision.title')}</span>
          </p>
          {pending.map((item) => {
            const node = state.nodes[item.node]
            return (
              <div
                key={`${item.node}-${item.round}`}
                className={own.decision}
                data-testid="wl-run-decision"
                data-node={item.node}
                data-round={item.round}
              >
                <p className={own.decisionWhat}>
                  {t('run.decision.what')
                    .replace('{step}', () => props.labelOf(item.node))
                    .replace('{round}', () => String(item.round))}
                </p>
                {node?.error !== undefined && node.error !== '' && (
                  <p className={own.decisionError}>{node.error}</p>
                )}
                <div className={own.decisionActions}>
                  {DECISION_CHOICES.filter((choice) => item.choices.includes(choice)).map(
                    (choice) => (
                      <button
                        key={choice}
                        type="button"
                        className={cx(
                          ui.btn,
                          ui.small,
                          choice === 'continue' ? undefined : ui.soft,
                        )}
                        data-testid="wl-run-decide"
                        data-choice={choice}
                        disabled={current.deciding}
                        onClick={() => void current.decide(item.node, item.round, choice)}
                      >
                        {t(DECISION_TEXT[choice])}
                      </button>
                    ),
                  )}
                </div>
              </div>
            )
          })}
          <p className={css.help}>{t('run.decision.hint')}</p>
        </section>
      )}

      {props.cursor !== null && (
        <RunPosition
          t={t}
          snapshot={props.snapshot}
          state={state}
          cursor={props.cursor}
          pinEdited={isEdited(current.draft, ['next'])}
          onPin={(ids) => current.setField(['next'], ids)}
          onSelect={props.onSelect}
        />
      )}

      <section className={shared.section}>
        <p className={shared.sectionTitle}>
          <span>
            {t('run.note')}
            <EditedDot on={isEdited(current.draft, ['note'])} />
          </span>
        </p>
        <TextArea
          className={cx(ui.textarea, own.autoArea)}
          rows={2}
          value={state.note ?? ''}
          placeholder={t('run.notePlaceholder')}
          data-testid="wl-run-note"
          onChange={(event) =>
            current.setField(
              ['note'],
              event.currentTarget.value === '' ? null : event.currentTarget.value,
            )
          }
        />
      </section>

      <section className={shared.section}>
        <dl className={shared.facts}>
          {summary?.goal !== undefined && (
            <>
              <dt>{t('run.goal')}</dt>
              <dd>{summary.goal}</dd>
            </>
          )}
          <dt>{t('run.mode')}</dt>
          <dd>{t(`settings.mode.${state.mode}` as LocaleKey)}</dd>
          <dt>{t('run.started')}</dt>
          <dd>{shortTime(summary?.createdAt)}</dd>
          <OriginRows t={t} origin={current.view?.origin} />
          <dt>{t('run.updated')}</dt>
          <dd>{shortTime(state.updatedAt)}</dd>
          {summary?.statePath !== undefined && (
            <>
              <dt>{t('run.stateFile')}</dt>
              <dd className={own.path}>
                <code>{summary.statePath}</code>
              </dd>
            </>
          )}
        </dl>
      </section>

      <section className={cx(shared.section, shared.timelineSection)}>
        <p className={shared.sectionTitle}>
          <span>{t('run.timeline')}</span>
          {log.length > 0 && <span className={shared.progress}>{log.length}</span>}
        </p>
        {log.length === 0 ? (
          <p className={css.help}>{t('run.noEvents')}</p>
        ) : (
          <EventList className={own.timelineScroll} testId="wl-run-timeline">
            {log.map((entry, index) => (
              <RunEvent
                // biome-ignore lint/suspicious/noArrayIndexKey: 流水只追加，倒序后的下标就是稳定身份
                key={`${entry.at}-${index}`}
                t={t}
                entry={entry}
                labelOf={props.labelOf}
                onSelect={props.onSelect}
              />
            ))}
          </EventList>
        )}
      </section>
    </>
  )
}
