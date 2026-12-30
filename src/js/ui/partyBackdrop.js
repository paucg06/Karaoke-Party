/**
 * EternoDev PartyLinesBackdrop — Vanilla JS Canvas implementation
 * Exact visual match to resources/PartyLinesBackdrop.jsx (42 floating colored rounded lines).
 */

const LINE_COLORS = ['#fde047', '#38bdf8', '#f43f5e', '#4ade80', '#c084fc', '#ffffff', '#fb923c'];

export function mountPartyLinesBackdrop(canvas) {
  if (!canvas) return () => {};
  const ctx = canvas.getContext('2d');
  let rafId = 0;

  const resize = () => {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  };
  resize();
  window.addEventListener('resize', resize);

  const particles = Array.from({ length: 42 }, (_, i) => ({
    x: Math.random() * window.innerWidth,
    y: Math.random() * window.innerHeight,
    len: 36 + Math.random() * 68,
    width: 5 + Math.random() * 6,
    speedX: (0.45 + Math.random() * 0.9) * (i % 2 === 0 ? 1 : -1),
    speedY: -(0.5 + Math.random() * 1.1),
    angle: -Math.PI / 4 + (Math.random() - 0.5) * 0.65,
    spin: (Math.random() - 0.5) * 0.012,
    color: LINE_COLORS[i % LINE_COLORS.length],
    alpha: 0.38 + Math.random() * 0.42
  }));

  const draw = () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const p of particles) {
      p.x += p.speedX;
      p.y += p.speedY;
      p.angle += p.spin;
      if (p.y < -90) {
        p.y = canvas.height + 90;
        p.x = Math.random() * canvas.width;
      }
      if (p.x < -120) p.x = canvas.width + 120;
      if (p.x > canvas.width + 120) p.x = -120;

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.angle);
      ctx.globalAlpha = p.alpha;
      ctx.strokeStyle = p.color;
      ctx.lineWidth = p.width;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-p.len / 2, 0);
      ctx.lineTo(p.len / 2, 0);
      ctx.stroke();
      ctx.restore();
    }
    rafId = requestAnimationFrame(draw);
  };

  rafId = requestAnimationFrame(draw);

  return () => {
    cancelAnimationFrame(rafId);
    window.removeEventListener('resize', resize);
  };
}
