import type { Page } from '@playwright/test';

/** Opens the details of every round as soon as it is on the page, for the tests of what is in them. */
export const showDetails = (page: Page) =>
  page.addInitScript(() => {
    new MutationObserver(() => {
      for (const one of document.querySelectorAll<HTMLDetailsElement>('.line > details, .finished')) {
        if (one.dataset.shown) continue;
        one.dataset.shown = 'yes';
        one.open = true;
      }
    }).observe(document, { childList: true, subtree: true });
  });
