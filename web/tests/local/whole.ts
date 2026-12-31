// Whether the first screen of a guide on a phone shows only whole things.
import { expect, type Page } from '@playwright/test';

/** Lines that the bar at the bottom cuts through while the page is at its top, and the height that the picture has. */
const look = () => {
  const guide = document.querySelector<HTMLElement>('.guide')!;
  const dock = guide.querySelector<HTMLElement>('.guide__dock')!;
  const scene = guide.querySelector<HTMLElement>('.guide__scene')!;
  const bar = dock.getBoundingClientRect().top;
  const solidFrom = bar - (parseFloat(guide.style.getPropertyValue('--cover')) || 0);
  const fadesFrom = solidFrom - parseFloat(guide.style.getPropertyValue('--fade'));
  const cut: string[] = [];
  const walker = document.createTreeWalker(guide, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (dock.contains(node) || !node.parentElement!.checkVisibility()) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const { top, bottom, width } of range.getClientRects()) {
      // A line's box is a little higher than its letters.
      if (width > 1 && top < solidFrom - 3 && bottom > fadesFrom + 3) cut.push(node.textContent!);
    }
  }
  const { top, bottom, height } = scene.getBoundingClientRect();
  return { scrollY, cut, picture: height, isClear: height === 0 || (top > 0 && bottom <= bar + 1) };
};

/** At both heights: every line whole, and the picture either whole or not there. */
export async function expectWholeThings(page: Page) {
  const before = page.viewportSize()!;
  for (const height of [844, 664]) {
    await page.setViewportSize({ width: 390, height });
    await page.evaluate(() => {
      scrollTo(0, 0);
    });
    await expect
      .poll(
        async () => {
          const { picture, ...rest } = await page.evaluate(look);
          return { ...rest, isWhole: picture === 0 || picture >= 115 };
        },
        `at 390x${String(height)}`,
      )
      .toEqual({ scrollY: 0, cut: [], isClear: true, isWhole: true });
  }
  await page.setViewportSize(before);
}
