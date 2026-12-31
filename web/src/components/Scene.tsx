// The place of the picture on a page. A still drawing stands there until the moving one is ready, and for good where
// there is no WebGL. Screen readers are told nothing, as every fact in it is also text.
import { useLayoutEffect, useRef } from 'react';

import { frameOf, type Room } from '../scene/frame';
import type { Live, Picture } from '../scene/scene';
import type { Place } from '../scene/story';

// One picture for the whole site: it moves from page to page, so that the coin goes on from where it was.
let coming: Promise<Picture | null> | null = null;
let picture: Picture | null = null;
let leaving: ReturnType<typeof setTimeout> | undefined;

async function load() {
  // Whatever goes wrong with it, the still drawing stays.
  coming ??= import('../scene/scene').then(({ paint }) => paint()).catch(() => null);
  const mine = coming;
  const one = await mine;
  // Unless everyone has left in the meantime.
  if (coming === mine) picture = one;
  return one;
}
function leave() {
  picture?.hide();
  clearTimeout(leaving);
  leaving = setTimeout(() => {
    void coming?.then((one) => one?.dispose());
    coming = picture = null;
  }, 1_000);
}

interface Props {
  place: Place;
  /** See `Story.at`. A function is asked again before each frame, and followed at once. */
  at: number | (() => number);
  /** Which part of the frame is free for the coin, on a phone. */
  room?: (host: HTMLElement) => Room;
  /** While something else needs the processor. */
  paused?: boolean;
}

const Still = () => (
  <div className="scene__still">
    <i className="scene__line" />
    <i className="scene__coin" />
  </div>
);

/** The same picture, always still, beside the heading of a page where people have something else to do. */
export const Drawing = ({ place = 'up' }: { place?: Place }) => (
  <div className="drawing" data-place={place} aria-hidden="true">
    <Still />
  </div>
);

export function Scene({ place, at, room, paused = false }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const props = useRef({ at, room, paused });

  useLayoutEffect(() => {
    props.current = { at, room, paused };
    picture?.update();
  }, [at, room, paused]);

  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    let isHere = true;
    let frame = frameOf(0, 0);
    const measure = () => {
      frame = frameOf(element.clientWidth, element.clientHeight, props.current.room?.(element));
      element.style.setProperty('--unit', `${String(frame.unit)}px`);
      element.style.setProperty('--middle', `${String(frame.middle)}px`);
      picture?.update();
    };
    const read = (): Live => {
      const { at, paused } = props.current;
      return typeof at === 'function'
        ? { frame, at: at(), glides: false, paused }
        : { frame, at, glides: true, paused };
    };
    measure();
    const resizes = new ResizeObserver(measure);
    resizes.observe(element);
    // Texts take up another height in their own font.
    document.fonts.addEventListener('loadingdone', measure);

    clearTimeout(leaving);
    const place = element.firstElementChild as HTMLElement;
    const show = (one: Picture | null) => {
      if (isHere) one?.show(place, read);
    };
    let wait: ReturnType<typeof setTimeout> | undefined;
    if (picture) show(picture);
    else {
      // After the page itself has been drawn.
      wait = setTimeout(() => {
        void load().then(show);
      }, 100);
    }
    const update = () => picture?.update();
    addEventListener('scroll', update, { passive: true });
    return () => {
      isHere = false;
      clearTimeout(wait);
      resizes.disconnect();
      document.fonts.removeEventListener('loadingdone', measure);
      removeEventListener('scroll', update);
      leave();
    };
  }, []);

  return (
    <div ref={host} className="scene" data-place={place} aria-hidden="true">
      <div className="scene__moving" />
      <Still />
    </div>
  );
}
