/**
 * "Integrations and hosts" (#integrations): reveal the cells along the hairline
 * grid once, as the section enters. Styles in src/landing/integrations.css.
 * Does nothing with reduced motion or without IntersectionObserver: the
 * section is then simply visible.
 */

const section = document.querySelector<HTMLElement>('[data-int]');
const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

if (section && !reduce && 'IntersectionObserver' in window) {
  const parts = section.querySelectorAll<HTMLElement>('.int__cell, .int__chains, .int__hosts-label, .int__host');
  parts.forEach((el, i) => el.style.setProperty('--i', String(i)));

  // Only hide what is still below the fold; a reload mid-page shows it at once.
  const top = section.getBoundingClientRect().top;
  if (top > window.innerHeight * 0.9) {
    section.classList.add('int--armed');
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        section.classList.add('int--in');
        // Drop the staggered delays once the reveal is done, so hover is immediate.
        window.setTimeout(() => {
          section.classList.remove('int--armed');
          parts.forEach((el) => el.style.removeProperty('--i'));
        }, parts.length * 70 + 1500);
      },
      { rootMargin: '0px 0px -15% 0px', threshold: 0 },
    );
    io.observe(section);
  }
}
