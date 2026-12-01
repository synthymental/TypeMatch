// synthymental UI — paints the filled part of every range slider (same look as Signal).
// Include with <script src="../assets/ui.js" defer></script>.
// If a tool changes slider.value from code, call window.smUpdateSlider(slider).
(function () {
  function paint(slider) {
    if (!slider) return;
    const min = parseFloat(slider.min || 0);
    const max = parseFloat(slider.max || 100);
    const value = parseFloat(slider.value);
    const pct = max - min === 0 ? 50 : ((value - min) / (max - min)) * 90 + 5;
    const hover = slider.matches(':hover');
    const fill = hover ? '#8B8B8B' : '#6B6B6B';
    const track = hover ? '#3a3a3a' : '#292929';
    slider.style.setProperty('--slider-fill-color', fill);
    slider.style.background =
      `linear-gradient(to right, ${fill} 0%, ${fill} ${pct}%, ${track} ${pct}%, ${track} 100%)`;
  }

  function init() {
    document.querySelectorAll('input[type="range"]').forEach((s) => {
      paint(s);
      ['input', 'change', 'mouseenter', 'mouseleave'].forEach((ev) =>
        s.addEventListener(ev, () => paint(s))
      );
    });
  }

  window.smUpdateSlider = paint;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
