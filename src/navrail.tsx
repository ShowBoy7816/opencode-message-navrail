import type { Context } from "@opencode/plugin/gui"
import { createKeyed } from "@opencode/plugin/gui"
import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js"

type MessageSource = {
  id: string
  text: string
  time: { created: number }
  metadata?: Record<string, unknown>
  files?: Array<{ name?: string; mention?: unknown }>
  agents?: Array<{ name: string; mention?: unknown }>
  skills?: Array<{ name: string; mention?: unknown }>
}

type Prompt = {
  id: string
  text: string
  created: number
}

const DEFAULT_MAX_ITEMS = 500
const PAGE_SIZE = 200
/** How many turns the rail shows on each side of the current one. */
const SIDE = 10
const PREVIEW_CHARS = 150

/**
 * Full-size badges once the centred text column leaves its 820px margin, down to 14px badges when the column fills a
 * narrower pane. The rail shrinks with the divider instead of jumping between two sizes.
 */
function railScale(width: number) {
  return Math.min(1, Math.max(0, (width - 792) / 28))
}

/**
 * The reading position each session was left at, kept for the life of the window. A fresh app start has no entries, so
 * the first visit to a session keeps the timeline's own "follow the newest message" behaviour.
 */
const positions = new Map<string, number>()

/** The end needs no memory: a fresh visit already opens there. Only offsets away from it are worth restoring. */
function rememberPosition(sessionID: string, top: number, max: number) {
  if (max - top <= 4) positions.delete(sessionID)
  else positions.set(sessionID, top)
}

function list(value: unknown) {
  return Array.isArray(value) ? value : []
}

function label(value: unknown) {
  return typeof value === "string" && value.trim() ? value : undefined
}

function promptText(message: MessageSource) {
  const metadata = message.metadata ?? {}
  const display = label(metadata["displayText"])
  const body = display ?? message.text

  const attachments = list(metadata["attachments"]).flatMap((item) => {
    if (!item || typeof item !== "object") return []
    const name = label((item as Record<string, unknown>)["name"])
    return name ? [name] : []
  })

  const comments = list(metadata["comments"]).flatMap((item) => {
    if (!item || typeof item !== "object") return []
    const record = item as Record<string, unknown>
    const text = label(record["comment"]) ?? label(record["text"]) ?? label(record["subject"]) ?? label(record["path"])
    return text ? [text] : []
  })

  const labels = [
    body,
    ...attachments,
    ...list(message.files).flatMap((file) => {
      if (!file || typeof file !== "object") return []
      if ((file as { mention?: unknown }).mention) return []
      const name = label((file as { name?: unknown }).name)
      return name ? [name] : []
    }),
    ...list(message.agents).flatMap((agent) => {
      if (!agent || typeof agent !== "object") return []
      if ((agent as { mention?: unknown }).mention) return []
      const name = label((agent as { name?: unknown }).name)
      return name ? [`@${name}`] : []
    }),
    ...list(message.skills).flatMap((skill) => {
      if (!skill || typeof skill !== "object") return []
      if ((skill as { mention?: unknown }).mention) return []
      const name = label((skill as { name?: unknown }).name)
      return name ? [`/${name}`] : []
    }),
    ...comments,
  ]

  return labels.filter(Boolean).join("\n").trim()
}

function toPrompt(message: MessageSource): Prompt {
  return {
    id: message.id,
    text: promptText(message),
    created: message.time.created,
  }
}

function maxItems(options: Context["options"]) {
  const value = options["maxItems"]

  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.floor(value)

  return DEFAULT_MAX_ITEMS
}

/** The element the timeline actually scrolls: the wrapper owns the slot, the viewport owns the scroll. */
function timelineScroller() {
  const wrappers = [...document.querySelectorAll<HTMLElement>('[data-slot="session-timeline-scroll"]')]
  const visible = wrappers.filter((wrapper) => wrapper.getBoundingClientRect().height > 0)
  const wrapper = visible[0] ?? wrappers[0]

  if (!wrapper) return

  const viewport = wrapper.querySelector<HTMLElement>(":scope > .scroll-view__viewport")

  return viewport ?? wrapper
}

/** The anchor the rail last routed to; re-routing to the same hash would not move the cursor. */
let lastRoute = ""

/**
 * Clicks a synthetic anchor so the app's own link handler routes the in-memory path. The desktop window runs on an
 * in-memory router whose routes look like `/server/<key>/session/<id>`; a bare hash would resolve against
 * `oc://renderer/index.html` and be parsed as an unknown route.
 */
function routeTo(path: string) {
  const anchor = document.createElement("a")
  let handled = false

  // Runs on `document` after the app's own handler, which preventDefaults when it takes the click.
  const guard = (event: Event) => {
    if (!(event.composedPath?.() ?? [event.target]).includes(anchor)) return

    handled = event.defaultPrevented

    // The app passed on the click, so keep the browser from loading the in-memory route as a page.
    if (!handled) event.preventDefault()
  }

  anchor.href = path
  anchor.setAttribute("replace", "")
  anchor.setAttribute("noscroll", "")
  anchor.style.cssText = "position:fixed;left:-9999px;top:-9999px;width:0;height:0;pointer-events:none;"
  document.body.append(anchor)
  document.addEventListener("click", guard)
  anchor.click()
  document.removeEventListener("click", guard)
  anchor.remove()

  return handled
}

function navigateToMessage(ctx: Context, messageID: string) {
  const target = `message-${messageID}`
  const base = ctx.router.path().split("#")[0]

  // The route already points at this prompt, so the router would not change anything: scroll directly instead.
  if (base && lastRoute === target) {
    const element = document.getElementById(target)

    if (element) scrollToPrompt(element)

    return true
  }

  if (!base) return false

  const handled = routeTo(`${base}#${target}`)

  if (handled) lastRoute = target

  return handled
}

/** Forgets the route hash, so the timeline stops targeting a prompt and can follow the end again. */
function clearRoute(ctx: Context) {
  const base = ctx.router.path().split("#")[0]

  if (!base || !routeTo(base)) return false

  lastRoute = ""

  return true
}

/**
 * The reading position below the timeline's sticky header. The header is an overlay above the scroll viewport, so the
 * app's own jump (which measures `[data-session-title]` inside the viewport) misses it; read the height it publishes.
 */
function readingInset(scroller: HTMLElement) {
  const measured = Number.parseFloat(getComputedStyle(scroller).getPropertyValue("--session-header-height"))

  if (Number.isFinite(measured) && measured > 0) return measured + 16

  // The title header is an overlay beside the scroll viewport, not inside it.
  const timeline = scroller.closest('[data-slot="session-timeline-scroll"]')?.parentElement ?? scroller
  const sticky = timeline.querySelector<HTMLElement>("[data-session-title]")

  if (sticky) return sticky.getBoundingClientRect().height

  return 16
}

/** The bubble itself, not the row wrapper, so its top edge is what lands under the header. */
function promptBubble(row: HTMLElement) {
  return row.querySelector<HTMLElement>('[data-component="user-message"]') ?? row
}

/** Scrolls so the prompt's bubble sits just below the sticky header. */
function scrollToPrompt(element: HTMLElement) {
  const scroller = timelineScroller()

  if (!scroller) return

  const target = promptBubble(element)
  const inset = readingInset(scroller)
  const top =
    target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - inset

  scroller.scrollTo({ top: Math.max(0, top), behavior: "auto" })
}

/**
 * Tells the timeline the reader scrolled up, so it stops following the end. The timeline listens for a wheel on its
 * scroll view; a synthetic upward wheel only flips that state and, being untrusted, scrolls nothing itself.
 */
function detachTimeline(scroller: HTMLElement) {
  try {
    // Bubbles up to the scroll view's own wheel listener.
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true, cancelable: true }))
  } catch {
    // No WheelEvent in this environment: the caller still writes the offset, the timeline just may pull back once.
  }
}

export function NavRail(props: { ctx: Context }) {
  const ctx = props.ctx
  const [history, setHistory] = createSignal<Prompt[]>([])
  const [loading, setLoading] = createSignal(false)
  const [activeId, setActiveId] = createSignal<string>()
  const [centerIndex, setCenterIndex] = createSignal<number>()
  const [hovered, setHovered] = createSignal<{ prompt: Prompt; index: number; top: number }>()
  const [viewportHeight, setViewportHeight] = createSignal(window.innerHeight)
  /** The prompt a jump is still trying to bring into view, so the rail does not slide back before it lands. */
  const [pending, setPending] = createSignal<{ id: string; since: number }>()
  /** The turn whose history is being paged in, shown as a spinner instead of a frozen conversation. */
  const [jumpLoading, setJumpLoading] = createSignal<{ index: number }>()
  /** The chat panel's width, so the rail can follow the pane when the review panel opens or the divider moves. */
  const [chatWidth, setChatWidth] = createSignal(window.innerWidth)
  /** Distance from the window's right edge to the rail, keeping the timeline's own scrollbar clear. */
  const [railGutter, setRailGutter] = createSignal(26)
  /** The conversation area the rail centres on, so it does not drift over the composer or a bottom panel. */
  const [railTop, setRailTop] = createSignal(0)
  const [railHeight, setRailHeight] = createSignal(window.innerHeight)
  /** 1 when the chat has room for full badges, 0 when the text column fills the pane and the rail must be slim. */
  const scale = createMemo(() => railScale(chatWidth()))

  let jumpToken = 0
  let railObserver: ResizeObserver | undefined
  let railTarget: HTMLElement | undefined
  let track: HTMLDivElement | undefined
  /** Cancels a pending position restore when the reader jumps or switches again. */
  let restoreToken = 0
  let restoring: { id: string; target: number } | undefined
  /** Scroll written by the app or by a restore is not the reader's position and must not be remembered. */
  let suppressCaptureUntil = 0
  let lastSessionID: string | undefined
  let lastTop = 0
  let lastMax = 0

  const prompts = createMemo(() => {
    const session = ctx.sessions.current()

    if (!session) return []

    const data = session.server.data
    const revert = data.session.get(session.id)?.revert?.messageID
    const pending = new Set(data.session.input.list(session.id))
    const rows = new Map<string, Prompt>()

    for (const prompt of history()) rows.set(prompt.id, prompt)

    for (const message of data.session.message.list(session.id)) {
      if (message.type !== "user") continue
      if (pending.has(message.id)) continue
      rows.set(message.id, toPrompt(message))
    }

    return [...rows.values()]
      .filter((prompt) => !revert || prompt.id < revert)
      .sort((left, right) => left.created - right.created || left.id.localeCompare(right.id))
  })

  /** Only the turns around the current one ride the rail; the rest are reached by walking the window back. */
  const visible = createMemo(() => {
    const rows = prompts()
    const count = rows.length

    if (!count) return { rows, items: [] as Array<{ prompt: Prompt; index: number }>, start: 0, end: -1, count }

    const center = Math.min(Math.max(centerIndex() ?? count - 1, 0), count - 1)
    const start = Math.max(0, center - SIDE)
    const end = Math.min(count - 1, center + SIDE)
    const items = rows.slice(start, end + 1).map((prompt, offset) => ({ prompt, index: start + offset }))

    return { rows, items, start, end, count }
  })

  /**
   * Pins the rail to the chat pane instead of the window: when the review panel opens, the chat shrinks and the
   * timeline scrollbar moves in with it. The thumb is 12px wide, so adding that plus a small gap keeps the rail just
   * left of the scrollbar. A narrow chat also gets a slimmer gap, so the badges stay inside the text's side padding.
   */
  const measureRail = () => {
    // The screen can keep hidden copies around; measure the one that is actually laid out.
    const chat = [...document.querySelectorAll<HTMLElement>('[data-slot="session-chat-panel"]')].find(
      (element) => element.getBoundingClientRect().width > 1,
    )
    const scroll =
      chat?.querySelector<HTMLElement>('[data-slot="session-timeline-scroll"]') ??
      document.querySelector<HTMLElement>('[data-slot="session-timeline-scroll"]')
    const box = scroll ?? chat

    if (!box) {
      setChatWidth(window.innerWidth)
      setRailGutter(26)
      setRailTop(0)
      setRailHeight(window.innerHeight)
      return
    }

    const rect = box.getBoundingClientRect()

    if (rect.width < 1 || rect.height < 1) return

    const width = (chat ?? box).getBoundingClientRect().width
    setChatWidth(width)
    setRailGutter(Math.max(16, window.innerWidth - rect.right + 12 + (1 + 5 * railScale(width))))
    setRailTop(rect.top)
    setRailHeight(rect.height)

    const target = chat ?? box

    if (target === railTarget || typeof ResizeObserver === "undefined") return

    railObserver?.disconnect()
    railObserver = new ResizeObserver(() => measureRail())
    railObserver.observe(target)
    railTarget = target
  }

  const layout = createMemo(() => {
    const count = visible().items.length
    const available = Math.max(180, Math.min(viewportHeight(), railHeight()) - 160)
    const ratio = scale()
    const maxSize = 14 + 6 * ratio
    const maxStep = 22 + 6 * ratio
    const step = count > 1 ? Math.min(maxStep, Math.max(10, (available - maxSize) / (count - 1))) : 0
    // Shrink the badges, not just the gaps, so a short window never stacks two numbers on top of each other.
    const size = Math.min(maxSize, Math.max(10, step - 2))
    const height = count > 1 ? (count - 1) * step + size : size

    return { step, size, height, count }
  })

  const formatTime = (created: number) => {
    const date = new Date(created)
    const sameDay = date.toDateString() === new Date().toDateString()
    const formatter = new Intl.DateTimeFormat(
      ctx.locale.locale(),
      sameDay ? { hour: "2-digit", minute: "2-digit" } : { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" },
    )

    return formatter.format(date)
  }

  /** Remembers the current session's offset; entries live only as long as this window. */
  const capturePosition = () => {
    if (performance.now() < suppressCaptureUntil) return
    if (loading() || jumpLoading()) return

    const session = ctx.sessions.current()
    const scroller = timelineScroller()

    if (!session || !scroller) return
    if (restoring?.id === session.id) return

    lastSessionID = session.id
    lastTop = scroller.scrollTop
    lastMax = Math.max(0, scroller.scrollHeight - scroller.clientHeight)

    rememberPosition(session.id, lastTop, lastMax)
  }

  /**
   * Puts a session back where it was left. The app resets every newly opened session to the end, so this steps the
   * timeline out of follow mode first, then holds the saved offset while the virtualizer mounts the rows around it.
   */
  const restorePosition = async (sessionID: string, target: number, token: number) => {
    restoring = { id: sessionID, target }
    suppressCaptureUntil = Math.max(suppressCaptureUntil, performance.now() + 500)

    const inputEvents = ["wheel", "pointerdown", "touchstart", "keydown"] as const
    const deadline = performance.now() + 2600
    let cancelled = false
    let landed = 0

    // The synthetic wheel is untrusted; any real wheel, click or key means the reader took over.
    const onInput = (event: Event) => {
      if (event.isTrusted) cancelled = true
    }

    for (const type of inputEvents) document.addEventListener(type, onInput, true)

    try {
      while (!cancelled && performance.now() < deadline && token === restoreToken && !ctx.signal.aborted) {
        const scroller = timelineScroller()

        if (scroller) {
          const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
          const wanted = Math.min(target, max)

          if (Math.abs(scroller.scrollTop - wanted) > 2) {
            detachTimeline(scroller)
            scroller.scrollTop = wanted
          }

          // Wait until the saved offset exists in the scroll range, so a half-rendered list cannot clamp it away.
          landed = Math.abs(scroller.scrollTop - wanted) <= 24 && max >= target - 24 ? landed + 1 : 0

          if (landed >= 3) break
        }

        await new Promise((resolve) => setTimeout(resolve, 72))
      }
    } finally {
      for (const type of inputEvents) document.removeEventListener(type, onInput, true)

      if (restoring?.id === sessionID) restoring = undefined

      suppressCaptureUntil = Math.max(suppressCaptureUntil, performance.now() + 200)

      const scroller = timelineScroller()

      // A timeout mid-paging must not overwrite the memory with a position the reader never chose.
      if (scroller && landed > 0 && token === restoreToken && !ctx.signal.aborted) {
        lastSessionID = sessionID
        lastTop = scroller.scrollTop
        lastMax = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
        rememberPosition(sessionID, lastTop, lastMax)
      }
    }
  }

  /** The timeline area, so the loading pill sits over the conversation instead of the corner of the window. */
  const loadingArea = createMemo(() => {
    if (!jumpLoading()) return undefined

    viewportHeight()

    const scroller = timelineScroller()

    if (!scroller) return undefined

    const rect = scroller.getBoundingClientRect()

    if (rect.width < 1 || rect.height < 1) return undefined

    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
  })

  createKeyed(
    () => ctx.sessions.current(),
    (session) => {
      // Keep the outgoing session's last frame, before the new timeline scrolls itself to the end.
      if (lastSessionID && lastSessionID !== session.id) rememberPosition(lastSessionID, lastTop, lastMax)

      ++restoreToken
      suppressCaptureUntil = performance.now() + 450

      setHistory([])
      setActiveId(undefined)
      setCenterIndex(undefined)
      setHovered(undefined)
      setJumpLoading(undefined)
      requestAnimationFrame(measureRail)

      const saved = positions.get(session.id)

      if (saved !== undefined) void restorePosition(session.id, saved, restoreToken)

      const controller = new AbortController()
      const limit = maxItems(ctx.options)

      onCleanup(() => controller.abort())

      setLoading(true)

      void (async () => {
        try {
          const rows: Prompt[] = []
          const seen = new Set<string>()
          let cursor: string | undefined

          do {
            const page = await session.server.client.message.list(
              { sessionID: session.id, type: "user", limit: PAGE_SIZE, cursor },
              { signal: controller.signal },
            )

            for (const message of page.data) {
              if (message.type !== "user" || seen.has(message.id)) continue
              seen.add(message.id)
              rows.push(toPrompt(message))
            }

            cursor = page.cursor.next ?? undefined
          } while (cursor && !controller.signal.aborted && rows.length < limit)

          if (controller.signal.aborted) return

          setHistory(rows)
        } catch (error) {
          if (controller.signal.aborted) return

          console.warn("[message-navrail] failed to load message history", error)
        } finally {
          if (!controller.signal.aborted) setLoading(false)
        }
      })()
    },
    {
      otherwise: () => {
        ++restoreToken
        restoring = undefined
        setHistory([])
        setActiveId(undefined)
        setCenterIndex(undefined)
        setHovered(undefined)
        setJumpLoading(undefined)
        setLoading(false)
      },
    },
  )

  let frame: number | undefined

  const updateActive = () => {
    // A jump is still in flight: hold the rail on the prompt it targets instead of measuring the old scroll position.
    const aiming = pending()

    if (aiming && performance.now() - aiming.since < 6000) {
      setActiveId(aiming.id)
      return
    }

    if (aiming) setPending(undefined)

    const scroller = timelineScroller()

    if (!scroller) return

    const ids = new Set(prompts().map((prompt) => prompt.id))
    const line = scroller.getBoundingClientRect().top + 100
    let best: string | undefined
    let distance = Number.POSITIVE_INFINITY

    for (const element of scroller.querySelectorAll<HTMLElement>("[data-message-id]")) {
      const id = element.dataset["messageId"]

      if (!id || !ids.has(id)) continue

      const rect = element.getBoundingClientRect()

      if (rect.bottom < line) continue

      const delta = Math.abs(rect.top - line)

      if (delta < distance) {
        distance = delta
        best = id
      }
    }

    if (!best) return

    setActiveId(best)

    const index = prompts().findIndex((prompt) => prompt.id === best)
    const view = visible()

    // Only move the window once the reader leaves it, so hovering does not slide the rail away.
    if (index >= 0 && (index < view.start || index > view.end)) setCenterIndex(index)
  }

  const scheduleActive = () => {
    if (frame !== undefined) return

    frame = requestAnimationFrame(() => {
      frame = undefined
      capturePosition()
      updateActive()
    })
  }

  const onResize = () => {
    setViewportHeight(window.innerHeight)
    measureRail()
    scheduleActive()
  }

  onMount(() => {
    document.addEventListener("scroll", scheduleActive, true)
    window.addEventListener("resize", onResize)
    measureRail()
    requestAnimationFrame(measureRail)

    onCleanup(() => {
      document.removeEventListener("scroll", scheduleActive, true)
      window.removeEventListener("resize", onResize)
      railObserver?.disconnect()
      if (frame !== undefined) cancelAnimationFrame(frame)
      ++restoreToken
    })
  })

  createEffect(() => {
    prompts()
    scheduleActive()
  })

  const show = (event: Event, prompt: Prompt, index: number) => {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    const center = rect.top + rect.height / 2
    const top = Math.min(Math.max(center, 84), window.innerHeight - 84)

    setHovered({ prompt, index, top })
  }

  /** The rail shifts toward the turn the reader picked, so the window visibly moves with the jump. */
  const slide = (from: number) => {
    const element = track

    if (!element || !from) return
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return
    if (typeof element.animate !== "function") return

    element.animate(
      [
        { transform: `translateY(${from}px)`, opacity: 0.35 },
        { transform: "translateY(0px)", opacity: 1 },
      ],
      { duration: 240, easing: "cubic-bezier(.2,.8,.2,1)" },
    )
  }

  /** Walks the virtual list to a prompt when the router did not take the jump. */
  const revealByScroll = async (messageID: string, index: number, token: number) => {
    const scroller = timelineScroller()

    if (!scroller) return

    const target = `message-${messageID}`
    const rows = prompts()
    const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
    let low = 0
    let high = max

    for (let step = 0; step < 30; step++) {
      if (token !== jumpToken || ctx.signal.aborted) return

      const ratio = index / Math.max(1, rows.length - 1)
      const probe = Math.round(step === 0 ? max * ratio : (low + high) / 2)

      scroller.scrollTop = probe
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))

      const element = document.getElementById(target)

      if (element) {
        scrollToPrompt(element)
        return
      }

      // The mounted turns say which side of the probe the target is on.
      let first = Number.POSITIVE_INFINITY
      let last = -1

      for (const item of scroller.querySelectorAll<HTMLElement>("[data-message-id]")) {
        const position = rows.findIndex((row) => row.id === item.dataset["messageId"])

        if (position < 0) continue

        first = Math.min(first, position)
        last = Math.max(last, position)
      }

      if (last < 0) return

      const margin = Math.max(120, scroller.clientHeight * 0.6)

      if (index > last) low = Math.min(max, probe + margin)
      else if (index < first) high = Math.max(0, probe - margin)
      else return

      if (low >= high) return
    }
  }

  /** Waits for the virtualizer to mount the prompt, then makes sure its own jump actually landed. */
  const settle = async (messageID: string, index: number, token: number) => {
    const id = `message-${messageID}`
    let walked = false

    for (let attempt = 0; attempt < 100; attempt++) {
      if (token !== jumpToken || ctx.signal.aborted) return

      const element = document.getElementById(id)
      const scroller = timelineScroller()

      if (element && scroller) {
        const offset =
          promptBubble(element).getBoundingClientRect().top -
          scroller.getBoundingClientRect().top -
          readingInset(scroller)

        // Give the cursor's own seek a moment; then keep the bubble's top edge under the header, not its bottom.
        if (attempt >= 6 && Math.abs(offset) > 8) scrollToPrompt(element)

        // Keep holding the rail until the prompt really sits at its reading position, not mid-scroll.
        if (Math.abs(offset) <= 12) {
          if (pending()?.id === messageID) setPending(undefined)
          return
        }
      } else if (!walked && attempt >= 20) {
        // The virtualizer never mounted the prompt, so the router's reveal did not happen: walk there directly.
        walked = true
        await revealByScroll(messageID, index, token)
        continue
      }

      await new Promise((resolve) => setTimeout(resolve, 60))
    }

    if (pending()?.id === messageID) setPending(undefined)
  }

  const jump = async (prompt: Prompt, index: number) => {
    const session = ctx.sessions.current()

    if (!session) return

    const token = ++jumpToken
    ++restoreToken
    const current = activeId()
    const reference = current ? prompts().findIndex((prompt) => prompt.id === current) : -1
    const before = reference >= 0 ? reference : (centerIndex() ?? prompts().length - 1)

    // Above the current turn slides down into place, below it slides up.
    slide(index < before ? -14 : index > before ? 14 : 0)

    setActiveId(prompt.id)
    setCenterIndex(index)
    setHovered(undefined)
    setJumpLoading(undefined)
    setLoading(false)
    setPending({ id: prompt.id, since: performance.now() })

    const data = session.server.data

    if (!data.session.message.get(session.id, prompt.id)) {
      setLoading(true)
      setJumpLoading({ index })

      // Mirrors the app's own jump: join the initial sync before paging back, or `more` reads as the end of history.
      const work = (async () => {
        await data.session.message.sync(session.id)

        while (!data.session.message.get(session.id, prompt.id)) {
          if (!data.session.message.more(session.id)) return
          await data.session.message.loadMore(session.id, { signal: ctx.signal })
        }
      })()

      try {
        await Promise.race([work, new Promise((resolve) => setTimeout(resolve, 9000))])
      } catch (error) {
        if (!ctx.signal.aborted) console.warn("[message-navrail] failed to load the message", error)
      } finally {
        if (token === jumpToken) {
          setLoading(false)
          setJumpLoading(undefined)
        }
      }
    }

    if (token !== jumpToken || ctx.signal.aborted) return

    navigateToMessage(ctx, prompt.id)
    void settle(prompt.id, index, token)
  }

  /** The three dots above the rail: the first prompt's bubble. */
  const toFirst = () => {
    const rows = prompts()

    if (!rows.length) return

    void jump(rows[0], 0)
  }

  /** The three dots below the rail: the newest message, at the very end of the timeline. */
  const toLatest = () => {
    const rows = prompts()
    const scroller = timelineScroller()

    if (!rows.length) return

    const last = rows[rows.length - 1]
    ++jumpToken
    ++restoreToken

    setHovered(undefined)
    setJumpLoading(undefined)
    setLoading(false)
    setActiveId(last.id)
    setCenterIndex(rows.length - 1)
    // Hold the rail on the newest turn while the smooth scroll passes the turns in between.
    setPending({ id: last.id, since: performance.now() })
    setTimeout(() => {
      if (pending()?.id === last.id) setPending(undefined)
    }, 1200)
    slide(14)
    clearRoute(ctx)

    if (scroller) scroller.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" })
  }

  const preview = (text: string) => {
    const condensed = text.replace(/\n{2,}/g, "\n").trim()

    return condensed.length > PREVIEW_CHARS ? `${condensed.slice(0, PREVIEW_CHARS).trimEnd()}…` : condensed
  }

  return (
    <Show when={visible().items.length > 0 && ctx.sessions.current()}>
      <div
        class="oc-navrail-layer"
        style={{
          "--oc-navrail-gutter": `${railGutter()}px`,
          top: `${railTop()}px`,
          height: `${railHeight()}px`,
          bottom: "auto",
        }}
      >
        <div class="oc-navrail" aria-label={ctx.t("navrail.label")}>
          <div
            class="oc-navrail-track"
            ref={track}
            style={{ height: `${layout().height}px` }}
            data-loading={loading() ? "" : undefined}
          >
            <Show when={visible().start > 0}>
              <button
                class="oc-navrail-more oc-navrail-more-top"
                type="button"
                aria-label={ctx.t("navrail.toTop")}
                onClick={(event) => {
                  event.preventDefault()
                  toFirst()
                }}
              >
                ⋯
              </button>
            </Show>

            <For each={visible().items}>
              {(item, index) => {
                const top = () => layout().size / 2 + index() * layout().step
                const size = () => layout().size
                const fontSize = () => Math.min(8 + 1.5 * scale(), Math.max(7.5, size() * 0.5))

                return (
                  <a
                    class="oc-navrail-item"
                    classList={{
                      "oc-navrail-item-active": activeId() === item.prompt.id,
                      "oc-navrail-item-loading": jumpLoading() !== undefined && activeId() === item.prompt.id,
                    }}
                    href={`#message-${item.prompt.id}`}
                    aria-label={ctx.t("navrail.jump", { index: item.index + 1 })}
                    style={{
                      top: `${top()}px`,
                      width: `${size()}px`,
                      height: `${Math.max(size(), layout().step)}px`,
                    }}
                    ref={(element) => element.setAttribute("noscroll", "")}
                    onPointerEnter={(event) => show(event, item.prompt, item.index)}
                    onPointerLeave={() => setHovered(undefined)}
                    onFocus={(event) => show(event, item.prompt, item.index)}
                    onBlur={() => setHovered(undefined)}
                    onClick={(event) => {
                      event.preventDefault()
                      void jump(item.prompt, item.index)
                    }}
                  >
                    <span
                      class="oc-navrail-number"
                      style={{ width: `${size()}px`, height: `${size()}px`, "font-size": `${fontSize()}px` }}
                    >
                      {item.index + 1}
                    </span>
                  </a>
                )
              }}
            </For>

            <Show when={visible().end < visible().count - 1}>
              <button
                class="oc-navrail-more oc-navrail-more-bottom"
                type="button"
                aria-label={ctx.t("navrail.toBottom")}
                onClick={(event) => {
                  event.preventDefault()
                  toLatest()
                }}
              >
                ⋯
              </button>
            </Show>
          </div>
        </div>

        <Show when={loadingArea()}>
          {(area) => (
            <div
              class="oc-navrail-loading"
              style={{
                left: `${area().left}px`,
                top: `${area().top}px`,
                width: `${area().width}px`,
                height: `${area().height}px`,
              }}
              role="status"
              aria-live="polite"
            >
              <div class="oc-navrail-loading-pill">
                <span class="oc-navrail-spinner" aria-hidden="true" />
                <span>{ctx.t("navrail.loading", { index: (jumpLoading()?.index ?? 0) + 1 })}</span>
              </div>
            </div>
          )}
        </Show>

        <Show when={hovered()}>
          {(hover) => (
            <div class="oc-navrail-card" style={{ top: `${hover().top}px` }} role="tooltip">
              <div class="oc-navrail-card-head">
                <span class="oc-navrail-card-index">{ctx.t("navrail.index", { index: hover().index + 1 })}</span>
                <span class="oc-navrail-card-time">{formatTime(hover().prompt.created)}</span>
              </div>
              <div class="oc-navrail-card-text">{preview(hover().prompt.text) || ctx.t("navrail.attachmentOnly")}</div>
            </div>
          )}
        </Show>
      </div>
    </Show>
  )
}
