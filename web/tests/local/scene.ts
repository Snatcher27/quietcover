// Looking at the picture that the pages stand on.
import type { Page } from '@playwright/test';

export const scene = (page: Page) => page.locator('.scene');

/** Counts what WebGL is told to draw, from the next page load on. */
export async function countDraws(page: Page) {
  await page.addInitScript(() => {
    const counter = Object.assign(window, { draws: 0 });
    const gl = WebGL2RenderingContext.prototype;
    for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced'] as const) {
      const draw = Reflect.get(gl, name) as (...args: unknown[]) => void;
      Object.assign(gl, {
        [name](this: WebGL2RenderingContext, ...args: unknown[]) {
          counter.draws++;
          draw.apply(this, args);
        },
      });
    }
  });
  return () => page.evaluate(() => (window as unknown as { draws: number }).draws);
}
