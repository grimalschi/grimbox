// Dragging things of a list with the pointer.
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { takeKeyboard } from '@/lib/keyboard.ts';

export type Point = { x: number; y: number };

// How far the pointer goes before what it has pressed is picked up. A finger that moves at once scrolls,
// so it has to rest for a moment first.
const START = 5;
const REST_MS = 350;
// How far it goes before what is held can go anywhere else: the list may move under a pointer that has not.
const AWAY = 14;
// How close to an end of the list the pointer is when the list scrolls.
const EDGE = 28;

// `press` belongs to the things that can be dragged, `ghost` to what follows the pointer. `placeAt` says
// where something would go that is let go at a point, and is asked again all the time, because the list can
// change under a pointer that stands still. Escape puts back what is held.
//
// Meanwhile the keyboard is taken from the agent in the frame, if it has it: Escape would stop its work.
export function useDrag<T, P>(list: RefObject<HTMLElement | null>, { placeAt, drop }: { placeAt: (held: T, at: Point) => P | undefined; drop: (held: T, place: P) => void }) {
  const [held, setHeld] = useState<T>();
  const [place, setPlace] = useState<P>();
  const ghost = useRef<HTMLDivElement>(null);
  const isHeld = useRef(false);
  const latest = useRef({ placeAt, drop });
  useLayoutEffect(() => { latest.current = { placeAt, drop }; });

  // The browser asks before it scrolls only if this is there when the finger comes down.
  useEffect(() => {
    const stay = (e: TouchEvent) => { if (isHeld.current) e.preventDefault(); };
    const element = list.current!;
    element.addEventListener('touchmove', stay, { passive: false });
    return () => element.removeEventListener('touchmove', stay);
  }, [list]);

  const press = (e: PointerEvent<HTMLElement>, what: T) => {
    if (e.button !== 0 || !e.isPrimary) return;
    const byFinger = e.pointerType === 'touch';
    const from: Point = { x: e.clientX, y: e.clientY };
    let at = from;
    let wasHeld = false;
    let isAway = false;
    let frame = 0;
    const agent = document.activeElement instanceof HTMLIFrameElement ? document.activeElement : undefined;
    const listening = new AbortController();
    const on = <K extends keyof WindowEventMap>(type: K, listener: (e: WindowEventMap[K]) => void) => window.addEventListener(type, listener, { capture: true, signal: listening.signal });
    // What a second finger does is no part of this.
    const onOwn = (type: 'pointermove' | 'pointerup' | 'pointercancel', listener: (e: globalThis.PointerEvent) => void) => on(type, (any) => { if (any.pointerId === e.pointerId) listener(any); });

    const follow = () => {
      // The list has gone, with the page around it.
      if (!list.current) return end(false);
      const { top, bottom } = list.current.getBoundingClientRect();
      const beyond = Math.min(at.y - top - EDGE, 0) + Math.max(at.y - bottom + EDGE, 0);
      if (isAway) list.current.scrollTop += Math.max(-EDGE, Math.min(EDGE, beyond)) / 3;
      if (ghost.current) ghost.current.style.translate = `${at.x + 12}px ${at.y + 6}px`;
      const next = isAway ? latest.current.placeAt(what, at) : undefined;
      setPlace((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next));
      frame = requestAnimationFrame(follow);
    };
    const pickUp = () => {
      wasHeld = isHeld.current = true;
      if (agent) takeKeyboard(agent);
      document.documentElement.toggleAttribute('data-dragging', true);
      setHeld(() => what);
      frame = requestAnimationFrame(follow);
    };
    const rest = byFinger ? setTimeout(pickUp, REST_MS) : undefined;
    const letGo = (isDropped: boolean) => {
      clearTimeout(rest);
      if (!isHeld.current) return;
      isHeld.current = false;
      cancelAnimationFrame(frame);
      document.documentElement.toggleAttribute('data-dragging', false);
      setHeld(undefined);
      setPlace(undefined);
      const there = isDropped && isAway ? latest.current.placeAt(what, at) : undefined;
      if (there) latest.current.drop(what, there);
    };
    const end = (isDropped: boolean) => {
      letGo(isDropped);
      if (wasHeld) {
        agent?.focus();
        // The click that comes with the end of a drag is none.
        on('click', (click) => { click.preventDefault(); click.stopPropagation(); });
      }
      setTimeout(() => listening.abort());
    };

    // So that nothing is lost over the interface of an agent.
    e.currentTarget.setPointerCapture(e.pointerId);
    onOwn('pointermove', (e) => {
      // It was released where nobody could hear it.
      if (!e.buttons) return end(false);
      at = { x: e.clientX, y: e.clientY };
      const way = Math.hypot(at.x - from.x, at.y - from.y);
      isAway ||= way > AWAY;
      if (wasHeld || way < START) return;
      if (byFinger) end(false);
      else pickUp();
    });
    onOwn('pointerup', () => end(true));
    onOwn('pointercancel', () => end(false));
    on('keydown', (e) => {
      if (e.key !== 'Escape' || !isHeld.current) return;
      e.preventDefault();
      e.stopPropagation();
      letGo(false);
    });
    if (byFinger) {
      // The menu of the browser for what a finger rests on, and the click that it makes of the end of a touch.
      on('contextmenu', (e) => e.preventDefault());
      on('touchend', (e) => { if (wasHeld) e.preventDefault(); });
    }
  };
  return { held, place, ghost, press };
}
