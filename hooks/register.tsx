import { atom, read } from 'claude-code'
import type { Register } from 'claude-code'

import {
  PANE,
  REENTRY_ARGS,
  appendAnswerToPrompt,
  briefPlan,
  briefPlanText,
  clearPending,
  configure,
  currentOptions,
  noteClosed,
  noteDialogClose,
  noteDialogOpen,
  noteHumanPrompt,
  notePaneDrawn,
  notePromptText,
  noteSessionState,
  noteViewing,
  isOwnAskOpen,
  newestBriefing,
  originText,
  resetOriginCache,
  onFocus,
  push,
  voiceCommand,
  requestRefresh,
  scrollToOrigin,
  start,
} from './controller'
import type { Options } from './controller'
import { noteSeen, resetSeen } from './origin'
import { setupReport } from './setup'
import {
  CONTROLS,
  CONTROL_GAP,
  HELP_LINES,
  ageText,
  followUpAt,
  formatClock,
  formatRate,
  hasOrigin,
  hasReadableText,
  headerText,
  isActivePhase,
  isQuestionItem,
  isUnsupportedPlatform,
  narrowTables,
  originLabel,
  paneHeader,
  plainText,
  sentenceSpans,
  spokenSentence,
  stripPlan,
} from './player'
import { failureText, usageText } from './summarize'
import type { Status, View } from '../types'

// `claude plugin validate` reads atoms only where they are declared in the file
// that reads them, so the rendering side declares its own (same ref, initial
// value and shape tag as controller.ts, which writes them).
const briefingA = atom({ plugin: 'reentry-brief', key: 'briefing' } as const, null, {
  shape: 'briefing-3',
})
const viewA = atom(
  { plugin: 'reentry-brief', key: 'view' } as const,
  { viewed: 0, count: 0, newestDialogId: '', isHelp: false } satisfies View,
  { shape: 'view-1' },
)
const statusA = atom(
  { plugin: 'reentry-brief', key: 'status' } as const,
  { phase: 'idle', index: 0, speed: 1.5, message: '', position: 0 } satisfies Status,
  { shape: 'status-2' },
)
const pendingA = atom({ plugin: 'reentry-brief', key: 'pending' } as const, null, {
  shape: 'pending-1',
})

export const register: Register = (on, options) => {
  configure(options as Partial<Options>)
  resetSeen()
  resetOriginCache()

  on('session.start', async ($, e, next) => {
    await start($)
    return next(e)
  })

  on('state.set', { plugin: 'engine', key: 'focus' }, ($, e, next) => {
    if (e.value === 'blurred') onFocus(false)
    else if (e.value === 'focused') onFocus(true)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('session.state', ($, e, next) => {
    noteSessionState(e.status)
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    noteHumanPrompt()
    await clearPending($)
    return next(e)
  }).catch(($, e, next) => next(e))

  // The docked pane shrinks as the prompt grows, and the engine does not draw it again for
  // that: when the prompt's row count may have changed, notePromptText redraws the pane.
  // Typing reaches plugins as prompt.edit (prompt.change fires only for changes no edit
  // carried: a clear or submit, a recalled history entry, a fill), so both are observed.
  // Both observe only and pass on unchanged.
  on('prompt.change', ($, e, next) => {
    notePromptText($, e.text)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('prompt.edit', async ($, e, next) => {
    const box = await next(e)
    notePromptText($, box.text)
    return box
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'reentry' }, async ($, e) => {
    const arg = (e.args ?? '').trim()
    if (arg === 'setup') return { text: await setupReport($, currentOptions()) }
    if (isUnsupportedPlatform((await $.session.info()).platform)) {
      return { text: 'The spoken briefing needs macOS: playback uses afplay. Nothing was started.' }
    }
    if (arg === 'stop') {
      push({ type: 'stop' })
      return { text: 'Briefing stopped.' }
    }
    const voice = /^voice\b\s*(.*)$/i.exec(arg)
    if (voice !== null) return { text: await voiceCommand($, (voice[1] ?? '').trim()) }
    if (arg === 'show' || arg === 'open') {
      const newest = await newestBriefing($)
      if (newest === null) return { text: 'No briefing yet: run /reentry.' }
      push({ type: 'show' })
      return { text: `Showing the ${formatClock(newest.createdAt)} briefing (no new briefing written, nothing played).` }
    }
    const ask = /^ask\b\s*([\s\S]*)$/i.exec(arg)
    if (ask !== null) {
      const question = (ask[1] ?? '').trim()
      if (question === '') {
        push({ type: 'ask-dialog' })
        return { text: 'Opening the ask dialog...' }
      }
      push({ type: 'ask', question })
      return { text: 'Asking the briefer...' }
    }
    // Any other word: the usage, not a briefing (a briefing is a model call).
    if (arg !== '') return { text: `Unknown: /reentry ${arg}. Use /reentry ${REENTRY_ARGS}.` }
    // Decided here as the driver will (no model call), so the answer says what happens.
    const plan = await briefPlan($)
    push({ type: 'brief', isForced: plan.reuse === null })
    return { text: briefPlanText(plan) }
  })

  // The dialog's questions are recorded (sync, fast) and the call always continues.
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    noteDialogOpen(e.tool_use_id, (e as { questions?: unknown }).questions)
    try {
      return await next(e)
    } finally {
      noteDialogClose(e.tool_use_id)
    }
  }).catch(($, e, next) => next(e))

  // The person closing the pane (Escape, close mark, mouse) stops playback; our own
  // close button stops it directly (a plugin's own $ calls do not reach its own hooks).
  on('ui.close', ($, e, next) => {
    noteClosed(e.id)
    return next(e)
  }).catch(($, e, next) => next(e))

  // Passthrough: remember which requestId drew which message, for scroll-to-origin.
  on('ui.render', { component: 'AssistantMessage' }, ($, e, next) => {
    noteSeen(e.requestId, e.props.text)
    return next(e)
  })
  on('ui.render', { component: 'UserMessage' }, ($, e, next) => {
    noteSeen(e.requestId, e.props.text)
    return next(e)
  })

  on('ui.key', { component: 'Prompt', key: 'ctrl+x v' }, () => {
    push({ type: 'play' })
    return {}
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const pending = await read($, pendingA)
    if (e.props.hasSurvey || pending === null) return next(e)
    const st = await read($, statusA)
    const { Box, Button, Text } = $.ui.resolve(e)
    return (
      <Box>
        <Text>
          Re-entry briefing: {pending.questions} waiting on you
          {pending.hasUpdates ? ' plus updates' : ''} (ctrl+x v) {formatRate(st.speed)}{' '}
        </Text>
        <Button key="band-play" label="Play" onPress={() => push({ type: 'play' })} />
        <Button key="band-dismiss" label="Dismiss" onPress={() => push({ type: 'dismiss' })} />
      </Box>
    )
  })

  // Above the AskUserQuestion dialog: what is playing, its rate, how old the question
  // is, and clickable controls (a dialog holds the keyboard, so these are click-only).
  // The engine skips a tree of more than 12 rows (counted at 40 columns, its own node
  // inside); stripPlan (player.ts) holds the strip to a hard budget whatever the dialog:
  // one truncated status line and ONE row of five icon buttons (28 columns, flush). Origin and replay
  // are in the pane.
  on('ui.render', { component: 'AskUserQuestion' }, async ($, e, next) => {
    const b = await read($, briefingA)
    // Our own ask-the-briefer dialog: no strip, no refresh.
    if (b === null || isOwnAskOpen()) return next(e)
    const st = await read($, statusA)
    const view = await read($, viewA)
    const node = await next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    const toolUseId = (e.props as { tool_use_id?: string }).tool_use_id ?? ''
    if (toolUseId !== '' && toolUseId !== view.newestDialogId) {
      // The briefing was built for another dialog: say so, and refresh it (deduped).
      requestRefresh(toolUseId)
      return (
        <Box flexDirection="column">
          <Text dimColor wrap="truncate">Briefing not updated for this question yet, updating…</Text>
          {node}
        </Box>
      )
    }
    const item = b.items[st.index]
    const followUp = followUpAt(b, st.index)
    if (item === undefined && followUp === undefined) return node
    const plan = stripPlan({
      phase: st.phase,
      index: st.index,
      // positions: the items, then the follow-ups
      count: b.items.length + (b.qa?.length ?? 0),
      speed: st.speed,
      title: item?.title ?? `Q: ${followUp?.question ?? ''}`,
      isQuestion: isQuestionItem(item),
      hasOrigin: hasOrigin(item),
      age: ageText(item?.checkInsWaiting ?? 0),
    })
    return (
      <Box flexDirection="column">
        <Text bold wrap="truncate">{plan.status}</Text>
        {plan.rows.map(row => (
          // Same look as the pane's controls: bracket-free cards (the rate is on the status line).
          <Box gap={CONTROL_GAP} alignItems="center">
            {row.map(btn => (
              <Button key={btn.key} label={btn.label} onPress={() => push({ type: btn.action })}>
                <Box>
                  <Text>{btn.label}</Text>
                </Box>
              </Button>
            ))}
          </Box>
        ))}
        {node}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Markdown, Text } = $.ui.resolve(e)
    notePaneDrawn(e.viewport?.columns)
    const b = await read($, briefingA)
    const st = await read($, statusA)
    if (b === null) {
      return (
        <Box flexDirection="column">
          <Text dimColor>
            {st.phase === 'summarizing' ? 'Writing the briefing...' : 'No briefing yet. Run /reentry.'}
          </Text>
          {st.message !== '' && <Text color="red">{st.message}</Text>}
        </Box>
      )
    }
    const view = await read($, viewA)
    const item = b.items[st.index]
    // On a follow-up position (past the items): that question and answer.
    const followUp = followUpAt(b, st.index)
    // Read in the pane counts as heard after a dwell (help covers the briefing: nothing
    // counts; a follow-up position is no item and never counts).
    noteViewing(view.isHelp || item === undefined ? '' : b.id, st.index)
    const isPlaying = isActivePhase(st.phase)
    const header = headerText(paneHeader(view, b, st))
    // The controls are cards (a Button holding a Box draws no brackets and keeps one
    // column at its left), so the whole row, rate included, is 52 columns at 1.5×
    // (50 to 53 by rate; controlsWidth in player.ts): one centered line in a pane that
    // wide. Hotkeys are not drawn on a card; the help panel (?) names every glyph and key.
    // The origin: the full first statement, read from the transcript on demand (cached),
    // else the stored excerpt with its markdown stripped. Whatever is shown here is what
    // `t` reads aloud, so the button needs only that text (not an originPrint, unlike 📍).
    const fullOrigin = isQuestionItem(item) ? await originText($, item.originUuid) : ''
    const hasText = hasReadableText(item, fullOrigin)
    const card = (key: string, glyph: string, press: () => unknown, o: { dim?: boolean; bold?: boolean; color?: string } = {}) => {
      const def = CONTROLS.find(c => c.key === key)
      return (
        <Button key={key} hotkey={def?.hotkey} label={glyph} role={key === 'close' ? 'dismiss' : undefined} onPress={press}>
          <Box>
            <Text dimColor={o.dim} bold={o.bold} color={o.color}>{glyph}</Text>
          </Box>
        </Button>
      )
    }
    const controls = (
      <Box justifyContent="center" alignItems="center" flexWrap="wrap" gap={CONTROL_GAP}>
        {card('older', '\u23ee', () => push({ type: 'older' }), { dim: view.viewed <= 0 })}
        {card('newer', '\u23ed', () => push({ type: 'newer' }), { dim: view.viewed >= view.count - 1 })}
        {card('prev', '\u25c0', () => push({ type: 'prev' }))}
        {card('next', '\u25b6', () => push({ type: 'next' }))}
        {card('toggle', '\u23ef', () => push({ type: 'toggle' }), isPlaying ? {} : { bold: true, color: 'cyan' })}
        {card('replay', '\u{1f501}', () => push({ type: 'replay' }))}
        {card('slower', '\u{1f53d}', () => push({ type: 'slower' }))}
        <Text bold>{` ${formatRate(st.speed)}`}</Text>
        {card('faster', '\u{1f53c}', () => push({ type: 'faster' }))}
        {hasOrigin(item) && card('origin', '\u{1f4cd}', () => scrollToOrigin($, item.originUuid, item.originPrint))}
        {hasText && card('read', '\u{1f50a}', () => push({ type: 'read' }), st.reading ? { bold: true, color: 'cyan' } : {})}
        {card('ask', '\u{1f4ac}', () => push({ type: 'ask-dialog' }), st.asking ? { bold: true, color: 'cyan' } : {})}
        {card('close', '\u2716', () => push({ type: 'close' }))}
        {card('help', '?', () => push({ type: 'help' }))}
      </Box>
    )
    const originNode =
      item === undefined || !hasText ? null : (
        <Box flexDirection="column">
          <Text dimColor>{originLabel(item.firstRow, item.checkInsWaiting)}</Text>
          {fullOrigin !== '' ? (
            <Markdown key="origin-text" text={narrowTables(fullOrigin, e.props.bodyColumns)} dimColor />
          ) : (
            <Text dimColor wrap="wrap">{plainText(item.excerpt)}</Text>
          )}
        </Box>
      )
    const qas = b.qa ?? []
    // Follow-ups are positions after the brief's items (n/p reach them): listed as Q1..Qk
    // under the items, the current one marked; its question and answer are the body.
    const followUpNode =
      followUp === undefined ? null : (
        <Box flexDirection="column">
          <Text bold>{`Follow-up ${st.index - b.items.length + 1}/${qas.length}`}</Text>
          <Text color="cyan" wrap="wrap">{`Q: ${followUp.question}`}</Text>
          <Text wrap="wrap" color={followUp.isError ? 'red' : undefined}>{followUp.answer}</Text>
          {followUp.usage !== undefined && <Text dimColor>{usageText(followUp.usage)}</Text>}
        </Box>
      )
    const qaNode =
      qas.length === 0 && !st.asking ? null : (
        <Box flexDirection="column">
          {st.asking ? <Text dimColor wrap="wrap">{`Asking: ${st.asking}...`}</Text> : null}
          {qas.some(q => !q.isError) && (
            <Box gap={2}>
              <Button key="qa-listen" hotkey="l" label={followUp !== undefined ? 'read this answer aloud' : 'read the last answer aloud'} plain onPress={() => push({ type: 'listen' })} />
              <Button key="qa-note" hotkey="y" label="add it to your prompt" plain onPress={() => appendAnswerToPrompt($)} />
            </Box>
          )}
        </Box>
      )
    const body = view.isHelp ? (
      <Box flexDirection="column" overflowY="scroll" flexGrow={1}>
        <Text bold>Help (press ? again to close)</Text>
        {HELP_LINES.map(line => (
          <Text wrap="wrap">{line}</Text>
        ))}
      </Box>
    ) : (
      <Box flexDirection="column" overflowY="scroll" flexGrow={1}>
        <Text bold>{b.headline || 'Re-entry briefing'}</Text>
        <Text dimColor wrap="wrap">
          {st.phase}
          {b.isFallback ? ` - summary unavailable${b.failure !== undefined ? `: ${failureText(b.failure)}` : ''}` : ''}
          {b.usage !== undefined ? ` \u00b7 briefer ${usageText(b.usage)}` : ''}
        </Text>
        {b.items.map((it, i) => (
          <Text bold={i === st.index} dimColor={i !== st.index}>
            {i === st.index ? '> ' : '  '}
            {it.title}
          </Text>
        ))}
        {qas.map((q, n) => {
          const isHere = b.items.length + n === st.index
          return (
            <Text bold={isHere} dimColor={!isHere} wrap="truncate">
              {isHere ? '> ' : '  '}
              {`Q${n + 1}. ${q.question}`}
            </Text>
          )
        })}
        {isQuestionItem(item) && (
          <Text color="yellow">
            {`${ageText(item.checkInsWaiting)}${item.isInDialog ? ' - on screen now' : ''}`}
          </Text>
        )}
        {item !== undefined && (
          // The sentence being spoken stands out by color only: the text and its wrapping
          // stay the same as the highlight moves (every sentence is a span either way).
          <Text wrap="wrap">
            {sentenceSpans(item.script, spokenSentence(st, b.items.length)).map(s => (
              <Text color={s.isCurrent ? 'suggestion' : undefined}>{s.text}</Text>
            ))}
          </Text>
        )}
        {originNode}
        {followUpNode}
        {qaNode}
        {st.message !== '' && <Text color="red">{st.message}</Text>}
      </Box>
    )
    // The body is the one overflowY="scroll" Box: in a Pane what is stacked above and
    // below it stays put, so the header and the controls are pinned at the bottom,
    // right above the prompt, and only the body scrolls.
    return (
      <Box flexDirection="column" flexGrow={1}>
        {body}
        <Box key="controls" flexDirection="column">
          <Box justifyContent="center"><Text bold wrap="truncate">{header}</Text></Box>
          {controls}
        </Box>
      </Box>
    )
  })
}
